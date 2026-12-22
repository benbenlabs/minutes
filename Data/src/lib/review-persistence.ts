import type { StateStorage } from "zustand/middleware";
import { createIndexedDbWriteCoordinator } from "./indexeddb-write-coordinator.ts";
import { createReviewVaultRepository } from "./review-vault-repository.ts";
import {
  inspectReviewStorageRecord,
  validateReviewStorageRecord,
} from "./review-storage-record.ts";
import { serializeReviewLibrary, type ReviewLibrarySnapshot } from "./review-library.ts";
import type { ReviewVaultCredential } from "./review-vault.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";
import { retainNativeReviewSource } from "./review-native-intake.ts";
import {
  createReviewVaultRecordStore,
  LEGACY_REVIEW_DATABASE,
} from "./review-vault-record-store.ts";
import { REVIEW_LIBRARY, ReviewFormatMigrationError } from "./review-format-migration.ts";

const NAME = REVIEW_LIBRARY;
type Phase = "loading" | "setup" | "recovery-key" | "locked" | "ready" | "error";
type Access = {
  phase: Phase;
  busy: boolean;
  existing: boolean;
  retainedPlaintext: boolean;
  // Format v2: an unlock upgrades v1 data; the v1 copy stays until cleanup.
  formatUpgradePending: boolean;
  previousFormatRetained: boolean;
  error: string | null;
};
export function isNewLibrary(access: Access) {
  return (
    !access.existing &&
    !access.retainedPlaintext &&
    !access.formatUpgradePending &&
    !access.previousFormatRetained
  );
}
const INITIAL: Access = {
  phase: "loading",
  busy: false,
  existing: false,
  retainedPlaintext: false,
  formatUpgradePending: false,
  previousFormatRetained: false,
  error: null,
};
const LOAD_INITIAL = {
  state: "loading" as "loading" | "ready" | "error",
  error: null as string | null,
};

/** The only production review persistence adapter. Legacy plaintext storage is
 * retained separately for compatibility regression tests, not as a fallback. */
