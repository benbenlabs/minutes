import { createReviewDraftAnchor, inspectReviewDraftRecovery } from "./review-draft-record.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import type { createReviewPersistence } from "./review-persistence.ts";
import { sameReviewValue } from "./review-library.ts";

type DraftApi = ReturnType<typeof createReviewPersistence>["drafts"];

/** One explicit field recovery intent, with one new journal identity across all
 * retries. The portable source is evidence, never a target slot to adopt/close.
 * No library writes or edit application occur here. */
export function createPortableEditorCopy(
  source: ReviewDraftRecovery,
  fieldIndex: number,
  api: DraftApi,
  options: { id?: string; now?: () => number } = {},
) {
  const original = structuredClone(source);
  const id = options.id ?? crypto.randomUUID();
  if (id === original.anchor.draftId) throw new Error("Recovery needs an independent identity.");
  let copy: ReviewDraftRecovery | null = null;
  let created = false;
  let attempted = false;
  let flight: Promise<ReviewDraftRecovery> | null = null;
  const prepare = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!copy) {
      const checked = await inspectReviewDraftRecovery(original.anchor, original.snapshot, null);
      const edit = checked.snapshot.edits[fieldIndex];
      if (!Number.isSafeInteger(fieldIndex) || fieldIndex < 0 || !edit)
        throw new Error("Choose an existing unfinished field.");
      // Canonical serialization for the new editor only. The original string,
      // hash and complete multi-field payload stay untouched in the archive.
      const anchor = await createReviewDraftAnchor(
        id,
        JSON.stringify(JSON.parse(checked.anchor.document)),
      );
      copy = {
        anchor,
        snapshot: {
          ...checked.snapshot,
          draftId: id,
          documentSha256: anchor.documentSha256,
          revision: 1,
          updatedAt: Math.max(checked.snapshot.updatedAt, (options.now ?? Date.now)()),
          edits: [structuredClone(edit)],
        },
      };
    }
    signal?.throwIfAborted();
    const pending = api.getPending();
    if (pending) {
      if (
        !attempted ||
        pending.draftId !== id ||
        pending.operation !== "start" ||
        pending.revision !== 1
      )
        throw new Error("Resolve the other unconfirmed draft operation first.");
      await api.retry();
      created = true;
    } else if (!created) {
      attempted = true;
      await api.start(copy.anchor, copy.snapshot);
      created = true;
    }
    // Acknowledgement is not permission to use a subsequently changed/closed
    // copy. Read and authenticate it again; never restart over a peer change.
    const fresh = await api.read(id, true);
    if (
      fresh.state !== "open" ||
      !sameReviewValue(fresh.anchor, copy.anchor) ||
      !sameReviewValue(fresh.snapshot, copy.snapshot)
    )
      throw new Error(
        "The independent draft changed. Keep the original and inspect Recovery drafts.",
      );
    return structuredClone(copy);
  };
  return {
    id,
    prepare(signal?: AbortSignal) {
      if (flight) return flight;
      flight = prepare(signal).finally(() => {
        flight = null;
      });
      return flight;
    },
    /** Explicitly abandon only this intent's retry barrier, never delete data.
     * The read/reconciliation can fail; callers must retain the dialog then. */
    async leaveCopies() {
      if (flight) throw new Error("Wait for copy preparation to finish.");
      const pending = api.getPending();
      if (pending?.draftId === id) await api.releasePending(pending);
    },
  };
}
