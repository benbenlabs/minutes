/* Immutable review-backup evidence. Pure validators are shared with the panel;
 * only the worker creates repositories, using the encrypted vault area.
 * This does not apply unfinished edits or interpret unknown review metadata. */
(function (root) {
  "use strict";
  // Format v2 logical namespace (docs/FORMAT_V2.md); v1 labels stay readable.
  const PREFIX = "minutes:v3:review-evidence:";
  const INDEX_FORMATS = [
    "minutes-review-evidence-index",
    "sureminutes-review-evidence-index",
  ];
  const MANIFEST_FORMATS = [
    "minutes-review-evidence",
    "sureminutes-review-evidence",
  ];
  const DRAFT_FORMATS = ["minutes-review-draft", "sureminutes-review-draft"];
  const INDEX_KEY = `${PREFIX}index`;
  const CHUNK_CHARS = 128 * 1024;
  // Even worst-case JSON escaping fits eight chunks within a 7 MiB private
  // request. Preserve the on-disk chunk format; only the write batch changes.
  const MAX_BATCH_CHUNKS = 8;
  // Bound complete originals and their serialized collection independently of
  // the legacy 40 MiB encrypted codec. The full backup still preflights its own
  // JSON framing/escaping against the complete-set limit before export/restore.
  const MAX_BYTES = 256 * 1024 * 1024;
  const MAX_SOURCE_DEPTH = 8;
  /** @typedef {{id:string,byteLength:number,textLength:number,chunkCount:number}} EvidenceDescriptor */
  /** @typedef {{index:number,text:string}} EvidenceChunk */
  /** @typedef {{descriptor:EvidenceDescriptor,state:"staged"|"committed",chunks:EvidenceChunk[]}} EvidenceUpload */
  /** @typedef {{formatVersion:1,uploads:EvidenceUpload[]}} EvidenceSnapshot */
  const encoder = new TextEncoder();
  const nativeWellFormed = /** @type {any} */ (String.prototype).isWellFormed;
  /** Equivalent to an exact UTF-8 encode/decode round trip with ignoreBOM:true,
   * without materializing encoded bytes or a second full string. Never repair
   * lone surrogates: retained originals must remain exact. Check after joining
   * transport chunks because a valid pair may cross a chunk boundary.
   * @param {unknown} text */
  function isWellFormedText(text) {
    if (typeof text !== "string") return false;
    if (typeof nativeWellFormed === "function")
      return nativeWellFormed.call(text);
    for (let index = 0; index < text.length; index++) {
      const unit = text.charCodeAt(index);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        if (++index >= text.length) return false;
        const tail = text.charCodeAt(index);
        if (tail < 0xdc00 || tail > 0xdfff) return false;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
    }
    return true;
  }
  const object = (value) =>
    value && typeof value === "object" && !Array.isArray(value);
  const validId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  const manifestKey = (id) => `${PREFIX}${id}:manifest`;
  const chunkKey = (id, index) => `${PREFIX}${id}:chunk:${index}`;
  function failure(code = "review-evidence-corrupt") {
    return Object.assign(
      new Error(
        {
          "review-evidence-invalid":
            "This review backup could not be verified. Keep the original file; no recovery edits were applied.",
          "review-evidence-corrupt":
            "Retained review backup evidence is incomplete or changed. Keep the browser profile and original file. Do not delete or overwrite the stored copies.",
          "review-evidence-conflict":
            "This upload identity belongs to different review backup data. Keep both originals and start a separate upload.",
          "review-evidence-unconfirmed":
            "The review backup save could not be confirmed. Keep the original file and retry this same upload; any stored chunks are retained.",
          "review-evidence-pending":
            "This review backup has not finished verification. Retry the same upload before exporting it.",
          "review-evidence-depth":
            "This backup contains more than eight nested original-backup layers. Keep the original file and use a compatible recovery tool; nothing was applied.",
        }[code],
      ),
      { code },
    );
  }
  // Parsed JSON originals need native quoting and property order, not another
  // complete serialized string alongside Web Crypto's required byte buffer.
  // Compact/2-space checksum spelling stays unchanged. Generic callers with
  // accessors, custom prototypes/toJSON or non-JSON values use native stringify.
  function checksumBytes(value, pretty) {
    const native = Symbol("native JSON required");
    const ancestors = new Set();
    function* pieces(item, depth = 0) {
      // Do not impose the generator's lower call-stack limit on valid deeply
      // nested JSON. Its historical native serialization remains the fallback.
      if (depth > 128) throw native;
      if (item === null || typeof item !== "object") {
        if (["undefined", "function", "symbol", "bigint"].includes(typeof item))
          throw native;
        yield JSON.stringify(item);
        return;
      }
      const array = Array.isArray(item);
      const prototype = Object.getPrototypeOf(item);
      if (
        (prototype !== null &&
          prototype !== (array ? Array.prototype : Object.prototype)) ||
        "toJSON" in item ||
        ancestors.has(item)
      )
        throw native;
      ancestors.add(item);
      try {
        const keys = array
          ? Array.from({ length: item.length }, (_, index) => index)
          : Object.keys(item);
        yield array ? "[" : "{";
        for (let index = 0; index < keys.length; index++) {
          const key = keys[index];
          const field = Object.getOwnPropertyDescriptor(item, key);
          if (!field || !Object.hasOwn(field, "value")) throw native;
          if (index) yield ",";
          if (pretty) yield "\n" + "  ".repeat(depth + 1);
          if (!array) {
            yield JSON.stringify(key);
            yield pretty ? ": " : ":";
          }
          yield* pieces(field.value, depth + 1);
        }
        if (pretty && keys.length) yield "\n" + "  ".repeat(depth);
        yield array ? "]" : "}";
      } finally {
        ancestors.delete(item);
      }
    }
    let length = 0;
    try {
      for (const piece of pieces(value)) length += encoder.encode(piece).length;
    } catch (error) {
      if (error !== native) throw error;
      return encoder.encode(
        JSON.stringify(value, null, pretty ? 2 : undefined),
      );
    }
    const bytes = new Uint8Array(length);
    try {
      let offset = 0;
      for (const piece of pieces(value)) {
        const { read, written } = encoder.encodeInto(
          piece,
          bytes.subarray(offset),
        );
        if (read !== piece.length) throw failure("review-evidence-invalid");
        offset += written;
      }
      if (offset !== length) throw failure("review-evidence-invalid");
      return bytes;
    } catch (error) {
      bytes.fill(0);
      throw error;
    }
  }
  async function digest(value, pretty = false) {
    const bytes = checksumBytes(value, pretty);
    try {
      return Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
    } finally {
      bytes.fill(0);
    }
  }
  async function snapshotChecksum(snapshot) {
    return `sha256:${await digest(snapshot)}`;
  }
  function same(a, b) {
    if (a === b) return true;
    if (!object(a) && !Array.isArray(a)) return false;
    if (!b || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
      return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
    );
  }
  function validDescriptor(value) {
    return (
      object(value) &&
      Object.keys(value).length === 4 &&
      validId(value.id) &&
      Number.isSafeInteger(value.byteLength) &&
      value.byteLength > 0 &&
      value.byteLength <= MAX_BYTES &&
      Number.isSafeInteger(value.textLength) &&
      value.textLength > 0 &&
      value.textLength <= value.byteLength &&
      value.chunkCount === Math.ceil(value.textLength / CHUNK_CHARS)
    );
  }
  /** Structural transport only; callers still verify all document, sidecar and
   * draft checksums. Positions preserve separate same-ID/repeated versions.
   * No text deduplication, executable pointers or inferred document identity. */
  function compactBackup(input) {
    if (
      !object(input) ||
      ![1, 2, 4].includes(input.formatVersion) ||
      Object.hasOwn(input, "expandedFormatVersion") ||
      !object(input.reviewLibrary?.state) ||
      !Array.isArray(input.documents) ||
      !Array.isArray(input.reviewLibrary.state.archives)
    )
      throw failure("review-evidence-invalid");
    const state = input.reviewLibrary.state;
    const documents = [
      state.document,
      ...state.archives.map((entry) => entry?.document),
    ];
    if (
      input.documentCount !== documents.length ||
      input.documents.length !== documents.length
    )
      throw failure("review-evidence-invalid");
    const records = input.documents.map((record, index) => {
      if (
        !object(record) ||
        Object.hasOwn(record, "documentIndex") ||
        !same(record.document, documents[index])
      )
        throw failure("review-evidence-invalid");
      const fields = { ...record };
      delete fields.document;
      return { ...fields, documentIndex: index };
    });
    return structuredClone({
      ...input,
      formatVersion: 5,
      expandedFormatVersion: input.formatVersion,
      documents: records,
    });
  }
  /** Expand only fixed positional references into one cloned library graph.
   * Unknown ordinary fields remain untouched; ambiguous mixed encodings fail. */
  function expandBackup(input) {
    if (!object(input) || input.formatVersion !== 5) return input;
    if (
      ![1, 2, 4].includes(input.expandedFormatVersion) ||
      !object(input.reviewLibrary?.state) ||
      !Array.isArray(input.reviewLibrary.state.archives) ||
      !Array.isArray(input.documents)
    )
      throw failure("review-evidence-invalid");
    const copy = structuredClone(input);
    const { expandedFormatVersion, ...output } = copy;
    const state = output.reviewLibrary.state;
    const documents = [
      state.document,
      ...state.archives.map((entry) => entry?.document),
    ];
    if (
      output.documentCount !== documents.length ||
      output.documents.length !== documents.length
    )
      throw failure("review-evidence-invalid");
    output.documents = output.documents.map((record, index) => {
      if (
        !object(record) ||
        record.documentIndex !== index ||
        Object.hasOwn(record, "document") ||
        !object(documents[index])
      )
        throw failure("review-evidence-invalid");
      const fields = { ...record };
      delete fields.documentIndex;
      return { ...fields, document: documents[index] };
    });
    output.formatVersion = expandedFormatVersion;
    return output;
  }
  // JSON string quoting is concatenative except across a surrogate pair. Keep
  // those pairs together and let native JSON.stringify handle every escape.
  // No custom JSON escaping, Unicode repair or digest algorithm is introduced.
  function* identityPieces(text) {
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + CHUNK_CHARS, text.length);
      if (
        end < text.length &&
        text.charCodeAt(end - 1) >= 0xd800 &&
        text.charCodeAt(end - 1) <= 0xdbff &&
        text.charCodeAt(end) >= 0xdc00 &&
        text.charCodeAt(end) <= 0xdfff
      )
        end--;
      yield text.slice(start, end);
      start = end;
    }
  }
  function identityLengths(text) {
    // One reusable native-encoding destination, including worst-case JSON
    // escaping (six ASCII bytes per UTF-16 unit). End its scope and clear it
    // before allocating the complete SHA input; do not accumulate throwaway
    // encoded copies of the source and its quoted spelling while counting.
    const scratch = new Uint8Array(Math.min(text.length, CHUNK_CHARS) * 6);
    let byteLength = 0,
      quotedLength = 2;
    const length = (value) => {
      const { read, written } = encoder.encodeInto(value, scratch);
      if (read !== value.length) throw failure("review-evidence-invalid");
      return written;
    };
    try {
      for (const piece of identityPieces(text)) {
        byteLength += length(piece);
        if (byteLength > MAX_BYTES) throw failure("review-evidence-invalid");
        quotedLength += length(JSON.stringify(piece).slice(1, -1));
      }
      return { byteLength, quotedLength };
    } finally {
      scratch.fill(0);
    }
  }
  async function describe(text) {
    if (typeof text !== "string" || !text.length || text.length > MAX_BYTES)
      throw failure("review-evidence-invalid");
    const { byteLength, quotedLength } = identityLengths(text);
    // Native SHA-256 still requires one complete byte buffer. Prepare exactly
    // UTF8(JSON.stringify(text)) directly, without retaining a full quoted string
    // alongside it. Lone surrogates retain their JSON escape spelling/identity.
    const bytes = new Uint8Array(quotedLength);
    try {
      bytes[0] = bytes[quotedLength - 1] = 0x22;
      let offset = 1;
      for (const piece of identityPieces(text)) {
        const quoted = JSON.stringify(piece).slice(1, -1);
        const { read, written } = encoder.encodeInto(
          quoted,
          bytes.subarray(offset, quotedLength - 1),
        );
        if (read !== quoted.length) throw failure("review-evidence-invalid");
        offset += written;
      }
      if (offset !== quotedLength - 1) throw failure("review-evidence-invalid");
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return {
        id: Array.from(new Uint8Array(hash), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join(""),
        byteLength,
        textLength: text.length,
        chunkCount: Math.ceil(text.length / CHUNK_CHARS),
      };
    } finally {
      bytes.fill(0);
    }
  }
  function descriptorOf(value) {
    return {
      id: value.id,
      byteLength: value.byteLength,
      textLength: value.textLength,
      chunkCount: value.chunkCount,
    };
  }
  function validSummary(value) {
    if (object(value) && Object.hasOwn(value, "sourceFormat"))
      return (
        Object.keys(value).length === 4 &&
        value.sourceFormat === "transcript-v2" &&
        value.formatVersion === 2 &&
        value.documentCount === 1 &&
        value.editorCopyCount === 0
      );
    return (
      object(value) &&
      Object.keys(value).length === 3 &&
      [1, 2, 3, 4, 5].includes(value.formatVersion) &&
      Number.isSafeInteger(value.documentCount) &&
      (value.documentCount > 0 ||
        (value.formatVersion === 3 && value.documentCount === 0)) &&
      Number.isSafeInteger(value.editorCopyCount) &&
      value.editorCopyCount >= 0 &&
      value.editorCopyCount <= value.documentCount
    );
  }
  /** Public documents/checksums are verified; the complete review sidecar is
   * retained as evidence, not normalized or advertised as executable editor state.
   * The review app performs its stricter editor/reference validation on restore. */
  async function verifySource(text, sessionCore) {
    return verifySourceAtDepth(text, sessionCore, 1);
  }
  // A positional view of an already verified source, not a new archive envelope.
  // Do not serialize this view in place of the original or invent an export time.
  function sourceDocuments(input) {
    return input?.schemaVersion === 2
      ? [{ document: input }]
      : expandBackup(input).documents;
  }
  async function verifySourceAtDepth(text, sessionCore, depth) {
    if (depth > MAX_SOURCE_DEPTH) throw failure("review-evidence-depth");
    await describe(text);
    return verifyDescribedSourceAtDepth(text, sessionCore, depth);
  }
  // Private continuation only: each caller has just computed/verified describe
  // for this same immutable primitive string. Never accept an external cached
  // descriptor or "already verified" flag. Keep all semantic/nested checks;
  // avoid allocating and hashing the entire JSON-quoted original a second time.
  async function verifyDescribedSourceAtDepth(text, sessionCore, depth) {
    return (await inspectDescribedSourceAtDepth(text, sessionCore, depth))
      .summary;
  }
  // Own the parse until every semantic/nested checksum has passed. Trusted
  // repository readers can then use this same object, not parse the raw source
  // again or receive an unverified/cached replacement from a caller.
  async function inspectDescribedSourceAtDepth(text, sessionCore, depth) {
    if (depth > MAX_SOURCE_DEPTH) throw failure("review-evidence-depth");
    try {
      // UTF-8 backup export cannot round-trip literal unpaired UTF-16 units.
      // Escaped surrogate spelling in valid file text is unaffected.
      for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = text.charCodeAt(++i);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw failure();
        } else if (unit >= 0xdc00 && unit <= 0xdfff) throw failure();
      }
      const parsed = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
      const input = expandBackup(parsed);
      if (input?.schemaVersion === 2) {
        if (!sessionCore.inspectV2Document(input, input.captions).ok)
          throw failure();
        return {
          source: input,
          summary: {
            sourceFormat: "transcript-v2",
            formatVersion: 2,
            documentCount: 1,
            editorCopyCount: 0,
          },
        };
      }
      // Native archive originals use the same immutable, authenticated upload
      // path. Do not manufacture a review sidecar or reserialize the source.
      if (object(input) && !Object.hasOwn(input, "reviewLibrary"))
        return {
          source: input,
          summary: await verifyNativeSource(input, sessionCore, depth),
        };
      if (
        !object(input) ||
        !["minutes-archive", "sureminutes-archive", "byline-archive"].includes(
          input.format,
        ) ||
        ![1, 2, 4].includes(input.formatVersion) ||
        !Array.isArray(input.documents) ||
        !input.documents.length ||
        input.documentCount !== input.documents.length ||
        typeof input.exportedAt !== "string" ||
        !Number.isFinite(Date.parse(input.exportedAt)) ||
        !object(input.reviewLibrary) ||
        input.reviewLibrary.formatVersion !== 1 ||
        !object(input.reviewLibrary.state) ||
        Object.hasOwn(input, "reviewEvidence") ||
        Object.hasOwn(input, "reviewEvidenceChecksum") ||
        (input.formatVersion === 4) !==
          Object.hasOwn(input.reviewLibrary.state, "reviewEvidence")
      )
        throw failure();
      const state = input.reviewLibrary.state;
      if (
        !Array.isArray(state.archives) ||
        !Array.isArray(state.importWarnings) ||
        !same(
          [state.document, ...state.archives.map((entry) => entry?.document)],
          input.documents.map((record) => record?.document),
        ) ||
        input.reviewLibrary.checksum !== `sha256:${await digest(state, true)}`
      )
        throw failure();
      for (const record of input.documents) {
        if (
          !object(record) ||
          record.checksum !== `sha256:${await digest(record.document, true)}` ||
          !sessionCore.inspectV2Document(
            record.document,
            record.document?.captions,
          ).ok
        )
          throw failure();
      }
      if (
        input.reviewDraftFields !== undefined &&
        (!Array.isArray(input.reviewDraftFields) ||
          input.reviewDraftFields.some(
            (field) =>
              !object(field) ||
              typeof field.label !== "string" ||
              typeof field.value !== "string",
          ))
      )
        throw failure();
      if (
        input.reviewDraftFieldsChecksum !== undefined &&
        (!Array.isArray(input.reviewDraftFields) ||
          input.reviewDraftFieldsChecksum !==
            `sha256:${await digest(input.reviewDraftFields, true)}`)
      )
        throw failure();
      const editorCopyCount = state.archives.filter(
        (entry) =>
          object(entry) && Object.hasOwn(entry, "recoveredEditorDraft"),
      ).length;
      if (
        input.formatVersion !== 4 &&
        (input.formatVersion === 2) !== editorCopyCount > 0
      )
        throw failure();
      if (input.formatVersion === 4) {
        const keys = new Set();
        for (const entry of state.archives) {
          if (
            !object(entry) ||
            typeof entry.key !== "string" ||
            !entry.key.length ||
            keys.has(entry.key) ||
            !Array.isArray(entry.importWarnings) ||
            !(
              entry.savedAt === null ||
              (Number.isFinite(entry.savedAt) &&
                entry.savedAt >= 0 &&
                entry.savedAt <= 8.64e15)
            )
          )
            throw failure();
          keys.add(entry.key);
          if (Object.hasOwn(entry, "recoveredEditorDraft"))
            await verifyTypedCopy(entry);
        }
        await validateSnapshotAtDepth(
          state.reviewEvidence,
          sessionCore,
          depth + 1,
        );
      }
      return {
        source: input,
        summary: {
          formatVersion: parsed.formatVersion,
          documentCount: input.documentCount,
          editorCopyCount,
        },
      };
    } catch (error) {
      if (error?.code === "review-evidence-depth") throw error;
      throw failure("review-evidence-invalid");
    }
  }
  async function verifyNativeSource(input, sessionCore, depth) {
    if (
      !["minutes-archive", "sureminutes-archive", "byline-archive"].includes(
        input.format,
      ) ||
      ![1, 3].includes(input.formatVersion) ||
      !Array.isArray(input.documents) ||
      input.documentCount !== input.documents.length ||
      typeof input.exportedAt !== "string" ||
      !Number.isFinite(Date.parse(input.exportedAt)) ||
      [
        "reviewDraftFields",
        "reviewDraftFieldsChecksum",
        "expandedFormatVersion",
      ].some((key) => Object.hasOwn(input, key)) ||
      (input.formatVersion === 3) !== Object.hasOwn(input, "reviewEvidence") ||
      (input.formatVersion === 3) !==
        Object.hasOwn(input, "reviewEvidenceChecksum")
    )
      throw failure();
    for (const record of input.documents) {
      if (
        !object(record) ||
        Object.hasOwn(record, "documentIndex") ||
        record.checksum !== `sha256:${await digest(record.document, true)}` ||
        !sessionCore.inspectV2Document(
          record.document,
          record.document?.captions,
        ).ok
      )
        throw failure();
    }
    if (input.formatVersion === 3) {
      if (
        input.reviewEvidenceChecksum !==
        (await snapshotChecksum(input.reviewEvidence))
      )
        throw failure();
      await validateSnapshotAtDepth(
        input.reviewEvidence,
        sessionCore,
        depth + 1,
      );
    }
    if (!input.documents.length && !input.reviewEvidence?.uploads.length)
      throw failure();
    return {
      formatVersion: input.formatVersion,
      documentCount: input.documentCount,
      editorCopyCount: 0,
    };
  }
  // Typed copies in format 4 are validated without applying their edits. Legacy
  // format-1/2 originals keep their established opaque-retention contract.
  async function verifyTypedCopy(entry) {
    const exact = (value, keys) =>
      object(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key));
    const copy = entry.recoveredEditorDraft;
    if (!exact(copy, ["anchor", "snapshot"])) throw failure();
    const { anchor, snapshot } = copy;
    const binding = ["format", "version", "kind", "draftId", "documentSha256"];
    if (
      !exact(anchor, [...binding, "document"]) ||
      !exact(snapshot, [...binding, "revision", "updatedAt", "edits"])
    )
      throw failure();
    for (const record of [anchor, snapshot])
      if (
        !DRAFT_FORMATS.includes(record.format) ||
        record.version !== 1 ||
        typeof record.draftId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          record.draftId,
        ) ||
        !validId(record.documentSha256)
      )
        throw failure();
    if (
      anchor.kind !== "anchor" ||
      snapshot.kind !== "snapshot" ||
      anchor.draftId !== snapshot.draftId ||
      anchor.documentSha256 !== snapshot.documentSha256 ||
      typeof anchor.document !== "string" ||
      !anchor.document.length ||
      encoder.encode(JSON.stringify(anchor)).length > 32 * 1024 * 1024 ||
      encoder.encode(JSON.stringify(snapshot)).length > 1024 * 1024 ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 1 ||
      !Number.isInteger(snapshot.updatedAt) ||
      snapshot.updatedAt < 0 ||
      snapshot.updatedAt > 8.64e15 ||
      !Array.isArray(snapshot.edits) ||
      !snapshot.edits.length ||
      snapshot.edits.length > 64
    )
      throw failure();
    const bytes = encoder.encode(anchor.document);
    if (
      new TextDecoder("utf-8", { fatal: true }).decode(bytes) !==
      anchor.document
    )
      throw failure();
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    if (
      hash !== anchor.documentSha256 ||
      !same(JSON.parse(anchor.document), entry.document)
    )
      throw failure();
    const turns = new Set(entry.document.captions.map((turn) => turn.id));
    const slots = new Set();
    for (const edit of snapshot.edits) {
      let slot;
      if (edit?.kind === "overview" && exact(edit, ["kind", "text"]))
        slot = "overview";
      else if (
        edit?.kind === "correction" &&
        exact(edit, ["kind", "turnId", "initialText", "text"]) &&
        typeof edit.turnId === "string" &&
        edit.turnId.length <= 1024 &&
        turns.has(edit.turnId) &&
        typeof edit.initialText === "string"
      )
        slot = `correction:${edit.turnId}`;
      else throw failure();
      if (typeof edit.text !== "string" || slots.has(slot)) throw failure();
      slots.add(slot);
    }
  }
  /** Prepare only: preserve the exact selected file, including BOM/whitespace.
   * No storage or caption writes occur before the caller's explicit confirmation.
   * "committed" is the requested target state, not an assertion of durability.
   * @returns {Promise<EvidenceUpload>} */
  async function prepareSourceUpload(text, sessionCore) {
    return (await prepareSource(text, sessionCore)).upload;
  }
  /** Prepare an exact upload and its independently validated positional view.
   * The parse is owned here and published only after all semantic/nested checks.
   * No caller-provided parsed object, checksum or cached-verification flag is
   * accepted. Mutating the returned view cannot alter the immutable raw chunks.
   * Preview consumers can reuse this graph instead of parsing a second full copy.
   * @returns {Promise<{upload: EvidenceUpload, source: any}>} */
  async function prepareSource(text, sessionCore) {
    const descriptor = await describe(text);
    const { source } = await inspectDescribedSourceAtDepth(
      text,
      sessionCore,
      1,
    );
    const chunks = [];
    for (let index = 0; index < descriptor.chunkCount; index++)
      chunks.push({
        index,
        text: text.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS),
      });
    return { upload: { descriptor, state: "committed", chunks }, source };
  }
  /** Validate one source independently of any aggregate JSON envelope. The
   * source limit is unchanged; only the new transport may frame sources apart.
   * @param {EvidenceUpload} upload */
  function validateUploadShape(upload) {
    if (
      !object(upload) ||
      Object.keys(upload).length !== 3 ||
      !validDescriptor(upload.descriptor) ||
      !["staged", "committed"].includes(upload.state) ||
      !Array.isArray(upload.chunks)
    )
      throw failure("review-evidence-invalid");
    let previous = -1;
    for (const chunk of upload.chunks) {
      if (
        !object(chunk) ||
        Object.keys(chunk).length !== 2 ||
        !Number.isSafeInteger(chunk.index) ||
        chunk.index <= previous ||
        chunk.index >= upload.descriptor.chunkCount ||
        typeof chunk.text !== "string" ||
        chunk.text.length !==
          Math.min(
            CHUNK_CHARS,
            upload.descriptor.textLength - chunk.index * CHUNK_CHARS,
          )
      )
        throw failure("review-evidence-invalid");
      previous = chunk.index;
    }
    if (
      upload.state === "committed" &&
      upload.chunks.length !== upload.descriptor.chunkCount
    )
      throw failure("review-evidence-invalid");
  }
  /** Complete staging is checked against its source ID but never promoted.
   * Partial staging cannot be called a verified original.
   * @param {EvidenceUpload} upload */
  async function verifyUpload(upload, sessionCore, depth = 1) {
    validateUploadShape(upload);
    if (upload.chunks.length !== upload.descriptor.chunkCount) return null;
    const text = upload.chunks.map((chunk) => chunk.text).join("");
    if (!same(await describe(text), upload.descriptor))
      throw failure("review-evidence-invalid");
    return upload.state === "committed"
      ? verifyDescribedSourceAtDepth(text, sessionCore, depth)
      : null;
  }
  /** Portable original/staging snapshot, never a dump of browser storage.
   * Missing staged chunks are explicit, not invented empty text. The envelope's
   * checksum authenticates those available pieces; a partial source cannot yet
   * be checked against its final content ID or called a complete original. */
  function validateSnapshotShape(value) {
    if (
      !object(value) ||
      Object.keys(value).length !== 2 ||
      value.formatVersion !== 1 ||
      !Array.isArray(value.uploads)
    )
      throw failure("review-evidence-invalid");
    const ids = new Set();
    // Count the exact JSON envelope a bounded piece at a time. Serializing the
    // entire collection solely to measure it would allocate another huge string
    // and byte array before any chunk validation. Key order cannot change size.
    let bytes = encoder.encode('{"formatVersion":1,"uploads":[]}').length;
    const count = (part, comma) => {
      bytes += encoder.encode(JSON.stringify(part)).length + (comma ? 1 : 0);
      if (bytes > MAX_BYTES) throw failure("review-evidence-invalid");
    };
    let committedCount = 0,
      stagedCount = 0;
    for (const upload of value.uploads) {
      validateUploadShape(upload);
      if (ids.has(upload.descriptor.id))
        throw failure("review-evidence-invalid");
      ids.add(upload.descriptor.id);
      count(
        { descriptor: upload.descriptor, state: upload.state, chunks: [] },
        ids.size > 1,
      );
      let previous = -1;
      for (const chunk of upload.chunks) {
        count(chunk, previous !== -1);
        previous = chunk.index;
      }
      if (upload.state === "committed") committedCount++;
      else stagedCount++;
    }
    return { committedCount, stagedCount };
  }
  async function validateSnapshot(value, sessionCore) {
    return validateSnapshotAtDepth(value, sessionCore, 1);
  }
  async function validateSnapshotAtDepth(value, sessionCore, depth) {
    const summary = validateSnapshotShape(value);
    for (const upload of value.uploads)
      await verifyUpload(upload, sessionCore, depth);
    return summary;
  }
  /** Combine exact source identities, never meetings or caption text. Validation
   * occurs on private copies before any async work, and again after union: two
   * individually unverifiable partial sources may complete an invalid source.
   * Missing chunks stay missing. Complete staging is NOT automatically committed.
   * The caller still owns explicit confirmation and durable storage.
   * @param {EvidenceSnapshot} current
   * @param {EvidenceSnapshot} incoming
   * @param {{inspectV2Document:Function}} sessionCore
   * @returns {Promise<EvidenceSnapshot>} */
  async function mergeSnapshots(current, incoming, sessionCore) {
    let merged, addition;
    try {
      merged = structuredClone(current);
      addition = structuredClone(incoming);
    } catch {
      throw failure("review-evidence-invalid");
    }
    await validateSnapshot(merged, sessionCore);
    await validateSnapshot(addition, sessionCore);
    const uploads = new Map(
      merged.uploads.map((upload) => [upload.descriptor.id, upload]),
    );
    for (const upload of addition.uploads) {
      const existing = uploads.get(upload.descriptor.id);
      if (!existing) {
        merged.uploads.push(upload);
        uploads.set(upload.descriptor.id, upload);
        continue;
      }
      if (!same(existing.descriptor, upload.descriptor))
        throw failure("review-evidence-conflict");
      const chunks = new Map(
        existing.chunks.map((chunk) => [chunk.index, chunk]),
      );
      for (const chunk of upload.chunks) {
        const previous = chunks.get(chunk.index);
        if (previous && previous.text !== chunk.text)
          throw failure("review-evidence-conflict");
        if (!previous) chunks.set(chunk.index, chunk);
      }
      existing.chunks = [...chunks.values()].sort((a, b) => a.index - b.index);
      if (upload.state === "committed") existing.state = "committed";
    }
    await validateSnapshot(merged, sessionCore);
    return merged;
  }
  /** Instantiate once in the worker with vault.area, NEVER chrome.storage.local.
   * Multi-record publication relies on vault.area's verified copy-on-write commit.
   * No automatic retry, cleanup, deletion or transcript-index mutation occurs here.
   * @param {{get:Function,getKeys?:Function,set:Function}} area
   * @param {{inspectV2Document:Function}} sessionCore */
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
    async function read(keys) {
      try {
        return await area.get(keys);
      } catch (error) {
        if (typeof error?.code === "string" && error.code.startsWith("vault-"))
          throw error;
        throw failure("review-evidence-unconfirmed");
      }
    }
    async function write(values) {
      try {
        await area.set(values);
      } catch (error) {
        if (typeof error?.code === "string" && error.code.startsWith("vault-"))
          throw error;
        throw failure("review-evidence-unconfirmed");
      }
    }
    async function keys() {
      try {
        const names = area.getKeys
          ? await area.getKeys()
          : Object.keys(await read(null));
        if (
          !Array.isArray(names) ||
          names.some((name) => typeof name !== "string")
        )
          throw failure();
        return names;
      } catch (error) {
        if (
          typeof error?.code === "string" &&
          (error.code.startsWith("vault-") ||
            error.code.startsWith("review-evidence-"))
        )
          throw error;
        throw failure("review-evidence-unconfirmed");
      }
    }
    async function index() {
      const values = await read(INDEX_KEY);
      if (!Object.hasOwn(values, INDEX_KEY)) {
        // Missing is empty only when no staged or committed evidence survives.
        if ((await keys()).some((name) => name.startsWith(PREFIX)))
          throw failure();
        return {
          format: INDEX_FORMATS[0],
          version: 1,
          ids: [],
        };
      }
      const value = values[INDEX_KEY];
      if (
        !object(value) ||
        Object.keys(value).length !== 3 ||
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
      if (!validId(id)) throw failure("review-evidence-invalid");
      const key = manifestKey(id),
        values = await read(key);
      if (!Object.hasOwn(values, key)) return null;
      const value = values[key];
      if (
        !object(value) ||
        !MANIFEST_FORMATS.includes(value.format) ||
        value.version !== 1 ||
        value.id !== id ||
        !validDescriptor(descriptorOf(value)) ||
        !["staged", "committed"].includes(value.state) ||
        Object.keys(value).length !== (value.state === "staged" ? 7 : 8) ||
        (value.state === "committed" && !validSummary(value.summary))
      )
        throw failure();
      return value;
    }
    function linked(list, item) {
      if (!item || list.ids.includes(item.id) !== (item.state === "committed"))
        throw failure();
    }
    function expectedLength(item, chunkIndex) {
      return Math.min(CHUNK_CHARS, item.textLength - chunkIndex * CHUNK_CHARS);
    }
    function validChunk(value, item, chunkIndex) {
      return (
        object(value) &&
        Object.keys(value).length === 4 &&
        value.version === 1 &&
        value.id === item.id &&
        value.index === chunkIndex &&
        typeof value.text === "string" &&
        value.text.length === expectedLength(item, chunkIndex)
      );
    }
    async function readSourceText(item) {
      const keys = Array.from({ length: item.chunkCount }, (_, i) =>
        chunkKey(item.id, i),
      );
      const values = await read(keys);
      const parts = keys.map((key, i) => {
        if (!validChunk(values[key], item, i)) throw failure();
        return values[key].text;
      });
      return parts.join("");
    }
    async function source(item, parsed = false) {
      // Finish the storage-read scope before asynchronous integrity checks so
      // its record graph need not remain reachable alongside the parsed source.
      const text = await readSourceText(item);
      if (!same(await describe(text), descriptorOf(item))) throw failure();
      const verified = await inspectDescribedSourceAtDepth(
        text,
        sessionCore,
        1,
      );
      const summary = verified.summary;
      if (item.state === "committed" && !same(summary, item.summary))
        throw failure();
      // Parsed reads release their raw-string ownership before the caller starts
      // a potentially long restore. Raw exports retain their exact spelling.
      return parsed ? verified : { text, summary };
    }
    async function readCommitted(id, list, parsed = false) {
      const item = await manifest(id);
      linked(list, item);
      if (item.state !== "committed") throw failure("review-evidence-pending");
      return { id, ...(await source(item, parsed)) };
    }
    async function appendChunks(id, chunks) {
      const list = await index(),
        item = await manifest(id);
      linked(list, item);
      let previous = -1;
      const expected = {};
      for (const chunk of chunks) {
        if (
          !object(chunk) ||
          Object.keys(chunk).length !== 2 ||
          !Number.isSafeInteger(chunk.index) ||
          chunk.index <= previous ||
          chunk.index >= item.chunkCount ||
          typeof chunk.text !== "string" ||
          chunk.text.length !== expectedLength(item, chunk.index)
        )
          throw failure("review-evidence-invalid");
        previous = chunk.index;
        expected[chunkKey(id, chunk.index)] = {
          version: 1,
          id,
          index: chunk.index,
          text: chunk.text,
        };
      }
      const names = Object.keys(expected),
        values = await read(names),
        additions = {};
      // Verify ALL existing overlaps before writing any new pieces. A conflict
      // in the last chunk cannot publish the first chunks from a different file.
      for (const key of names) {
        if (Object.hasOwn(values, key)) {
          if (!same(values[key], expected[key]))
            throw failure("review-evidence-conflict");
        } else {
          if (item.state !== "staged") throw failure();
          additions[key] = expected[key];
        }
      }
      if (Object.keys(additions).length) {
        await write(additions);
        const confirmed = await read(names);
        if (names.some((key) => !same(confirmed[key], expected[key])))
          throw failure("review-evidence-unconfirmed");
      }
      return { id, chunkIndexes: chunks.map((chunk) => chunk.index) };
    }
    return Object.freeze({
      begin(descriptor) {
        const copy = structuredClone(descriptor);
        return run(async () => {
          if (!validDescriptor(copy)) throw failure("review-evidence-invalid");
          const list = await index();
          let item = await manifest(copy.id);
          if (item) {
            linked(list, item);
            if (!same(descriptorOf(item), copy))
              throw failure("review-evidence-conflict");
          } else {
            if (
              list.ids.includes(copy.id) ||
              (await keys()).some((name) =>
                name.startsWith(`${PREFIX}${copy.id}:`),
              )
            )
              throw failure();
            item = {
              format: MANIFEST_FORMATS[0],
              version: 1,
              state: "staged",
              ...copy,
            };
            await write({ [INDEX_KEY]: list, [manifestKey(copy.id)]: item });
            if (
              !same(await manifest(copy.id), item) ||
              !same(await index(), list)
            )
              throw failure("review-evidence-unconfirmed");
          }
          return { ...descriptorOf(item), state: item.state };
        });
      },
      append(id, chunkIndex, text) {
        return run(async () => {
          await appendChunks(id, [{ index: chunkIndex, text }]);
          return { id, chunkIndex };
        });
      },
      async appendMany(id, chunks) {
        if (
          !Array.isArray(chunks) ||
          !chunks.length ||
          chunks.length > MAX_BATCH_CHUNKS
        )
          throw failure("review-evidence-invalid");
        // Snapshot before queuing; no caller mutation can retarget an accepted
        // batch. Bound each piece before copying untrusted nested structures.
        const copy = chunks.map((chunk) => {
          if (
            !object(chunk) ||
            Object.keys(chunk).length !== 2 ||
            !Number.isSafeInteger(chunk.index) ||
            typeof chunk.text !== "string" ||
            chunk.text.length > CHUNK_CHARS
          )
            throw failure("review-evidence-invalid");
          return { index: chunk.index, text: chunk.text };
        });
        return run(() => appendChunks(id, copy));
      },
      commit(id) {
        return run(async () => {
          const list = await index(),
            item = await manifest(id);
          linked(list, item);
          const verified = await source(item);
          if (item.state === "committed")
            return { id, summary: verified.summary };
          const next = {
            ...item,
            state: "committed",
            summary: verified.summary,
          };
          const nextIndex = { ...list, ids: [...list.ids, id] };
          await write({ [manifestKey(id)]: next, [INDEX_KEY]: nextIndex });
          if (
            !same(await index(), nextIndex) ||
            !same(await manifest(id), next)
          )
            throw failure("review-evidence-unconfirmed");
          return { id, summary: verified.summary };
        });
      },
      read(id) {
        return run(async () => readCommitted(id, await index()));
      },
      // Trusted repository API only. Every call authenticates and validates the
      // original anew; the parsed object is neither cached nor written back.
      readParsed(id) {
        return run(async () => readCommitted(id, await index(), true));
      },
      hasRetainedData() {
        return run(async () => {
          await index();
          // Incomplete uploads are retained data too. A complete-library
          // exporter cannot ignore them merely because they are not published.
          return (await keys()).some(
            (key) => key.startsWith(PREFIX) && key !== INDEX_KEY,
          );
        });
      },
      list() {
        return run(async () => {
          const list = await index(),
            result = [];
          for (const id of list.ids) {
            const item = await manifest(id);
            linked(list, item);
            result.push({
              ...descriptorOf(item),
              summary: { ...item.summary },
            });
          }
          return result;
        });
      },
      exportAll() {
        return run(async () => {
          const list = await index(),
            result = [];
          for (const id of list.ids) result.push(await readCommitted(id, list));
          return result;
        });
      },
      /** Read-only, backpressured traversal for the multi-payload exporter.
       * The visitor must not re-enter this repository or publish/download an
       * incomplete result. Finalize its writer ONLY after this method succeeds;
       * on any failure/cancellation discard that writer. One bounded source is
       * verified at a time, not one oversized aggregate snapshot.
       * @param {(upload:EvidenceUpload)=>Promise<void>|void} visit
       * @param {{signal?:AbortSignal}} [options] */
      exportUploads(visit, options = {}) {
        const signal = options.signal;
        return run(async () => {
          signal?.throwIfAborted();
          if (typeof visit !== "function")
            throw failure("review-evidence-invalid");
          const list = await index();
          const names = (await keys()).filter((name) =>
            name.startsWith(PREFIX),
          );
          const present = new Set(names),
            accounted = new Set([INDEX_KEY]);
          const stagedIds = names
            .filter((name) => name.endsWith(":manifest"))
            .map((name) => name.slice(PREFIX.length, -":manifest".length))
            .filter((id) => !list.ids.includes(id))
            .sort();
          const items = [];
          // Account for every logical record before yielding any source. Missing
          // staged pieces remain gaps; missing committed pieces are corruption.
          for (const id of [...list.ids, ...stagedIds]) {
            signal?.throwIfAborted();
            const item = await manifest(id);
            linked(list, item);
            accounted.add(manifestKey(id));
            for (let i = 0; i < item.chunkCount; i++) {
              const key = chunkKey(id, i);
              if (present.has(key)) accounted.add(key);
              else if (item.state === "committed") throw failure();
            }
            items.push(item);
          }
          if (names.some((name) => !accounted.has(name))) throw failure();
          let committedCount = 0,
            stagedCount = 0;
          for (const item of items) {
            const chunks = [];
            for (
              let start = 0;
              start < item.chunkCount;
              start += MAX_BATCH_CHUNKS
            ) {
              signal?.throwIfAborted();
              const requested = Array.from(
                { length: Math.min(MAX_BATCH_CHUNKS, item.chunkCount - start) },
                (_, offset) => chunkKey(item.id, start + offset),
              );
              const values = await read(requested);
              signal?.throwIfAborted();
              for (let offset = 0; offset < requested.length; offset++) {
                const key = requested[offset],
                  i = start + offset;
                if (Object.hasOwn(values, key) !== present.has(key))
                  throw failure();
                if (!present.has(key)) continue;
                if (!validChunk(values[key], item, i)) throw failure();
                chunks.push({ index: i, text: values[key].text });
              }
            }
            const upload = {
              descriptor: descriptorOf(item),
              state: item.state,
              chunks,
            };
            const summary = await verifyUpload(upload, sessionCore);
            if (item.state === "committed") {
              if (!same(summary, item.summary)) throw failure();
              committedCount++;
            } else stagedCount++;
            signal?.throwIfAborted();
            await visit(upload);
            signal?.throwIfAborted();
          }
          const remaining = (await keys()).filter((name) =>
            name.startsWith(PREFIX),
          );
          if (
            remaining.length !== present.size ||
            remaining.some((name) => !present.has(name)) ||
            !same(await index(), list)
          )
            throw failure("review-evidence-unconfirmed");
          signal?.throwIfAborted();
          return { committedCount, stagedCount };
        });
      },
      exportSnapshot() {
        return run(async () => {
          const list = await index();
          const names = (await keys()).filter((name) =>
            name.startsWith(PREFIX),
          );
          const accounted = new Set([INDEX_KEY]);
          const stagedIds = names
            .filter((name) => name.endsWith(":manifest"))
            .map((name) => name.slice(PREFIX.length, -":manifest".length))
            .filter((id) => !list.ids.includes(id))
            .sort();
          const uploads = [];
          for (const id of [...list.ids, ...stagedIds]) {
            const item = await manifest(id);
            linked(list, item);
            accounted.add(manifestKey(id));
            const chunkNames = Array.from({ length: item.chunkCount }, (_, i) =>
              chunkKey(id, i),
            );
            const values = await read(chunkNames);
            const chunks = [];
            for (let i = 0; i < chunkNames.length; i++) {
              const key = chunkNames[i];
              if (!Object.hasOwn(values, key)) {
                if (item.state === "committed") throw failure();
                continue;
              }
              if (!validChunk(values[key], item, i)) throw failure();
              accounted.add(key);
              chunks.push({ index: i, text: values[key].text });
            }
            if (item.state === "committed") await source(item);
            uploads.push({
              descriptor: descriptorOf(item),
              state: item.state,
              chunks,
            });
          }
          // No orphan, unexpected or out-of-range record may disappear from a
          // supposedly complete export. Fail with the stored evidence untouched.
          if (names.some((name) => !accounted.has(name))) throw failure();
          const snapshot = { formatVersion: 1, uploads };
          await validateSnapshot(snapshot, sessionCore);
          return snapshot;
        });
      },
    });
  }
  root.MinutesReviewEvidence = Object.freeze({
    PREFIX,
    INDEX_KEY,
    CHUNK_CHARS,
    MAX_BATCH_CHUNKS,
    MAX_BYTES,
    MAX_SOURCE_DEPTH,
    isWellFormedText,
    describe,
    compactBackup,
    expandBackup,
    verifySource,
    sourceDocuments,
    prepareSource,
    prepareSourceUpload,
    validateUploadShape,
    verifyUpload,
    validateSnapshotShape,
    validateSnapshot,
    mergeSnapshots,
    snapshotChecksum,
    createRepository,
  });
})(typeof self !== "undefined" ? self : globalThis);
