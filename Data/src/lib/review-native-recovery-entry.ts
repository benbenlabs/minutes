import { previewNativeReviewRecord } from "./review-native-preview.ts";
import type { NativeReviewRecordInfo } from "./review-native-collection.ts";
import { validateReviewStorageRecord } from "./review-storage-record.ts";
import type { ReviewArchiveEntry, ReviewLibrarySnapshot } from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import { nativeVaultBackupSet } from "./native-vault.generated.mjs";

type RecordInfo = Pick<NativeReviewRecordInfo, "name" | "kind" | "textLength">;
type MemoryReader = () => Promise<{ item: RecordInfo; raw: string }>;
export type NativeRecoveryEntry = {
  recordName: string;
  entryPosition: number;
  entry: ReviewArchiveEntry;
  /** ORIGINAL source references, never target-vault deletion authority. */
  references: { key: string; entryPosition: number | null; missingPosition?: number }[];
  editsApplied: false;
};
const invalid = () =>
  new Error(
    "This saved version could not be prepared for recovery. The retained original was not changed.",
  );

/** Worker-only validated record. Validate the complete record (including all
 * embedded drafts) once, then return detached individual copies. One owner must
 * fence EVERY result, including cache hits, and close this on eviction/failure.
 * No keys/storage/DOM or source mutation. This is not constant-memory parsing. */
export async function openNativeRecoveryRecord(
  supplied: RecordInfo,
  raw: string,
  readMemory: MemoryReader,
  signal?: AbortSignal,
) {
  const item = { ...supplied };
  let closed = false;
  const check = () => {
    signal?.throwIfAborted();
    if (closed) throw new DOMException("Recovery record was closed.", "AbortError");
  };
  check();
  try {
    const preview = await previewNativeReviewRecord(item, raw, 0, signal);
    check();
    if (preview.originalOnly) throw invalid();
    const library = (text: string): ReviewLibrarySnapshot => {
      const checked = validateReviewStorageRecord(text);
      if (!checked.hydrationValue) throw invalid();
      return JSON.parse(checked.hydrationValue).state;
    };
    let source: ReviewLibrarySnapshot | undefined;
    let held: Pick<ReviewLibrarySnapshot, "document" | "importWarnings"> | undefined;
    let fields: ReviewFieldDraft[] | undefined;
    let draft: ReviewDraftRecovery | undefined;
    let draftDocument: ReviewArchiveEntry["document"] | undefined;
    const positions = new Map<string, number>();
    if (item.kind === "library" || item.kind === "original") {
      source = library(raw);
      source.archives.forEach((entry, index) => positions.set(entry.key, index + 1));
    } else if (item.kind === "fields") {
      fields = JSON.parse(raw);
      if (fields!.length) {
        const memory = await readMemory();
        check();
        if (memory.item.name !== "review:memory" || memory.item.kind !== "library") throw invalid();
        await previewNativeReviewRecord(memory.item, memory.raw, 0, signal);
        check();
        const { document, importWarnings } = library(memory.raw);
        held = { document, importWarnings };
      }
    } else {
      draft = JSON.parse(raw);
      draftDocument = JSON.parse(draft!.anchor.document);
    }
    check();
    return Object.freeze({
      get entryCount() {
        check();
        return preview.recoveryCount;
      },
      readEntry(position: number): NativeRecoveryEntry {
        check();
        try {
          if (!Number.isSafeInteger(position) || position < 0 || position >= preview.recoveryCount)
            throw invalid();
          let entry: ReviewArchiveEntry;
          let references: NativeRecoveryEntry["references"] = [];
          if (source) {
            entry =
              position === 0
                ? {
                    key: "",
                    savedAt: null,
                    document: source.document,
                    importWarnings: source.importWarnings,
                  }
                : source.archives[position - 1]!;
            references = (entry.sourceEntryKeys ?? []).map((key) => ({
              key,
              entryPosition: positions.get(key) ?? null,
            }));
          } else if (fields && held) {
            entry = {
              key: "",
              savedAt: null,
              document: held.document,
              importWarnings: held.importWarnings,
              recoveredFieldDrafts: [fields[position]!],
            };
          } else if (draft && draftDocument) {
            entry = {
              key: "",
              savedAt: draft.snapshot.updatedAt,
              document: draftDocument,
              importWarnings: [],
              recoveredEditorDraft: draft,
            };
          } else throw invalid();
          const result: NativeRecoveryEntry = {
            recordName: item.name,
            entryPosition: position,
            entry: structuredClone(entry),
            references,
            editsApplied: false,
          };
          // One requested candidate (selection or collision verification), not
          // the whole collection. Preserve the existing editable-vault capacity.
          if (
            new TextEncoder().encode(JSON.stringify(result)).byteLength >
            nativeVaultBackupSet.MAX_PLAINTEXT_BYTES
          )
            throw invalid();
          check();
          return result;
        } catch {
          check();
          throw invalid();
        }
      },
      close() {
        closed = true;
        source = undefined;
        held = undefined;
        fields = undefined;
        draft = undefined;
        draftDocument = undefined;
        positions.clear();
      },
    });
  } catch {
    check();
    throw invalid();
  }
}

/** One-shot adapter for callers that do not own a worker-lifetime cache.
 * Libraries: 0=current then original archives; fields: one held-document copy;
 * drafts: 0=whole verified snapshot. No unfinished edit is applied. */
export async function readNativeRecoveryEntry(
  item: RecordInfo,
  raw: string,
  position: number,
  readMemory: MemoryReader,
  signal?: AbortSignal,
): Promise<NativeRecoveryEntry> {
  const record = await openNativeRecoveryRecord(item, raw, readMemory, signal);
  try {
    return record.readEntry(position);
  } finally {
    record.close();
  }
}
