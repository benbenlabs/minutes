import type { createReviewVaultSession } from "./review-vault.ts";
import type { ReviewVaultRecordStore } from "./review-vault-record-store.ts";
import type { ReviewLibrarySnapshot } from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import { inspectReviewStorageRecord } from "./review-storage-record.ts";
import { collectSerializedReviewRecords, matchingNativeView } from "./review-native-collection.ts";
import { canIsolateNativeStep } from "./review-native-step-client.ts";
import {
  createReviewNativeSourceStore,
  reviewNativeSourcePrefix,
} from "./review-native-source-store.ts";
import { NATIVE_SOURCE_REVISION } from "./review-native-source-record.ts";
import { nativeReviewEvidence as E } from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";

type Session = ReturnType<typeof createReviewVaultSession>;
type Keys = {
  current: string;
  retainedSource: string;
  encryptedSource: string;
  legacy: string;
  encryptedLegacy: string;
};
export const nativeExportRevisionKey = (session: Session) =>
  `${reviewNativeSourcePrefix(session.getHeader().vaultId)}${NATIVE_SOURCE_REVISION}`;

function state(raw: string): ReviewLibrarySnapshot {
  return inspectReviewStorageRecord(raw).record.state;
}

/** Repository-owned operation, never a direct UI API. Snapshot records must come
 * from one IDB transaction including the native revision. The source stream is
 * pinned to that exact revision until the actual verified file is returned.
 * Nothing is written, acknowledged as saved, merged into a review or downloaded. */
