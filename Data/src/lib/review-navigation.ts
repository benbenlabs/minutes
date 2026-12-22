import type { ReviewSaveHealth } from "./indexeddb-write-coordinator.ts";

export type ReviewNavigationState = {
  draftLabels: readonly string[];
  saveState: ReviewSaveHealth["state"];
  vaultBusy: boolean;
  recoveryKeyPending: boolean;
  sampleActive: boolean;
};

/** Only generic work labels enter this policy, never field values or credentials. */
export function reviewNavigationRisk(state: ReviewNavigationState) {
  // A pre-commit file read has no published work. The existing navigation-intent
  // handler cancels it; pasted text and all actual editors still need consent.
  const drafts = state.draftLabels.filter((label) => label !== "Transcript import");
  const reasons: string[] = [];
  if (state.saveState !== "saved")
    reasons.push(
      state.saveState === "conflict"
        ? "Another tab changed this library. Stay to preserve your work and resolve the conflict before leaving."
        : "Save confirmation is still missing. Stay to wait for the save, retry a failed save, or export a recovery copy. Leaving cannot cancel or undo a committed write.",
    );
  if (state.vaultBusy)
    reasons.push("A vault operation is still running. Stay until its outcome is confirmed.");
  if (state.recoveryKeyPending)
    reasons.push("Finish saving your recovery key before leaving vault setup.");
  if (state.sampleActive)
    reasons.push("The sample is still active or paused. Stay and use End sample before leaving.");
  if (drafts.includes("Library backup or restore"))
    reasons.push("Finish or cancel the library backup or restore in its dialog before leaving.");
  if (
    drafts.includes("Correction draft save") ||
    drafts.includes("Overview draft save") ||
    drafts.includes("Recovery draft operation")
  )
    reasons.push(
      "A recovery-draft operation needs confirmation. Stay to retry, copy the latest text, or explicitly leave remaining recovery copies untouched.",
    );
  return {
    drafts,
    reasons,
    mustStay: reasons.length > 0,
    shouldConfirm: reasons.length > 0 || drafts.length > 0,
    warnBeforeUnload: reasons.length > 0 || state.draftLabels.length > 0,
  };
}
