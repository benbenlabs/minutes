import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { createPortableEditorCopy } from "@/lib/portable-editor-copy";
import {
  sameReviewValue,
  reviewLibrarySnapshot,
  type ReviewArchiveEntry,
  type ReviewLibrarySnapshot,
} from "@/lib/review-library";
import type { ReviewDraftRecovery } from "@/lib/review-draft-schema";
import { assertReviewDocumentChangeAllowed, ReviewDocumentChangeError } from "@/lib/review-drafts";
import { reviewSaveHealth, reviewVaultDrafts } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";
import { useReviewDraft } from "./use-review-draft";

export type PortableEditorRequest = {
  entry: ReviewArchiveEntry;
  fieldIndex: number;
  trigger: HTMLElement;
};
function currentLibrary(): ReviewLibrarySnapshot {
  return reviewLibrarySnapshot(useMinutes.getState());
}

/** Mounted above Meetings so switching a view cannot discard an unconfirmed
 * creation intent. Imported originals remain independent and untouched. */
export function PortableEditorDialog({
  request,
  onClose,
  onResume,
}: {
  request: PortableEditorRequest;
  onClose: () => void;
  onResume: (copy: ReviewDraftRecovery) => void;
}) {
  const fieldId = useId();
  const [source] = useState(() => structuredClone(request.entry));
  const recovery = source.recoveredEditorDraft!;
  const field = recovery.snapshot.edits[request.fieldIndex]!;
  const [creator] = useState(() =>
    createPortableEditorCopy(recovery, request.fieldIndex, reviewVaultDrafts),
  );
  const [expected] = useState(() => structuredClone(currentLibrary()));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [message, setMessage] = useState("");
  const operation = useRef(false);
  const mounted = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const applied = useRef<ReviewLibrarySnapshot | null>(null);
  const opening = useRef(false);
  const base = JSON.parse(recovery.anchor.document) as typeof source.document;
  const changed = !sameReviewValue(expected.document, base);
  useEffect(() => {
    mounted.current = true;
    lifetime.current = new AbortController();
    return () => {
      mounted.current = false;
      lifetime.current?.abort();
    };
  }, []);
  useReviewDraft(true, "Portable draft recovery");
  const run = async (work: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (error) {
      if (mounted.current)
        setMessage(
          error instanceof ReviewDocumentChangeError
            ? error.message
            : "Recovery is not confirmed. Keep this tab open and retry this same copy. The imported original is kept; any created working copy remains in Recovery drafts. No unfinished text was applied.",
        );
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const leave = () =>
    void run(async () => {
      await creator.leaveCopies();
      if (mounted.current) onClose();
    });
  const resume = () =>
    void run(async () => {
      assertReviewDocumentChangeAllowed();
      if (!sameReviewValue(currentLibrary(), applied.current ?? expected)) {
        setMessage(
          "The review changed while this dialog was open. Keep the copies, close this dialog and choose the field again. Nothing was applied.",
        );
        return;
      }
      if (!applied.current) {
        const state = useMinutes.getState();
        if (
          (changed && !confirmed) ||
          reviewSaveHealth.getSnapshot().state !== "saved" ||
          (state.source === "demo" && state.document.captureStatus !== "ended")
        ) {
          setMessage(
            "Finish the sample, confirm the current review save and approve any meeting switch before opening a copy.",
          );
          return;
        }
        if (
          !sameReviewValue(
            state.archives.find((entry) => entry.key === source.key),
            source,
          )
        ) {
          setMessage(
            "The imported source changed or was removed. Keep the backup file and select its current copy again.",
          );
          return;
        }
      }
      setStarted(true);
      const copy = await creator.prepare(lifetime.current?.signal);
      if (!mounted.current) return;
      assertReviewDocumentChangeAllowed();
      if (!sameReviewValue(currentLibrary(), applied.current ?? expected)) {
        setMessage(
          "Your review changed during preparation. The independent draft is saved in Recovery drafts; no meeting was switched. Close this dialog and review the new state.",
        );
        return;
      }
      if (!applied.current) {
        if (JSON.stringify(useMinutes.getState().document) !== copy.anchor.document)
          useMinutes
            .getState()
            .replaceDocument(base, changed ? source.importWarnings : expected.importWarnings);
        applied.current = structuredClone(currentLibrary());
      }
      if (reviewSaveHealth.getSnapshot().state === "error") await reviewSaveHealth.retry();
      if (!(await reviewSaveHealth.confirmLibrary(applied.current)))
        throw new Error("Unconfirmed review switch");
      if (!mounted.current) return;
      assertReviewDocumentChangeAllowed();
      if (!sameReviewValue(currentLibrary(), applied.current))
        throw new Error("Changed review switch");
      opening.current = true;
      onResume(copy);
    });
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !operation.current) leave();
      }}
    >
      <DialogContent
        closeDisabled={busy}
        data-portable-editor-dialog
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!opening.current && request.trigger.isConnected) request.trigger.focus();
        }}
      >
        <DialogTitle>Edit a separate draft</DialogTitle>
        <DialogDescription>
          Create an encrypted working copy of this field. The imported original and its other
          unfinished fields stay in Meetings. Nothing is applied until you save in the editor.
        </DialogDescription>
        <h3 className="mt-4 break-words font-semibold">{base.title}</h3>
        <label htmlFor={fieldId} className="mt-3 block text-sm">
          {field.kind === "overview" ? "Overview to recover" : "Correction to recover"}
        </label>
        <Textarea id={fieldId} className="mt-2" readOnly value={field.text} rows={4} />
        {changed ? (
          <label className="mt-4 flex min-h-8 items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-5 shrink-0 accent-accent"
              checked={confirmed}
              disabled={busy || started}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>Keep my current review in Meetings and open this draft's original meeting.</span>
          </label>
        ) : null}
        <p role="status" className="mt-4 text-sm text-muted">
          {busy
            ? "Preparing and verifying the independent copy…"
            : message || "The raw captions and imported recovery copy will not be changed."}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button disabled={busy || (changed && !confirmed)} onClick={resume}>
            {started ? "Retry opening this copy" : "Create & open editable copy"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={leave}>
            {started ? "Keep copies and close" : "Cancel"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
