import { nativeLibraryEvidence as G } from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";
import type { createReviewVaultSession } from "./review-vault.ts";
import type { ReviewVaultRecordStore } from "./review-vault-record-store.ts";
import {
  NATIVE_SOURCE_REVISION,
  nativeSourceRecordKind,
  parseNativeSourceRecord,
  invalidNativeSourceRecord,
} from "./review-native-source-record.ts";
import type { NativeLibrarySource, NativeLibraryChunk } from "./review-native-library.ts";

type Session = ReturnType<typeof createReviewVaultSession>;
type Values = Map<string, string | undefined>;
type Pending = { expected: Values; changes: Values };
export const reviewNativeSourcePrefix = (vaultId: string) => `minutes-review-native:v2:${vaultId}:`;
const conflict = () =>
  Object.assign(
    new Error(
      "The saved review or backup evidence changed in another tab. Keep both originals and reopen the saved library before continuing; nothing was overwritten.",
    ),
    { code: "library-source-conflict" },
  );
const unconfirmed = () =>
  Object.assign(
    new Error(
      "The backup evidence save was not confirmed. Keep the original file and retry the pending save before continuing. Previously saved pieces have not been deleted.",
    ),
    { code: "library-source-unconfirmed" },
  );

/** Encrypted IDB adapter for the canonical source repository. The caller supplies
 * its already-authenticated exact library baseline, not a freshly guessed value.
 * Each operation is fenced by that baseline and an authenticated source revision.
 * Crypto is completed outside IDB; every publication is one strict atomic CAS.
 * This foundation is not mounted in review controls until full re-export exists. */
