import { useRef, useSyncExternalStore } from "react";
import { useBlocker } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { reviewDrafts } from "@/lib/review-drafts";
import { reviewSaveHealth, reviewVaultAccess } from "@/lib/review-persistence";
import { reviewNavigationRisk } from "@/lib/review-navigation";
import { useMinutes } from "@/store/review";

function hasActiveSample(state: ReturnType<typeof useMinutes.getState>) {
  return state.source === "demo" && state.document.captureStatus !== "ended";
}

function currentRisk() {
  const access = reviewVaultAccess.getSnapshot();
  return reviewNavigationRisk({
    draftLabels: reviewDrafts.getSnapshot(),
    saveState: reviewSaveHealth.getSnapshot().state,
    vaultBusy: access.busy,
    recoveryKeyPending: access.phase === "recovery-key",
    sampleActive: hasActiveSample(useMinutes.getState()),
  });
}

// Read live state at navigation intent, not a possibly stale render closure.
const shouldBlock = ({
  current,
  next,
}: {
  current: { pathname: string };
  next: { pathname: string };
}) => current.pathname === "/" && next.pathname !== "/" && currentRisk().shouldConfirm;
const warnBeforeUnload = () => currentRisk().warnBeforeUnload;

export function ReviewNavigationGuard() {
  const drafts = useSyncExternalStore(
    reviewDrafts.subscribe,
    reviewDrafts.getSnapshot,
    reviewDrafts.getServerSnapshot,
  );
  const save = useSyncExternalStore(
    reviewSaveHealth.subscribe,
    reviewSaveHealth.getSnapshot,
    reviewSaveHealth.getServerSnapshot,
  );
  const access = useSyncExternalStore(
    reviewVaultAccess.subscribe,
    reviewVaultAccess.getSnapshot,
    reviewVaultAccess.getServerSnapshot,
  );
  const sampleActive = useMinutes(hasActiveSample);
  const risk = reviewNavigationRisk({
    draftLabels: drafts,
    saveState: save.state,
    vaultBusy: access.busy,
    recoveryKeyPending: access.phase === "recovery-key",
    sampleActive,
  });
  const blocker = useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload: warnBeforeUnload,
    withResolver: true,
  });
  const stay = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={blocker.status === "blocked"}
      onOpenChange={(open) => {
        if (!open) blocker.reset?.();
      }}
    >
      <DialogContent
        data-navigation-dialog
        className="data-[state=open]:animate-none data-[state=closed]:animate-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          stay.current?.focus();
        }}
      >
        <DialogTitle>Leave this review?</DialogTitle>
        <DialogDescription>
          {risk.drafts.length
            ? "Some unfinished work may exist only in this tab. Stay to save or copy it. Leaving can lose unconfirmed edits; saved encrypted recovery drafts, transcripts and archives are not deleted."
            : "Check the review's save and recovery state before leaving."}
        </DialogDescription>
        {risk.drafts.length ? (
          <ul className="mt-4 list-inside list-disc space-y-1 text-sm">
            {risk.drafts.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        ) : null}
        <div
          id="review-navigation-status"
          role="status"
          className="mt-4 space-y-2 text-sm text-muted"
        >
          {risk.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
          {!risk.shouldConfirm ? <p>Your review is saved and no unfinished work remains.</p> : null}
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button ref={stay} type="button" onClick={() => blocker.reset?.()}>
            Stay and review
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={risk.mustStay}
            aria-describedby="review-navigation-status"
            onClick={() => {
              // A new save/operation may have started since this button rendered.
              if (!currentRisk().mustStay) blocker.proceed?.();
            }}
          >
            Leave this review
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
