import { nativeExportInput } from "./review-library.ts";
import {
  nativeVaultCore,
  nativeVaultBackup,
  nativeVaultBackupSet,
  nativeReviewEvidence,
  nativeVaultLibraryFile,
  nativeVaultLibraryCatalog,
  nativeTranscriptCore,
} from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";
import { recordByteLength } from "./review-vault-record-store.ts";
import {
  parseReviewBackup,
  parseCompleteReviewBackup,
  type ReviewBackupResult,
} from "./review-backup.ts";
import { prepareReviewVaultRecord } from "./review-storage-record.ts";
import { canIsolateNativeStep, runNativeStep } from "./review-native-step-client.ts";
import {
  validateNativeFrame,
  verifyNativeFile,
  type NativeSnapshot,
  type NativeStep,
} from "./review-native-steps.ts";
export { REVIEW_STATE_FORMATS } from "./review-native-steps.ts";
import { invalidReviewDraft, parseReviewDraftRecord } from "./review-draft-record.ts";
import { verifyReviewEvidence } from "./review-evidence.ts";
import {
  parseNativeSourceRecord,
  invalidNativeSourceRecord,
} from "./review-native-source-record.ts";
import type { TranscriptDocumentV2 } from "./caption-types.ts";

type NativeExportUpload = Awaited<ReturnType<typeof nativeReviewEvidence.prepareSourceUpload>>;
export type ReviewNativeExportInput = {
  documents: Iterable<TranscriptDocumentV2> | AsyncIterable<TranscriptDocumentV2>;
  evidence: {
    exportUploads: (
      visit: (upload: NativeExportUpload) => Promise<void>,
      options: { signal: AbortSignal },
    ) => Promise<void>;
  };
  sources: {
    exportRecords: (
      visit: (record: unknown) => Promise<void>,
      options: { signal: AbortSignal },
    ) => Promise<void>;
  };
  reviewRecords?: {
    exportRecords: (
      visit: (record: { name: string; text: string }) => Promise<void>,
      options: { signal: AbortSignal },
    ) => Promise<void>;
  };
  exportedAt: string;
  extensionVersion: string;
};

// Format v2 wrapper labels first; v1 labels stay readable (docs/FORMAT_V2.md).
export const NATIVE_SOURCE_RECORD_FORMATS = [
  "minutes-review-native-source-record",
  "sureminutes-review-native-source-record",
];
export const DRAFT_STATE_FORMATS = ["minutes-review-draft-state", "sureminutes-review-draft-state"];
export type ReviewVaultHeader = Awaited<ReturnType<typeof nativeVaultCore.createVault>>["header"];
export type ReviewVaultCredential = "passphrase" | "recovery";
export type ReviewVaultStatus = "locked" | "unlocking" | "unlocked";
export const REVIEW_VAULT_MAX_FILE_BYTES = nativeVaultBackupSet.MAX_FILE_BYTES;

function failure(
  code: "locked" | "already-unlocked" | "cancelled" | "invalid-record" | "invalid-backup",
) {
  const messages = {
    locked: "Unlock this tab's review vault before continuing.",
    "already-unlocked": "Lock this tab's current vault before opening another vault.",
    cancelled: "The vault operation was cancelled. Nothing was applied to your reviews.",
    "invalid-record":
      "This encrypted review could not be verified. Keep the original browser data and backups.",
    "invalid-backup": "This is not a verified Minutes library backup. Nothing was changed.",
  };
  return Object.assign(new Error(messages[code]), { code: `review-vault-${code}` });
}

/** Either generation's backup-set label (docs/FORMAT_V2.md). */
export const isBackupSetFormat = (format: unknown) =>
  format === nativeVaultBackupSet.FORMAT || format === nativeVaultBackupSet.LEGACY_FORMAT;

function checkedHeader(value: unknown): ReviewVaultHeader {
  // Canonical validation checks every field and bounds KDF work before use.
  nativeVaultCore.validateHeader(value as ReviewVaultHeader);
  return structuredClone(value as ReviewVaultHeader);
}