export function createReviewNativeSourceStore(
  session: Session,
  store: ReviewVaultRecordStore,
  library: { key: string; verifiedBaseline: () => string },
) {
  const access = session.captureAccessCheck();
  const prefix = reviewNativeSourcePrefix(session.getHeader().vaultId);
  const revisionKey = `${prefix}${NATIVE_SOURCE_REVISION}`;
  if (typeof library.key !== "string" || !library.key || library.key.startsWith(prefix))
    throw invalidNativeSourceRecord();
  let closed = false;
  let queue = Promise.resolve();
  let view: Values | null = null;
  let pending: Pending | null = null;
  // Only immutable validated metadata strings, never caption payload chunks.
  // Each hit still follows a fresh guarded storage read and exact ciphertext
  // comparison. Bounds count both UTF-16 strings, not an estimated heap size.
  const metadata = new Map<string, { ciphertext: string; raw: string }>();
  const metadataMaxEntries = 16,
    metadataMaxChars = 128 * 1024;
  let metadataChars = 0;
  const readers = new Set<{ close: () => void }>();
  const check = () => {
    access();
    if (closed) throw new DOMException("Backup evidence access is closed.", "AbortError");
    if (view && library.verifiedBaseline() !== view.get(library.key)) throw conflict();
  };
  const serial = <T>(operation: () => Promise<T>) => {
    const result = queue.then(operation);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const key = (name: string) => {
    nativeSourceRecordKind(name);
    return `${prefix}${name}`;
  };
  const expectedView = () => {
    check();
    if (!view) throw invalidNativeSourceRecord();
    return view;
  };
  const forgetMetadata = (name: string) => {
    const previous = metadata.get(name);
    if (previous) {
      metadataChars -= previous.ciphertext.length + previous.raw.length;
      metadata.delete(name);
    }
  };
  const openVerifiedRecord = async (name: string, ciphertext: string) => {
    check();
    if (nativeSourceRecordKind(name).kind === "chunk")
      return session.openNativeSourceRecord(name, ciphertext);
    const previous = metadata.get(name);
    if (previous?.ciphertext === ciphertext) {
      metadata.delete(name);
      metadata.set(name, previous);
      return previous.raw;
    }
    // A changed ciphertext must never fall back to an older verified value,
    // even if authenticating its replacement fails.
    forgetMetadata(name);
    const raw = await session.openNativeSourceRecord(name, ciphertext);
    check();
    const chars = ciphertext.length + raw.length;
    if (chars <= metadataMaxChars) {
      while (metadata.size >= metadataMaxEntries || metadataChars + chars > metadataMaxChars)
        forgetMetadata(metadata.keys().next().value!);
      metadata.set(name, { ciphertext, raw });
      metadataChars += chars;
    }
    return raw;
  };
  const read = async (names: string[]) => {
    const expected = expectedView();
    const actual = await store.read([...new Set([...expected.keys(), ...names])]);
    check();
    if ([...expected].some(([name, value]) => actual.get(name) !== value)) throw conflict();
    // Keep the unchanged verified strings across awaits. An IDB read can
    // otherwise retain another complete encrypted library for each guard.
    return new Map([...actual, ...expected]);
  };
  const fence = async () => {
    await read([]);
  };
  const attempt = async () => {
    check();
    if (!pending) throw unconfirmed();
    const held = pending;
    const actual = await store.read([...held.expected.keys()]);
    check();
    if (library.verifiedBaseline() !== held.expected.get(library.key)) throw conflict();
    const matches = (after: boolean) =>
      [...held.expected].every(
        ([name, value]) =>
          actual.get(name) === (after && held.changes.has(name) ? held.changes.get(name) : value),
      );
    if (!matches(true)) {
      if (!matches(false)) throw conflict();
      try {
        await store.commit(held.expected, held.changes);
      } catch {
        check();
        throw unconfirmed();
      }
      check();
      const confirmed = await store.read([...held.expected.keys()]);
      check();
      if (
        [...held.expected].some(
          ([name, value]) =>
            confirmed.get(name) !== (held.changes.has(name) ? held.changes.get(name) : value),
        )
      )
        throw unconfirmed();
    }
    if (view) view.set(revisionKey, held.changes.get(revisionKey));
    pending = null;
    return { confirmed: true as const };
  };
  const area = {
    async get(input: string | string[]) {
      const names = typeof input === "string" ? [input] : input;
      if (!Array.isArray(names) || names.some((name) => name === NATIVE_SOURCE_REVISION))
        throw invalidNativeSourceRecord();
      const actual = await read(names.map(key));
      const result: Record<string, unknown> = {};
      for (const name of names) {
        const ciphertext = actual.get(key(name));
        if (ciphertext !== undefined)
          result[name] = await parseNativeSourceRecord(
            name,
            await openVerifiedRecord(name, ciphertext),
          );
        else forgetMetadata(name);
      }
      await fence();
      return result;
    },
    async getKeys() {
      expectedView();
      if (!store.listKeys) throw unconfirmed();
      const names = await store.listKeys(prefix);
      await fence();
      return names
        .filter((name) => name !== revisionKey)
        .map((name) => {
          if (!name.startsWith(prefix)) throw invalidNativeSourceRecord();
          const logical = name.slice(prefix.length);
          nativeSourceRecordKind(logical);
          return logical;
        });
    },
    async set(values: Record<string, unknown>) {
      expectedView();
      if (pending) throw unconfirmed();
      const entries = Object.entries(values);
      if (!entries.length || entries.some(([name]) => name === NATIVE_SOURCE_REVISION))
        throw invalidNativeSourceRecord();
      const expected = await read(entries.map(([name]) => key(name)));
      const changes: Values = new Map();
      for (const [name, value] of entries) {
        const raw = JSON.stringify(value);
        const ciphertext = await session.sealNativeSourceRecord(name, raw);
        if ((await session.openNativeSourceRecord(name, ciphertext)) !== raw)
          throw invalidNativeSourceRecord();
        changes.set(key(name), ciphertext);
      }
      changes.set(
        revisionKey,
        await session.sealNativeSourceRecord(
          NATIVE_SOURCE_REVISION,
          JSON.stringify({ version: 1, token: crypto.randomUUID() }),
        ),
      );
      await fence();
      pending = { expected, changes };
      await attempt();
    },
  };
  const canonical = G.createRepository(area, { inspectV2Document: importV2Document });
  const run = <T>(
    operation: () => Promise<T>,
    expectedRevision?: { ciphertext: string | undefined },
  ) =>
    serial(async () => {
      check();
      if (pending) throw unconfirmed();
      const baseline = library.verifiedBaseline();
      if (typeof baseline !== "string") throw invalidNativeSourceRecord();
      const actual = await store.read([library.key, revisionKey]);
      check();
      if (actual.get(library.key) !== baseline) throw conflict();
      const revision = actual.get(revisionKey);
      if (expectedRevision && revision !== expectedRevision.ciphertext) throw conflict();
      if (revision !== undefined) await openVerifiedRecord(NATIVE_SOURCE_REVISION, revision);
      else {
        if (!store.listKeys || (await store.listKeys(prefix)).length)
          throw invalidNativeSourceRecord();
      }
      view = new Map([
        [library.key, baseline],
        [revisionKey, revision],
      ]);
      try {
        await fence();
        const result = await operation();
        await fence();
        return result;
      } finally {
        view = null;
      }
    });
  return Object.freeze({
    prefix,
    hasPending: () => pending !== null,
    retryPending: () => serial(attempt),
    begin: (source: NativeLibrarySource) => {
      const copy = structuredClone(source);
      return run(() => canonical.begin(copy));
    },
    appendMany: (id: string, position: number, chunks: NativeLibraryChunk[]) => {
      const copy = structuredClone(chunks);
      return run(() => canonical.appendMany(id, position, copy));
    },
    commit: (id: string, options: { signal?: AbortSignal } = {}) =>
      run(() => canonical.commit(id, options)),
    list: () => run(() => canonical.list()),
    exportRecords: (
      visit: (record: unknown) => Promise<void>,
      options: { signal?: AbortSignal; expectedRevision?: { ciphertext: string | undefined } } = {},
    ) => {
      const expected = options.expectedRevision ? { ...options.expectedRevision } : undefined;
      return run(() => canonical.exportRecords(visit, options), expected);
    },
    open: (id: string, options: { signal?: AbortSignal } = {}) =>
      run(async () => {
        const reader = await canonical.open(id, options);
        readers.add(reader);
        let disposed = false;
        const close = () => {
          disposed = true;
          reader.close();
          readers.delete(reader);
        };
        const guarded = <T>(operation: () => Promise<T>) =>
          run(async () => {
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            try {
              const value = await operation();
              check();
              if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
              return value;
            } catch (error) {
              close();
              throw error;
            }
          });
        return Object.freeze({
          get entryCount() {
            check();
            return reader.entryCount;
          },
          get documentCount() {
            check();
            return reader.documentCount;
          },
          get sourceCount() {
            check();
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            return reader.sourceCount;
          },
          get uploadCount() {
            check();
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            return reader.committedCount + reader.stagedCount;
          },
          get committedSourceCount() {
            check();
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            return reader.committedSourceCount;
          },
          get stagedSourceCount() {
            check();
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            return reader.stagedSourceCount;
          },
          get reviewRecordCount() {
            check();
            if (disposed) throw new DOMException("Backup reader is closed.", "AbortError");
            const count: unknown = reader.reviewRecordCount;
            if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
              throw invalidNativeSourceRecord();
            return count;
          },
          readDocument: (position: number) => guarded(() => reader.readDocument(position)),
          verifyAccess: () =>
            guarded(async () => {
              await reader.verifyAccess();
            }),
          readReviewRecord: (position: number) =>
            guarded(async () => {
              const record: unknown = await reader.readReviewRecord(position);
              if (
                !record ||
                typeof record !== "object" ||
                !("name" in record) ||
                typeof record.name !== "string" ||
                !("text" in record) ||
                typeof record.text !== "string"
              )
                throw invalidNativeSourceRecord();
              return { name: record.name, text: record.text };
            }),
          readPayload: (position: number) => guarded(() => reader.readPayload(position)),
          readCatalog: () => guarded(() => reader.readCatalog()),
          readUpload: (position: number) => guarded(() => reader.readUpload(position)),
          readUploadInfo: (position: number) =>
            guarded(async () => {
              const info: unknown = await reader.readUploadInfo(position);
              if (
                !info ||
                typeof info !== "object" ||
                !("state" in info) ||
                (info.state !== "committed" && info.state !== "staged") ||
                !("descriptor" in info) ||
                !info.descriptor ||
                typeof info.descriptor !== "object"
              )
                throw invalidNativeSourceRecord();
              const descriptor = info.descriptor;
              if (
                !("id" in descriptor) ||
                typeof descriptor.id !== "string" ||
                !("byteLength" in descriptor) ||
                typeof descriptor.byteLength !== "number" ||
                !("textLength" in descriptor) ||
                typeof descriptor.textLength !== "number" ||
                !("chunkCount" in descriptor) ||
                typeof descriptor.chunkCount !== "number"
              )
                throw invalidNativeSourceRecord();
              // Full shape/size validation belongs to the canonical reader. Narrow
              // its unknown result without leaking any future payload fields.
              return {
                state: info.state,
                descriptor: {
                  id: descriptor.id,
                  byteLength: descriptor.byteLength,
                  textLength: descriptor.textLength,
                  chunkCount: descriptor.chunkCount,
                },
              };
            }),
          readSource: (position: number) => guarded(() => reader.readSource(position)),
          readSourceChunks: (source: number, payload: number) =>
            guarded(() => reader.readSourceChunks(source, payload)),
          close,
        });
      }),
    /** Release memory only. This neither rolls back a save nor deletes staging;
     * reopen under a fresh verified library and retry the same source identity. */
    close() {
      closed = true;
      metadata.clear();
      metadataChars = 0;
      for (const reader of readers) reader.close();
      readers.clear();
      pending = null;
    },
  });
}
