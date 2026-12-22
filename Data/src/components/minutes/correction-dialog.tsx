import { useId, useEffect, useRef, useSyncExternalStore, useState } from "react";
import { useMinutes } from "@/store/review";
import {
  type CorrectionRecovery,
  createCorrectionDraftController,
} from "@/lib/correction-draft-controller";
import { reviewLibrarySnapshot, serializeReviewLibrary } from "@/lib/review-library";
import { reviewSaveHealth, reviewVaultDrafts } from "@/lib/review-persistence";
import { createResolvedTextResolver } from "@/lib/caption-types";
import { copyText } from "@/lib/utils";
import { toast } from "sonner";
import { DialogDescription, DialogTitle, DialogContent, Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useReviewDraft } from "./use-review-draft";

type CorrectionProps = {
  onClose(): void;
  turnId: string;
  recovery?: CorrectionRecovery;
};

function librarySnapshot() {
  const library = reviewLibrarySnapshot(useMinutes.getState());
  return { library, raw: serializeReviewLibrary(library) };
}

// Capture both the immutable original and the editable starting text at the same revision.
function startCorrection(turnId: string, recovery?: CorrectionRecovery) {
  const meeting = useMinutes.getState().document;
  const turn = meeting.captions.find((candidate) => candidate.id === turnId);
  if (!turn) throw new Error("The requested caption is unavailable in this review.");
  const initialText = createResolvedTextResolver(meeting)(turn);
  const input = { turnId, recovery, initialText, document: JSON.stringify(meeting) };
  return {
    original: turn.text,
    controller: createCorrectionDraftController(input, reviewVaultDrafts),
  };
}