/** Untrusted format/header detection only. Opening must authenticate the entire
 * envelope before any record can hydrate. Never fall back to a plaintext copy. */
function inspectReviewEnvelope(raw: string) {
  if (raw.length > nativeVaultBackupSet.MAX_FILE_BYTES) throw failure("invalid-record");
  const bytes = recordByteLength(raw);
  if (bytes > nativeVaultBackupSet.MAX_FILE_BYTES) throw failure("invalid-record");
  try {
    const file = JSON.parse(raw.trim().replace(/^\uFEFF/, ""));
    if (isBackupSetFormat(file?.format))
      return { complete: true, header: checkedHeader(nativeVaultBackupSet.inspectHeader(raw)) };
    if (
      !nativeVaultBackup.isEnvelope(file?.format, file?.version) ||
      bytes > nativeVaultBackup.MAX_FILE_BYTES
    )
      throw failure("invalid-record");
    return { complete: false, header: checkedHeader(file.header) };
  } catch {
    throw failure("invalid-record");
  }
}

export function inspectReviewVaultHeader(raw: string): ReviewVaultHeader {
  return inspectReviewEnvelope(raw).header;
}

function checkedName(name: string) {
  if (
    typeof name !== "string" ||
    !name.length ||
    name.length > 1024 ||
    new TextDecoder().decode(new TextEncoder().encode(name)) !== name
  )
    throw failure("invalid-record");
}

/**
 * Per-tab, memory-only cryptography. A large native export can use private
 * one-shot dedicated workers. No storage, external requests or UI side effects.
 * The storage layer must commit ciphertext with an exact CAS and
 * must refuse to close/lock a dirty editor until its explicit recovery decision.
 * Lock cancels unfinished crypto; it does not claim to erase JS strings or undo
 * a previously committed write. Each tab/reload starts independently locked.
 */
