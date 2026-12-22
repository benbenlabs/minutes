import { useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { createWrittenNote, NOTE_TEXT_LIMIT, NOTE_TITLE_LIMIT } from "@/lib/caption-types";
import { reviewDrafts, ReviewDocumentChangeError } from "@/lib/review-drafts";
import { reviewLibrarySnapshot, type ReviewLibrarySnapshot } from "@/lib/review-library";
import { reviewSaveHealth, reviewVaultAccess } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";

const noteGuard = "Save or discard the new note before changing reviews.";

// Store edits replace these values. Check the working copy itself, not a public
// ID or revision that two independent reviews can share.
function isCurrent(expected: ReviewLibrarySnapshot, epoch: number) {
  const state = useMinutes.getState();
  return (
    state.hydrated &&
    state.reviewEpoch === epoch &&
    state.document === expected.document &&
    state.archives === expected.archives &&
    state.importWarnings === expected.importWarnings &&
    state.reviewEvidence === expected.reviewEvidence
  );
}

export function QuickNoteDialog({
  initialBody,
  onClose,
  onApplied,
  onFocusNote,
}: {
  initialBody: string;
  onClose: () => void;
  onApplied: () => void;
  onFocusNote: () => void;
}) {
  const id = useId();
  const titleField = useRef<HTMLTextAreaElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState(initialBody);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState<{ field?: "title" | "overview"; message: string } | null>(
    null,
  );
  const [stage, setStage] = useState<"editing" | "saving" | "retry">("editing");
  const [guard] = useState(() => Symbol("new-note"));
  const [initial] = useState(() => useMinutes.getState());
  const [createdAt] = useState(Date.now);
  const pending = useRef<{ library: ReviewLibrarySnapshot; epoch: number } | null>(null);
  const running = useRef(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    reviewDrafts.set(guard, "New note", noteGuard);
    return () => {
      mounted.current = false;
      reviewDrafts.set(guard, null);
    };
  }, [guard]);
  useLayoutEffect(() => {
    if (discard) keepButton.current?.focus();
  }, [discard]);

  const keepEditing = () => {
    setDiscard(false);
    bodyField.current?.focus();
  };
  const dismiss = () => {
    if (running.current) return;
    if (discard) return keepEditing();
    // After an attempted save the same note remains in the review, with its
    // retry and JSON export available even if storage is unavailable.
    if (pending.current || (!title && !body)) onClose();
    else setDiscard(true);
  };

  const save = async () => {
    if (running.current || discard) return;
    const vault = reviewVaultAccess.getSnapshot();
    if (vault.phase !== "ready" || vault.busy) {
      setError({ message: "Wait for the vault to be ready. Keep this tab open." });
      return;
    }
    running.current = true;
    setError(null);
    try {
      if (!pending.current) {
        if (
          !isCurrent(initial, initial.reviewEpoch) ||
          reviewSaveHealth.getSnapshot().state !== "saved"
        ) {
          setError({
            message:
              "The review changed or has a pending save. Copy your note before closing and check the current review.",
          });
          return;
        }
        const note = createWrittenNote(title, body, createdAt);
        if (!note.ok) {
          setError(note);
          (note.field === "title" ? titleField : bodyField).current?.focus();
          return;
        }
        // Release only our own document guard for this synchronous transition.
        // Navigation and unload protection stay registered through confirmation.
        reviewDrafts.set(guard, "New note");
        try {
          initial.replaceDocument(note.document);
        } finally {
          reviewDrafts.set(guard, "New note", noteGuard);
        }
        const current = useMinutes.getState();
        pending.current = { library: reviewLibrarySnapshot(current), epoch: current.reviewEpoch };
        onApplied();
      }
      setStage("saving");
      // A retry confirms the exact original write. Never allocate a second note
      // or reapply an old snapshot over subsequent work.
      const { library, epoch } = pending.current;
      if (!isCurrent(library, epoch)) throw new Error();
      if (reviewSaveHealth.getSnapshot().state === "error") await reviewSaveHealth.retry();
      if (!(await reviewSaveHealth.confirmLibrary(library)) || !isCurrent(library, epoch))
        throw new Error();
      if (mounted.current) {
        onClose();
        toast.success("Note saved in this browser", {
          description: "Find it in Recent notes next to New note.",
        });
      }
    } catch (failure) {
      if (!mounted.current) return;
      if (pending.current) setStage("retry");
      setError({
        message:
          failure instanceof ReviewDocumentChangeError
            ? failure.message
            : pending.current
              ? "Save unconfirmed. Retry the same note or choose Review note to download a JSON copy. Keep this tab open."
              : "Could not prepare the note. Your text is still here. Copy it before closing.",
      });
    } finally {
      running.current = false;
    }
  };

  const readOnly = discard || stage !== "editing";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent
        data-quick-note-dialog=""
        className="overscroll-contain p-4 sm:p-6"
        closeDisabled={stage === "saving"}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          bodyField.current?.focus({ preventScroll: true });
          bodyField.current?.setSelectionRange(initialBody.length, initialBody.length);
        }}
        onCloseAutoFocus={(event) => {
          if (!pending.current) return;
          event.preventDefault();
          if (reviewSaveHealth.getSnapshot().state !== "conflict") onFocusNote();
        }}
        onKeyDown={(event) => {
          if (
            readOnly ||
            event.defaultPrevented ||
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            event.repeat ||
            event.altKey ||
            event.shiftKey
          )
            return;
          if (event.target !== titleField.current && event.target !== bodyField.current) return;
          if (event.ctrlKey || event.metaKey) {
            event.preventDefault();
            void save();
          } else if (event.target === titleField.current) {
            event.preventDefault();
            bodyField.current?.focus();
          }
        }}
      >
        <DialogTitle>New note</DialogTitle>
        <DialogDescription>
          Save in this browser’s encrypted vault only. Closing the tab loses unsaved text.
        </DialogDescription>
        <div className="mt-4 flex flex-wrap items-baseline justify-between gap-1">
          <label htmlFor={id} className="text-sm font-semibold">
            Your note
          </label>
          <span id={id + "-count"} className="text-xs text-muted tabular-nums">
            {body.length.toLocaleString()} / {NOTE_TEXT_LIMIT.toLocaleString()}
          </span>
        </div>
        <Textarea
          ref={bodyField}
          id={id}
          rows={5}
          dir="auto"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          readOnly={readOnly}
          aria-invalid={error?.field === "overview"}
          aria-describedby={id + "-count"}
          aria-errormessage={error?.field === "overview" ? id + "-error" : undefined}
          placeholder="What do you want to remember?"
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            setError(null);
          }}
          className="mt-1 block min-h-24 p-3 text-base leading-6 sm:min-h-48"
        />
        <label htmlFor={id + "-title"} className="mt-3 block text-sm font-semibold">
          Title (optional)
        </label>
        {/* A text input silently strips line breaks from a pasted title. */}
        <Textarea
          ref={titleField}
          id={id + "-title"}
          rows={1}
          dir="auto"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          readOnly={readOnly}
          aria-invalid={error?.field === "title"}
          aria-errormessage={error?.field === "title" ? id + "-error" : undefined}
          placeholder="Uses the first line if blank"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            setError(null);
          }}
          className="mt-1 block min-h-10 text-base"
        />
        {title.length > NOTE_TITLE_LIMIT && !error ? (
          <p className="mt-2 text-sm text-warning">Title exceeds 180 characters.</p>
        ) : null}
        {error ? (
          <p id={id + "-error"} role="alert" className="mt-3 text-sm text-warning">
            {error.message}
          </p>
        ) : null}
        {discard ? (
          <>
            <p id={id + "-discard"} role="alert" className="mt-4 text-sm font-semibold">
              Discard this unsaved note?
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button ref={keepButton} aria-describedby={id + "-discard"} onClick={keepEditing}>
                Keep editing
              </Button>
              <Button variant="outline" onClick={onClose}>
                Discard
              </Button>
            </div>
          </>
        ) : (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto hidden text-xs text-muted sm:block">Ctrl or ⌘ + Enter</span>
            <Button variant="ghost" disabled={stage === "saving"} onClick={dismiss}>
              {stage === "retry" ? "Review note" : "Cancel"}
            </Button>
            <Button
              disabled={stage === "saving"}
              onClick={() => void save()}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              {stage === "saving" ? "Saving…" : stage === "retry" ? "Retry save" : "Save note"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
