import { nativeReviewEvidence } from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";

// Types and algorithms come from the checked zero-build extension core. The app
// must not invent different chunk sizes, source IDs or replay/merge semantics.
export type ReviewEvidenceSnapshot = Awaited<
  ReturnType<typeof nativeReviewEvidence.mergeSnapshots>
>;

const documentInspector = { inspectV2Document: importV2Document };

/** Read-only verification. The importer may validate legacy metadata in a copy;
 * its normalized output never replaces the exact retained original source text.
 * This helper neither persists data nor enables new backup formats in the UI. */
export async function verifyReviewEvidence(value: unknown): Promise<ReviewEvidenceSnapshot> {
  try {
    const snapshot: unknown = structuredClone(value);
    await nativeReviewEvidence.validateSnapshot(snapshot, documentInspector);
    return snapshot as ReviewEvidenceSnapshot;
  } catch {
    // Clone/parser errors must not expose an unknown input's contents either.
    throw new Error(
      "Recovery originals or unfinished uploads could not be verified. Keep the original file; no recovery data was changed.",
    );
  }
}

export function mergeReviewEvidence(
  current: ReviewEvidenceSnapshot,
  incoming: ReviewEvidenceSnapshot,
): Promise<ReviewEvidenceSnapshot> {
  return nativeReviewEvidence.mergeSnapshots(current, incoming, documentInspector);
}

/** Read one complete immutable source. Partial uploads are never promoted, and
 * another source's corrupt payload cannot force deletion of this good original. */
export async function readRetainedReviewOriginal(
  value: unknown,
  id: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  try {
    const snapshot = structuredClone(value) as ReviewEvidenceSnapshot;
    nativeReviewEvidence.validateSnapshotShape(snapshot);
    const upload = snapshot.uploads.find((item) => item.descriptor.id === id);
    if (!upload || upload.state !== "committed")
      throw new Error("No complete original is available.");
    await nativeReviewEvidence.validateSnapshot(
      { formatVersion: 1, uploads: [upload] },
      documentInspector,
    );
    signal?.throwIfAborted();
    return upload.chunks.map((chunk) => chunk.text).join("");
  } catch {
    signal?.throwIfAborted();
    throw new Error(
      "This complete original could not be verified. Keep your vault and backup files; nothing was changed.",
    );
  }
}