export function createReviewVaultSession() {
  let generation = 0;
  let status: ReviewVaultStatus = "locked";
  let active: { header: ReviewVaultHeader; key: CryptoKey } | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ReviewVaultStatus) => {
    status = next;
    for (const listener of listeners) {
      // A view callback cannot turn a completed crypto transition into failure.
      try {
        listener();
      } catch {
        /* The subscriber owns its rendering errors. */
      }
    }
  };
  const current = (expected: number) => {
    if (generation !== expected) throw failure("cancelled");
  };
  const unlocked = () => {
    if (!active || status !== "unlocked") throw failure("locked");
    return { ...active, generation };
  };
  const beginUnlock = () => {
    if (status === "unlocked") throw failure("already-unlocked");
    active = null;
    const expected = ++generation;
    publish("unlocking");
    current(expected);
    return expected;
  };

  const isolatedStep = async (
    step: NativeStep,
    held: ReturnType<typeof unlocked>,
    signal: AbortSignal,
  ) => {
    current(held.generation);
    signal.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const changed = () => {
      if (generation !== held.generation || status !== "unlocked") cancel();
    };
    signal.addEventListener("abort", cancel, { once: true });
    listeners.add(changed);
    try {
      const result = await runNativeStep(step, held.header, held.key, controller.signal);
      current(held.generation);
      controller.signal.throwIfAborted();
      return result;
    } finally {
      listeners.delete(changed);
      signal.removeEventListener("abort", cancel);
    }
  };

  const readRecord = async (
    name: string,
    ciphertext: string,
    inspected: ReturnType<typeof inspectReviewEnvelope> | undefined,
    options: { signal?: AbortSignal } = {},
  ) => {
    const held = unlocked();
    options.signal?.throwIfAborted();
    checkedName(name);
    // A prepared read binds this inspection to the same immutable ciphertext.
    // Both readers independently validate and authenticate the entire file.
    const { complete } = inspected ?? inspectReviewEnvelope(ciphertext);
    // Only the transaction-scoped native read supplies both a one-shot
    // inspection and a signal. Do not change ordinary unlock or save paths.
    if (inspected && options.signal && canIsolateNativeStep(ciphertext.length)) {
      const opened = await isolatedStep(
        { kind: "open", name, ciphertext, complete },
        held,
        options.signal,
      );
      if (opened) {
        if (opened.kind !== "open") throw failure("invalid-record");
        return { value: opened.value, nativeSources: opened.nativeSources };
      }
    }
    const text = complete
      ? await nativeVaultBackupSet.openFileWithKey(ciphertext, held.header, held.key, options)
      : await nativeVaultBackup.openTextWithKey(ciphertext, held.header, held.key, options);
    current(held.generation);
    options.signal?.throwIfAborted();
    try {
      const details = await validateNativeFrame(text, name);
      current(held.generation);
      options.signal?.throwIfAborted();
      return details;
    } catch {
      current(held.generation);
      options.signal?.throwIfAborted();
      throw failure("invalid-record");
    }
  };

  const openRecordDetails = (
    name: string,
    ciphertext: string,
    options: { signal?: AbortSignal } = {},
  ) => readRecord(name, ciphertext, undefined, options);

  return {
    // Use the scope check's parse exactly once within the snapshot operation.
    // No cached plaintext, session key or successful authentication is shared.
    prepareRecordRead(ciphertext: string) {
      const expected = unlocked().generation;
      const inspected = inspectReviewEnvelope(ciphertext);
      let consumed = false;
      return {
        header: inspected.header,
        open: async (name: string, signal?: AbortSignal) => {
          current(expected);
          if (consumed) throw failure("cancelled");
          consumed = true;
          const exact = ciphertext;
          ciphertext = "";
          return readRecord(name, exact, inspected, { signal });
        },
      };
    },
    getStatus: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    lock() {
      ++generation;
      active = null;
      publish("locked");
    },
    async create(passphrase: string) {
      const expected = beginUnlock();
      let created: Awaited<ReturnType<typeof nativeVaultCore.createVault>> | undefined;
      try {
        created = await nativeVaultCore.createVault(passphrase);
        const key = await nativeVaultCore.importDataKey(created.dataKey);
        current(expected);
        active = { header: structuredClone(created.header), key };
        publish("unlocked");
        current(expected);
        // The caller must confirm/save the recovery key before committing setup.
        return { header: structuredClone(created.header), recoveryCode: created.recoveryCode };
      } catch (error) {
        if (generation === expected) {
          active = null;
          publish("locked");
        }
        throw error;
      } finally {
        created?.dataKey.fill(0);
      }
    },
    async unlock(
      header: unknown,
      credential: string,
      method: ReviewVaultCredential = "passphrase",
    ) {
      const expected = beginUnlock();
      let secret: Uint8Array<ArrayBuffer> | undefined;
      try {
        const verified = checkedHeader(header);
        if (method !== "passphrase" && method !== "recovery") throw failure("invalid-record");
        secret =
          method === "recovery"
            ? await nativeVaultCore.recover(verified, credential)
            : await nativeVaultCore.unlock(verified, credential);
        const key = await nativeVaultCore.importDataKey(secret);
        current(expected);
        active = { header: verified, key };
        publish("unlocked");
        current(expected);
      } catch (error) {
        if (generation === expected) {
          active = null;
          publish("locked");
        }
        throw error;
      } finally {
        secret?.fill(0);
      }
    },
    getHeader() {
      return structuredClone(unlocked().header);
    },
    /** A revocable capability fence, not a key export. Unlocking the same vault
     * later cannot revive a reader or write begun under an earlier generation. */
    captureAccessCheck() {
      const expected = unlocked().generation;
      return () => {
        current(expected);
        unlocked();
      };
    },
    async sealNativeSourceRecord(name: string, value: string) {
      const held = unlocked();
      await parseNativeSourceRecord(name, value);
      current(held.generation);
      const text = JSON.stringify({
        format: NATIVE_SOURCE_RECORD_FORMATS[0],
        version: 1,
        name,
        value,
      });
      const result = await nativeVaultBackup.sealText(held.header, held.key, text);
      current(held.generation);
      return result;
    },
    async openNativeSourceRecord(name: string, ciphertext: string) {
      const held = unlocked();
      const text = await nativeVaultBackup.openTextWithKey(ciphertext, held.header, held.key);
      current(held.generation);
      try {
        const record: unknown = JSON.parse(text);
        if (!record || typeof record !== "object" || Array.isArray(record))
          throw invalidNativeSourceRecord();
        const fields = record as Record<string, unknown>;
        if (
          Object.keys(fields).length !== 4 ||
          !NATIVE_SOURCE_RECORD_FORMATS.includes(String(fields.format)) ||
          fields.version !== 1 ||
          fields.name !== name ||
          typeof fields.value !== "string"
        )
          throw invalidNativeSourceRecord();
        await parseNativeSourceRecord(name, fields.value);
        current(held.generation);
        return fields.value;
      } catch {
        current(held.generation);
        throw invalidNativeSourceRecord();
      }
    },
    async sealRecord(
      name: string,
      value: string,
      options: { nativeSources?: boolean; verifyWrite?: boolean } = {},
    ) {
      const held = unlocked();
      checkedName(name);
      const nativeSources = options.nativeSources === true;
      const verifyWrite = options.verifyWrite === true;
      // The coordinator has already announced a pending save. Keep large
      // preparation/validation chains from monopolizing the same input task.
      if (value.length >= nativeVaultBackup.CHUNK_BYTES) {
        await nativeVaultBackup.yieldForInput();
        current(held.generation);
      }
      const prepared = prepareReviewVaultRecord(name, value, nativeSources);
      if (prepared.sourceVersion === 4) await verifyReviewEvidence(prepared.evidence);
      current(held.generation);
      // Retain the exact spelling of the validated value, including v2 metadata.
      const text = JSON.stringify(prepared.frame);
      const single = recordByteLength(text) <= nativeVaultBackup.MAX_PLAINTEXT_BYTES;
      const result = single
        ? await nativeVaultBackup.sealText(held.header, held.key, text)
        : await nativeVaultBackupSet.sealFile(held.header, held.key, text);
      current(held.generation);
      if (verifyWrite) {
        // For a new write the codec and exact validated plaintext are known.
        // Reopen with full authentication and compare the whole frame, including
        // name, format, feature flags and value, without building another graph.
        // Stored/imported input still goes through the untrusted reader.
        const reopened = single
          ? await nativeVaultBackup.openTextWithKey(result, held.header, held.key)
          : await nativeVaultBackupSet.openFileWithKey(result, held.header, held.key);
        current(held.generation);
        if (reopened !== text) throw failure("invalid-record");
      }
      return result;
    },
    async openRecord(name: string, ciphertext: string, options: { signal?: AbortSignal } = {}) {
      return (await openRecordDetails(name, ciphertext, options)).value;
    },
    openRecordDetails,
    /** Repository only. This narrow path requires an empty source namespace,
     * no extra records and two matching ordinary snapshots. The writer is
     * destroyed before reopening its complete immutable output. */
    async sealIsolatedNativeSnapshot(
      snapshot: NativeSnapshot,
      signal: AbortSignal,
      verifyNoSources: () => Promise<void>,
    ) {
      const held = unlocked();
      if (!canIsolateNativeStep(snapshot.memory.length)) return null;
      signal.throwIfAborted();
      // A caller cannot omit the transaction/revision and namespace fences.
      await verifyNoSources();
      const sealed = await isolatedStep({ kind: "seal", snapshot }, held, signal);
      if (!sealed) return null;
      if (sealed.kind !== "seal") throw failure("invalid-backup");
      const verified = await isolatedStep({ kind: "verify", file: sealed.file }, held, signal);
      if (!verified) await verifyNativeFile(sealed.file, held, signal);
      else if (verified.kind !== "verify") throw failure("invalid-backup");
      current(held.generation);
      signal.throwIfAborted();
      await verifyNoSources();
      current(held.generation);
      signal.throwIfAborted();
      return sealed.file;
    },
    /** Separate domain and validator; drafts can never hydrate the library or
     * enter a normal backup by disguising themselves as committed review state. */
    async sealDraftRecord(name: string, value: string) {
      const held = unlocked();
      await parseReviewDraftRecord(name, value);
      current(held.generation);
      const text = JSON.stringify({
        format: DRAFT_STATE_FORMATS[0],
        version: 1,
        name,
        value,
      });
      const result = await nativeVaultBackup.sealText(held.header, held.key, text);
      current(held.generation);
      return result;
    },
    async openDraftRecord(name: string, ciphertext: string) {
      const held = unlocked();
      const text = await nativeVaultBackup.openTextWithKey(ciphertext, held.header, held.key);
      current(held.generation);
      let value: string;
      try {
        const record: unknown = JSON.parse(text);
        if (!record || typeof record !== "object" || Array.isArray(record))
          throw invalidReviewDraft();
        const fields = record as Record<string, unknown>;
        if (
          Object.keys(fields).length !== 4 ||
          !DRAFT_STATE_FORMATS.includes(String(fields.format)) ||
          fields.version !== 1 ||
          fields.name !== name ||
          typeof fields.value !== "string"
        )
          throw invalidReviewDraft();
        value = fields.value;
      } catch {
        throw invalidReviewDraft();
      }
      await parseReviewDraftRecord(name, value);
      current(held.generation);
      return value;
    },
    async sealBackup(raw: string) {
      const held = unlocked();
      nativeVaultBackupSet.accountLaunchText(raw);
      const checked = await parseCompleteReviewBackup(raw);
      current(held.generation);
      if (!checked.ok) throw failure("invalid-backup");
      const result =
        recordByteLength(raw) <= nativeVaultBackup.MAX_PLAINTEXT_BYTES
          ? await nativeVaultBackup.sealText(held.header, held.key, raw)
          : await nativeVaultBackupSet.sealFile(held.header, held.key, raw);
      current(held.generation);
      return result;
    },
    /** Encrypted multi-payload transport, not a whole-review collector. The
     * repository must supply every owned source and a coherent saved/held view.
     * No aggregate JSON envelope, key disclosure, download or storage writes.
     * Mandatory source traversal prevents an accidental legacy-format fallback. */
    async sealNativeLibrary(
      input: ReviewNativeExportInput,
      options: { signal?: AbortSignal } = {},
    ) {
      const held = unlocked();
      const abort = new AbortController();
      const cancel = () => abort.abort();
      const onStatus = () => {
        if (generation !== held.generation || status !== "unlocked") cancel();
      };
      const check = () => {
        current(held.generation);
        abort.signal.throwIfAborted();
      };
      if (options.signal?.aborted) cancel();
      else options.signal?.addEventListener("abort", cancel, { once: true });
      listeners.add(onStatus);
      let transport: Awaited<ReturnType<typeof nativeVaultLibraryFile.openWithKey>> | undefined;
      let reader: Awaited<ReturnType<typeof nativeVaultLibraryCatalog.openNative>> | undefined;
      try {
        check();
        const documents = input.documents;
        const evidence = input.evidence;
        const sources = input.sources;
        const reviewRecords = input.reviewRecords;
        if (
          typeof evidence?.exportUploads !== "function" ||
          typeof sources?.exportRecords !== "function" ||
          (Object.hasOwn(input, "reviewRecords") &&
            typeof reviewRecords?.exportRecords !== "function")
        )
          throw failure("invalid-backup");
        const file = await nativeVaultLibraryCatalog.writeNative(
          {
            exportedAt: input.exportedAt,
            extensionVersion: input.extensionVersion,
            documents: (async function* () {
              for await (const document of documents) {
                check();
                // Freeze the validated projection before yielding. The writer uses
                // this same core and retains every original catalog position.
                yield nativeVaultLibraryCatalog.prepareDocument(
                  nativeExportInput(document),
                  nativeTranscriptCore,
                );
                check();
              }
            })(),
            evidence: {
              exportUploads: async (visit: (upload: NativeExportUpload) => Promise<void>) => {
                check();
                await evidence.exportUploads(
                  async (upload) => {
                    check();
                    const copy = structuredClone(upload);
                    await nativeReviewEvidence.verifyUpload(copy, nativeTranscriptCore);
                    check();
                    await visit(copy);
                    check();
                  },
                  { signal: abort.signal },
                );
                check();
              },
            },
            sources: {
              exportRecords: async (visit: (record: unknown) => Promise<void>) => {
                check();
                await sources.exportRecords(
                  async (record) => {
                    check();
                    await visit(structuredClone(record));
                    check();
                  },
                  { signal: abort.signal },
                );
                check();
              },
            },
            ...(reviewRecords
              ? {
                  reviewRecords: {
                    exportRecords: async (
                      visit: (record: { name: string; text: string }) => Promise<void>,
                    ) => {
                      check();
                      await reviewRecords.exportRecords(
                        async (record) => {
                          check();
                          await visit({ ...record });
                          check();
                        },
                        { signal: abort.signal },
                      );
                      check();
                    },
                  },
                }
              : {}),
          },
          held.header,
          held.key,
          nativeTranscriptCore,
          { signal: abort.signal },
        );
        check();
        // Authenticate the actual completed file and semantic source graph;
        // never return a valid-looking but incomplete/corrupt backup Blob.
        transport = await nativeVaultLibraryFile.openWithKey(file, held.header, held.key, {
          signal: abort.signal,
        });
        reader = await nativeVaultLibraryCatalog.openNative(transport, nativeTranscriptCore, {
          signal: abort.signal,
        });
        check();
        return file;
      } catch {
        check();
        throw new Error(
          "The native backup could not be completed and verified. Keep the vault and original files; nothing was downloaded or changed.",
        );
      } finally {
        reader?.close();
        transport?.close();
        cancel();
        listeners.delete(onStatus);
        options.signal?.removeEventListener("abort", cancel);
      }
    },
    /** Preserve a verified immutable original, including opaque legacy editor
     * metadata. This does not validate that metadata for restoration/execution. */
    async sealOriginal(raw: string) {
      const held = unlocked();
      await nativeReviewEvidence.verifySource(raw, { inspectV2Document: importV2Document });
      current(held.generation);
      const result = await nativeVaultBackup.sealText(held.header, held.key, raw);
      current(held.generation);
      return result;
    },
  };
}