export function createReviewPersistence(
  repository = createReviewVaultRepository(createReviewVaultRecordStore(), {
    legacyStore: createReviewVaultRecordStore(LEGACY_REVIEW_DATABASE),
  }),
) {
  let access: Access = INITIAL;
  let load = LOAD_INITIAL;
  let cached: string | null = null;
  let unconfirmed: string | null = null;
  let initializing: Promise<void> | null = null;
  let backupGeneration = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* Subscriber-owned render errors. */
      }
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const publish = (next: Partial<Access>) => {
    access = { ...access, ...next };
    load = {
      state: access.phase === "ready" ? "ready" : access.phase === "error" ? "error" : "loading",
      error: access.error,
    };
    notify();
  };
  const makeCoordinator = () => {
    const next = createIndexedDbWriteCoordinator(async (name, value) => {
      if (name !== NAME || access.phase !== "ready" || value === null)
        throw new Error(
          "Unlock the review vault before saving. Library deletion is not supported here.",
        );
      // The coordinator may already have a newer edit queued when an older
      // transaction fails. Resolve the exact older ciphertext first, including
      // a lost acknowledgement, before attempting that newer edit.
      const commit = async (raw: string) => {
        const version = await repository.write(raw);
        // Disk v3 uses the middleware's exact representation. The repository
        // has already validated it, authenticated its readback and committed.
        // Disk v4 still needs translation before it can hydrate the editor.
        cached = version === 3 ? raw : validateReviewStorageRecord(raw).hydrationValue;
        unconfirmed = null;
      };
      if (unconfirmed !== null && unconfirmed !== value) await commit(unconfirmed);
      try {
        await commit(value);
      } catch (error) {
        if (repository.getState() === "unconfirmed-write") unconfirmed = value;
        throw error;
      }
    });
    next.subscribe(notify);
    return next;
  };
  let coordinator = makeCoordinator();
  const accept = (raw: string) => {
    const checked = validateReviewStorageRecord(raw);
    cached = checked.hydrationValue;
    coordinator.markDurable(NAME, checked.writeValue);
    publish({ phase: "ready", busy: false, error: null });
  };
  const initialize = async () => {
    if (access.phase !== "loading" && access.phase !== "error") return;
    if (initializing) return initializing;
    initializing = (async () => {
      publish({ phase: "loading", busy: true, error: null });
      try {
        const inspected = await repository.inspect();
        publish({
          phase: inspected.mode,
          busy: false,
          existing: inspected.existing,
          retainedPlaintext: inspected.retainedPlaintext,
          formatUpgradePending:
            "formatUpgradePending" in inspected && inspected.formatUpgradePending === true,
        });
      } catch {
        publish({
          phase: "error",
          busy: false,
          error:
            "Saved reviews could not be read or verified. No empty replacement was created. Keep this browser profile and retry.",
        });
      }
    })();
    try {
      await initializing;
    } finally {
      initializing = null;
    }
  };
  const ensureIdle = (phase: Phase) => {
    if (access.busy || access.phase !== phase)
      throw new Error("Another vault operation is active. Wait for it to finish.");
  };
  const storage: StateStorage = {
    async getItem(name) {
      if (typeof window === "undefined") return null;
      if (name !== NAME) throw new Error("Unsupported review storage key.");
      if (access.phase !== "ready") await initialize();
      if (access.phase !== "ready") throw new Error("Review vault is not unlocked.");
      if (coordinator.hasConflict(name))
        throw new Error("Keep this tab's review until its write conflict is recovered.");
      return cached;
    },
    async setItem(name, value) {
      // Hydration flags and lock's in-memory clear must never write an empty library.
      if (typeof window === "undefined" || access.phase !== "ready" || access.busy) return;
      if (name !== NAME) throw new Error("Unsupported review storage key.");
      // Hydration can echo the entire library. Compare the actual bytes to
      // the coordinator’s confirmed disk representation before parsing and
      // serializing all turns again. Version 4 wrappers differ from the
      // middleware’s version 3 and always go through conversion below.
      if (coordinator.isSettled(name, value)) return;
      // Only the internal Zustand protocol enters here. Never send a disk-v4
      // record back to middleware as an unsupported version, or write originals
      // under disk 3 where older clients could drop them on their next edit.
      let wire = value;
      try {
        const input = JSON.parse(value);
        if (input.version === 3) {
          const candidate = serializeReviewLibrary(input.state);
          // Only replace middleware text with a different, validated
          // projection. An unchanged string already follows the original
          // input path through both repository and vault validation.
          if (candidate !== value) {
            inspectReviewStorageRecord(candidate);
            wire = candidate;
          }
        }
      } catch {
        // Keep invalid input as a failed coordinator intent. The repository
        // rejects it without a write; health must not keep saying "saved".
      }
      await coordinator.write(name, wire);
    },
    async removeItem() {
      throw new Error("Review libraries cannot be deleted through a storage reset.");
    },
  };
  return {
    storage,
    drafts: {
      start: (...args: Parameters<typeof repository.drafts.start>) => {
        ensureIdle("ready");
        return repository.drafts.start(...args);
      },
      update: (...args: Parameters<typeof repository.drafts.update>) => {
        ensureIdle("ready");
        return repository.drafts.update(...args);
      },
      close: (...args: Parameters<typeof repository.drafts.close>) => {
        ensureIdle("ready");
        return repository.drafts.close(...args);
      },
      closeAfterSave: (...args: Parameters<typeof repository.drafts.closeAfterSave>) => {
        ensureIdle("ready");
        return repository.drafts.closeAfterSave(...args);
      },
      read: (...args: Parameters<typeof repository.drafts.read>) => {
        ensureIdle("ready");
        return repository.drafts.read(...args);
      },
      list: () => {
        ensureIdle("ready");
        return repository.drafts.list();
      },
      readBackupSnapshot: () => {
        ensureIdle("ready");
        return repository.drafts.readBackupSnapshot();
      },
      retry: () => {
        ensureIdle("ready");
        return repository.drafts.retry();
      },
      readPending: () => {
        ensureIdle("ready");
        return repository.drafts.readPending();
      },
      releasePending: (...args: Parameters<typeof repository.drafts.releasePending>) => {
        ensureIdle("ready");
        return repository.drafts.releasePending(...args);
      },
      getPending: repository.drafts.getPending,
    },
    backups: {
      /** Listing is read-only. A late response after Cancel/Lock must not revive
       * a private dialog, and listing must never enable native ownership. */
      async listNativeSources(options: { signal?: AbortSignal } = {}) {
        ensureIdle("ready");
        const generation = backupGeneration;
        const accessCheck = repository.captureAccessCheck();
        const check = () => {
          options.signal?.throwIfAborted();
          if (generation !== backupGeneration)
            throw new DOMException("Backup browsing was cancelled.", "AbortError");
          accessCheck();
          ensureIdle("ready");
        };
        check();
        if (!repository.nativeSources.enabled()) {
          if (repository.nativeSources.hasPending())
            throw new Error("Confirm the pending backup save before browsing retained originals.");
          return [];
        }
        const sources = await repository.nativeSources.list();
        check();
        return sources.map(
          (source: {
            descriptor: { id: string };
            state: "staged" | "committed";
            summary?: { documentCount: number; committedCount: number; stagedCount: number };
          }) => ({
            id: source.descriptor.id,
            state: source.state,
            documentCount: source.summary?.documentCount ?? null,
            completeOriginalCount: source.summary?.committedCount ?? null,
            unfinishedOriginalCount: source.summary?.stagedCount ?? null,
          }),
        );
      },
      nativeStatus() {
        ensureIdle("ready");
        return {
          enabled: repository.nativeSources.enabled(),
          pending: repository.nativeSources.hasPending(),
        };
      },
      /** Explicit compatibility upgrade. Do not set access.busy: an edit made
       * while this queues must still enter the durable write coordinator. */
      async enableNative() {
        ensureIdle("ready");
        if (coordinator.getSnapshot().state !== "saved")
          throw new Error(
            "Save or recover pending review changes before retaining a native backup.",
          );
        const check = repository.captureAccessCheck();
        const result = await repository.nativeSources.enable();
        check();
        return result;
      },
      async retainNative(
        reader: Parameters<typeof retainNativeReviewSource>[0],
        options: Omit<Parameters<typeof retainNativeReviewSource>[2], "assertAvailable"> = {},
      ) {
        ensureIdle("ready");
        const generation = backupGeneration;
        const accessCheck = repository.captureAccessCheck();
        const assertAvailable = () => {
          options.signal?.throwIfAborted();
          if (generation !== backupGeneration)
            throw new DOMException("Backup retention was cancelled.", "AbortError");
          accessCheck();
          ensureIdle("ready");
        };
        return retainNativeReviewSource(reader, repository.nativeSources, {
          ...options,
          assertAvailable,
        });
      },
      async retryNativeSave() {
        ensureIdle("ready");
        // Reconcile the repository's exact previous ciphertext, never replay
        // an arbitrary replacement file or claim that cancellation rolled back.
        if (!repository.nativeSources.hasPending()) return { confirmed: true as const };
        if (!repository.nativeSources.enabled()) return repository.nativeSources.enable();
        return repository.nativeSources.retryPending();
      },
      openNativeReviewReader(
        ...args: Parameters<typeof repository.nativeSources.openReviewReader>
      ) {
        ensureIdle("ready");
        return repository.nativeSources.openReviewReader(...args);
      },
      async prepareNativeReviews(
        ...args: Parameters<typeof repository.nativeSources.prepareReviews>
      ) {
        ensureIdle("ready");
        const generation = backupGeneration;
        const checkRepository = repository.captureAccessCheck();
        const prepared = await repository.nativeSources.prepareReviews(...args);
        const assertAvailable = () => {
          if (generation !== backupGeneration)
            throw new DOMException("Native restore was cancelled.", "AbortError");
          checkRepository();
          ensureIdle("ready");
          prepared.assertAvailable();
        };
        assertAvailable();
        return { ...prepared, assertAvailable };
      },
      async prepareNativeMeetings(
        ...args: Parameters<typeof repository.nativeSources.prepareMeetings>
      ) {
        ensureIdle("ready");
        const generation = backupGeneration;
        const checkRepository = repository.captureAccessCheck();
        const check = () => {
          if (generation !== backupGeneration)
            throw new DOMException("Native restore was cancelled.", "AbortError");
          checkRepository();
          ensureIdle("ready");
        };
        const prepared = await repository.nativeSources.prepareMeetings(...args);
        const assertAvailable = () => {
          check();
          prepared.assertAvailable();
        };
        assertAvailable();
        return { ...prepared, assertAvailable };
      },
      /** Native file preparation does not set access.busy: ordinary edits must
       * continue entering the durable coordinator, not be silently suppressed.
       * The caller still checks this capability at synchronous download dispatch. */
      async prepareNative(...args: Parameters<typeof repository.exportNativeLibrary>) {
        ensureIdle("ready");
        const checkRepository = repository.captureAccessCheck();
        const generation = backupGeneration;
        const signal = args[2].signal;
        const assertAvailable = () => {
          signal?.throwIfAborted();
          if (generation !== backupGeneration)
            throw new DOMException("Prepared backup was cancelled.", "AbortError");
          checkRepository();
          ensureIdle("ready");
        };
        assertAvailable();
        const file = await repository.exportNativeLibrary(...args);
        assertAvailable();
        return Object.freeze({ file, assertAvailable });
      },
      cancelNative() {
        backupGeneration++;
        const reader = repository.cancelNativeReaders();
        const exported = repository.cancelNativeExport();
        return { cancelled: reader.cancelled || exported.cancelled };
      },
      sealOriginal(raw: string) {
        ensureIdle("ready");
        return repository.sealOriginal(raw);
      },
      seal(raw: string) {
        ensureIdle("ready");
        return repository.sealBackup(raw);
      },
      readOriginal(kind: "migration" | "legacy") {
        ensureIdle("ready");
        return repository.readOriginal(kind);
      },
    },
    access: {
      subscribe,
      getSnapshot: () => access,
      getServerSnapshot: () => INITIAL,
      initialize,
      async prepare(passphrase: string, emptyLibrary: string) {
        ensureIdle("setup");
        const expectEmpty = isNewLibrary(access);
        publish({ busy: true, error: null });
        try {
          const setup = await repository.prepareSetup(passphrase, emptyLibrary, expectEmpty);
          publish({
            phase: "recovery-key",
            busy: false,
            retainedPlaintext: setup.retainedPlaintext,
          });
          return setup.recoveryCode;
        } catch (error) {
          if (error instanceof ReviewWriteConflict) {
            // No key was prepared. Recheck the vault before offering setup
            // or unlock and let the caller recover its own unsaved text.
            publish({ phase: "loading", busy: true, error: null });
            await initialize();
            return null;
          }
          publish({
            busy: false,
            error:
              "Setup could not be prepared. Use a valid passphrase of at least 12 characters; existing reviews have not been replaced.",
          });
          return null;
        }
      },
      async confirmSetup() {
        ensureIdle("recovery-key");
        publish({ busy: true, error: null });
        try {
          accept(await repository.commitSetup());
          return true;
        } catch (error) {
          publish({
            busy: false,
            error:
              error instanceof ReviewWriteConflict
                ? "Saved reviews changed in another tab. Keep both tabs' recovery keys. Choose Cancel setup to recheck the saved vault; repeated confirmation will not replace it."
                : "Setup is not confirmed. Keep your recovery key and this tab open. Retry confirmation; do not clear browser data.",
          });
          return false;
        }
      },
      async cancelSetup() {
        ensureIdle("recovery-key");
        publish({ busy: true, error: null });
        try {
          await repository.cancelSetup();
          // Cancel only discards a never-committed candidate; the repository
          // refuses to clear a key whose write may have committed. Another tab
          // may now own the vault, so re-inspect instead of offering stale setup.
          publish({ phase: "loading", busy: false, error: null });
          await initialize();
          return true;
        } catch {
          publish({
            busy: false,
            error:
              "Setup may already be saved. Keep the recovery key and confirm setup before closing.",
          });
          return false;
        }
      },
      async unlock(credential: string, method: ReviewVaultCredential) {
        ensureIdle("locked");
        publish({ busy: true, error: null });
        try {
          accept(await repository.unlock(credential, method));
          publish({
            formatUpgradePending: false,
            previousFormatRetained: await repository.previousFormatRetained(),
          });
          return true;
        } catch (error) {
          publish({
            busy: false,
            error:
              error instanceof ReviewFormatMigrationError
                ? error.message
                : "The vault could not be unlocked. Check the passphrase or recovery key. If correct, keep the original browser data for recovery.",
          });
          return false;
        }
      },
      /** Explicit, verified removal of the previous-format database. */
      async removePreviousFormat() {
        ensureIdle("ready");
        publish({ busy: true, error: null });
        try {
          await repository.removePreviousFormatCopy();
          publish({ busy: false, previousFormatRetained: false });
          return true;
        } catch (error) {
          publish({
            busy: false,
            error:
              error instanceof Error
                ? error.message
                : "The previous-format copy was not removed. Your reviews are unchanged.",
          });
          return false;
        }
      },
      async lock() {
        backupGeneration++;
        repository.cancelNativeExport();
        repository.cancelNativeReaders();
        ensureIdle("ready");
        if (coordinator.getSnapshot().state !== "saved")
          throw new Error("Save or recover pending changes before locking.");
        publish({ busy: true, error: null });
        try {
          await repository.lock();
          cached = null;
          unconfirmed = null;
          coordinator = makeCoordinator();
          publish({ phase: "locked", busy: false });
        } catch (error) {
          publish({ busy: false });
          throw error;
        }
      },
    },
    loadHealth: { subscribe, getSnapshot: () => load, getServerSnapshot: () => LOAD_INITIAL },
    saveHealth: {
      subscribe,
      getSnapshot: () => coordinator.getSnapshot(),
      getServerSnapshot: () => coordinator.getSnapshot(),
      retry: () => coordinator.retry(),
      confirmLibrary(library: ReviewLibrarySnapshot) {
        if (access.phase !== "ready") return Promise.resolve(false);
        return coordinator.confirm(NAME, serializeReviewLibrary(library));
      },
    },
  };
}

const persistence = createReviewPersistence();
export const indexedDbStateStorage = persistence.storage;
export const reviewVaultAccess = persistence.access;
export const reviewLoadHealth = persistence.loadHealth;
export const reviewSaveHealth = persistence.saveHealth;
export const reviewVaultBackups = persistence.backups;
export const reviewVaultDrafts = persistence.drafts;
