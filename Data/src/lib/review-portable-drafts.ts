import { inspectReviewDraftRecovery } from "./review-draft-record.ts";
import { draftRecoverySchema, type ReviewDraftRecovery } from "./review-draft-schema.ts";
import {
  sameReviewValue,
  serializeReviewLibrary,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";
import { verifyReviewEvidence } from "./review-evidence.ts";
import { inspectReviewStorageRecord } from "./review-storage-record.ts";

/** Read-only validation of every retained portable draft, not just whichever
 * one a UI currently displays. Unknown fields/editors must not be discarded. */
export async function verifyPortableDrafts(
  library: ReviewLibrarySnapshot,
  envelopeVersion?: 3 | 4,
) {
  // An imported envelope sets its own required storage version. Validate
  // that exact state once, including unsupported version/evidence pairings.
  // Neither the import nor the writer needs hydration or save strings here.
  inspectReviewStorageRecord(
    envelopeVersion === undefined
      ? serializeReviewLibrary(library)
      : JSON.stringify({ version: envelopeVersion, state: library }),
  );
  if (library.reviewEvidence !== undefined) await verifyReviewEvidence(library.reviewEvidence);
  for (const entry of library.archives) {
    if (!entry.recoveredEditorDraft) continue;
    const { anchor, snapshot } = draftRecoverySchema.parse(entry.recoveredEditorDraft);
    await inspectReviewDraftRecovery(anchor, snapshot, null);
  }
}

/** Add independent recovery versions to a caller-snapshotted EXPORT only. This
 * never mutates the local library or journal, or applies unfinished text. IDs
 * identify original draft evidence, not a target-vault journal slot. */
export async function withPortableDrafts(
  library: ReviewLibrarySnapshot,
  drafts: readonly ReviewDraftRecovery[],
): Promise<ReviewLibrarySnapshot> {
  const result = structuredClone(library);
  const copies = structuredClone(drafts);
  if (!Array.isArray(copies) || copies.length > 10_000)
    throw new Error("Too many draft copies for one portable backup. Nothing was exported.");
  await verifyPortableDrafts(result);
  if (copies.length === 0) return result;
  const keys = new Set(result.archives.map((entry) => entry.key));
  for (const copy of copies) {
    const checked = draftRecoverySchema.parse(copy);
    const verified = await inspectReviewDraftRecovery(checked.anchor, checked.snapshot, null);
    const recovery = { anchor: verified.anchor, snapshot: verified.snapshot };
    if (result.archives.some((entry) => sameReviewValue(entry.recoveredEditorDraft, recovery)))
      continue;
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(recovery))),
    );
    const prefix = `portable-draft-${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    let key = prefix;
    for (let suffix = 1; keys.has(key); suffix++) key = `${prefix}-${suffix}`;
    keys.add(key);
    result.archives.push({
      key,
      savedAt: recovery.snapshot.updatedAt,
      document: JSON.parse(recovery.anchor.document),
      importWarnings: [],
      recoveredEditorDraft: recovery,
    });
  }
  inspectReviewStorageRecord(serializeReviewLibrary(result));
  return result;
}