export async function exportCollectedReviewLibrary(
  session: Session,
  store: ReviewVaultRecordStore,
  keys: Keys,
  snapshot: {
    drafts: ReviewDraftRecovery[];
    details: Awaited<ReturnType<Session["openRecordDetails"]>>;
    records: Map<string, string | undefined>;
  },
  memoryRaw: string,
  fields: ReviewFieldDraft[],
  pendingLibrary: string | undefined,
  options: { signal: AbortSignal; exportedAt: string; extensionVersion: string },
): Promise<Blob> {
  const access = session.captureAccessCheck();
  const check = () => {
    access();
    options.signal.throwIfAborted();
  };
  check();
  const baseline = snapshot.records.get(keys.current);
  if (baseline === undefined) throw new ReviewWriteConflict();
  const revisionKey = nativeExportRevisionKey(session);
  if (![...Object.values(keys), revisionKey].every((name) => snapshot.records.has(name)))
    throw new ReviewWriteConflict();
  const revision = snapshot.records.get(revisionKey);
  // The queued journal authenticated this exact transaction before handoff.
  const { details } = snapshot;
  const prefix = reviewNativeSourcePrefix(session.getHeader().vaultId);
  const noOrphans = async () => {
    check();
    if (!store.listKeys) throw new Error("Storage cannot enumerate retained backup evidence.");
    if (!details.nativeSources && (await store.listKeys(prefix, { firstOnly: true })).length)
      throw new Error(
        "Native evidence exists without its ownership record. Keep all browser data; no complete backup was produced.",
      );
    check();
  };
  const verifySnapshot = async () => {
    check();
    const current = await store.read([keys.current, revisionKey]);
    if (current.get(keys.current) !== baseline || current.get(revisionKey) !== revision)
      throw new ReviewWriteConflict();
    await noOrphans();
  };
  await noOrphans();
  const sources = createReviewNativeSourceStore(session, store, {
    key: keys.current,
    verifiedBaseline: () => baseline,
  });
  try {
    const originals: { kind: "migration" | "legacy"; raw: string }[] = [];
    for (const [kind, name, encryptedName] of [
      ["migration", keys.retainedSource, keys.encryptedSource],
      ["legacy", keys.legacy, keys.encryptedLegacy],
    ] as const) {
      check();
      const encrypted = snapshot.records.get(encryptedName);
      if (encrypted === undefined) {
        if (snapshot.records.get(name) !== undefined)
          throw new Error(
            "An encrypted original is missing. Keep this browser profile; no partial backup was produced.",
          );
      } else originals.push({ kind, raw: await session.openRecord(name, encrypted, options) });
    }
    // Ordinary saved views can use independent, short-lived heaps. Keep the
    // general traversal for evidence, pending edits, drafts and every source
    // graph. Both guard rereads and namespace checks stay inside the queue.
    if (
      canIsolateNativeStep(memoryRaw.length) &&
      !details.nativeSources &&
      revision === undefined &&
      !originals.length &&
      !snapshot.drafts.length &&
      pendingLibrary === undefined &&
      matchingNativeView(memoryRaw, details.value)
    ) {
      const file = await session.sealIsolatedNativeSnapshot(
        {
          memory: memoryRaw,
          saved: details.value,
          fields,
          exportedAt: options.exportedAt,
          extensionVersion: options.extensionVersion,
        },
        options.signal,
        verifySnapshot,
      );
      if (file) return file;
    }
    let reviewRecords: ReturnType<typeof collectSerializedReviewRecords> | null =
      collectSerializedReviewRecords(
        memoryRaw,
        fields,
        { library: details.value, drafts: snapshot.drafts },
        originals,
        pendingLibrary,
      );
    memoryRaw = "";
    details.value = "";
    pendingLibrary = undefined;
    // Union only same-file upload pieces, never captions/meeting identities.
    // Each view's original evidence mapping remains in the exact review record.
    // Do not impose the old aggregate E snapshot limit on independent files.
    type Upload = Awaited<ReturnType<typeof E.prepareSourceUpload>>;
    const uploads = new Map<string, Upload>();
    const indexUploads = async (view: ReviewLibrarySnapshot) => {
      for (const upload of view.reviewEvidence?.uploads ?? []) {
        check();
        const old = uploads.get(upload.descriptor.id);
        if (old) {
          const merged = await E.mergeSnapshots(
            { formatVersion: 1, uploads: [old] },
            { formatVersion: 1, uploads: [upload] },
            { inspectV2Document: importV2Document },
          );
          uploads.set(upload.descriptor.id, merged.uploads[0]!);
        } else {
          await E.verifyUpload(upload, { inspectV2Document: importV2Document });
          uploads.set(upload.descriptor.id, upload);
        }
      }
    };
    let sourceConflict = false;
    const file = await session
      .sealNativeLibrary(
        {
          exportedAt: options.exportedAt,
          extensionVersion: options.extensionVersion,
          // The catalog consumes documents before evidence. Keep only one
          // parsed view at a time, without merging equal meeting positions.
          documents: (async function* () {
            if (!reviewRecords) throw new ReviewWriteConflict();
            for (const view of reviewRecords.views(options.signal)) {
              check();
              await indexUploads(view);
              yield view.document;
              for (const entry of view.archives) {
                check();
                yield entry.document;
              }
            }
          })(),
          evidence: {
            exportUploads: async (visit) => {
              for (const original of originals) {
                check();
                await indexUploads(state(original.raw));
              }
              try {
                for (const [id, upload] of uploads) {
                  check();
                  await visit(upload);
                  uploads.delete(id);
                }
              } finally {
                uploads.clear();
              }
            },
          },
          sources: {
            exportRecords: async (visit, flags) => {
              try {
                // Older authenticated records without native ownership cannot
                // contain a source graph. Verify absence against the actual
                // namespace and both guards, rather than repeatedly loading
                // the entire encrypted library to enumerate an empty index.
                if (!details.nativeSources && revision === undefined) {
                  flags.signal.throwIfAborted();
                  await verifySnapshot();
                  flags.signal.throwIfAborted();
                  return;
                }
                await sources.exportRecords(visit, {
                  signal: flags.signal,
                  expectedRevision: { ciphertext: revision },
                });
              } catch (error) {
                // Preserve only our trusted adapter's conflict classification.
                // The transport still sanitizes arbitrary callback failures.
                sourceConflict =
                  error instanceof ReviewWriteConflict ||
                  (error instanceof Error &&
                    "code" in error &&
                    error.code === "library-source-conflict");
                throw error;
              }
            },
          },
          reviewRecords: {
            async exportRecords(visit, flags) {
              if (!reviewRecords) throw new ReviewWriteConflict();
              try {
                await reviewRecords.exportRecords(visit, flags);
              } finally {
                // The one-shot writer consumed every record before reopening
                // the sealed Blob. Keep revision guards, release plaintext.
                originals.length = 0;
                reviewRecords = null;
              }
            },
          },
        },
        { signal: options.signal },
      )
      .catch((error: unknown) => {
        check();
        if (sourceConflict) throw new ReviewWriteConflict();
        throw error;
      });
    await verifySnapshot();
    return file;
  } finally {
    sources.close();
  }
}
