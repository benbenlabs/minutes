import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  createOverviewDraftController,
  type TextDraftRecovery,
} from "@/lib/correction-draft-controller";
import { reviewSaveHealth, reviewVaultDrafts } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";
import { FindInNote } from "./find-in-note";
import { useReviewDraft } from "./use-review-draft";
import { reviewLibrarySnapshot, serializeReviewLibrary } from "@/lib/review-library";

export const OVERVIEW_DRAFT_LABEL = "Meeting Brief overview";

const idleSubscribe = () => () => {};
function librarySnapshot() {
  const library = reviewLibrarySnapshot(useMinutes.getState());
  return { library, raw: serializeReviewLibrary(library) };
}
function createController(recovery?: TextDraftRecovery) {
  const document = useMinutes.getState().document;
  return createOverviewDraftController(
    {
      document: JSON.stringify(document),
      initialText: document.meetingBrief.overview,
      recovery,
    },
    reviewVaultDrafts,
  );
}

/** The field stays mounted while typing. Drafts are separate from explicit Save;
 * a pristine field does not anchor stale evidence or write anything. */
export function OverviewEditor({
  writtenNote = false,
  recovery,
  onRecoveryClose,
}: {
  writtenNote?: boolean;
  recovery?: TextDraftRecovery;
  onRecoveryClose?: () => void;
}) {
  const id = useId();
  const noteId = useMinutes((state) => (writtenNote ? state.document.id : ""));
  const savedOverview = useMinutes((state) => state.document.meetingBrief.overview);
  const [controller, setController] = useState<ReturnType<typeof createController> | null>(() =>
    recovery ? createController(recovery) : null,
  );
  const idle = useMemo(
    () => ({
      text: savedOverview,
      state: "pristine" as const,
      error: null,
      finishing: false,
      revision: 0,
      busy: false,
    }),
    [savedOverview],
  );
  const health = useSyncExternalStore(
    controller?.subscribe || idleSubscribe,
    controller?.getSnapshot || (() => idle),
    controller?.getSnapshot || (() => idle),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [applied, setApplied] = useState(false);
  const [confirmedLoss, setConfirmedLoss] = useState(false);
  const attempt = useRef<ReturnType<typeof librarySnapshot> | null>(null);
  const operation = useRef(false);
  const mounted = useRef(false);
  const lifetimes = useRef(
    new WeakMap<ReturnType<typeof createController>, { generation: number }>(),
  );
  useEffect(() => {
    mounted.current = true;
    if (!controller)
      return () => {
        mounted.current = false;
      };
    const scope = lifetimes.current.get(controller) || { generation: 0 };
    lifetimes.current.set(controller, scope);
    const generation = ++scope.generation;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (scope.generation === generation) controller.dispose();
      });
    };
  }, [controller]);
  useReviewDraft(
    controller !== null,
    OVERVIEW_DRAFT_LABEL,
    "Save the overview or keep its recovery draft before changing meetings.",
  );
  useReviewDraft(
    busy || health.state === "saving" || health.state === "error",
    "Overview draft save",
  );
  const reset = () => {
    setController(null);
    attempt.current = null;
    setApplied(false);
    setConfirmedLoss(false);
    if (recovery) onRecoveryClose?.();
  };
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
          "Overview save is not confirmed. Your text remains here. Retry, or copy it before closing or resolving a review conflict.",
        );
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const save = () =>
    perform(async () => {
      if (!controller) return;
      if (!attempt.current) {
        await controller.flush();
        if (!mounted.current) return;
        if (JSON.stringify(useMinutes.getState().document) !== controller.baseDocument) {
          setMessage(
            "This meeting changed while you were editing. Nothing from this overview was applied. Keep its draft and open it from Recovery drafts as a separate review.",
          );
          return;
        }
        useMinutes.getState().updateMeetingBrief(controller.getSnapshot().text);
        attempt.current = librarySnapshot();
        setApplied(true);
      }
      const held = attempt.current;
      if (librarySnapshot().raw !== held.raw) throw Error("Changed review");
      if (reviewSaveHealth.getSnapshot().state === "error") await reviewSaveHealth.retry();
      if (!(await reviewSaveHealth.confirmLibrary(held.library))) throw Error("Unconfirmed review");
      if (!mounted.current) return;
      if (librarySnapshot().raw !== held.raw) throw Error("Changed review");
      await controller.finish(held.raw);
      if (!mounted.current) return;
      reset();
      toast.success("Overview saved");
    });
  const keep = () =>
    perform(async () => {
      if (!controller) return;
      if (!health.finishing) await controller.flush();
      if (!mounted.current) return;
      await controller.release();
      if (!mounted.current) return;
      reset();
      toast.message(
        health.finishing
          ? "Editor closed. Closing does not undo Save or restore a discarded draft."
          : "Overview draft kept in Recovery drafts. The field now shows the current review overview.",
      );
    });
  const readOnly = busy || applied || health.finishing;
  return (
    <div data-overview-editor>
      <div
        className={writtenNote ? "flex flex-wrap items-center justify-between gap-x-2" : undefined}
      >
        <label
          htmlFor={id}
          className={
            writtenNote
              ? "block text-sm font-semibold"
              : "mt-4 block text-xs font-semibold text-muted"
          }
        >
          Overview
        </label>
        {writtenNote && !recovery && !readOnly && (
          <FindInNote key={noteId} text={health.text} editorId={id} />
        )}
      </div>
      <Textarea
        id={id}
        spellCheck={false}
        autoComplete="off"
        autoFocus={!!recovery}
        rows={writtenNote ? 6 : 4}
        dir={writtenNote ? "auto" : undefined}
        value={health.text}
        readOnly={readOnly}
        aria-describedby={controller || message ? id + "-status" : undefined}
        onChange={(event) => {
          const current = controller || createController();
          if (!controller) setController(current);
          current.setText(event.target.value);
          setMessage("");
          setConfirmedLoss(false);
        }}
        placeholder={
          writtenNote ? "What do you want to remember?" : "What mattered, in your words…"
        }
        className={
          writtenNote
            ? "mt-2 block min-h-32 scroll-mt-16 p-3 text-base leading-6 sm:min-h-60"
            : "mt-1 min-h-24"
        }
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={writtenNote ? "default" : "outline"}
          className={writtenNote ? "h-auto min-h-10 whitespace-normal" : undefined}
          disabled={!controller || busy}
          onClick={() => void save()}
        >
          {busy ? "Working…" : applied ? "Retry overview save" : "Save overview"}
        </Button>
        {controller ? (
          <Button
            size="sm"
            variant="ghost"
            className={writtenNote ? "h-auto min-h-10 whitespace-normal" : undefined}
            disabled={busy}
            onClick={() => void keep()}
          >
            {health.finishing ? "Close overview editor" : "Keep overview draft"}
          </Button>
        ) : null}
      </div>
      {controller || message ? (
        <p id={id + "-status"} role="status" className="mt-2 text-sm text-muted">
          {message ||
            health.error ||
            (health.finishing
              ? "Save cleanup needs confirmation. Retry Save or copy your text before closing the editor."
              : applied
                ? "Confirming the applied overview. Keep this tab open until Save is confirmed."
                : health.state === "saving"
                  ? "Saving encrypted overview draft… Keep this tab open."
                  : "Encrypted overview draft saved. Choose Save overview to apply it.")}
        </p>
      ) : null}
      {controller && (health.state === "error" || applied || message) ? (
        <div className="mt-2 space-y-2">
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(controller.getSnapshot().text);
                setMessage("Overview copied. Keep the copy somewhere safe before closing.");
              } catch {
                setMessage(
                  "Clipboard access failed. Select and copy the overview text above; it has not been cleared.",
                );
              }
            }}
          >
            Copy overview
          </Button>
          {health.state === "error" && !busy ? (
            <>
              <label className="flex min-h-8 items-start gap-3 text-sm text-muted">
                <input
                  type="checkbox"
                  className="mt-1 size-5 shrink-0 accent-accent"
                  checked={confirmedLoss}
                  onChange={(event) => setConfirmedLoss(event.target.checked)}
                />
                <span>
                  I have copied my latest overview or accept losing unconfirmed edits. Any remaining
                  saved recovery copies are kept.
                </span>
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={!confirmedLoss}
                onClick={() =>
                  void perform(async () => {
                    if (!confirmedLoss) return;
                    await controller.release();
                    if (mounted.current) reset();
                  })
                }
              >
                Close overview without latest edit
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
