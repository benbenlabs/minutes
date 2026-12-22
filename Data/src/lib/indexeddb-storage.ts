import type { StateStorage } from "zustand/middleware";
import {
  createIndexedDbWriteCoordinator,
  type ReviewWriterOptions,
} from "./indexeddb-write-coordinator.ts";
import { isReviewPlaceholder } from "./review-document.ts";
import { LEGACY_REVIEW_LIBRARY } from "./review-format-migration.ts";
import { serializeReviewLibrary, type ReviewLibrarySnapshot } from "./review-library.ts";
import {
  inspectReviewStorageRecord,
  validateReviewStorageRecord,
} from "./review-storage-record.ts";
import {
  LEGACY_REVIEW_DATABASE,
  createReviewVaultRecordStore,
  type ReviewVaultRecordStore,
} from "./review-vault-record-store.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";

export function legacyReviewBackupKey(key: string) {
  return key + ":before-version-history-v2";
}

type LoadSnapshot = {
  state: "loading" | "ready" | "error";
  error: string | null;
};

const initial: LoadSnapshot = { state: "loading", error: null };
type DiskValue = string | undefined;

function untouched(text: string): boolean {
  try {
    const { version, state } = JSON.parse(text);
    return (
      version === 3 &&
      Array.isArray(state.archives) &&
      !state.archives.length &&
      Array.isArray(state.importWarnings) &&
      !state.importWarnings.length &&
      !Object.hasOwn(state, "reviewEvidence") &&
      isReviewPlaceholder(state.document)
    );
  } catch {
    // Let the writer report malformed payloads through the save status.
    return false;
  }
}

/** Plan mutations outside IndexedDB. The record store rechecks every guard,
 * performs all changes and verifies readback in a single strict transaction. */
async function replaceRecord(
  records: ReviewVaultRecordStore,
  key: string,
  before: DiskValue,
  after: DiskValue,
) {
  const version = before === undefined ? undefined : JSON.parse(before).version;
  if (version === 4) {
    throw Error("Keep this library in the current review vault to preserve recovered originals.");
  }
  if (after !== undefined && inspectReviewStorageRecord(after).sourceVersion !== 3) {
    throw Error("Only a version 3 review can be saved through legacy storage.");
  }

  const expected = new Map<string, DiskValue>([[key, before]]);
  const changes = new Map<string, DiskValue>([[key, after]]);
  if (version === 2 && after !== undefined && before !== undefined) {
    const backup = legacyReviewBackupKey(key);
    const prior = (await records.read([backup])).get(backup);
    if (prior !== undefined && prior !== before) {
      throw Error(
        "A different review backup already exists. Keep the browser data and export this tab.",
      );
    }
    expected.set(backup, prior);
    if (prior === undefined) changes.set(backup, before);
  }

  try {
    await records.commit(expected, changes);
  } catch (cause) {
    if (!(cause instanceof ReviewWriteConflict)) throw cause;
    // An equivalent write from another tab is already durable. Check every
    // intended byte, including the original protected during an upgrade.
    const actual = await records.read([...expected.keys()]).catch(() => {
      // Only positive verification can clear a known conflict.
      throw cause;
    });
    for (const [id, old] of expected) {
      const wanted = changes.has(id) ? changes.get(id) : old;
      if (!actual.has(id) || actual.get(id) !== wanted) throw cause;
    }
  }
}

/** Compatibility adapter only. The live application uses review-persistence.ts.
 * Tests can supply a private record store without touching any browser profile. */
