/* Immutable native-library source graphs. Instantiate only in the trusted
 * worker with the encrypted vault area, never raw chrome.storage.local.
 * No caption writes, deletion, network, or automatic retry. */
(function (root) {
  "use strict";
  const E = root.MinutesReviewEvidence;
  const F = root.MinutesVaultLibraryFile;
  const L = root.MinutesVaultLibraryCatalog;
  // Format v2 logical namespace (docs/FORMAT_V2.md); v1 labels stay readable.
  const PREFIX = "minutes:v3:library-evidence:";
  const INDEX_FORMATS = [
    "minutes-library-evidence-index",
    "sureminutes-library-evidence-index",
  ];
  const INDEX_KEY = `${PREFIX}index`;
  // Deliberately NOT renamed: a source ID is the hash of its descriptor, so
  // this label is a content-identity domain. Renaming it would give the same
  // file two identities and break re-import and cross-app matching.
  const FORMAT = "sureminutes-library-source";
  const MAX_DESCRIPTOR_BYTES = 1024 * 1024;
  const encoder = new TextEncoder();
  // Private capabilities only: never trust caller-supplied paths/raw readers.
  // Flatten our own verified ancestry so guards do not multiply by graph depth.
  /** @type {WeakMap<object, any>} */
  const nestedReaders = new WeakMap();
  /** @typedef {{signal?:AbortSignal}} Options */
  const validId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  const integer = (value, limit) =>
    Number.isSafeInteger(value) && value >= 0 && value < limit;
  const manifestKey = (id) => `${PREFIX}${id}:manifest`;
  const chunkKey = (id, payload, index) =>
    `${PREFIX}${id}:payload:${payload}:chunk:${index}`;
  function failure(code = "library-source-corrupt") {
    return Object.assign(
      new Error(
        {
          "library-source-invalid":
            "This library upload is unsupported or does not match its source identity. Keep the original file; nothing was replaced.",
          "library-source-corrupt":
            "Retained library evidence is incomplete or changed. Keep the browser profile and original file; do not delete or overwrite the stored copies.",
          "library-source-unconfirmed":
            "The library source save or read could not be confirmed. Keep the original file and retry this same upload; retained pieces have not been intentionally replaced.",
          "library-source-conflict":
            "This source position already contains different data. Keep both originals; existing pieces were not replaced.",
          "library-source-pending":
            "This library source is not fully verified yet. Keep the original file and resume the same upload before restoring meeting copies.",
        }[code],
      ),
      { code },
    );
  }
  function fields(value, keys) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key))
    )
      throw failure("library-source-invalid");
  }
  function same(a, b) {
    if (a === b) return true;
    if (
      !a ||
      !b ||
      typeof a !== "object" ||
      typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
    );
  }
  function body(entries) {
    if (
      !Array.isArray(entries) ||
      !entries.length ||
      entries.length > F.MAX_ENTRIES
    )
      throw failure("library-source-invalid");
    let total = 0;
    const normalized = entries.map((entry, index) => {
      E.validateUploadShape({ descriptor: entry, state: "staged", chunks: [] });
      total += entry.byteLength;
      if (
        total > F.MAX_FILE_BYTES ||
        (index === entries.length - 1 && entry.byteLength > L.MAX_CATALOG_BYTES)
      )
        throw failure("library-source-invalid");
      return {
        id: entry.id,
        byteLength: entry.byteLength,
        textLength: entry.textLength,
        chunkCount: entry.chunkCount,
      };
    });
    const value = { format: FORMAT, version: 1, entries: normalized };
    if (encoder.encode(JSON.stringify(value)).length > MAX_DESCRIPTOR_BYTES)
      throw failure("library-source-invalid");
    return value;
  }
  async function descriptor(entries) {
    const value = body(entries);
    return { ...value, id: (await E.snapshotChecksum(value)).slice(7) };
  }
  async function validateDescriptor(input) {
    fields(input, ["format", "version", "entries", "id"]);
    if (input.format !== FORMAT || input.version !== 1 || !validId(input.id))
      throw failure("library-source-invalid");
    const normalized = await descriptor(input.entries);
    if (normalized.id !== input.id) throw failure("library-source-invalid");
    return normalized;
  }
  /** Describe a verified semantic reader without collecting all plaintext.
   * Exact catalog text is the last entry. Equal payloads at separate positions
   * stay separate; the root content ID binds order and every exact text ID.
   * @param {any} reader @param {Options} [options] */
  async function describe(reader, options = {}) {
    const signal = options.signal,
      entries = [],
      count = reader?.entryCount;
    if (!integer(count, F.MAX_ENTRIES + 1) || count < 1)
      throw failure("library-source-invalid");
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted();
      const text =
        i === count - 1
          ? await reader.readCatalog()
          : await reader.readPayload(i);
      signal?.throwIfAborted();
      entries.push(await E.describe(text));
    }
    const result = await descriptor(entries);
    signal?.throwIfAborted();
    return result;
  }
  function validateSummary(value) {
    fields(value, ["documentCount", "committedCount", "stagedCount"]);
    // Each occurrence occupies catalog bytes even when exact payloads share an
    // entry. Use the semantic catalog's bound, not the old arbitrary 100k cap.
    if (
      Object.values(value).some((count) => !integer(count, L.MAX_CATALOG_BYTES))
    )
      throw failure();
    return value;
  }
  function summaryOf(reader) {
    return validateSummary({
      documentCount: reader.documentCount,
      committedCount: reader.committedCount,
      stagedCount: reader.stagedCount,
    });
  }
  /** Open a committed child without promoting it to a stored top-level source.
   * The parent is borrowed, not owned: closing this reader leaves it usable.
   * Every operation (including cached metadata) checks the parent capability and
   * the exact descriptor at the original source position before and after use.
   * @param {any} parent @param {number} position @param {any} sessionCore
   * @param {Options} [options] */
  async function openNested(parent, position, sessionCore, options = {}) {
    const signal = options.signal;
    signal?.throwIfAborted();
    if (
      !parent ||
      !integer(position, parent.sourceCount) ||
      !["verifyAccess", "readSource", "readSourceChunks"].every(
        (name) => typeof parent[name] === "function",
      )
    )
      throw failure("library-source-invalid");
    /** @type {Awaited<ReturnType<typeof L.openNative>> | undefined} */
    let reader;
    let expected,
      rejectPending,
      closed = false,
      busy = false;
    const ancestry = nestedReaders.get(parent);
    const boundary = ancestry?.boundary || parent;
    const semanticParent = ancestry?.reader || parent;
    const link = { parent: semanticParent, position, descriptor: undefined };
    const links = [...(ancestry?.links || []), link];
    const ancestors = ancestry?.checks || [];
    const checkLocal = () => {
      signal?.throwIfAborted();
      if (closed)
        throw new DOMException(
          "The nested source reader is closed.",
          "AbortError",
        );
    };
    const check = () => {
      checkLocal();
      for (const ancestor of ancestors) ancestor();
    };
    const close = () => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", close);
      rejectPending?.(
        signal?.aborted
          ? signal.reason
          : new DOMException(
              "The nested source reader is closed.",
              "AbortError",
            ),
      );
      reader?.close();
    };
    signal?.addEventListener("abort", close, { once: true });
    const fence = async () => {
      check();
      await boundary.verifyAccess();
      for (const item of links) {
        check();
        const source = await item.parent.readSource(item.position);
        check();
        fields(source, ["descriptor", "state"]);
        if (source.state === "staged") throw failure("library-source-pending");
        if (source.state !== "committed") throw failure();
        // Descriptor hashing is needed once; later exact structural comparison
        // revalidates every original position without rehashing cached metadata.
        if (item.descriptor) {
          if (!same(item.descriptor, source.descriptor)) throw failure();
        } else item.descriptor = await validateDescriptor(source.descriptor);
      }
      await boundary.verifyAccess();
      check();
      expected = link.descriptor;
    };
    const guarded = async (work) => {
      check();
      if (busy) throw failure("library-source-invalid");
      busy = true;
      const cancelled = new Promise((_, reject) => {
        rejectPending = reject;
      });
      const operation = (async () => {
        await fence();
        const result = await work();
        await fence();
        return result;
      })();
      try {
        const result = await Promise.race([operation, cancelled]);
        // A completed operation can win the race while Close is queued before
        // this delivery. Completed verification does not revive revoked access.
        check();
        return result;
      } catch (error) {
        close();
        throw error;
      } finally {
        // Closing/aborting can settle before a parent read. That operation is
        // still observed by the race and its next check refuses any late data.
        rejectPending = undefined;
        busy = false;
      }
    };
    await guarded(async () => {
      let readFailure;
      const transport = {
        entryCount: expected.entries.length,
        read: async (payload) => {
          try {
            await fence();
            if (!integer(payload, expected.entries.length)) throw failure();
            const entry = expected.entries[payload];
            // Only our own verified readers may use the raw semantic parent.
            // The complete ancestry fence still surrounds every payload/result.
            const chunks = await semanticParent.readSourceChunks(
              position,
              payload,
            );
            check();
            E.validateUploadShape({
              descriptor: entry,
              state: "committed",
              chunks,
            });
            const text = chunks.map((chunk) => chunk.text).join("");
            if (
              !same(await E.describe(text), entry) ||
              !E.isWellFormedText(text)
            )
              throw failure();
            await fence();
            return text;
          } catch (error) {
            readFailure = error;
            throw error;
          }
        },
        // Never let the semantic reader close the borrowed parent capability.
        close: () => {},
      };
      try {
        const opened = await L.openNative(transport, sessionCore, options);
        // Cancellation may have settled the public open while validation drained.
        if (closed || signal?.aborted) {
          opened.close();
          check();
        }
        reader = opened;
      } catch (error) {
        throw readFailure || error;
      }
    });
    check();
    const result = Object.freeze({
      get descriptor() {
        check();
        return structuredClone(expected);
      },
      sourcePosition: position,
      entryCount: reader.entryCount,
      ...summaryOf(reader),
      sourceCount: reader.sourceCount,
      committedSourceCount: reader.committedSourceCount,
      stagedSourceCount: reader.stagedSourceCount,
      reviewRecordCount: reader.reviewRecordCount,
      verifyAccess: () => guarded(async () => undefined),
      readCatalog: () => guarded(() => reader.readCatalog()),
      readPayload: (index) => guarded(() => reader.readPayload(index)),
      readDocument: (index) => guarded(() => reader.readDocument(index)),
      readReviewRecord: (index) =>
        guarded(() => reader.readReviewRecord(index)),
      readUpload: (index) => guarded(() => reader.readUpload(index)),
      readUploadInfo: (index) => guarded(() => reader.readUploadInfo(index)),
      readSource: (index) => guarded(() => reader.readSource(index)),
      readSourceChunks: (sourceIndex, payloadIndex) =>
        guarded(() => reader.readSourceChunks(sourceIndex, payloadIndex)),
      close,
    });
    nestedReaders.set(result, {
      boundary,
      links,
      reader,
      checks: [
        ...ancestors,
        () => {
          checkLocal();
          if (busy) throw failure("library-source-invalid");
        },
      ],
    });
    return result;
  }
  /** One instance per worker. area.set must be the native vault's verified
   * copy-on-write publication, with asynchronous get/getKeys and no clear().
   * @param {{get:Function,getKeys:Function,set:Function}} area
   * @param {any} sessionCore */
  function createRepository(area, sessionCore) {
    let queue = Promise.resolve();
    const run = (work) => {
      const next = queue.catch(() => undefined).then(work);
      // Sequencing must not retain the caller's plaintext/result or error.
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };
    async function io(work) {
      try {
        return await work();
      } catch (error) {
        if (
          typeof error?.code === "string" &&
          (error.code.startsWith("vault-") ||
            error.code.startsWith("library-source-"))
        )
          throw error;
        throw failure("library-source-unconfirmed");
      }
    }
    const read = (names) => io(() => area.get(names));
    async function names() {
      // getKeys is our vault adapter API, including its Chrome 116 fallback;
      // never ask for all decrypted records merely to enumerate source keys.
      const value = await io(() => area.getKeys());
      if (
        !Array.isArray(value) ||
        value.some((name) => typeof name !== "string") ||
        new Set(value).size !== value.length
      )
        throw failure();
      return value.filter((name) => name.startsWith(PREFIX));
    }
    async function write(values) {
      await io(() => area.set(values));
      const confirmed = await read(Object.keys(values));
      if (Object.keys(values).some((key) => !same(confirmed[key], values[key])))
        throw failure("library-source-unconfirmed");
    }
    async function index() {
      const value = (await read(INDEX_KEY))[INDEX_KEY];
      if (value === undefined) {
        if ((await names()).length) throw failure();
        return {
          format: INDEX_FORMATS[0],
          version: 1,
          ids: [],
        };
      }
      return checkedIndex(value);
    }
    function checkedIndex(value) {
      fields(value, ["format", "version", "ids"]);
      if (
        !INDEX_FORMATS.includes(value.format) ||
        value.version !== 1 ||
        !Array.isArray(value.ids) ||
        value.ids.some((id) => !validId(id)) ||
        new Set(value.ids).size !== value.ids.length
      )
        throw failure();
      return value;
    }
    async function manifest(id) {
      if (!validId(id)) throw failure("library-source-invalid");
      const value = (await read(manifestKey(id)))[manifestKey(id)];
      return checkedManifest(id, value);
    }
    async function checkedManifest(id, value) {
      if (!value) throw failure();
      fields(
        value,
        value.state === "committed"
          ? ["version", "descriptor", "state", "summary"]
          : ["version", "descriptor", "state"],
      );
      if (value.version !== 1 || !["staged", "committed"].includes(value.state))
        throw failure();
      const checked = await validateDescriptor(value.descriptor);
      if (checked.id !== id) throw failure();
      if (value.state === "committed") validateSummary(value.summary);
      return { ...value, descriptor: checked };
    }
    async function inventory() {
      const list = await index(),
        keys = await names(),
        present = new Set(keys),
        accounted = new Set([INDEX_KEY]),
        items = [];
      for (const id of list.ids) {
        const item = await manifest(id);
        accounted.add(manifestKey(id));
        for (const [payload, entry] of item.descriptor.entries.entries())
          for (let i = 0; i < entry.chunkCount; i++) {
            const key = chunkKey(id, payload, i);
            if (present.has(key)) accounted.add(key);
            else if (item.state === "committed") throw failure();
          }
        items.push(item);
      }
      if (keys.some((key) => !accounted.has(key))) throw failure();
      return { list, present, items };
    }
    function expectedLength(entry, index) {
      return Math.min(E.CHUNK_CHARS, entry.textLength - index * E.CHUNK_CHARS);
    }
    async function chunkBatch(item, payload, start, signal) {
      signal?.throwIfAborted();
      const entry = item.descriptor.entries[payload],
        id = item.descriptor.id;
      const requested = Array.from(
        { length: Math.min(E.MAX_BATCH_CHUNKS, entry.chunkCount - start) },
        (_, offset) => chunkKey(id, payload, start + offset),
      );
      const values = await read(requested),
        chunks = [];
      signal?.throwIfAborted();
      for (let offset = 0; offset < requested.length; offset++) {
        const index = start + offset,
          name = requested[offset];
        if (!Object.hasOwn(values, name)) {
          if (item.state === "committed") throw failure();
          continue;
        }
        const record = values[name];
        fields(record, [
          "version",
          "sourceId",
          "payloadIndex",
          "index",
          "text",
        ]);
        if (
          record.version !== 1 ||
          record.sourceId !== id ||
          record.payloadIndex !== payload ||
          record.index !== index ||
          typeof record.text !== "string" ||
          record.text.length !== expectedLength(entry, index)
        )
          throw failure();
        chunks.push({ index, text: record.text });
      }
      return chunks;
    }
    async function payloadText(item, payload, signal) {
      if (!integer(payload, item.descriptor.entries.length))
        throw failure("library-source-invalid");
      const entry = item.descriptor.entries[payload],
        parts = [];
      for (
        let start = 0;
        start < entry.chunkCount;
        start += E.MAX_BATCH_CHUNKS
      ) {
        const chunks = await chunkBatch(item, payload, start, signal);
        if (
          chunks.length !==
          Math.min(E.MAX_BATCH_CHUNKS, entry.chunkCount - start)
        )
          throw failure("library-source-pending");
        parts.push(...chunks.map((chunk) => chunk.text));
      }
      const text = parts.join("");
      if (!same(await E.describe(text), entry) || !E.isWellFormedText(text))
        throw failure();
      signal?.throwIfAborted();
      return text;
    }
    async function verify(item, readPayload, options) {
      let closed = false,
        cause;
      const signal = options.signal;
      const check = () => {
        signal?.throwIfAborted();
        if (closed)
          throw new DOMException("The source reader is closed.", "AbortError");
      };
      // This is an immutable committed/staged source under the repository's
      // queue. Native vault authentication plus each descriptor's exact text
      // digest substitutes for the file reader's authenticated immutable Blob.
      const reader = Object.freeze({
        entryCount: item.descriptor.entries.length,
        read: async (payload) => {
          try {
            check();
            const text = await readPayload(payload);
            check();
            return text;
          } catch (error) {
            cause = error;
            throw error;
          }
        },
        close: () => {
          closed = true;
        },
      });
      try {
        return await L.openNative(reader, sessionCore, options);
      } catch (error) {
        reader.close();
        throw cause || error;
      }
    }
    async function currentCommitted(id, expected) {
      if (!validId(id)) throw failure("library-source-invalid");
      // Keep each before/after fence, but obtain its two related records in one
      // adapter read. The encrypted IDB adapter reads these with its exact
      // library/revision guards in one transaction, then authenticates both.
      const values = await read([INDEX_KEY, manifestKey(id)]);
      const list = checkedIndex(values[INDEX_KEY]);
      if (!list.ids.includes(id)) throw failure();
      const item = await checkedManifest(id, values[manifestKey(id)]);
      if (item.state !== "committed") throw failure("library-source-pending");
      if (expected && !same(item.descriptor, expected)) throw failure();
      return item;
    }
    return Object.freeze({
      async begin(input) {
        const copy = structuredClone(input);
        return run(async () => {
          const descriptor = await validateDescriptor(copy),
            state = await inventory();
          const existing = state.items.find(
            (item) => item.descriptor.id === descriptor.id,
          );
          if (existing) {
            if (!same(existing.descriptor, descriptor))
              throw failure("library-source-conflict");
            return { id: descriptor.id, state: existing.state };
          }
          await write({
            [INDEX_KEY]: {
              ...state.list,
              ids: [...state.list.ids, descriptor.id],
            },
            [manifestKey(descriptor.id)]: {
              version: 1,
              descriptor,
              state: "staged",
            },
          });
          return { id: descriptor.id, state: "staged" };
        });
      },
      async appendMany(id, payloadIndex, chunks) {
        if (
          !validId(id) ||
          !integer(payloadIndex, F.MAX_ENTRIES) ||
          !Array.isArray(chunks) ||
          !chunks.length ||
          chunks.length > E.MAX_BATCH_CHUNKS
        )
          throw failure("library-source-invalid");
        const copy = chunks.map((chunk) => {
          fields(chunk, ["index", "text"]);
          if (
            !integer(chunk.index, E.MAX_BYTES) ||
            typeof chunk.text !== "string" ||
            chunk.text.length > E.CHUNK_CHARS
          )
            throw failure("library-source-invalid");
          return { index: chunk.index, text: chunk.text };
        });
        return run(async () => {
          const list = await index();
          if (!list.ids.includes(id)) throw failure();
          const item = await manifest(id),
            entry = item.descriptor.entries[payloadIndex];
          if (!entry) throw failure("library-source-invalid");
          let previous = -1;
          const expected = {};
          for (const chunk of copy) {
            if (
              chunk.index <= previous ||
              chunk.index >= entry.chunkCount ||
              chunk.text.length !== expectedLength(entry, chunk.index)
            )
              throw failure("library-source-invalid");
            previous = chunk.index;
            expected[chunkKey(id, payloadIndex, chunk.index)] = {
              version: 1,
              sourceId: id,
              payloadIndex,
              index: chunk.index,
              text: chunk.text,
            };
          }
          const stored = await read(Object.keys(expected)),
            additions = {};
          for (const [name, value] of Object.entries(expected)) {
            if (Object.hasOwn(stored, name)) {
              if (!same(stored[name], value))
                throw failure("library-source-conflict");
            } else {
              if (item.state !== "staged") throw failure();
              additions[name] = value;
            }
          }
          if (Object.keys(additions).length) await write(additions);
          return {
            id,
            payloadIndex,
            chunkIndexes: copy.map((chunk) => chunk.index),
          };
        });
      },
      commit(id, options = {}) {
        const signal = options.signal;
        return run(async () => {
          signal?.throwIfAborted();
          const state = await inventory(),
            item = state.items.find((item) => item.descriptor.id === id);
          if (!item) throw failure();
          const reader = await verify(
            item,
            (payload) => payloadText(item, payload, signal),
            { signal },
          );
          let summary;
          try {
            summary = summaryOf(reader);
          } finally {
            reader.close();
          }
          signal?.throwIfAborted();
          if (item.state === "committed") {
            if (!same(item.summary, summary)) throw failure();
          } else
            await write({
              [manifestKey(id)]: { ...item, state: "committed", summary },
            });
          signal?.throwIfAborted();
          return { id, state: "committed", summary };
        });
      },
      async open(id, options = {}) {
        const signal = options.signal;
        const item = await run(async () => {
          signal?.throwIfAborted();
          await inventory();
          return currentCommitted(id);
        });
        const reader = await verify(
          item,
          (payload) =>
            run(async () => {
              const current = await currentCommitted(id, item.descriptor);
              return payloadText(current, payload, signal);
            }),
          { signal },
        );
        if (!same(item.summary, summaryOf(reader))) {
          reader.close();
          throw failure();
        }
        let busy = false,
          closed = false;
        const close = () => {
          closed = true;
          reader.close();
        };
        const guarded = async (work) => {
          signal?.throwIfAborted();
          if (closed)
            throw new DOMException(
              "The source reader is closed.",
              "AbortError",
            );
          if (busy) throw failure("library-source-invalid");
          busy = true;
          try {
            await run(() => currentCommitted(id, item.descriptor));
            signal?.throwIfAborted();
            if (closed)
              throw new DOMException(
                "The source reader is closed.",
                "AbortError",
              );
            const result = await work();
            // Even cached catalog reads re-check vault access. Unlocking later
            // never revives a capability that failed its lock/identity fence.
            await run(() => currentCommitted(id, item.descriptor));
            signal?.throwIfAborted();
            if (closed)
              throw new DOMException(
                "The source reader is closed.",
                "AbortError",
              );
            return result;
          } catch (error) {
            close();
            throw error;
          } finally {
            busy = false;
          }
        };
        return Object.freeze({
          entryCount: reader.entryCount,
          ...summaryOf(reader),
          sourceCount: reader.sourceCount,
          committedSourceCount: reader.committedSourceCount,
          stagedSourceCount: reader.stagedSourceCount,
          reviewRecordCount: reader.reviewRecordCount,
          // Revalidate access for consumers whose own caches can satisfy reads.
          verifyAccess: () => guarded(async () => undefined),
          readCatalog: () => guarded(() => reader.readCatalog()),
          readPayload: (index) => guarded(() => reader.readPayload(index)),
          readDocument: (index) => guarded(() => reader.readDocument(index)),
          // Opaque authenticated records retain their original catalog position.
          // Typed review validation/application belongs to the caller; cached
          // payloads must still pass the same lock/source fences as documents.
          readReviewRecord: (index) =>
            guarded(() => reader.readReviewRecord(index)),
          readUpload: (index) => guarded(() => reader.readUpload(index)),
          readUploadInfo: (index) =>
            guarded(() => reader.readUploadInfo(index)),
          readSource: (index) => guarded(() => reader.readSource(index)),
          readSourceChunks: (sourceIndex, payloadIndex) =>
            guarded(() => reader.readSourceChunks(sourceIndex, payloadIndex)),
          close,
        });
      },
      list() {
        return run(async () =>
          (await inventory()).items.map((item) => ({
            descriptor: item.descriptor,
            state: item.state,
            ...(item.summary ? { summary: item.summary } : {}),
          })),
        );
      },
      /** Portable, backpressured record traversal. A consumer must finalize
       * ONLY after this promise succeeds, never on an individual source-end.
       * Never re-enter this repository from visit. No raw storage keys escape.
       * @param {Function} visit @param {Options} [options] */
      exportRecords(visit, options = {}) {
        const signal = options.signal;
        return run(async () => {
          signal?.throwIfAborted();
          if (typeof visit !== "function")
            throw failure("library-source-invalid");
          const state = await inventory();
          let committedCount = 0,
            stagedCount = 0;
          for (const item of state.items) {
            signal?.throwIfAborted();
            if (item.state === "committed") {
              const reader = await verify(
                item,
                (payload) => payloadText(item, payload, signal),
                { signal },
              );
              try {
                if (!same(item.summary, summaryOf(reader))) throw failure();
              } finally {
                reader.close();
              }
              committedCount++;
            } else {
              // Preserve incomplete graphs. Complete individual payloads still
              // have to match their original identities before export succeeds.
              for (const [
                payload,
                entry,
              ] of item.descriptor.entries.entries()) {
                if (
                  Array.from({ length: entry.chunkCount }, (_, i) =>
                    chunkKey(item.descriptor.id, payload, i),
                  ).every((key) => state.present.has(key))
                )
                  await payloadText(item, payload, signal);
              }
              stagedCount++;
            }
            await visit({
              type: "source",
              descriptor: structuredClone(item.descriptor),
              state: item.state,
            });
            for (const [payload, entry] of item.descriptor.entries.entries()) {
              for (
                let start = 0;
                start < entry.chunkCount;
                start += E.MAX_BATCH_CHUNKS
              ) {
                const chunks = await chunkBatch(item, payload, start, signal);
                if (chunks.length)
                  await visit({
                    type: "chunks",
                    sourceId: item.descriptor.id,
                    payloadIndex: payload,
                    chunks,
                  });
                signal?.throwIfAborted();
              }
            }
            await visit({ type: "source-end", sourceId: item.descriptor.id });
            signal?.throwIfAborted();
          }
          const remaining = await names();
          if (
            remaining.length !== state.present.size ||
            remaining.some((key) => !state.present.has(key)) ||
            !same(await index(), state.list)
          )
            throw failure("library-source-unconfirmed");
          signal?.throwIfAborted();
          return { committedCount, stagedCount };
        });
      },
    });
  }
  root.MinutesLibraryEvidence = Object.freeze({
    PREFIX,
    INDEX_KEY,
    FORMAT,
    MAX_DESCRIPTOR_BYTES,
    describe,
    validateDescriptor,
    openNested,
    createRepository,
  });
})(typeof self !== "undefined" ? self : globalThis);
