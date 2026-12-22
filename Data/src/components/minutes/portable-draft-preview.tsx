import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { inspectReviewDraftRecovery, type ReviewDraftRecovery } from "@/lib/review-draft-record";

/** Portable originals stay separate from live journal slots. Verification is
 * user-initiated; nothing is applied, shared or written by this view. */
export function PortableDraftPreview({
  recovery,
  onEditField,
}: {
  recovery: ReviewDraftRecovery;
  onEditField: (index: number, trigger: HTMLElement) => void;
}) {
  const fieldId = useId();
  const [verified, setVerified] = useState<{
    source: ReviewDraftRecovery;
    copy: ReviewDraftRecovery;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const running = useRef(false);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const copy = verified?.source === recovery ? verified.copy : null;
  return (
    <section
      aria-label="Portable unfinished editor copy"
      className="mt-3 space-y-3 border-t border-border pt-3"
    >
      <p className="text-sm font-semibold">Unfinished editor copy</p>
      <p className="text-xs text-muted">
        Kept with its original meeting, not applied to the transcript. Backup all preserves this
        saved copy; individual meeting JSON and Markdown do not include its unfinished fields.
      </p>
      <Button
        size="sm"
        type="button"
        variant="outline"
        aria-disabled={busy}
        aria-busy={busy}
        aria-expanded={!!copy}
        onClick={async () => {
          if (running.current) return;
          if (copy) {
            setVerified(null);
            return;
          }
          running.current = true;
          const attempt = ++generation.current;
          setBusy(true);
          setError("");
          try {
            const checked = await inspectReviewDraftRecovery(
              recovery.anchor,
              recovery.snapshot,
              null,
            );
            if (generation.current === attempt)
              setVerified({
                source: recovery,
                copy: { anchor: checked.anchor, snapshot: checked.snapshot },
              });
          } catch {
            if (generation.current === attempt)
              setError(
                "This editor copy could not be verified. Keep the backup file; nothing was applied or deleted.",
              );
          } finally {
            if (generation.current === attempt) {
              running.current = false;
              setBusy(false);
            }
          }
        }}
      >
        {busy ? "Verifying copy…" : copy ? "Hide unfinished fields" : "Inspect unfinished fields"}
      </Button>
      {copy ? (
        <>
          <p className="text-xs text-muted">
            Draft revision {copy.snapshot.revision} · saved{" "}
            {new Date(copy.snapshot.updatedAt).toLocaleString()}
          </p>
          {copy.snapshot.edits.map((edit, index) => (
            <div key={index} className="space-y-1 text-sm">
              <label htmlFor={`${fieldId}-${index}`} className="block break-words">
                {edit.kind === "overview"
                  ? "Unfinished overview"
                  : `Unfinished correction · ${edit.turnId}`}
              </label>
              <Textarea
                id={`${fieldId}-${index}`}
                aria-describedby={
                  edit.kind === "correction" ? `${fieldId}-${index}-before` : undefined
                }
                readOnly
                rows={3}
                value={edit.text}
              />
              {edit.kind === "correction" ? (
                <span
                  id={`${fieldId}-${index}-before`}
                  className="block whitespace-pre-wrap break-words text-xs text-muted"
                >
                  Before editing: {edit.initialText || "(Empty)"}
                </span>
              ) : null}
              <Button
                size="sm"
                type="button"
                variant="outline"
                aria-label={
                  edit.kind === "overview"
                    ? "Edit a copy of overview"
                    : `Edit a copy of correction ${edit.turnId}`
                }
                onClick={(event) => onEditField(index, event.currentTarget)}
              >
                {edit.kind === "overview" ? "Edit a copy of overview" : "Edit a correction copy"}
              </Button>
            </div>
          ))}
          <p className="text-xs text-muted">
            This original stays read-only. Edit a separate copy of any field, or select text to copy
            it manually. Other unfinished fields are kept here for individual recovery.
          </p>
        </>
      ) : null}
      {error ? (
        <p role="status" className="text-sm text-warning">
          {error}
        </p>
      ) : null}
    </section>
  );
}
