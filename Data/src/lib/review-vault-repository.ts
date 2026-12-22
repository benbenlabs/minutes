import {
  createReviewVaultSession,
  inspectReviewVaultHeader,
  type ReviewVaultCredential,
} from "./review-vault.ts";
import { inspectReviewStorageRecord } from "./review-storage-record.ts";
import {
  createReviewVaultRecordStore,
  type ReviewVaultRecordStore,
} from "./review-vault-record-store.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";
import { createReviewDraftJournal } from "./review-draft-journal.ts";
import {
  createReviewNativeSourceStore,
  reviewNativeSourcePrefix,
} from "./review-native-source-store.ts";
import type { NativeLibrarySource, NativeLibraryChunk } from "./review-native-library.ts";
import {
  nativeExportInput,
  serializeReviewLibrary,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import { exportCollectedReviewLibrary, nativeExportRevisionKey } from "./review-native-export.ts";
import {
  prepareNativeMeetingCopies,
  type NativeMeetingSelection,
} from "./review-native-restore.ts";
import { openRetainedReviewReader } from "./review-retained-reader.ts";
import { nativeDocumentPreview } from "./review-native-document-preview.ts";
import { importV2Document } from "./import-v2-document.ts";
import { openReviewNativePath, nativeSourcePath } from "./review-native-path.ts";
import {
  prepareNativeReviewCopies,
  type NativeReviewSelection,
} from "./review-native-copy-plan.ts";
import {
  REVIEW_LIBRARY,
  LEGACY_REVIEW_LIBRARY,
  REVIEW_MIGRATED_FROM,
  LEGACY_TOMBSTONE,
  digestRecords,
  migrateEncryptedReviews,
  migratePlaintextReviews,
  parseMigratedFrom,
} from "./review-format-migration.ts";
import { nativeVaultBackup as B, nativeVaultBackupSet as C } from "./native-vault.generated.mjs";

const NAME = REVIEW_LIBRARY;
const SOURCE = `${NAME}:before-local-vault-v1`;
const SOURCE_ENCRYPTED = `${SOURCE}:encrypted-vault-v1`;
const LEGACY = `${NAME}:before-version-history-v2`;
const LEGACY_ENCRYPTED = `${LEGACY}:encrypted-vault-v1`;
const KEYS = [NAME, SOURCE, SOURCE_ENCRYPTED, LEGACY, LEGACY_ENCRYPTED];
export const reviewVaultRecordKeys = Object.freeze({
  current: NAME,
  retainedSource: SOURCE,
  encryptedSource: SOURCE_ENCRYPTED,
  legacy: LEGACY,
  encryptedLegacy: LEGACY_ENCRYPTED,
});

/** Either generation's encrypted-record label (detection, not authentication). */
function isEncryptedRecord(raw: string) {
  try {
    const parsed: unknown = JSON.parse(raw);
    const format =
      parsed && typeof parsed === "object" && "format" in parsed ? String(parsed.format) : "";
    return ([B.FORMAT, B.LEGACY_FORMAT, C.FORMAT, C.LEGACY_FORMAT] as string[]).includes(format);
  } catch {
    return false;
  }
}

function encryptedHeader(raw: string) {
  try {
    return inspectReviewVaultHeader(raw);
  } catch {
    throw new Error("This is not an encrypted review vault. Keep the original browser data.");
  }
}

/** Guarded, copy-first storage behind the review application's vault access UI.
 * All mutations/lock serialize; encryption happens before the atomic IDB CAS.
 * No automatic plaintext cleanup, fallback, hydration or transcript normalization. */
export function createReviewVaultRepository(
  store: ReviewVaultRecordStore = createReviewVaultRecordStore(),
  // The format-v1 database, read only for the upgrade (docs/FORMAT_V2.md).
  options: { legacyStore?: ReviewVaultRecordStore | null } = {},
) {
  const legacyStore = options.legacyStore ?? null;
  /** Each operation takes its own current snapshot. A populated current
   * store needs no separate full-record read to rule out a legacy upgrade.
   * If we consult the other database, always reread the target afterward. */
  const readForOpen = async (keys: readonly string[]) => {
    const saved = await store.read(keys);
    if (!legacyStore || saved.get(NAME) !== undefined) return { saved, legacy: undefined };
    const previous = (await legacyStore.read([LEGACY_REVIEW_LIBRARY])).get(LEGACY_REVIEW_LIBRARY);
    return { saved: undefined, legacy: previous === LEGACY_TOMBSTONE ? undefined : previous };
  };
  const session = createReviewVaultSession();
  let baseline: string | undefined;
  let ready = false;
  let ownsNativeSources = false;
  let sources: ReturnType<typeof createReviewNativeSourceStore> | null = null;
  let pendingNativeUpgrade: { previous: string; next: string } | null = null;
  let activeNativeExport: AbortController | null = null;
  const nativeReaders = new Set<AbortController>();
  const cancelNativeReaders = () => {
    const cancelled = nativeReaders.size > 0;
    for (const reader of nativeReaders) reader.abort();
    nativeReaders.clear();
    return { cancelled };
  };
  let accessGeneration = 0;
  let tail = Promise.resolve();
  let pendingSetup: {
    expected: Map<string, string | undefined>;
    changes: Map<string, string | undefined>;
    value: string;
  } | null = null;
  let pendingWrite: { value: string; ciphertext: string } | null = null;
  const serialized = <T>(operation: () => Promise<T>) => {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const requireReady = () => {
    if (!ready || session.getStatus() !== "unlocked" || baseline === undefined)
      throw new Error("Unlock and verify the saved review library first.");
  };
  const captureAccessCheck = () => {
    requireReady();
    const generation = accessGeneration;
    const checkSession = session.captureAccessCheck();
    return () => {
      if (generation !== accessGeneration)
        throw new DOMException("Prepared backup access was revoked.", "AbortError");
      requireReady();
      checkSession();
    };
  };
  const clear = () => {
    accessGeneration++;
    activeNativeExport?.abort();
    cancelNativeReaders();
    sources?.close();
    sources = null;
    ownsNativeSources = false;
    pendingNativeUpgrade = null;
    ready = false;
    baseline = undefined;
    pendingSetup = null;
    pendingWrite = null;
    resetDrafts();
    session.lock();
  };
  const {
    reset: resetDrafts,
    readBackupRecordsInsideQueue,
    ...drafts
  } = createReviewDraftJournal(session, store, serialized, requireReady, NAME, async (value) => {
    requireReady();
    if (pendingWrite || (await session.openRecord(NAME, baseline!)) !== value)
      throw new ReviewWriteConflict();
    return baseline!;
  });
  const bindSources = () => {
    sources?.close();
    sources = createReviewNativeSourceStore(session, store, {
      key: NAME,
      verifiedBaseline: () => {
        requireReady();
        return baseline!;
      },
    });
    return sources;
  };
  const sourceAccess = () => {
    requireReady();
    if (pendingNativeUpgrade || pendingWrite || !ownsNativeSources || !sources)
      throw new Error(
        "Confirm native backup ownership and any pending review save before continuing.",
      );
    return sources;
  };
  const sourceAction = <T>(operation: (source: NonNullable<typeof sources>) => Promise<T>) =>
    serialized(() => operation(sourceAccess()));
  const assertNoUnownedSources = async () => {
    if (
      store.listKeys &&
      (await store.listKeys(reviewNativeSourcePrefix(session.getHeader().vaultId))).length
    )
      throw new Error(
        "Native backup evidence exists without its library ownership record. Keep this browser profile and original files for recovery; nothing was replaced.",
      );
  };

  const enableNativeSources = () =>
    serialized(async () => {
      requireReady();
      if (pendingWrite || drafts.hasPending())
        throw new Error(
          "Confirm or recover unfinished review saves before enabling native backups.",
        );
      if (!store.listKeys)
        throw new Error("This storage adapter cannot retain native backup originals.");
      if (ownsNativeSources) return { enabled: true as const };
      if (!pendingNativeUpgrade) {
        await assertNoUnownedSources();
        const details = await session.openRecordDetails(NAME, baseline!);
        if (details.nativeSources) throw new ReviewWriteConflict();
        const next = await session.sealRecord(NAME, details.value, { nativeSources: true });
        const verified = await session.openRecordDetails(NAME, next);
        if (!verified.nativeSources || verified.value !== details.value)
          throw new Error("Native ownership verification failed.");
        pendingNativeUpgrade = { previous: baseline!, next };
      }
      const held = pendingNativeUpgrade;
      const actual = await store.read([NAME]);
      if (actual.get(NAME) !== held.next)
        await store.commit(new Map([[NAME, held.previous]]), new Map([[NAME, held.next]]));
      const confirmed = await store.read([NAME]);
      if (confirmed.get(NAME) !== held.next) throw new ReviewWriteConflict();
      baseline = held.next;
      ownsNativeSources = true;
      pendingNativeUpgrade = null;
      bindSources();
      return { enabled: true as const };
    });

  return {
    /** A revocable trusted-page check, not a key or transferable unlock grant.
     * Even a refused lock revokes prepared downloads from the prior generation. */
    captureAccessCheck,
    drafts: {
      ...drafts,
      // Both plaintext and legacy-encrypted "Backup all" use this public
      // snapshot. Neither format can represent an owned native source graph.
      // Native export uses the private queued collector, never this facade.
      readBackupSnapshot: () =>
        serialized(async () => {
          requireReady();
          const refuseNative = () => {
            throw new Error(
              "This legacy backup would omit native recovery data. Keep the vault and original files; use a complete native encrypted backup. Nothing was downloaded.",
            );
          };
          if (ownsNativeSources || pendingNativeUpgrade) refuseNative();
          const snapshot = await readBackupRecordsInsideQueue();
          const { details } = snapshot;
          if (details.nativeSources) refuseNative();
          await assertNoUnownedSources();
          return { library: details.value, drafts: snapshot.drafts };
        }),
    },
    /** Complete native export. Freeze click-time memory before joining the queue. */
    async exportNativeLibrary(
      memory: ReviewLibrarySnapshot,
      fields: ReviewFieldDraft[],
      options: {
        signal?: AbortSignal;
        extensionVersion: string;
      },
    ) {
      requireReady();
      if (activeNativeExport)
        throw new Error("A native backup is already being prepared. Cancel or finish it first.");
      if (options.signal?.aborted)
        throw new DOMException("The operation was aborted.", "AbortError");
      // Freeze the click-time view in the same spelling used by native
      // records. Keep its immutable text through the queue, not another
      // complete graph of every caption alongside the serialized version.
      let held = serializeReviewLibrary(nativeExportInput(memory));
      const fieldCopy = structuredClone(fields);
      const extensionVersion = options.extensionVersion;
      const signal = options.signal;
      const exportedAt = new Date().toISOString();
      const abort = new AbortController();
      const cancel = () => abort.abort();
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
      activeNativeExport = abort;
      try {
        return await serialized(async () => {
          requireReady();
          abort.signal.throwIfAborted();
          if (pendingNativeUpgrade || sources?.hasPending() || drafts.hasPending())
            throw new Error(
              "Confirm or recover pending native and draft saves before preparing a complete backup. Keep unfinished editors and original files open.",
            );
          const snapshot = await readBackupRecordsInsideQueue(
            [...KEYS, nativeExportRevisionKey(session)],
            true,
            abort.signal,
            baseline,
          );
          abort.signal.throwIfAborted();
          const exporting = exportCollectedReviewLibrary(
            session,
            store,
            reviewVaultRecordKeys,
            snapshot,
            held,
            fieldCopy,
            pendingWrite?.value,
            { signal: abort.signal, extensionVersion, exportedAt },
          );
          // The exporter owns the click-time text from this point.
          held = "";
          return exporting;
        });
      } finally {
        cancel();
        signal?.removeEventListener("abort", cancel);
        if (activeNativeExport === abort) activeNativeExport = null;
      }
    },
    // This cancellation deliberately bypasses the serialized storage queue.
    cancelNativeExport() {
      const active = activeNativeExport;
      active?.abort();
      return { cancelled: active !== null };
    },
    cancelNativeReaders,
    /** Internal integration surface. No UI triggers the irreversible-to-old-
     * clients ownership upgrade until complete native backup export is mounted. */
    nativeSources: {
      async openReviewReader(
        id: string,
        options: Omit<
          Parameters<typeof openRetainedReviewReader>[1],
          "assertAvailable" | "onClose"
        > & { sourcePath?: readonly number[]; uploadPosition?: number } = {},
      ) {
        const path = nativeSourcePath(options.sourcePath);
        const uploadPosition = options.uploadPosition;
        if (
          uploadPosition !== undefined &&
          (!Number.isSafeInteger(uploadPosition) || uploadPosition < 0)
        )
          throw new Error("Choose a valid older-backup position.");
        const assertAvailable = captureAccessCheck();
        const abort = new AbortController();
        const cancel = () => abort.abort();
        const cleanup = () => {
          options.signal?.removeEventListener("abort", cancel);
          nativeReaders.delete(abort);
        };
        abort.signal.addEventListener("abort", cleanup, { once: true });
        const check = () => {
          abort.signal.throwIfAborted();
          assertAvailable();
        };
        nativeReaders.add(abort);
        options.signal?.addEventListener("abort", cancel, { once: true });
        if (options.signal?.aborted) cancel();
        let source: Awaited<ReturnType<typeof openReviewNativePath>> | undefined;
        let openingFailed = false;
        const opening = (async () => {
          try {
            const root = await sourceAction((repo) => {
              check();
              return repo.open(id, { signal: abort.signal });
            });
            source = await openReviewNativePath(root, id, path, {
              signal: abort.signal,
              assertAvailable: check,
            });
            check();
            const owned = source;
            const input =
              uploadPosition === undefined
                ? source
                : {
                    format: "older-backup" as const,
                    reviewRecordCount: 1,
                    async readReviewRecord(position: number) {
                      check();
                      if (position !== 0) throw new Error("Choose the opened older backup.");
                      const original = await owned.readOriginal(uploadPosition);
                      check();
                      return { name: "review:older-backup", text: original.text };
                    },
                    verifyAccess: owned.verifyAccess,
                    close: owned.close,
                  };
            const reader = await openRetainedReviewReader(input, {
              ...options,
              signal: abort.signal,
              assertAvailable: check,
              onClose: cleanup,
            });
            check();
            return Object.freeze({
              ...reader,
              sourceId: source.sourceId,
              sourcePath: source.sourcePath,
              uploadPosition,
              get olderFingerprint() {
                check();
                return reader.olderFingerprint;
              },
              get sourceCount() {
                check();
                return uploadPosition === undefined ? source!.sourceCount : 0;
              },
              get uploadCount() {
                check();
                return uploadPosition === undefined ? source!.uploadCount : 0;
              },
              async readUploads(start: number) {
                try {
                  check();
                  const result = await source!.readUploads(start);
                  check();
                  return result;
                } catch (error) {
                  cancel();
                  reader.close();
                  throw error;
                }
              },
              async readOriginal(position: number) {
                try {
                  check();
                  const result = await source!.readOriginal(position);
                  check();
                  return result;
                } catch (error) {
                  cancel();
                  reader.close();
                  throw error;
                }
              },
              async readSources(start: number) {
                try {
                  check();
                  const result = await source!.readSources(start);
                  check();
                  return result;
                } catch (error) {
                  cancel();
                  reader.close();
                  throw error;
                }
              },
              get reviewItemCount() {
                check();
                return reader.reviewItemCount;
              },
              get documentCount(): number {
                check();
                return uploadPosition === undefined ? source!.documentCount : 0;
              },
              async previewDocument(position: number) {
                try {
                  check();
                  if (
                    uploadPosition !== undefined ||
                    !Number.isSafeInteger(position) ||
                    position < 0 ||
                    position >= source!.documentCount
                  )
                    throw new Error("Choose a valid meeting position.");
                  const original: unknown = await source!.readDocument(position);
                  check();
                  const parsed = importV2Document(original);
                  if (!parsed.ok)
                    throw new Error(
                      "This retained meeting could not be verified. Nothing was applied or deleted.",
                    );
                  const preview = nativeDocumentPreview(parsed.document, position);
                  await source!.verifyAccess();
                  check();
                  return preview;
                } catch (error) {
                  cancel();
                  reader.close();
                  throw error;
                }
              },
              close: () => {
                cancel();
                reader.close();
                cleanup();
              },
            });
          } catch (error) {
            openingFailed = true;
            cancel();
            source?.close();
            cleanup();
            throw error;
          }
        })();
        // Cancellation settles the caller even while a queued IDB read has not
        // returned. The opening task keeps its own checks/cleanup, so a late
        // source cannot create a worker or revive the cancelled capability.
        return new Promise<Awaited<typeof opening>>((resolve, reject) => {
          const cancelled = () => {
            if (!openingFailed) reject(abort.signal.reason);
          };
          abort.signal.addEventListener("abort", cancelled, { once: true });
          if (abort.signal.aborted) cancelled();
          void opening.then(
            (value) => {
              abort.signal.removeEventListener("abort", cancelled);
              resolve(value);
            },
            (error) => {
              abort.signal.removeEventListener("abort", cancelled);
              reject(error);
            },
          );
        });
      },
      async prepareReviews(
        current: ReviewLibrarySnapshot,
        selection: NativeReviewSelection,
        options: {
          signal?: AbortSignal;
          createWorker?: Parameters<typeof openRetainedReviewReader>[1]["createWorker"];
        } = {},
      ) {
        const access = captureAccessCheck();
        const held = structuredClone(current),
          picked = structuredClone(selection);
        const check = () => {
          options.signal?.throwIfAborted();
          access();
        };
        check();
        const reader = await this.openReviewReader(picked.sourceId, {
          ...options,
          sourcePath: picked.sourcePath,
          uploadPosition: picked.uploadPosition,
        });
        try {
          const prepared = await prepareNativeReviewCopies(
            held,
            { ...picked, sourceId: reader.sourceId },
            reader,
            {
              assertAvailable: check,
              signal: options.signal,
            },
          );
          check();
          return { ...prepared, assertAvailable: check };
        } finally {
          reader.close();
        }
      },
      prepareMeetings(
        current: ReviewLibrarySnapshot,
        selection: NativeMeetingSelection,
        options: { signal?: AbortSignal } = {},
      ) {
        const assertAvailable = captureAccessCheck();
        const held = structuredClone(current),
          picked = structuredClone(selection);
        const signal = options.signal;
        const check = () => {
          signal?.throwIfAborted();
          assertAvailable();
        };
        return sourceAction(async (repo) => {
          check();
          const path = nativeSourcePath(picked.sourcePath);
          const root = await repo.open(picked.sourceId, { signal });
          const reader = await openReviewNativePath(root, picked.sourceId, path, {
            signal,
            assertAvailable: check,
          });
          try {
            const prepared = await prepareNativeMeetingCopies(
              held,
              { ...picked, sourceId: reader.sourceId },
              reader,
              {
                assertAvailable: check,
                signal,
              },
            );
            check();
            return { ...prepared, assertAvailable: check };
          } finally {
            reader.close();
          }
        });
      },
      enabled: () => ownsNativeSources,
      hasPending: () => pendingNativeUpgrade !== null || sources?.hasPending() === true,
      enable: enableNativeSources,
      cancelEnable: () =>
        serialized(async () => {
          requireReady();
          if (!pendingNativeUpgrade) return { cancelled: false };
          const actual = await store.read([NAME]);
          if (actual.get(NAME) === pendingNativeUpgrade.next)
            throw new Error(
              "Native ownership already reached storage. Confirm the same upgrade before locking; it was not undone.",
            );
          pendingNativeUpgrade = null;
          return { cancelled: true };
        }),
      begin: (source: NativeLibrarySource) => {
        const copy = structuredClone(source);
        return sourceAction((repo) => repo.begin(copy));
      },
      appendMany: (id: string, position: number, chunks: NativeLibraryChunk[]) => {
        const copy = structuredClone(chunks);
        return sourceAction((repo) => repo.appendMany(id, position, copy));
      },
      commit: (id: string, options: { signal?: AbortSignal } = {}) =>
        sourceAction((repo) => repo.commit(id, options)),
      list: () => sourceAction((repo) => repo.list()),
      retryPending: () => sourceAction((repo) => repo.retryPending()),
      exportRecords: (
        visit: (record: unknown) => Promise<void>,
        options: { signal?: AbortSignal } = {},
      ) => sourceAction((repo) => repo.exportRecords(visit, options)),
      /** Explicitly stop waiting; saved pieces remain. No rollback/save claim. */
      releasePending: () =>
        serialized(async () => {
          const current = sourceAccess();
          if (!current.hasPending()) return { released: false, savedPiecesRetained: true };
          bindSources();
          return { released: true, savedPiecesRetained: true };
        }),
    },
    inspect: () =>
      serialized(async () => {
        const { saved, legacy } = await readForOpen(KEYS);
        if (legacy !== undefined) {
          // Encrypted v1 data upgrades on its first unlock (it needs the key).
          // A plaintext library has no key and is copied exactly now.
          if (isEncryptedRecord(legacy)) {
            const retained = await legacyStore!.read([
              `${LEGACY_REVIEW_LIBRARY}:before-local-vault-v1`,
              `${LEGACY_REVIEW_LIBRARY}:before-version-history-v2`,
            ]);
            return {
              mode: "locked" as const,
              existing: true,
              retainedPlaintext: [...retained.values()].some((value) => value !== undefined),
              formatUpgradePending: true,
            };
          }
          await migratePlaintextReviews(legacyStore!, store);
        }
        const records = saved ?? (await store.read(KEYS));
        const raw = records.get(NAME);
        const retainedPlaintext =
          records.get(SOURCE) !== undefined || records.get(LEGACY) !== undefined;
        if (raw !== undefined) {
          if (isEncryptedRecord(raw))
            return { mode: "locked" as const, existing: true, retainedPlaintext };
          inspectReviewStorageRecord(raw);
        }
        if (
          records.get(SOURCE) !== undefined ||
          records.get(SOURCE_ENCRYPTED) !== undefined ||
          records.get(LEGACY_ENCRYPTED) !== undefined ||
          (store.listKeys && (await store.listKeys("minutes-review-native:")).length > 0)
        )
          throw new Error(
            "Retained vault evidence exists without its current encrypted library. Keep this browser profile for recovery.",
          );
        return { mode: "setup" as const, existing: raw !== undefined, retainedPlaintext };
      }),
    getStatus: session.getStatus,
    /** Read-only backup of a caller-snapshotted library, even when that tab's
     * newest edits failed to save. Never acknowledge it as a successful save. */
    sealBackup: (raw: string) =>
      serialized(async () => {
        requireReady();
        if (ownsNativeSources || pendingNativeUpgrade)
          throw new Error(
            "This library owns native backup originals. A legacy JSON backup would omit them. Use a compatible complete native backup workflow; nothing was downloaded.",
          );
        // A stale tab may still hold the pre-upgrade envelope in memory. Its
        // older baseline must not authorize omission of newly saved originals.
        await assertNoUnownedSources();
        const file = await session.sealBackup(raw);
        await assertNoUnownedSources();
        return file;
      }),
    sealOriginal: (raw: string) =>
      serialized(async () => {
        requireReady();
        return session.sealOriginal(raw);
      }),
    readOriginal: (kind: "migration" | "legacy") =>
      serialized(async () => {
        requireReady();
        if (kind !== "migration" && kind !== "legacy")
          throw new Error("Unsupported original copy.");
        const name = kind === "migration" ? SOURCE : LEGACY;
        const encryptedName = kind === "migration" ? SOURCE_ENCRYPTED : LEGACY_ENCRYPTED;
        const records = await store.read([name, encryptedName]);
        const encrypted = records.get(encryptedName);
        if (encrypted === undefined) {
          if (records.get(name) !== undefined)
            throw new Error(
              "The encrypted original is missing. Keep all browser data for recovery.",
            );
          return null;
        }
        // Only the independently authenticated encrypted original supplies data;
        // a current-library cache or retained plaintext is never a fallback.
        return session.openRecord(name, encrypted);
      }),
    getState: () =>
      pendingSetup
        ? "setup-pending"
        : pendingNativeUpgrade
          ? "native-upgrade-pending"
          : pendingWrite
            ? "unconfirmed-write"
            : ready
              ? "ready"
              : "locked",
    /** Caller must independently guard dirty editors before requesting lock. */
    lock: () => {
      accessGeneration++;
      activeNativeExport?.abort();
      cancelNativeReaders();
      return serialized(async () => {
        if (
          pendingSetup ||
          pendingWrite ||
          pendingNativeUpgrade ||
          sources?.hasPending() ||
          drafts.hasPending()
        )
          throw new Error("Finish or recover the unconfirmed review operation before locking.");
        clear();
      });
    },
    cancelSetup: () =>
      serialized(async () => {
        if (!pendingSetup) return;
        const actual = await store.read([NAME]);
        if (actual.get(NAME) === pendingSetup.changes.get(NAME))
          throw new Error(
            "The encrypted setup already reached storage. Confirm it before locking.",
          );
        clear();
      }),
    prepareSetup: (passphrase: string, emptyLibrary: string, expectEmpty = false) =>
      serialized(async () => {
        if (session.getStatus() !== "locked")
          throw new Error("Lock the current review vault before setup.");
        const expected = await store.read(KEYS);
        // First-run setup must not adopt data that arrived while the user
        // was typing. Later changes are guarded by commitSetup's exact CAS.
        if (expectEmpty && KEYS.some((key) => expected.get(key) !== undefined))
          throw new ReviewWriteConflict();
        const source = expected.get(NAME);
        if (
          expected.get(SOURCE) !== undefined ||
          expected.get(SOURCE_ENCRYPTED) !== undefined ||
          expected.get(LEGACY_ENCRYPTED) !== undefined ||
          (store.listKeys && (await store.listKeys("minutes-review-native:")).length > 0)
        )
          throw new Error(
            "Retained vault evidence already exists. Unlock or recover it; nothing was overwritten.",
          );
        const value = source ?? emptyLibrary;
        inspectReviewStorageRecord(value);
        const legacy = expected.get(LEGACY);
        if (legacy !== undefined) inspectReviewStorageRecord(legacy);
        try {
          const setup = await session.create(passphrase);
          const encrypted = await session.sealRecord(NAME, value);
          if ((await session.openRecord(NAME, encrypted)) !== value)
            throw Error("Review verification failed.");
          const changes = new Map<string, string | undefined>([[NAME, encrypted]]);
          if (source !== undefined) {
            const copy = await session.sealRecord(SOURCE, source);
            if ((await session.openRecord(SOURCE, copy)) !== source)
              throw Error("Source verification failed.");
            changes.set(SOURCE, source);
            changes.set(SOURCE_ENCRYPTED, copy);
          }
          if (legacy !== undefined) {
            const copy = await session.sealRecord(LEGACY, legacy);
            if ((await session.openRecord(LEGACY, copy)) !== legacy)
              throw Error("Legacy verification failed.");
            changes.set(LEGACY_ENCRYPTED, copy);
          }
          pendingSetup = { expected, changes, value };
          return { ...setup, retainedPlaintext: source !== undefined || legacy !== undefined };
        } catch (error) {
          clear();
          throw error;
        }
      }),
    /** Only call after the UI has explicitly confirmed the recovery key is saved.
     * A failed/ambiguous commit retains this exact ciphertext for safe retry. */
    commitSetup: () =>
      serialized(async () => {
        if (!pendingSetup) throw new Error("No verified vault setup is waiting for confirmation.");
        const pending = pendingSetup;
        const actual = await store.read(KEYS);
        const committed = [...pending.expected].every(
          ([key, previous]) =>
            actual.get(key) === (pending.changes.has(key) ? pending.changes.get(key) : previous),
        );
        if (!committed) await store.commit(pending.expected, pending.changes);
        baseline = pending.changes.get(NAME);
        ready = true;
        pendingSetup = null;
        return pending.value;
      }),
    unlock: (credential: string, method: ReviewVaultCredential = "passphrase") =>
      serialized(async () => {
        if (session.getStatus() !== "locked")
          throw new Error("Lock this tab before reopening its saved vault.");
        const { saved, legacy } = await readForOpen([NAME]);
        // The first unlock of a v1 vault copies it to v2 before anything else
        // reads it. Failure leaves both databases as they were and stays locked.
        if (legacy !== undefined && isEncryptedRecord(legacy))
          await migrateEncryptedReviews(legacyStore!, store, credential, method);
        const values = saved ?? (await store.read([NAME]));
        const raw = values.get(NAME);
        if (raw === undefined)
          throw new Error("The saved vault is missing. No empty replacement was created.");
        try {
          await session.unlock(encryptedHeader(raw), credential, method);
          const details = await session.openRecordDetails(NAME, raw);
          const value = details.value;
          baseline = raw;
          ready = true;
          ownsNativeSources = details.nativeSources;
          if (ownsNativeSources) await bindSources().list();
          else await assertNoUnownedSources();
          return value;
        } catch (error) {
          clear();
          throw error;
        }
      }),
    write: (value: string) =>
      serialized(async () => {
        requireReady();
        if (pendingNativeUpgrade || sources?.hasPending())
          throw new Error(
            "Confirm or release the pending native backup operation before saving review changes.",
          );
        const { sourceVersion } = inspectReviewStorageRecord(value);
        if (sourceVersion !== 3 && sourceVersion !== 4)
          throw new Error("Older review data cannot replace saved version history.");
        if (pendingWrite && pendingWrite.value !== value)
          throw new Error(
            "Retry or recover the exact unconfirmed review before saving newer changes.",
          );
        if (!pendingWrite) {
          const ciphertext = await session.sealRecord(NAME, value, {
            nativeSources: ownsNativeSources,
            verifyWrite: true,
          });
          pendingWrite = { value, ciphertext };
        }
        const next = pendingWrite.ciphertext;
        const actual = await store.read([NAME]);
        if (actual.get(NAME) !== next)
          await store.commit(new Map([[NAME, baseline]]), new Map([[NAME, next]]));
        baseline = next;
        pendingWrite = null;
        return sourceVersion;
      }),
    /** True while the format-v1 database is retained after an upgrade. */
    previousFormatRetained: () =>
      serialized(
        async () =>
          (await store.read([REVIEW_MIGRATED_FROM])).get(REVIEW_MIGRATED_FROM) !== undefined,
      ),
    /** Explicit, verified cleanup of the format-v1 database after an upgrade.
     * Refuses if anything changed it since the upgrade read it (an older
     * website tab, for example). One transaction replaces its library with a
     * tombstone, so an older build fails closed, and removes the rest. */
    removePreviousFormatCopy: () =>
      serialized(async () => {
        requireReady();
        const raw = (await store.read([REVIEW_MIGRATED_FROM])).get(REVIEW_MIGRATED_FROM);
        const from = parseMigratedFrom(raw);
        if (!from || !legacyStore?.readAll) return { removed: 0 };
        const records = await legacyStore.readAll();
        const done = records.size === 1 && records.get(LEGACY_REVIEW_LIBRARY) === LEGACY_TOMBSTONE;
        if (!done) {
          if ((await digestRecords(records)) !== from.digest)
            throw new Error(
              "The previous-format copy changed after this upgrade, possibly in an older Minutes tab. Both copies are kept and nothing was removed.",
            );
          // The current library must still verify before any v1 copy goes.
          if ((await session.openRecord(NAME, baseline!)) === undefined)
            throw new ReviewWriteConflict();
          const changes = new Map<string, string | undefined>(
            [...records.keys()].map((name) => [name, undefined]),
          );
          changes.set(LEGACY_REVIEW_LIBRARY, LEGACY_TOMBSTONE);
          await legacyStore.commit(records, changes);
        }
        await store.commit(
          new Map([[REVIEW_MIGRATED_FROM, raw]]),
          new Map([[REVIEW_MIGRATED_FROM, undefined]]),
        );
        return { removed: done ? 0 : records.size };
      }),
    /** Explicit action only. Verify all owned plaintext copies against their
     * encrypted counterparts before atomically deleting those exact copies. */
    removeVerifiedPlaintextCopies: () =>
      serialized(async () => {
        requireReady();
        if (pendingWrite || pendingNativeUpgrade || sources?.hasPending())
          throw new Error(
            "Confirm or recover the pending review write before removing retained sources.",
          );
        const expected = await store.read(KEYS);
        if (expected.get(NAME) !== baseline) throw new ReviewWriteConflict();
        const changes = new Map<string, string | undefined>();
        const source = expected.get(SOURCE);
        if (source !== undefined) {
          const encrypted = expected.get(SOURCE_ENCRYPTED);
          if (encrypted === undefined || (await session.openRecord(SOURCE, encrypted)) !== source)
            throw new Error(
              "The retained original does not match its encrypted copy. Nothing was deleted.",
            );
          changes.set(SOURCE, undefined);
        }
        const legacy = expected.get(LEGACY);
        if (legacy !== undefined) {
          const encrypted = expected.get(LEGACY_ENCRYPTED);
          if (encrypted === undefined || (await session.openRecord(LEGACY, encrypted)) !== legacy)
            throw new Error(
              "The older review backup does not match its encrypted copy. Nothing was deleted.",
            );
          changes.set(LEGACY, undefined);
        }
        if (changes.size) await store.commit(expected, changes);
        return { removed: changes.size };
      }),
  };
}
