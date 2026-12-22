/* Native-library semantics over the authenticated multi-payload transport.
 * Read-only preparation: no storage writes, downloads, or implicit draft edits. */
(function (root) {
  "use strict";
  const F = root.MinutesVaultLibraryFile;
  const E = root.MinutesReviewEvidence;
  const C = root.MinutesVaultBackupSet;
  // Format v2 renames the catalog; its version numbers stay payload tiers.
  // Nested retained catalogs may be either generation, so both are read.
  const FORMAT = "minutes-native-library";
  const LEGACY_FORMAT = "sureminutes-native-library";
  const VERSION = 1;
  const GRAPH_VERSION = 2;
  const REVIEW_VERSION = 3;
  const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
  const MAX_PART_BYTES = 7 * 1024 * 1024;
  const encoder = new TextEncoder();
  // Same-realm, identity-only authority. Never accept serialized tokens or keep
  // the caller's document graph alive in this private association.
  const preparedDocuments = new WeakMap();
  /** @typedef {{signal?:AbortSignal}} Options */
  function failure(code = "library-catalog-invalid") {
    return Object.assign(
      new Error(
        code === "library-file-too-large"
          ? "This complete library exceeds the bounded library-file capacity. Nothing was exported or restored. Keep the original files and browser profile."
          : "This library catalog or its retained originals could not be verified. Keep the original file; nothing was restored.",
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
      throw failure();
  }
  function boundedParse(text, max) {
    // UTF-8 requires at most three bytes per UTF-16 code unit, including
    // replacement characters. Only measure exactly near the byte limit.
    if (
      typeof text !== "string" ||
      text.length > max ||
      (text.length > Math.floor(max / 3) && encoder.encode(text).length > max)
    )
      throw failure();
    try {
      return JSON.parse(text);
    } catch {
      throw failure();
    }
  }
  function metadata(value) {
    if (
      typeof value.exportedAt !== "string" ||
      value.exportedAt.length > 64 ||
      !Number.isFinite(Date.parse(value.exportedAt)) ||
      typeof value.extensionVersion !== "string" ||
      !/^\d+(?:\.\d+){0,3}$/.test(value.extensionVersion) ||
      value.extensionVersion.length > 32
    )
      throw failure();
  }
  function reviewRecordName(name) {
    if (typeof name !== "string" || !/^[a-z0-9][a-z0-9:._-]{0,255}$/.test(name))
      throw failure();
  }
  function serializeDocument(inputDocument, sessionCore) {
    const document = sessionCore.exportableDocument(inputDocument);
    if (
      !sessionCore.inspectV2Document(document, document?.captions, {
        validateOnly: true,
      }).ok
    )
      throw failure();
    return JSON.stringify(document);
  }
  /** Validate and freeze export bytes before yielding to an async writer.
   * Internal optimization only: callers must use the same canonical core for
   * preparation and writing. No authority survives structured cloning/messaging.
   * @param {any} document @param {any} sessionCore */
  function prepareDocument(document, sessionCore) {
    const text = serializeDocument(document, sessionCore);
    const token = Object.freeze(Object.create(null));
    preparedDocuments.set(token, { text, sessionCore });
    return token;
  }
  function documentText(inputDocument, sessionCore) {
    const prepared = preparedDocuments.get(inputDocument);
    if (!prepared) return serializeDocument(inputDocument, sessionCore);
    if (prepared.sessionCore !== sessionCore) throw failure();
    return prepared.text;
  }
  /** Own a fresh writer so no caller can finalize a partial catalog on failure.
   * Documents must come from the caller's durable, coherent library view.
   * Evidence is the canonical worker repository's read-only traversal.
   * @param {{documents:Iterable<any>|AsyncIterable<any>, evidence:{exportUploads:Function}, sources?:{exportRecords:Function}, reviewRecords?:{exportRecords:Function}, exportedAt:string, extensionVersion:string}} input
   * @param {any} header @param {CryptoKey} key @param {any} sessionCore
   * @param {Options} [options] */
  async function writeNative(input, header, key, sessionCore, options = {}) {
    const signal = options.signal;
    const writer = F.createWriter(header, key, options);
    try {
      signal?.throwIfAborted();
      metadata(input);
      const withSources = Object.hasOwn(input, "sources");
      const withReview = Object.hasOwn(input, "reviewRecords");
      if (withSources && typeof input.sources?.exportRecords !== "function")
        throw failure();
      if (
        withReview &&
        (!withSources ||
          typeof input.reviewRecords?.exportRecords !== "function")
      )
        throw failure();
      const pool = new Map();
      // Reuse only authenticated exact file payloads, never document positions
      // or caption turns. No second in-memory library of plaintext is retained.
      const append = async (text) => {
        if (!withSources) return writer.append(text);
        signal?.throwIfAborted();
        const descriptor = await E.describe(text);
        const existing = pool.get(descriptor.id);
        if (existing) {
          if (
            existing.descriptor.byteLength !== descriptor.byteLength ||
            existing.descriptor.textLength !== descriptor.textLength
          )
            throw failure();
          return existing.index;
        }
        const index = await writer.append(text);
        pool.set(descriptor.id, { descriptor, index });
        return index;
      };
      const catalog = {
        format: FORMAT,
        version: withReview
          ? REVIEW_VERSION
          : withSources
            ? GRAPH_VERSION
            : VERSION,
        exportedAt: input.exportedAt,
        extensionVersion: input.extensionVersion,
        documents: [],
        uploads: [],
        ...(withSources ? { sources: [] } : {}),
        ...(withReview ? { reviewRecords: [] } : {}),
      };
      let catalogBytes = encoder.encode(JSON.stringify(catalog)).length;
      const account = (value, comma) => {
        catalogBytes +=
          encoder.encode(JSON.stringify(value)).length + (comma ? 1 : 0);
        if (catalogBytes > MAX_CATALOG_BYTES)
          throw failure("library-file-too-large");
      };
      // End this activation before reading originals. Block-scoped loop values
      // can otherwise keep the final input/export document graphs reachable
      // throughout the rest of this asynchronous export.
      async function appendDocuments() {
        for await (const inputDocument of input.documents) {
          signal?.throwIfAborted();
          const text = documentText(inputDocument, sessionCore);
          // A native file preserves independent versions and originals. Bound
          // each editable payload, not the sum of positional recovery copies.
          C.accountLaunchText(text);
          const index = await append(text);
          account(index, catalog.documents.length > 0);
          catalog.documents.push(index);
        }
      }
      await appendDocuments();
      await input.evidence.exportUploads(
        async (upload) => {
          const descriptor = structuredClone(upload.descriptor),
            state = upload.state,
            parts = [];
          for (
            let offset = 0;
            offset < upload.chunks.length;
            offset += E.MAX_BATCH_CHUNKS
          ) {
            signal?.throwIfAborted();
            // JSON escaping is intentional: raw UTF-16 storage slices may split
            // a surrogate pair. UTF-8 replacement would destroy original evidence.
            const text = JSON.stringify({
              id: descriptor.id,
              chunks: upload.chunks.slice(offset, offset + E.MAX_BATCH_CHUNKS),
            });
            if (encoder.encode(text).length > MAX_PART_BYTES) throw failure();
            parts.push(await append(text));
          }
          const entry = { descriptor, state, parts };
          account(entry, catalog.uploads.length > 0);
          catalog.uploads.push(entry);
        },
        { signal },
      );
      if (withSources) {
        let active = null,
          payload = -1,
          chunks = [];
        const sourceIds = new Set();
        const flush = async () => {
          if (payload < 0) return;
          const descriptor = active.descriptor.entries[payload];
          await E.verifyUpload(
            { descriptor, state: "staged", chunks },
            sessionCore,
          );
          if (chunks.length === descriptor.chunkCount) {
            active.payloads[payload] = {
              entry: await append(chunks.map((chunk) => chunk.text).join("")),
            };
          } else {
            if (active.state === "committed") throw failure();
            const parts = [];
            for (
              let start = 0;
              start < chunks.length;
              start += E.MAX_BATCH_CHUNKS
            ) {
              const text = JSON.stringify({
                id: active.descriptor.id,
                payloadIndex: payload,
                chunks: chunks.slice(start, start + E.MAX_BATCH_CHUNKS),
              });
              if (encoder.encode(text).length > MAX_PART_BYTES) throw failure();
              parts.push(await append(text));
            }
            active.payloads[payload] = { parts };
          }
          chunks = [];
        };
        await input.sources.exportRecords(
          async (record) => {
            signal?.throwIfAborted();
            if (record.type === "source") {
              if (active || sourceIds.has(record.descriptor?.id))
                throw failure();
              const descriptor =
                await root.MinutesLibraryEvidence.validateDescriptor(
                  record.descriptor,
                );
              if (!["staged", "committed"].includes(record.state))
                throw failure();
              sourceIds.add(descriptor.id);
              active = {
                descriptor,
                state: record.state,
                payloads: descriptor.entries.map(() => ({ parts: [] })),
              };
              payload = -1;
            } else if (record.type === "chunks") {
              if (
                !active ||
                record.sourceId !== active.descriptor.id ||
                !Number.isSafeInteger(record.payloadIndex) ||
                record.payloadIndex < 0 ||
                record.payloadIndex >= active.payloads.length ||
                record.payloadIndex < payload ||
                !Array.isArray(record.chunks) ||
                !record.chunks.length ||
                record.chunks.length > E.MAX_BATCH_CHUNKS
              )
                throw failure();
              if (record.payloadIndex !== payload) {
                await flush();
                payload = record.payloadIndex;
              }
              chunks.push(...structuredClone(record.chunks));
              E.validateUploadShape({
                descriptor: active.descriptor.entries[payload],
                state: "staged",
                chunks,
              });
            } else if (record.type === "source-end") {
              if (!active || record.sourceId !== active.descriptor.id)
                throw failure();
              await flush();
              if (
                active.state === "committed" &&
                active.payloads.some((part) => !Object.hasOwn(part, "entry"))
              )
                throw failure();
              account(active, catalog.sources.length > 0);
              catalog.sources.push(active);
              active = null;
              payload = -1;
            } else throw failure();
          },
          { signal },
        );
        if (active) throw failure();
      }
      if (withReview) {
        const names = new Set();
        await input.reviewRecords.exportRecords(
          async (record) => {
            signal?.throwIfAborted();
            fields(record, ["name", "text"]);
            reviewRecordName(record.name);
            if (names.has(record.name)) throw failure();
            // Opaque JSON evidence, not executable review state. The review app
            // must validate its complete manifest before offering editable recovery.
            // Keep spelling/whitespace exact; never parse and reserialize the source.
            boundedParse(record.text, F.MAX_ENTRY_BYTES);
            const entry = {
              name: record.name,
              payload: await append(record.text),
            };
            names.add(record.name);
            account(entry, catalog.reviewRecords.length > 0);
            catalog.reviewRecords.push(entry);
          },
          { signal },
        );
      }
      if (
        !catalog.documents.length &&
        !catalog.uploads.length &&
        !catalog.sources?.length &&
        !catalog.reviewRecords?.length
      )
        throw failure();
      const text = JSON.stringify(catalog);
      if (encoder.encode(text).length > MAX_CATALOG_BYTES)
        throw failure("library-file-too-large");
      await writer.append(text);
      signal?.throwIfAborted();
      return await writer.finish();
    } finally {
      writer.close();
    }
  }

  /** Authenticate with F.open/openWithKey first. This validates every semantic
   * payload before returning a read-only capability. It never restores anything.
   * The original catalog text remains available for exact source-graph retention.
   * The reader must be immutable/authenticated; no arbitrary mutable JSON reader.
   * @param {{entryCount:number,read:Function,close:Function}} reader
   * @param {any} sessionCore @param {Options} [options] */
  async function openNative(reader, sessionCore, options = {}) {
    return openCatalog(reader, sessionCore, options, {
      visiting: new Set(),
      verified: new Set(),
      count: 0,
    });
  }
  async function openCatalog(reader, sessionCore, options, graphs) {
    const signal = options.signal;
    let closed = false,
      busy = false;
    /** @type {{index:number,text:string}|null} */
    let reviewPayload = null;
    const check = () => {
      signal?.throwIfAborted();
      if (closed)
        throw new DOMException("The library reader is closed.", "AbortError");
    };
    const close = () => {
      closed = true;
      reviewPayload = null;
      signal?.removeEventListener("abort", close);
      reader.close();
    };
    signal?.addEventListener("abort", close, { once: true });
    try {
      check();
      if (
        !Number.isSafeInteger(reader.entryCount) ||
        reader.entryCount < 1 ||
        reader.entryCount > F.MAX_ENTRIES
      )
        throw failure();
      const catalogText = await reader.read(reader.entryCount - 1);
      const catalog = boundedParse(catalogText, MAX_CATALOG_BYTES);
      fields(catalog, [
        "format",
        "version",
        "exportedAt",
        "extensionVersion",
        "documents",
        "uploads",
        ...([GRAPH_VERSION, REVIEW_VERSION].includes(catalog.version)
          ? ["sources"]
          : []),
        ...(catalog.version === REVIEW_VERSION ? ["reviewRecords"] : []),
      ]);
      metadata(catalog);
      if (
        ![FORMAT, LEGACY_FORMAT].includes(catalog.format) ||
        ![VERSION, GRAPH_VERSION, REVIEW_VERSION].includes(catalog.version) ||
        !Array.isArray(catalog.documents) ||
        !Array.isArray(catalog.uploads) ||
        ([GRAPH_VERSION, REVIEW_VERSION].includes(catalog.version) &&
          !Array.isArray(catalog.sources)) ||
        (catalog.version === REVIEW_VERSION &&
          !Array.isArray(catalog.reviewRecords)) ||
        (!catalog.documents.length &&
          !catalog.uploads.length &&
          !catalog.sources?.length &&
          !catalog.reviewRecords?.length)
      )
        throw failure();
      // v1 retains strict one-use ordered references. v2 permits exact payload
      // reuse while retaining every semantic position. Neither permits orphans.
      let next = 0;
      const referenced = new Set();
      const reference = (index) => {
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= reader.entryCount - 1
        )
          throw failure();
        if (catalog.version === VERSION && index !== next++) throw failure();
        referenced.add(index);
      };
      for (const index of catalog.documents) reference(index);
      const ids = new Set();
      for (const upload of catalog.uploads) {
        fields(upload, ["descriptor", "state", "parts"]);
        if (!Array.isArray(upload.parts) || ids.has(upload.descriptor?.id))
          throw failure();
        // Empty staging is valid. Validate descriptors without inventing chunks
        // or calling committed sources complete before payload validation.
        E.validateUploadShape({
          descriptor: upload.descriptor,
          state: "staged",
          chunks: [],
        });
        if (!["staged", "committed"].includes(upload.state)) throw failure();
        ids.add(upload.descriptor.id);
        for (const index of upload.parts) reference(index);
      }
      const sources = catalog.sources || [],
        sourceIds = new Set();
      for (const source of sources) {
        fields(source, ["descriptor", "state", "payloads"]);
        await root.MinutesLibraryEvidence.validateDescriptor(source.descriptor);
        if (
          sourceIds.has(source.descriptor.id) ||
          !["staged", "committed"].includes(source.state) ||
          !Array.isArray(source.payloads) ||
          source.payloads.length !== source.descriptor.entries.length
        )
          throw failure();
        sourceIds.add(source.descriptor.id);
        for (const mapping of source.payloads) {
          if (mapping && Object.hasOwn(mapping, "entry")) {
            fields(mapping, ["entry"]);
            reference(mapping.entry);
          } else {
            fields(mapping, ["parts"]);
            if (
              !Array.isArray(mapping.parts) ||
              (source.state === "committed" && !mapping.parts.length)
            )
              throw failure();
            for (const index of mapping.parts) reference(index);
          }
        }
      }
      const reviewRecords = catalog.reviewRecords || [],
        reviewNames = new Set();
      for (const record of reviewRecords) {
        fields(record, ["name", "payload"]);
        reviewRecordName(record.name);
        if (reviewNames.has(record.name)) throw failure();
        reviewNames.add(record.name);
        reference(record.payload);
      }
      if (referenced.size !== reader.entryCount - 1) throw failure();
      async function reviewRecordAt(index) {
        check();
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= reviewRecords.length
        )
          throw failure();
        const record = reviewRecords[index];
        // Equal named records can share an immutable authenticated payload.
        // Retain only the last payload, not an aggregate plaintext library.
        // Every call still checks cancellation, and close releases this cache.
        if (reviewPayload?.index !== record.payload) {
          reviewPayload = null;
          const text = await reader.read(record.payload);
          check();
          boundedParse(text, F.MAX_ENTRY_BYTES);
          reviewPayload = { index: record.payload, text };
        }
        check();
        return { name: record.name, text: reviewPayload.text };
      }
      async function sourceChunks(sourceIndex, payloadIndex) {
        check();
        if (
          !Number.isSafeInteger(sourceIndex) ||
          sourceIndex < 0 ||
          sourceIndex >= sources.length
        )
          throw failure();
        const source = sources[sourceIndex];
        if (
          !Number.isSafeInteger(payloadIndex) ||
          payloadIndex < 0 ||
          payloadIndex >= source.payloads.length
        )
          throw failure();
        const descriptor = source.descriptor.entries[payloadIndex],
          mapping = source.payloads[payloadIndex],
          chunks = [];
        if (Object.hasOwn(mapping, "entry")) {
          const text = await reader.read(mapping.entry);
          if (typeof text !== "string" || text.length !== descriptor.textLength)
            throw failure();
          for (let index = 0; index < descriptor.chunkCount; index++)
            chunks.push({
              index,
              text: text.slice(
                index * E.CHUNK_CHARS,
                (index + 1) * E.CHUNK_CHARS,
              ),
            });
        } else {
          for (const index of mapping.parts) {
            check();
            const part = boundedParse(await reader.read(index), MAX_PART_BYTES);
            fields(part, ["id", "payloadIndex", "chunks"]);
            if (
              part.id !== source.descriptor.id ||
              part.payloadIndex !== payloadIndex ||
              !Array.isArray(part.chunks) ||
              !part.chunks.length ||
              part.chunks.length > E.MAX_BATCH_CHUNKS
            )
              throw failure();
            chunks.push(...part.chunks);
            E.validateUploadShape({ descriptor, state: "staged", chunks });
          }
        }
        E.validateUploadShape({ descriptor, state: source.state, chunks });
        await E.verifyUpload(
          { descriptor, state: "staged", chunks },
          sessionCore,
        );
        if (chunks.length === descriptor.chunkCount) {
          const text = chunks.map((chunk) => chunk.text).join("");
          if (!E.isWellFormedText(text)) throw failure();
        }
        check();
        return chunks;
      }
      async function verifySourceGraph(index) {
        const source = sources[index],
          id = source.descriptor.id;
        // Validate this mapping even when another mapping has the same source
        // identity; it cannot borrow verification of different referenced bytes.
        for (let payload = 0; payload < source.payloads.length; payload++)
          await sourceChunks(index, payload);
        if (source.state !== "committed" || graphs.verified.has(id)) return;
        if (graphs.visiting.has(id) || ++graphs.count > F.MAX_ENTRIES)
          throw failure();
        graphs.visiting.add(id);
        let nested;
        try {
          nested = await openCatalog(
            {
              entryCount: source.descriptor.entries.length,
              read: async (payload) =>
                (await sourceChunks(index, payload))
                  .map((chunk) => chunk.text)
                  .join(""),
              close: () => {},
            },
            sessionCore,
            options,
            graphs,
          );
          graphs.verified.add(id);
        } finally {
          nested?.close();
          graphs.visiting.delete(id);
        }
      }
      async function documentAt(index) {
        check();
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= catalog.documents.length
        )
          throw failure();
        const document = boundedParse(
          await reader.read(catalog.documents[index]),
          F.MAX_ENTRY_BYTES,
        );
        check();
        if (
          !sessionCore.inspectV2Document(document, document?.captions, {
            validateOnly: true,
          }).ok
        )
          throw failure();
        return document;
      }
      async function uploadAt(index) {
        check();
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= catalog.uploads.length
        )
          throw failure();
        const entry = catalog.uploads[index],
          chunks = [];
        for (const payload of entry.parts) {
          check();
          const part = boundedParse(await reader.read(payload), MAX_PART_BYTES);
          fields(part, ["id", "chunks"]);
          if (
            part.id !== entry.descriptor.id ||
            !Array.isArray(part.chunks) ||
            !part.chunks.length ||
            part.chunks.length > E.MAX_BATCH_CHUNKS
          )
            throw failure();
          chunks.push(...part.chunks);
          // Refuse accumulation beyond one source, even from authenticated but
          // semantically hostile input. Exact positions/lengths follow below.
          if (chunks.length > entry.descriptor.chunkCount) throw failure();
          E.validateUploadShape({
            descriptor: entry.descriptor,
            state: "staged",
            chunks,
          });
        }
        const upload = {
          descriptor: structuredClone(entry.descriptor),
          state: entry.state,
          chunks,
        };
        await E.verifyUpload(upload, sessionCore);
        check();
        return upload;
      }
      // Every physical entry was authenticated by the immutable transport.
      // Validate an identical payload once per semantic role and catalog.
      // All references, names and orphan checks above still apply. Keep all
      // logical positions, and fetch anew on explicit document reads.
      const validated = new Set();
      for (let i = 0; i < catalog.documents.length; i++) {
        check();
        const payload = catalog.documents[i];
        if (validated.has(payload)) continue;
        await documentAt(i);
        validated.add(payload);
      }
      validated.clear();
      for (let i = 0; i < catalog.uploads.length; i++) await uploadAt(i);
      for (let i = 0; i < sources.length; i++) await verifySourceGraph(i);
      for (let i = 0; i < reviewRecords.length; i++) {
        check();
        const { payload } = reviewRecords[i];
        if (validated.has(payload)) continue;
        await reviewRecordAt(i);
        validated.add(payload);
      }
      validated.clear();
      reviewPayload = null;
      check();
      // One semantic source at a time. A rejected concurrent call cannot clear
      // the first call's guard; closing also revokes the underlying file reader.
      const exclusive = async (work) => {
        check();
        if (busy) throw failure();
        busy = true;
        try {
          return await work();
        } finally {
          busy = false;
        }
      };
      return Object.freeze({
        entryCount: reader.entryCount,
        documentCount: catalog.documents.length,
        reviewRecordCount: reviewRecords.length,
        committedCount: catalog.uploads.filter(
          (upload) => upload.state === "committed",
        ).length,
        stagedCount: catalog.uploads.filter(
          (upload) => upload.state === "staged",
        ).length,
        sourceCount: sources.length,
        committedSourceCount: sources.filter(
          (source) => source.state === "committed",
        ).length,
        stagedSourceCount: sources.filter((source) => source.state === "staged")
          .length,
        readSource: (index) =>
          exclusive(async () => {
            if (
              !Number.isSafeInteger(index) ||
              index < 0 ||
              index >= sources.length
            )
              throw failure();
            return {
              descriptor: structuredClone(sources[index].descriptor),
              state: sources[index].state,
            };
          }),
        readSourceChunks: (sourceIndex, payloadIndex) =>
          exclusive(() => sourceChunks(sourceIndex, payloadIndex)),
        // Exact input catalog and payloads must both be retained on future
        // import; meeting copies alone are NOT an original backup copy.
        readCatalog: () => exclusive(async () => catalogText),
        readPayload: (index) =>
          exclusive(async () => {
            if (
              !Number.isSafeInteger(index) ||
              index < 0 ||
              index >= reader.entryCount - 1
            )
              throw failure();
            const text = await reader.read(index);
            check();
            return text;
          }),
        readDocument: (index) => exclusive(() => documentAt(index)),
        // The catalog and every upload were verified before this capability was
        // returned. Listing metadata must not decrypt/assemble transcript text.
        readUploadInfo: (index) =>
          exclusive(async () => {
            if (
              !Number.isSafeInteger(index) ||
              index < 0 ||
              index >= catalog.uploads.length
            )
              throw failure();
            const { descriptor, state } = catalog.uploads[index];
            return { descriptor: structuredClone(descriptor), state };
          }),
        readUpload: (index) => exclusive(() => uploadAt(index)),
        readReviewRecord: (index) => exclusive(() => reviewRecordAt(index)),
        close,
      });
    } catch (error) {
      close();
      signal?.throwIfAborted();
      if (error?.name === "AbortError") throw error;
      throw failure();
    }
  }
  root.MinutesVaultLibraryCatalog = Object.freeze({
    FORMAT,
    LEGACY_FORMAT,
    VERSION,
    GRAPH_VERSION,
    REVIEW_VERSION,
    MAX_CATALOG_BYTES,
    MAX_PART_BYTES,
    prepareDocument,
    writeNative,
    openNative,
  });
})(typeof self !== "undefined" ? self : globalThis);