/** A preview only: never changes or unlocks a local review vault or writes IDB.
 * Do not wire to automatic plaintext persistence. Explicit encrypted-store restore
 * must recheck the exact current library after the user accepts this preview. */
export async function unlockPortableReviewBackup(
  ciphertext: string,
  credential: string,
  method: ReviewVaultCredential = "passphrase",
  options: { signal?: AbortSignal } = {},
): Promise<ReviewBackupResult> {
  const cancelled = (): ReviewBackupResult => ({
    ok: false,
    message: "Opening this backup was cancelled.",
    action: "Nothing was restored. Choose the backup again when ready.",
  });
  if (options.signal?.aborted) return cancelled();
  try {
    const { complete } = inspectReviewEnvelope(ciphertext);
    const text = complete
      ? await nativeVaultBackupSet.openFile(ciphertext, credential, method, options)
      : await nativeVaultBackup.openText(ciphertext, credential, method, options);
    if (options.signal?.aborted) return cancelled();
    const result = await (complete ? parseCompleteReviewBackup(text) : parseReviewBackup(text));
    return options.signal?.aborted ? cancelled() : result;
  } catch {
    if (options.signal?.aborted) return cancelled();
    return {
      ok: false,
      message: "The encrypted backup could not be unlocked and verified.",
      action:
        "Check the passphrase or recovery key used when this file was created. Keep the original file; nothing was restored.",
    };
  }
}
