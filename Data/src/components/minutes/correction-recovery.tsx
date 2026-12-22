import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { reviewSaveHealth, reviewVaultDrafts } from "@/lib/review-persistence";
import { assertReviewDocumentChangeAllowed, ReviewDocumentChangeError } from "@/lib/review-drafts";
import type { CorrectionRecovery } from "@/lib/correction-draft-controller";
import type { TranscriptDocumentV2 } from "@/lib/caption-types";
import { useMinutes } from "@/store/review";
import { useReviewDraft } from "./use-review-draft";

type Candidate = Awaited<ReturnType<typeof reviewVaultDrafts.list>>[number];

/** Keys-only discovery first; authenticate a selected copy before showing its
 * content. Recovery never silently applies fields or adopts a peer baseline. */
export function CorrectionRecoveryButton({
  onResume,
}: {
  onResume: (recovery: CorrectionRecovery) => void;
}) {
  const [open, setOpen] = useState(false);
  const fieldId = useId();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [selected, setSelected] = useState<CorrectionRecovery | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [discardConfirmed, setDiscardConfirmed] = useState(false);
  const operation = useRef(false);
  const openingEditor = useRef(false);
  const currentDocument = useMinutes((state) => state.document);
  const pending = reviewVaultDrafts.getPending();
  useReviewDraft(open, "Recovery draft browser");
  useReviewDraft(busy || (open && pending?.operation === "close"), "Recovery draft operation");
  const run = async (work: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (error) {
      setMessage(
        error instanceof ReviewDocumentChangeError
          ? error.message
          : "Recovery could not be confirmed. Nothing was replaced. Retry; keep this browser profile and your recovery key. Any unconfirmed discard may already have committed.",
      );
    } finally {
      operation.current = false;
      setBusy(false);
    }
  };
  const load = async () => {
    const found = await reviewVaultDrafts.list();
    const available: Candidate[] = [];
    // Small closure markers are authenticated before hiding them. Corrupt or
    // incomplete copies stay visible and fail explicitly when opened.
    for (const candidate of found) {
      if (candidate.state === "closed-candidate") {
        try {
          if ((await reviewVaultDrafts.read(candidate.draftId)).state === "closed") continue;
        } catch {
          /* Retain the unavailable candidate for explicit inspection. */
        }
      }
      available.push(candidate);
    }
    setCandidates(available);
  };
  const base = selected ? (JSON.parse(selected.anchor.document) as TranscriptDocumentV2) : null;
  const edit = selected?.snapshot.edits[0];
  const supported =
    selected?.snapshot.edits.length === 1 &&
    (edit?.kind === "correction" || edit?.kind === "overview");
  const changed = !!selected && JSON.stringify(currentDocument) !== selected.anchor.document;
  const close = () => {
    if (operation.current) return;
    if (reviewVaultDrafts.getPending()?.operation === "close") {
      setMessage(
        "Discard is not confirmed. Retry discard or leave remaining copies untouched. A discard that already committed cannot be undone.",
      );
      return;
    }
    setOpen(false);
    setSelected(null);
  };
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        onClick={() => {
          openingEditor.current = false;
          setOpen(true);
          setSelected(null);
          setCandidates(null);
          setConfirmed(false);
          setDiscardConfirmed(false);
          void run(load);
        }}
      >
        Recovery drafts
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent
          data-draft-recovery-dialog
          closeDisabled={busy}
          onCloseAutoFocus={(event) => {
            if (openingEditor.current) event.preventDefault();
          }}
        >
          <DialogTitle>Recovery drafts</DialogTitle>
          <DialogDescription>
            Encrypted unfinished overviews and corrections in this browser. Nothing is applied
            automatically. Other editors are not saved here yet.
          </DialogDescription>
          <p role="status" className="mt-4 text-sm text-muted">
            {busy
              ? "Verifying recovery data…"
              : message ||
                (candidates?.length === 0
                  ? "No saved recovery drafts found."
                  : "Open a copy to verify its meeting and unfinished text.")}
          </p>
          {!selected ? (
            <div className="mt-4 space-y-2">
              {candidates?.map((candidate, index) => (
                <Button
                  size="sm"
                  key={candidate.draftId}
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const verified = await reviewVaultDrafts.read(candidate.draftId);
                      if (verified.state === "closed") {
                        await load();
                        setMessage(
                          "That copy was already discarded or saved. No remaining draft text was found.",
                        );
                        return;
                      }
                      setSelected(verified);
                      setConfirmed(false);
                      setDiscardConfirmed(false);
                    })
                  }
                  className="w-full justify-start"
                >
                  Open recovery copy {index + 1}
                  {candidate.state !== "candidate" ? " · needs verification" : ""}
                </Button>
              ))}
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void run(load)}
              >
                Refresh drafts
              </Button>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              <div>
                <h3 className="break-words text-base font-semibold">
                  {base?.title || "Untitled meeting"}
                </h3>
                <p className="text-sm text-muted">
                  Draft saved {new Date(selected.snapshot.updatedAt).toLocaleString()} ·{" "}
                  {base?.captions.length} original {base?.captions.length === 1 ? "turn" : "turns"}
                </p>
              </div>
              {selected.snapshot.edits.map((field, index) => (
                <div key={index} className="text-sm text-muted">
                  <label htmlFor={`${fieldId}-${index}`} className="block">
                    {field.kind === "correction" ? "Unfinished correction" : "Unfinished overview"}
                  </label>
                  <Textarea
                    id={`${fieldId}-${index}`}
                    readOnly
                    rows={4}
                    value={field.text}
                    className="mt-1"
                  />
                </div>
              ))}
              {supported ? (
                <>
                  <p className="text-sm text-muted">
                    {changed
                      ? "The current meeting differs from this draft's original. Opening this copy keeps your current review in Meetings and opens the original evidence separately; it does not merge or apply the draft."
                      : edit?.kind === "overview"
                        ? "Resume editing this overview. Your saved review stays unchanged until you choose Save overview."
                        : "Resume editing this correction. Your saved transcript stays unchanged until you choose Save correction."}
                  </p>
                  {changed ? (
                    <label className="flex min-h-8 items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 size-5 shrink-0 accent-accent"
                        checked={confirmed}
                        onChange={(event) => setConfirmed(event.target.checked)}
                      />
                      <span>Keep the current review in Meetings and open this recovered copy.</span>
                    </label>
                  ) : null}
                  <Button
                    type="button"
                    disabled={busy || (changed && !confirmed)}
                    onClick={() =>
                      void run(async () => {
                        assertReviewDocumentChangeAllowed();
                        const state = useMinutes.getState();
                        if (
                          reviewSaveHealth.getSnapshot().state !== "saved" ||
                          (state.source === "demo" && state.document.captureStatus !== "ended")
                        ) {
                          setMessage(
                            "Finish the sample and confirm the current review save before opening this draft.",
                          );
                          return;
                        }
                        if (JSON.stringify(state.document) !== JSON.stringify(currentDocument)) {
                          setConfirmed(false);
                          setMessage(
                            "The current review changed. Review the recovery choice again.",
                          );
                          return;
                        }
                        // Re-read expected revision before handing it to an editor. A later
                        // peer write still fails the controller's own expected-revision CAS.
                        const fresh = await reviewVaultDrafts.read(selected.anchor.draftId);
                        if (
                          fresh.state !== "open" ||
                          JSON.stringify(fresh.snapshot) !== JSON.stringify(selected.snapshot) ||
                          fresh.anchor.document !== selected.anchor.document
                        ) {
                          setMessage(
                            "This draft changed in another tab. Go back and open its latest saved copy.",
                          );
                          return;
                        }
                        assertReviewDocumentChangeAllowed();
                        if (
                          JSON.stringify(useMinutes.getState().document) !==
                          JSON.stringify(currentDocument)
                        ) {
                          setConfirmed(false);
                          setMessage(
                            "The current review changed. Review the recovery choice again.",
                          );
                          return;
                        }
                        if (changed) useMinutes.getState().replaceDocument(base!);
                        openingEditor.current = true;
                        setOpen(false);
                        setSelected(null);
                        onResume(selected);
                      })
                    }
                  >
                    {changed
                      ? "Open recovered meeting"
                      : edit?.kind === "overview"
                        ? "Resume overview"
                        : "Resume correction"}
                  </Button>
                </>
              ) : (
                <p className="text-sm text-warning">
                  This copy contains other editor fields. Copy the text above before continuing; its
                  encrypted records remain saved. This screen cannot apply those fields.
                </p>
              )}
              <details className="border-t border-border pt-3">
                <summary className="min-h-8 cursor-pointer content-center text-sm font-semibold">
                  Discard this recovery copy
                </summary>
                <p className="text-sm text-muted">
                  Deletes only this unfinished-work copy, not the current transcript or archives.
                  This cannot be undone.
                </p>
                <label className="mt-2 flex min-h-8 items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-5 shrink-0 accent-accent"
                    checked={discardConfirmed}
                    onChange={(event) => setDiscardConfirmed(event.target.checked)}
                  />
                  <span>Discard this saved draft and its separate original-evidence copy.</span>
                </label>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={busy || !discardConfirmed}
                  onClick={() =>
                    void run(async () => {
                      const held = reviewVaultDrafts.getPending();
                      if (held) {
                        if (
                          held.draftId !== selected.anchor.draftId ||
                          held.operation !== "close" ||
                          held.revision !== selected.snapshot.revision + 1
                        )
                          throw Error("Different pending operation");
                        await reviewVaultDrafts.retry();
                      } else
                        await reviewVaultDrafts.close(
                          selected.anchor.draftId,
                          selected.snapshot.revision,
                          Math.max(Date.now(), selected.snapshot.updatedAt),
                        );
                      setSelected(null);
                      setDiscardConfirmed(false);
                      await load();
                      setMessage(
                        "Recovery draft discarded. Your transcript and archives were not deleted.",
                      );
                    })
                  }
                >
                  Confirm discard draft
                </Button>
              </details>
              <Button
                type="button"
                variant="ghost"
                disabled={busy || pending?.operation === "close"}
                onClick={() => {
                  setSelected(null);
                  setDiscardConfirmed(false);
                }}
              >
                Back to drafts
              </Button>
            </div>
          )}
          {pending?.operation === "close" && !busy ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              className="mt-3"
              onClick={() =>
                void run(async () => {
                  await reviewVaultDrafts.releasePending(pending);
                  setMessage(
                    "Remaining copies were left untouched. A discard that already committed was not undone.",
                  );
                  setSelected(null);
                  await load();
                })
              }
            >
              Leave remaining copies untouched
            </Button>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