function useCorrection({ turnId, recovery, onClose }: CorrectionProps) {
  const [{ original, controller }] = useState(() => startCorrection(turnId, recovery));
  const health = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [confirmLoss, setConfirmLoss] = useState(false);
  const operation = useRef(false);
  const mounted = useRef(false);
  const lifetime = useRef({ generation: 0 });
  const attempt = useRef<ReturnType<typeof librarySnapshot> | null>(null);
  useEffect(() => {
    mounted.current = true;
    const scope = lifetime.current;
    const generation = ++scope.generation;
    return () => {
      mounted.current = false;
      // StrictMode immediately replays setup with this same controller. Dispose
      // only after real detachment, never during that development-only replay.
      queueMicrotask(() => {
        if (scope.generation === generation) controller.dispose();
      });
    };
  }, [controller]);
  useReviewDraft(
    busy || health.state === "saving" || health.state === "error",
    "Correction draft save",
  );

  const perform = async (work: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch {
      if (mounted.current)
        setMessage(
          "Save is not confirmed. Your correction remains here. Retry, or copy your text before closing or resolving a review conflict.",
        );
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const save = () =>
    perform(async () => {
      if (!attempt.current) {
        if (!controller.getSnapshot().text.trim()) {
          setMessage(
            "Enter corrected text before saving. Empty text can still be kept as an unfinished draft.",
          );
          return;
        }
        await controller.flush();
        if (!mounted.current) return;
        if (JSON.stringify(useMinutes.getState().document) !== controller.baseDocument) {
          setMessage(
            "This meeting changed while you were editing. Nothing from this correction was applied. Keep the draft and open it from Recovery drafts as a separate review.",
          );
          return;
        }
        useMinutes.getState().setTurnCorrection(turnId, controller.getSnapshot().text);
        attempt.current = librarySnapshot();
        setApplied(true);
      }
      const held = attempt.current;
      if (librarySnapshot().raw !== held.raw) {
        setMessage(
          "The review changed after this Save. Your recovery draft is retained. Keep it and resolve the changed review before applying anything else.",
        );
        return;
      }
      if (reviewSaveHealth.getSnapshot().state === "error") await reviewSaveHealth.retry();
      if (!(await reviewSaveHealth.confirmLibrary(held.library))) throw Error("Unconfirmed review");
      if (!mounted.current) return;
      if (librarySnapshot().raw !== held.raw) throw Error("Changed review");
      await controller.finish(held.raw);
      if (!mounted.current) return;
      toast.success("Correction saved. Original caption preserved.");
      onClose();
    });
  const keep = () =>
    perform(async () => {
      if (!health.finishing && health.state !== "pristine") await controller.flush();
      if (!mounted.current) return;
      await controller.release();
      if (mounted.current) onClose();
    });
  const discardLatest = () =>
    perform(async () => {
      // Explicitly acknowledged memory-only loss; release never deletes a durable copy.
      if (!confirmLoss) return;
      await controller.release();
      if (mounted.current) onClose();
    });

  function change(text: string, notice = "") {
    controller.setText(text);
    setConfirmLoss(false);
    setMessage(notice);
  }

  async function copy() {
    const copied = await copyText(controller.getSnapshot().text);
    if (mounted.current)
      setMessage(
        copied
          ? "Correction copied. Keep the copy somewhere safe before closing."
          : "Clipboard access failed. Select and copy the correction text above. It has not been cleared.",
      );
  }

  function dismiss(open: boolean) {
    if (open || operation.current) return;
    if (controller.getSnapshot().state === "pristine") void keep();
    else
      setMessage(
        "Your correction is unfinished. Save it to apply it, or choose Keep draft and close. Check the save status and copy your text if recovery is unconfirmed.",
      );
  }

  return {
    health,
    busy,
    applied,
    original,
    message,
    confirmLoss,
    setConfirmLoss,
    change,
    copy,
    dismiss,
    keep,
    discardLatest,
    save,
  };
}

type Session = ReturnType<typeof useCorrection>;

function draftStatus({ health, applied }: Session) {
  if (health.error) return health.error;
  if (health.finishing)
    return "Save cleanup needs confirmation. Retry Save or copy your text before closing the editor. Closing does not undo Save or restore a discarded draft.";
  if (applied)
    return "Confirming the applied correction. Keep this tab open until Save is confirmed.";
  if (health.state === "saving") return "Saving encrypted recovery draft… Keep this tab open.";
  if (health.state === "saved")
    return "Encrypted recovery draft saved. Save correction to apply it.";
  return "Edits are kept as encrypted recovery drafts in this browser.";
}

export function CorrectionDialog(props: CorrectionProps) {
  const session = useCorrection(props);
  const field = useId();
  const status = field + "-status";
  const { health, busy, applied, original, message } = session;
  const readOnly = applied || health.finishing || busy || health.busy;
  const exit = health.finishing
    ? "Close editor"
    : health.state === "pristine"
      ? "Cancel"
      : "Keep draft and close";
  return (
    <Dialog onOpenChange={session.dismiss} open>
      <DialogContent closeDisabled={busy} data-correction-dialog>
        <DialogTitle>Correct resolved text</DialogTitle>
        <DialogDescription>
          The original Teams caption is retained. Draft saving does not apply your correction.
        </DialogDescription>
        <div className="mt-5 rounded-sm border border-border bg-elevated p-3">
          <p className="text-xs font-semibold text-muted">Original caption</p>
          <p className="mt-1 text-sm text-fg" dir="auto">
            {original}
          </p>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void session.save();
          }}
          className="mt-4"
        >
          <label className="block text-xs font-semibold text-muted" htmlFor={field}>
            Resolved text
          </label>
          <Textarea
            id={field}
            aria-describedby={status}
            value={health.text}
            readOnly={readOnly}
            rows={6}
            dir="auto"
            autoFocus
            className="mt-1 min-h-32"
            onChange={(event) => session.change(event.currentTarget.value)}
          />
          <p className="mt-3 text-sm text-muted" role="status" id={status}>
            {draftStatus(session)}
          </p>
          {message && (
            <p className="mt-3 text-sm text-warning" role="status">
              {message}
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <Button disabled={busy} type="submit">
              {busy ? "Working…" : applied ? "Retry save" : "Save correction"}
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={readOnly || health.text === original}
              onClick={() =>
                session.change(original, "Original text selected. Save correction to apply it.")
              }
            >
              Use original
            </Button>
            <Button variant="ghost" type="button" onClick={session.keep} disabled={busy}>
              {exit}
            </Button>
          </div>
          <RecoveryActions session={session} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RecoveryActions({ session }: { session: Session }) {
  const failed = session.health.state === "error";
  if (!failed && !session.applied && !session.message) return null;
  return (
    <div className="mt-3 space-y-3">
      <Button onClick={session.copy} variant="outline" size="sm" type="button">
        Copy correction
      </Button>
      {failed && !session.busy && (
        <>
          <label className="flex min-h-8 items-start gap-3 text-sm text-muted">
            <input
              type="checkbox"
              checked={session.confirmLoss}
              className="mt-1 size-5 shrink-0 accent-accent"
              onChange={(event) => session.setConfirmLoss(event.currentTarget.checked)}
            />
            <span>
              I have copied my latest text or accept losing unconfirmed edits. Closing does not
              delete any remaining saved recovery copies.
            </span>
          </label>
          <Button
            onClick={session.discardLatest}
            disabled={!session.confirmLoss}
            variant="outline"
            size="sm"
            type="button"
          >
            Close without latest edit
          </Button>
        </>
      )}
    </div>
  );
}
