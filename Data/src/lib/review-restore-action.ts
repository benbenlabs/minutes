import { sameReviewValue, type ReviewLibrarySnapshot } from "./review-library.ts";
import { ReviewStorageCapacityError } from "./review-storage-record.ts";

export type ReviewRestoreResult =
  | { ok: true; added: number; alreadyPresent: number }
  | { ok: false; pending: boolean; message: string };
export type PreparedReviewCopies = {
  library: ReviewLibrarySnapshot;
  added: number;
  alreadyPresent: number;
  evidenceChanged: boolean;
  assertAvailable?: () => void;
};

/** Shared product mutation boundary for legacy and native meeting copies.
 * Preparation can yield to source verification/crypto, so recheck live state
 * before mutation. Save failure leaves copies in memory for explicit recovery.
 */
export async function restoreReviewCopies(options: {
  expected: ReviewLibrarySnapshot;
  snapshot: () => { library: ReviewLibrarySnapshot; ready: boolean; capturingSample: boolean };
  prepare: (current: ReviewLibrarySnapshot) => Promise<PreparedReviewCopies>;
  apply: (library: ReviewLibrarySnapshot) => void;
  confirm: (library: ReviewLibrarySnapshot) => Promise<boolean>;
  onCommit?: () => void;
}): Promise<ReviewRestoreResult> {
  const state = options.snapshot();
  if (!state.ready)
    return {
      ok: false,
      pending: false,
      message: "Wait for the current review to save before restoring a backup.",
    };
  if (state.capturingSample)
    return { ok: false, pending: false, message: "Pause the sample before restoring a backup." };
  if (!sameReviewValue(state.library, options.expected))
    return {
      ok: false,
      pending: false,
      message:
        "Your library changed while this preview was open. Choose the backup again to refresh the preview.",
    };
  const current = structuredClone(state.library);
  let pending = false;
  try {
    const next = await options.prepare(current);
    const actual = options.snapshot();
    next.assertAvailable?.();
    if (!actual.ready || actual.capturingSample || !sameReviewValue(actual.library, current))
      return {
        ok: false,
        pending: false,
        message:
          "Your library changed during verification. Choose the backup again; nothing was restored.",
      };
    if (!next.added && !next.evidenceChanged)
      return { ok: true, added: 0, alreadyPresent: next.alreadyPresent };
    options.onCommit?.();
    next.assertAvailable?.();
    // Applying may mutate before throwing (for example in a subscriber). Once
    // invoked, do not promise that nothing changed without durable confirmation.
    pending = true;
    options.apply(next.library);
    if (!(await options.confirm(next.library)))
      return {
        ok: false,
        pending: true,
        message:
          "Restore is not saved. The added copies remain in this tab only. Keep this tab and your backup file open; retry the save before closing.",
      };
    next.assertAvailable?.();
    return { ok: true, added: next.added, alreadyPresent: next.alreadyPresent };
  } catch (error) {
    return {
      ok: false,
      pending,
      message: pending
        ? "Restore could not be confirmed saved. Keep this tab and the original backup open."
        : error instanceof ReviewStorageCapacityError
          ? `These copies would exceed this review library's ${error.limitBytes / 1024 / 1024} MiB encrypted-storage limit. Try selecting fewer copies. If one meeting is too large, keep it in the original backup; it cannot be added as an editable copy here. Keep your backup file; nothing was restored.`
          : "The backup could not be prepared safely. Keep the original file; nothing was restored.",
    };
  }
}
