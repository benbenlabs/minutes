import {
  createId,
  setCaptureStatus,
  type SessionSource,
  type TranscriptDocumentV2,
} from "./caption-types.ts";
import type { ParseWarning } from "./export-transcript.ts";
import { isReviewPlaceholder, sameReviewValue } from "./review-document.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import type { ReviewEvidenceSnapshot } from "./review-evidence.ts";

// Local library identity is intentionally separate from exported meeting identity.
// Two versions may share every ID/revision/timestamp and still contain different evidence.
export type ReviewArchiveEntry = {
  key: string;
  savedAt: number | null;
  document: TranscriptDocumentV2;
  importWarnings: ParseWarning[];
  sourceEntryKeys?: string[];
  recoveredFieldDrafts?: ReviewFieldDraft[];
  // A portable unfinished copy, never applied review content or a live journal
  // slot. Retain the source ID/revision until explicit independent recovery.
  recoveredEditorDraft?: ReviewDraftRecovery;
};

export type ReviewLibrarySnapshot = {
  document: TranscriptDocumentV2;
  archives: ReviewArchiveEntry[];
  importWarnings: ParseWarning[];
  reviewEvidence?: ReviewEvidenceSnapshot;
};

/** One persistence/export projection. Recovery originals belong to the library,
 * not a meeting: changing or deleting a review never implicitly removes them. */
export function reviewLibrarySnapshot(library: ReviewLibrarySnapshot): ReviewLibrarySnapshot {
  const { document, archives, importWarnings, reviewEvidence } = library;
  return {
    document,
    archives,
    importWarnings,
    ...(reviewEvidence !== undefined ? { reviewEvidence } : {}),
  };
}

/** Disk version 4 is required as soon as recovery originals are owned. Old
 * clients refuse it before hydration. Ordinary libraries stay version 3. */
export function serializeReviewLibrary(library: ReviewLibrarySnapshot): string {
  const state = reviewLibrarySnapshot(library);
  return JSON.stringify({ state, version: state.reviewEvidence !== undefined ? 4 : 3 });
}

/** JSON serialization and catalog preparation synchronously freeze the input.
 * Plain application data needs no intermediate clone of every caption. Keep
 * structured clone semantics for unusual inputs such as a custom serializer. */
export function nativeExportInput<T>(value: T): T {
  const seen = new WeakSet<object>();
  function plain(item: unknown): boolean {
    if (item === null || typeof item !== "object")
      return !["function", "symbol", "bigint"].includes(typeof item);
    if (seen.has(item)) return true;
    seen.add(item);
    const prototype = Object.getPrototypeOf(item);
    const expected = Array.isArray(item) ? Array.prototype : Object.prototype;
    if ((prototype !== expected && prototype !== null) || "toJSON" in item) return false;
    for (const key of Object.keys(item)) {
      const field = Object.getOwnPropertyDescriptor(item, key);
      if (!field || !("value" in field) || !plain(field.value)) return false;
    }
    return true;
  }
  return plain(value) ? value : structuredClone(value);
}

export { sameReviewValue };

export function matchesReviewEntry(
  entry: ReviewArchiveEntry,
  document: TranscriptDocumentV2,
  warnings: ParseWarning[],
) {
  return (
    entry.document.id === document.id &&
    sameReviewValue(entry.document, document) &&
    sameReviewValue(entry.importWarnings, warnings)
  );
}

export function createReviewEntry(
  document: TranscriptDocumentV2,
  warnings: ParseWarning[] = [],
  options: { key?: string; savedAt?: number | null; sourceEntryKeys?: string[] } = {},
): ReviewArchiveEntry {
  return {
    key: options.key ?? createId("review-version"),
    savedAt: options.savedAt === undefined ? Date.now() : options.savedAt,
    document: structuredClone(document),
    importWarnings: structuredClone(warnings),
    ...(options.sourceEntryKeys ? { sourceEntryKeys: [...options.sourceEntryKeys] } : {}),
  };
}

export function retainReviewVersion(
  entries: ReviewArchiveEntry[],
  document: TranscriptDocumentV2,
  warnings: ParseWarning[],
  source: SessionSource,
): ReviewArchiveEntry[] {
  if (!warnings.length && isReviewPlaceholder(document)) return entries;
  // A sample belongs to this player. An imported capture belongs to its original
  // extension and must not receive a fabricated end event while being reviewed.
  const snapshot =
    source === "demo" && document.captureStatus !== "ended"
      ? setCaptureStatus(document, "ended")
      : document;
  if (entries.some((entry) => matchesReviewEntry(entry, snapshot, warnings))) return entries;
  const entry = createReviewEntry(snapshot, warnings);
  const keys = new Set(entries.map((item) => item.key));
  const baseKey = entry.key;
  let suffix = 1;
  while (keys.has(entry.key)) entry.key = `${baseKey}-${suffix++}`;
  return [entry, ...entries];
}

export function migrateArchiveEntries(documents: TranscriptDocumentV2[]): ReviewArchiveEntry[] {
  // Deterministic keys make simultaneous upgrade reads agree. Preserve every
  // legacy row and its exact order, even duplicate meeting IDs or equal evidence.
  const entries = documents.map((document, index) =>
    createReviewEntry(document, [], {
      key: `legacy-version-${index + 1}`,
      savedAt: null,
    }),
  );
  for (const entry of entries) {
    if (entry.document.provenance?.kind !== "combined") continue;
    const sources = entry.document.provenance.sourceSessionIds.map((id) =>
      entries.filter((item) => item.key !== entry.key && item.document.id === id),
    );
    // Never authorize cleanup of multiple competing versions based on meeting ID.
    if (sources.length && sources.every((matches) => matches.length === 1))
      entry.sourceEntryKeys = sources.map(([match]) => match!.key);
  }
  return entries;
}