export function createLegacyReviewStorage(
  provided?: ReviewVaultRecordStore,
  options?: ReviewWriterOptions,
) {
  const records = provided ?? createReviewVaultRecordStore(LEGACY_REVIEW_DATABASE);
  const baselines = new Map<string, DiskValue>();
  const reads = new Map<string, Promise<string | null>>();
  const subscribers = new Set<() => void>();
  let load = initial;
  let currentRead: symbol | undefined;

  function publish(token: symbol, next: LoadSnapshot) {
    if (currentRead !== token) return;
    load = next;
    for (const notify of [...subscribers]) {
      try {
        notify();
      } catch {
        // Storage success is independent of rendering.
      }
    }
  }

  const writer = createIndexedDbWriteCoordinator(async (key, value) => {
    if (!baselines.has(key)) throw Error("Read the saved reviews before making changes.");
    const next = value ?? undefined;
    await replaceRecord(records, key, baselines.get(key), next);
    baselines.set(key, next);
  }, options);
  const initialSave = writer.getSnapshot();

  async function hydrate(key: string, token: symbol) {
    try {
      const row = await records.read([key]);
      if (!row.has(key)) throw Error("Incomplete review read");
      const raw = row.get(key);
      const checked = validateReviewStorageRecord(raw);
      baselines.set(key, raw);
      writer.markDurable(key, checked.writeValue);
      publish(token, { state: "ready", error: null });
      return checked.hydrationValue;
    } catch {
      const error =
        "The browser could not read saved reviews. Data may be damaged or unsupported. Keep this profile and retry.";
      publish(token, { state: "error", error });
      throw Error(error);
    } finally {
      reads.delete(key);
    }
  }

  const storage: StateStorage = {
    async getItem(key) {
      if (!provided && typeof window === "undefined" && typeof indexedDB === "undefined")
        return null;
      if (writer.hasConflict(key)) throw new ReviewWriteConflict();
      if (writer.hasUnsavedChanges(key))
        throw Error("Save or export your changes before reloading the review.");
      const pending = reads.get(key);
      if (pending) return pending;

      // Reserve the read before notifying observers so reentrant hydration
      // shares the same validated snapshot. A failed read revokes write access.
      baselines.delete(key);
      const token = Symbol();
      currentRead = token;
      const pendingRead = Promise.resolve().then(() => hydrate(key, token));
      reads.set(key, pendingRead);
      publish(token, initial);
      return pendingRead;
    },
    async setItem(key, text) {
      if (!baselines.has(key)) return;
      if (baselines.get(key) === undefined && !writer.hasUnsavedChanges(key) && untouched(text)) {
        writer.markDurable(key, text);
        return;
      }
      await writer.write(key, text);
    },
    async removeItem(key) {
      if (baselines.has(key)) await writer.write(key, null);
    },
  };

  return {
    storage,
    loadHealth: {
      getServerSnapshot: () => initial,
      getSnapshot: () => load,
      subscribe(notify: () => void) {
        subscribers.add(notify);
        return () => {
          subscribers.delete(notify);
        };
      },
    },
    saveHealth: {
      getSnapshot: writer.getSnapshot,
      getServerSnapshot: () => initialSave,
      subscribe: writer.subscribe,
      retry: writer.retry,
      async confirmLibrary(snapshot: ReviewLibrarySnapshot) {
        if (!baselines.has(LEGACY_REVIEW_LIBRARY)) return false;
        return writer.confirm(LEGACY_REVIEW_LIBRARY, serializeReviewLibrary(snapshot));
      },
    },
  };
}

// A connection and its write authority belong to exactly one IndexedDB
// factory. A different storage context must establish its own read baseline.
const contexts = new WeakMap<IDBFactory, ReturnType<typeof createLegacyReviewStorage>>();
const unavailable = createLegacyReviewStorage();

function current() {
  let factory: IDBFactory;
  try {
    factory = globalThis.indexedDB;
  } catch {
    return unavailable;
  }
  if (!factory) return unavailable;
  let state = contexts.get(factory);
  if (!state) {
    state = createLegacyReviewStorage();
    contexts.set(factory, state);
  }
  return state;
}

export const indexedDbStateStorage: StateStorage = {
  getItem: (key) => current().storage.getItem(key),
  setItem: (key, text) => current().storage.setItem(key, text),
  removeItem: (key) => current().storage.removeItem(key),
};

export const reviewLoadHealth = {
  getServerSnapshot: unavailable.loadHealth.getServerSnapshot,
  getSnapshot: () => current().loadHealth.getSnapshot(),
  subscribe: (notify: () => void) => current().loadHealth.subscribe(notify),
};

export const reviewSaveHealth = {
  getServerSnapshot: unavailable.saveHealth.getServerSnapshot,
  getSnapshot: () => current().saveHealth.getSnapshot(),
  subscribe: (notify: () => void) => current().saveHealth.subscribe(notify),
  retry: () => current().saveHealth.retry(),
  confirmLibrary: (value: ReviewLibrarySnapshot) => current().saveHealth.confirmLibrary(value),
};
