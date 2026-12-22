import { DEMO_ATTENDEES, DEMO_BEATS, DEMO_TITLE } from "./demo-meeting.ts";
import type { useMinutes } from "../store/review.ts";

export type DemoPlayback = "idle" | "playing" | "paused";
type ReviewState = ReturnType<typeof useMinutes.getState>;

export function createDemoPlayer({
  store,
  schedule,
  cancel,
  now = Date.now,
}: {
  store: { getState: () => ReviewState; subscribe: (listener: () => void) => () => void };
  schedule: (callback: () => void, delay: number) => number;
  cancel: (timer: number) => void;
  now?: () => number;
}) {
  let timer: number | null = null;
  let generation = 0;
  let sessionId: string | null = null;
  let index = 0;
  let sourceIndex = 0;
  let snapshot: DemoPlayback = "idle";
  const listeners = new Set<() => void>();

  const publish = (next: DemoPlayback) => {
    if (snapshot === next) return;
    snapshot = next;
    listeners.forEach((listener) => listener());
  };
  const clearTimer = () => {
    generation += 1;
    if (timer !== null) cancel(timer);
    timer = null;
  };
  const ownsDocument = () => {
    const state = store.getState();
    return sessionId !== null && state.source === "demo" && state.document.id === sessionId;
  };
  const dispose = () => {
    clearTimer();
    sessionId = null;
    publish("idle");
  };
  const queueBeat = () => {
    if (!ownsDocument() || store.getState().document.captureStatus !== "capturing") return;
    const beat = DEMO_BEATS[index];
    if (!beat) {
      store.getState().setStatus("ended");
      dispose();
      return;
    }
    const scheduledGeneration = generation;
    timer = schedule(() => {
      // A cancelled timer may already be queued. Validate its playback
      // generation and source/document before writing any sample caption.
      if (
        scheduledGeneration !== generation ||
        !ownsDocument() ||
        store.getState().document.captureStatus !== "capturing"
      )
        return;
      timer = null;
      if (!beat.update) sourceIndex = index;
      const sourceTurnId = `demo-${sourceIndex}`;
      const state = store.getState();
      const existing = state.document.captions.find((turn) => turn.sourceTurnId === sourceTurnId);
      const at = now();
      state.upsertCaption({
        sourceTurnId,
        rawSpeakerLabel: beat.name,
        text: beat.text,
        at: existing?.at ?? at,
        updatedAt: at,
      });
      index += 1;
      queueBeat();
    }, beat.delay);
  };

  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: (): DemoPlayback => "idle",
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: () => {
      const unsubscribe = store.subscribe(() => {
        if (!ownsDocument()) {
          dispose();
          return;
        }
        if (store.getState().document.captureStatus === "ended") dispose();
      });
      return () => {
        unsubscribe();
        dispose();
      };
    },
    startDemo: () => {
      if (!store.getState().hydrated) return;
      store
        .getState()
        .startSession({ title: DEMO_TITLE, source: "demo", attendees: DEMO_ATTENDEES });
      // A guarded replacement must not cancel the current sample first.
      dispose();
      sessionId = store.getState().document.id;
      index = 0;
      sourceIndex = 0;
      publish("playing");
      queueBeat();
    },
    pause: () => {
      if (!ownsDocument() || snapshot !== "playing") return;
      clearTimer();
      store.getState().setStatus("paused");
      publish("paused");
    },
    resume: () => {
      if (!ownsDocument() || snapshot !== "paused") return;
      clearTimer();
      store.getState().setStatus("capturing");
      publish("playing");
      queueBeat();
    },
    stop: () => {
      if (!ownsDocument()) return;
      store.getState().setStatus("ended");
      dispose();
    },
    dispose,
  };
}
