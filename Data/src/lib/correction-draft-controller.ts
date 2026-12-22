import {
  createReviewDraftAnchor,
  REVIEW_DRAFT_FORMAT,
  type ReviewDraftAnchor,
  type ReviewDraftSnapshot,
  type ReviewDraftEdit,
} from "./review-draft-record.ts";
import type { createReviewPersistence } from "./review-persistence.ts";
import { ReviewDraftConflict } from "./review-draft-journal.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";

export type CorrectionRecovery = { anchor: ReviewDraftAnchor; snapshot: ReviewDraftSnapshot };
export type TextDraftRecovery = CorrectionRecovery;
type TextDraftOptions = {
  document: string;
  initialText: string;
  recovery?: TextDraftRecovery;
} & ({ kind: "overview" } | { kind: "correction"; turnId: string });
type DraftApi = ReturnType<typeof createReviewPersistence>["drafts"];
type Health = {
  text: string;
  state: "pristine" | "saving" | "saved" | "error" | "closed";
  error: string | null;
  revision: number;
  busy: boolean;
  finishing: boolean;
};

/** Controlled-editor state and small-write coalescing. No DOM scraping, network,
 * timer, transcript mutation or auto-application. A failed write needs user retry;
 * later typing updates memory without silently retrying the failed operation. */
export function createCorrectionDraftController(
  options: { document: string; turnId: string; initialText: string; recovery?: CorrectionRecovery },
  api: DraftApi,
  now = Date.now,
) {
  return createTextDraftController({ ...options, kind: "correction" }, api, now);
}

export function createOverviewDraftController(
  options: { document: string; initialText: string; recovery?: TextDraftRecovery },
  api: DraftApi,
  now = Date.now,
) {
  return createTextDraftController({ ...options, kind: "overview" }, api, now);
}

