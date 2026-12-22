import { parseCompleteReviewBackup, type ReviewBackupPreview } from "./review-backup.ts";
import {
  NATIVE_PREVIEW_PAGE,
  NATIVE_PREVIEW_TEXT,
  type NativeReviewPreview,
} from "./review-native-preview.ts";
import type { NativeRecoveryEntry } from "./review-native-recovery-entry.ts";
import type { NativeReviewRecordInfo } from "./review-native-collection.ts";
import { RETAINED_CHARS, RETAINED_MAX_RECORD } from "./review-retained-protocol.ts";

export const OLDER_BACKUP_RECORD = "review:older-backup";
const invalid = () =>
  new Error("This older backup could not be verified. Keep the original; nothing was restored.");

/** Worker-only typed view of one authenticated older upload. Reuse the complete
 * importer, including exact source order, drafts and fingerprint. No storage or
 * source promotion. One full parsed record is held, never claimed constant-memory. */
export async function openOlderRecoveryRecord(raw: string) {
  const parsed = await parseCompleteReviewBackup(raw);
  if (!parsed.ok) throw invalid();
  let held: ReviewBackupPreview | undefined = parsed.preview;
  const positions = new Map<string, number>();
  held.entries.forEach((entry, position) => {
    if (entry.key) positions.set(entry.key, position);
  });
  const missing = new Map<string, number>();
  for (const entry of held.entries)
    for (const key of entry.sourceEntryKeys ?? [])
      if (!positions.has(key) && !missing.has(key)) missing.set(key, missing.size);
  const fingerprint = held.fingerprint;
  const check = () => {
    if (!held) throw new DOMException("Older backup reader is closed.", "AbortError");
    return held;
  };
  const item: NativeReviewRecordInfo = {
    position: 0,
    name: OLDER_BACKUP_RECORD,
    kind: "library",
    textLength: raw.length,
    chunkCount: Math.ceil(raw.length / RETAINED_CHARS),
  };
  return Object.freeze({
    fingerprint,
    get entryCount() {
      return check().entries.length;
    },
    readItems(start: number) {
      check();
      if (start !== 0) throw invalid();
      return [{ ...item }];
    },
    preview(start: number): NativeReviewPreview {
      const value = check();
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        (start >= value.entries.length && !(start === 0 && value.entries.length === 0))
      )
        throw invalid();
      return {
        name: item.name,
        kind: "library",
        start,
        total: value.entries.length,
        recoveryCount: value.entries.length,
        originalOnly: false,
        editsApplied: false,
        warnings: [...value.warnings],
        entries: value.entries.slice(start, start + NATIVE_PREVIEW_PAGE).map((entry, offset) => {
          const title = entry.document.title;
          let end = Math.min(title.length, NATIVE_PREVIEW_TEXT);
          if (end < title.length && /[\uD800-\uDBFF]/.test(title[end - 1]!)) end--;
          return {
            position: start + offset,
            kind: "meeting",
            title: {
              preview: title.slice(0, end),
              length: title.length,
              truncated: end < title.length,
            },
            turnCount: entry.document.captions.length,
            fieldCount: entry.recoveredFieldDrafts?.length ?? 0,
            hasEditorDraft: Boolean(entry.recoveredEditorDraft),
          };
        }),
      };
    },
    readEntry(position: number): NativeRecoveryEntry {
      const value = check();
      if (!Number.isSafeInteger(position) || position < 0 || position >= value.entries.length)
        throw invalid();
      const entry = value.entries[position]!;
      const result: NativeRecoveryEntry = {
        recordName: item.name,
        entryPosition: position,
        entry: structuredClone(entry),
        editsApplied: false,
        references: (entry.sourceEntryKeys ?? []).map((key) => ({
          key,
          entryPosition: positions.get(key) ?? null,
          ...(positions.has(key) ? {} : { missingPosition: missing.get(key)! }),
        })),
      };
      if (new TextEncoder().encode(JSON.stringify(result)).byteLength > RETAINED_MAX_RECORD)
        throw invalid();
      return result;
    },
    close() {
      held = undefined;
      positions.clear();
      missing.clear();
    },
  });
}
