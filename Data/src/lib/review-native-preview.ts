import { validateReviewStorageRecord } from "./review-storage-record.ts";
import { inspectReviewDraftRecovery, type ReviewDraftRecovery } from "./review-draft-record.ts";
import type { ReviewLibrarySnapshot } from "./review-library.ts";
import type { NativeReviewRecordInfo } from "./review-native-collection.ts";
import { verifyPortableDrafts } from "./review-portable-drafts.ts";

export const NATIVE_PREVIEW_PAGE = 32;
export const NATIVE_PREVIEW_TEXT = 240;
type TextPreview = { preview: string; length: number; truncated: boolean };
type Entry =
  | {
      position: number;
      kind: "meeting";
      title: TextPreview;
      turnCount: number;
      fieldCount: number;
      hasEditorDraft: boolean;
    }
  | { position: number; kind: "field"; label: TextPreview; value: TextPreview }
  | { position: number; kind: "overview" | "correction"; value: TextPreview };
export type NativeReviewPreview = {
  name: string;
  kind: NativeReviewRecordInfo["kind"];
  start: number;
  total: number;
  recoveryCount: number;
  entries: Entry[];
  originalOnly: boolean;
  editsApplied: false;
  warnings?: string[];
};
const invalid = () =>
  new Error(
    "This recovery record could not be validated for preview. Keep the original backup file; nothing was applied.",
  );
function text(value: string): TextPreview {
  let end = Math.min(value.length, NATIVE_PREVIEW_TEXT);
  if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]!)) end--;
  return { preview: value.slice(0, end), length: value.length, truncated: end < value.length };
}

/** Worker-side typed preview, never executable state or recovery authorization.
 * Validate one complete logical record before returning a bounded display page.
 * Parsing/validation memory is proportional to that record (maximum native-file
 * memory remains a release gate); no whole record crosses this preview protocol.
 * Exact originals/chunks remain separate from deliberately truncated display text.
 */
export async function previewNativeReviewRecord(
  item: Pick<NativeReviewRecordInfo, "name" | "kind" | "textLength">,
  raw: string,
  start: number,
  signal?: AbortSignal,
): Promise<NativeReviewPreview> {
  const check = () => signal?.throwIfAborted();
  check();
  try {
    if (
      typeof raw !== "string" ||
      raw.length !== item.textLength ||
      typeof item.name !== "string" ||
      item.name.length > 256 ||
      !Number.isSafeInteger(start) ||
      start < 0
    )
      throw invalid();
    const expectedKind = /^review:(memory|saved|pending)$/.test(item.name)
      ? "library"
      : item.name === "review:fields"
        ? "fields"
        : /^review:draft:\d+$/.test(item.name)
          ? "draft"
          : /^review:original:(migration|legacy)$/.test(item.name)
            ? "original"
            : null;
    if (!expectedKind || item.kind !== expectedKind) throw invalid();
    let total = 0;
    let entries: Entry[] = [];
    const readLibrary = async () => {
      const checked = validateReviewStorageRecord(raw);
      if (!checked.hydrationValue) throw invalid();
      const library = (JSON.parse(checked.hydrationValue) as { state: ReviewLibrarySnapshot })
        .state;
      await verifyPortableDrafts(library);
      check();
      return library;
    };
    let originalLibrary: ReviewLibrarySnapshot | undefined;
    if (item.kind === "original") {
      try {
        // "Original" describes provenance, not a prohibition on recovery.
        // Only the complete existing library validator authorizes typed copies;
        // arbitrary/unsupported bytes remain exact original-only evidence.
        originalLibrary = await readLibrary();
      } catch {
        check();
      }
    }
    const originalOnly = item.kind === "original" && !originalLibrary;
    const page = (count: number) => {
      if (start >= count && !(start === 0 && count === 0)) throw invalid();
      total = count;
      return Math.min(count, start + NATIVE_PREVIEW_PAGE);
    };
    if (originalOnly) {
      // Arbitrary exact source bytes are not proof of a typed draft/library.
      page(0);
    } else if (item.kind === "library" || originalLibrary) {
      const library = originalLibrary ?? (await readLibrary());
      const end = page(1 + library.archives.length);
      for (let position = start; position < end; position++) {
        const entry = position === 0 ? null : library.archives[position - 1]!;
        const document = entry ? entry.document : library.document;
        entries.push({
          position,
          kind: "meeting",
          title: text(document.title),
          turnCount: document.captions.length,
          fieldCount: entry?.recoveredFieldDrafts?.length ?? 0,
          hasEditorDraft: entry?.recoveredEditorDraft !== undefined,
        });
      }
    } else if (item.kind === "fields") {
      const fields: unknown = JSON.parse(raw);
      if (
        !Array.isArray(fields) ||
        fields.some(
          (field) =>
            !field ||
            typeof field !== "object" ||
            Array.isArray(field) ||
            Object.keys(field).length !== 2 ||
            typeof field.label !== "string" ||
            typeof field.value !== "string",
        )
      )
        throw invalid();
      const end = page(fields.length);
      entries = fields.slice(start, end).map((field, offset) => ({
        position: start + offset,
        kind: "field",
        label: text(field.label),
        value: text(field.value),
      }));
    } else {
      const value: unknown = JSON.parse(raw);
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).length !== 2 ||
        !("anchor" in value) ||
        !("snapshot" in value)
      )
        throw invalid();
      const draft = value as ReviewDraftRecovery;
      const checked = await inspectReviewDraftRecovery(draft.anchor, draft.snapshot, null);
      check();
      const end = page(checked.snapshot.edits.length);
      entries = checked.snapshot.edits.slice(start, end).map((edit, offset) => ({
        position: start + offset,
        kind: edit.kind,
        value: text(edit.text),
      }));
    }
    check();
    return {
      name: item.name,
      kind: item.kind,
      start,
      total,
      recoveryCount: originalOnly ? 0 : item.kind === "draft" ? 1 : total,
      entries,
      originalOnly,
      editsApplied: false,
    };
  } catch {
    check();
    throw invalid();
  }
}