function createTextDraftController(options: TextDraftOptions, api: DraftApi, now: () => number) {
  options = { ...options };
  const recovery = options.recovery && structuredClone(options.recovery);
  const recoveredEdit = recovery?.snapshot.edits[0];
  if (
    recovery &&
    (recovery.snapshot.edits.length !== 1 ||
      recoveredEdit?.kind !== options.kind ||
      (options.kind === "correction" &&
        (recoveredEdit.kind !== "correction" || recoveredEdit.turnId !== options.turnId)) ||
      recovery.anchor.document !== options.document)
  )
    throw new Error("This draft needs a different recovery editor. Nothing was applied.");
  const draftId = recovery?.anchor.draftId ?? crypto.randomUUID();
  const document = options.document;
  const initialText =
    recoveredEdit?.kind === "correction" ? recoveredEdit.initialText : options.initialText;
  const editFor = (text: string): ReviewDraftEdit =>
    options.kind === "overview"
      ? { kind: "overview", text }
      : { kind: "correction", turnId: options.turnId, initialText, text };
  let anchor: ReviewDraftAnchor | null = recovery?.anchor ?? null;
  let savedText: string | null = recovery ? recoveredEdit!.text : null;
  let pendingText: string | null = null;
  let revision = recovery?.snapshot.revision ?? 0;
  let updatedAt = recovery?.snapshot.updatedAt ?? 0;
  let health: Health = {
    text: recoveredEdit?.text ?? initialText,
    state: recovery ? "saved" : "pristine",
    error: null,
    revision,
    busy: false,
    finishing: false,
  };
  let flight: Promise<void> | null = null;
  let disposed = false;
  let finishingReview: string | null = null;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<Health>) => {
    if (disposed) return;
    health = { ...health, ...patch, revision };
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* View-owned errors. */
      }
    }
  };
  const failure = (error: unknown) =>
    publish({
      state: "error",
      error:
        error instanceof ReviewDraftConflict || error instanceof ReviewWriteConflict
          ? "Another tab changed the saved review or draft. Your latest text remains here; keep this tab open and copy it before resolving the conflict."
          : "Draft save is not confirmed. Keep this tab open. Retry, or copy your latest text before closing.",
    });
  const ensureOpen = () => {
    if (disposed || health.state === "closed") throw new Error("This text editor is closed.");
  };
  const run = () => {
    ensureOpen();
    if (flight) return flight;
    const task = (async () => {
      try {
        while (!disposed) {
          const text = health.text;
          const pending = api.getPending();
          if (pending) {
            if (
              pending.draftId !== draftId ||
              pending.operation === "close" ||
              pendingText === null
            )
              throw new Error("Another unconfirmed operation needs recovery first.");
            publish({ state: "saving", error: null });
            const result = await api.retry();
            revision = result.revision;
            savedText = pendingText;
            pendingText = null;
            continue;
          }
          if (text === savedText) break;
          publish({ state: "saving", error: null });
          anchor ??= await createReviewDraftAnchor(draftId, document);
          if (disposed) return;
          updatedAt = Math.max(updatedAt, now());
          pendingText = text;
          const edits = [editFor(text)];
          const result =
            revision === 0
              ? await api.start(anchor, {
                  format: REVIEW_DRAFT_FORMAT,
                  version: 1,
                  kind: "snapshot",
                  draftId,
                  documentSha256: anchor.documentSha256,
                  revision: 1,
                  updatedAt,
                  edits,
                })
              : await api.update(draftId, revision, edits, updatedAt);
          revision = result.revision;
          savedText = text;
          pendingText = null;
        }
        publish({ state: "saved", error: null });
      } catch (error) {
        failure(error);
        throw error;
      }
    })();
    flight = task.finally(() => {
      flight = null;
    });
    return flight;
  };
  return {
    draftId,
    baseDocument: document,
    getSnapshot: () => health,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setText(text: string) {
      ensureOpen();
      if (health.busy) throw new Error("Wait for this correction operation to finish.");
      if (finishingReview !== null)
        throw new Error(
          "Save cleanup needs confirmation. Retry cleanup or keep the recovery copy before editing again.",
        );
      if (text === health.text) return;
      const failed = health.state === "error";
      publish({ text, state: failed ? "error" : "saving" });
      if (!failed)
        void run().catch(() => {
          /* Retained inline health; retry is explicit. */
        });
    },
    async flush() {
      if (finishingReview !== null)
        throw new Error("Save cleanup needs confirmation. Retry the same Save operation.");
      await run();
      if (disposed) return;
      try {
        // A cached acknowledgement is not proof that a peer has not since
        // changed/closed the shared draft. Verify before applying or leaving.
        publish({ state: "saving", error: null });
        const saved = await api.read(draftId, true);
        const edit = saved.state === "open" ? saved.snapshot.edits[0] : undefined;
        if (
          saved.state !== "open" ||
          saved.snapshot.revision !== revision ||
          saved.anchor.document !== document ||
          saved.snapshot.edits.length !== 1 ||
          JSON.stringify(edit) !== JSON.stringify(editFor(health.text))
        )
          throw new ReviewDraftConflict();
        publish({ state: "saved", error: null });
      } catch (error) {
        failure(error);
        throw error;
      }
    },
    /** Called only after an explicit Save and durable review confirmation. */
    async finish(confirmedReview: string) {
      ensureOpen();
      if (health.busy) throw new Error("Wait for this correction operation to finish.");
      if (finishingReview !== null && finishingReview !== confirmedReview)
        throw new Error("Retry the exact saved review before changing this correction.");
      finishingReview = confirmedReview;
      publish({ busy: true, finishing: true });
      try {
        const pending = api.getPending();
        if (pending?.draftId === draftId && pending.operation === "close") await api.retry();
        else {
          await run();
          await api.closeAfterSave(draftId, revision, Math.max(updatedAt, now()), confirmedReview);
        }
        publish({ state: "closed", error: null });
      } catch (error) {
        failure(error);
        throw error;
      } finally {
        publish({ busy: false });
      }
    },
    /** Explicitly leave the editor without applying changes. Previously saved
     * recovery copies remain on disk. Never claim unconfirmed text was saved. */
    async release() {
      ensureOpen();
      if (health.busy) throw new Error("Wait for this correction operation to finish.");
      publish({ busy: true });
      try {
        if (flight) await flight.catch(() => undefined);
        const pending = api.getPending();
        if (pending?.draftId === draftId) await api.releasePending(pending);
        publish({ state: "closed", error: null });
      } catch (error) {
        failure(error);
        throw error;
      } finally {
        publish({ busy: false });
      }
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
