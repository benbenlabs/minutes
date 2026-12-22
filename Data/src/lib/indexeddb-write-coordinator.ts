import { ReviewWriteConflict } from "./review-write-conflict.ts";

type Value = string | null;
type Operation = (key: string, data: Value) => Promise<void>;

export interface ReviewSaveHealth {
  lastSavedAt: number | null;
  error: string | null;
  state: "saved" | "saving" | "conflict" | "error";
}

export interface ReviewWriterOptions {
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  retryDelays?: readonly number[];
}

interface RecordState {
  // Undefined means we have never read or committed this record. Null means deleted.
  durable?: Value;
  latest?: { data: Value; done: Promise<boolean> };
  failed?: { data: Value; reason: string };
  conflict?: ReviewWriteConflict;
}

const pause = (ms: number) => new Promise<void>((resume) => setTimeout(resume, ms));

/** One commit at a time across the repository. Each record has its own
 * confirmed value, newest request, retry target and permanently fenced state. */
export function createIndexedDbWriteCoordinator(
  commit: Operation,
  settings: ReviewWriterOptions = {},
) {
  const records = new Map<string, RecordState>();
  const observers = new Set<() => void>();
  const schedule = settings.retryDelays?.length ? [...settings.retryDelays] : [0, 40, 160];
  const delay = settings.wait ?? pause;
  const clock = settings.now ?? Date.now;
  let serial = Promise.resolve(true);
  let lastSavedAt: number | null = null;
  let health: ReviewSaveHealth = { lastSavedAt, error: null, state: "saved" };

  function record(key: string): RecordState {
    const existing = records.get(key);
    if (existing) return existing;
    const empty: RecordState = {};
    records.set(key, empty);
    return empty;
  }

  // Derive health after transitions, including when a newer edit has already
  // queued behind the operation that just finished.
  function refresh() {
    let state: ReviewSaveHealth["state"] = "saved";
    let error: string | null = null;
    for (const slot of records.values()) {
      if (slot.conflict) {
        state = "conflict";
        error = slot.conflict.message;
        break;
      }
      if (slot.latest) {
        state = "saving";
        error = null;
      } else if (slot.failed && state !== "saving") {
        state = "error";
        error = slot.failed.reason;
      }
    }
    if (health.state === state && health.error === error && health.lastSavedAt === lastSavedAt)
      return;
    health = { state, error, lastSavedAt };
    for (const notify of [...observers]) {
      try {
        notify();
      } catch {
        // A render error must never trigger a duplicate commit or break the queue.
      }
    }
  }

  function hasUnsavedChanges(key: string) {
    const slot = records.get(key);
    return Boolean(slot?.latest || slot?.failed || slot?.conflict);
  }

  function isSettled(key: string, data: Value) {
    return !hasUnsavedChanges(key) && records.get(key)?.durable === data;
  }

  function write(key: string, data: Value): Promise<boolean> {
    const slot = record(key);
    if (slot.conflict) return Promise.resolve(false);
    if (slot.latest?.data === data) return slot.latest.done;
    if (isSettled(key, data)) return Promise.resolve(true);

    // Reserve the queue position before notifying subscribers. A reentrant
    // write from a subscriber must follow this one, even if the data is an undo.
    const done: Promise<boolean> = serial.then(async () => {
      let reason = "The review could not be saved. Keep this tab open and retry.";
      let success = false;
      for (const ms of schedule) {
        if (slot.conflict) break;
        try {
          if (ms > 0) await delay(ms);
          await commit(key, data);
          success = true;
          break;
        } catch (cause) {
          if (cause instanceof ReviewWriteConflict) {
            slot.conflict = cause;
            break;
          }
          if (cause instanceof Error && cause.message) reason = cause.message;
        }
      }
      if (success) {
        slot.durable = data;
        lastSavedAt = clock();
      }
      if (slot.latest?.done === done) {
        delete slot.latest;
        if (!success && !slot.conflict) slot.failed = { data, reason };
      }
      refresh();
      return success;
    });
    serial = done;
    delete slot.failed;
    slot.latest = { data, done };
    refresh();
    return done;
  }

  return {
    write,
    isSettled,
    hasUnsavedChanges,
    hasConflict: (key: string) => Boolean(records.get(key)?.conflict),
    markDurable(key: string, data: Value) {
      if (!hasUnsavedChanges(key)) record(key).durable = data;
    },
    confirm(key: string, data: Value): Promise<boolean> {
      const slot = records.get(key);
      if (!slot || slot.conflict) return Promise.resolve(false);
      if (slot.latest?.data === data) return slot.latest.done;
      return Promise.resolve(slot.durable === data && !slot.failed);
    },
    async retry() {
      const attempts: Promise<boolean>[] = [];
      for (const [key, slot] of records) {
        if (slot.failed) attempts.push(write(key, slot.failed.data));
      }
      if (!attempts.length) return false;
      return (await Promise.all(attempts)).every(Boolean);
    },
    getSnapshot: () => health,
    subscribe(onChange: () => void) {
      observers.add(onChange);
      return () => {
        observers.delete(onChange);
      };
    },
  };
}
