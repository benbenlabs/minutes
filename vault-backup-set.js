/* Complete encrypted backup sets. Reuses native portable-file cryptography;
 * no storage, network, download, partial plaintext output or transcript parsing. */
(function (root) {
  "use strict";
  const V = root.MinutesVaultCore;
  const B = root.MinutesVaultBackup;
  // Format v2 (docs/FORMAT_V2.md). A set is one generation throughout: its
  // label, manifest envelope, header and parts. v1 sets are read forever.
  const FORMAT = "minutes-encrypted-backup-set";
  const VERSION = 2;
  const LEGACY_FORMAT = "sureminutes-encrypted-backup-set";
  const LEGACY_VERSION = 1;
  const PART_BYTES = 8 * 1024 * 1024;
  const MAX_PLAINTEXT_BYTES = 256 * 1024 * 1024;
  // Read/transport compatibility stays unchanged. New editable operations use
  // this separate launch budget; retained historical originals are not erased.
  const MAX_LAUNCH_PLAINTEXT_BYTES = 32 * 1024 * 1024;
  // A split UTF-8 character may move a part boundary back by three bytes.
  const MAX_PARTS = Math.ceil(MAX_PLAINTEXT_BYTES / (PART_BYTES - 3));
  const MAX_PART_FILE_BYTES = 12 * 1024 * 1024;
  const MAX_MANIFEST_FILE_BYTES = 128 * 1024;
  // One downloadable JSON container keeps every encrypted part together. This
  // bounds parsing separately from authenticated plaintext reconstruction.
  const MAX_FILE_BYTES = 400 * 1024 * 1024;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  /** @typedef {Awaited<ReturnType<typeof V.createVault>>["header"]} VaultHeader */
  /** @typedef {{manifest:string,parts:string[]}} BackupSet */
  /** @typedef {{signal?:AbortSignal}} Options */

  /** Count actual UTF-8 editable payload bytes before crypto or publication.
   * This is not an encrypted-file-size or lifetime-archive-storage limit.
   * @param {string} text @param {number} [usedBytes] */
  function accountLaunchText(text, usedBytes = 0) {
    if (
      typeof text !== "string" ||
      !Number.isSafeInteger(usedBytes) ||
      usedBytes < 0
    )
      throw failure();
    const remaining = MAX_LAUNCH_PLAINTEXT_BYTES - usedBytes;
    const tooLarge = () =>
      Object.assign(
        new Error(
          "This operation exceeds the 32 MiB launch limit for editable meeting data. Nothing was exported or restored. Keep this browser profile and all original backups; individual meeting exports are not a complete recovery copy.",
        ),
        { code: "backup-launch-capacity" },
      );
    if (text.length > remaining) throw tooLarge();
    const length = B.utf8Length(text);
    if (length > remaining) throw tooLarge();
    return usedBytes + length;
  }

  function failure(code = "backup-set-integrity-failed") {
    return Object.assign(
      new Error(
        code === "backup-set-too-large"
          ? "This complete backup exceeds the encrypted backup-set limit. Nothing was exported or restored. Keep every original copy."
          : "This encrypted backup set is incomplete, changed or unsupported. Keep its manifest and all parts; nothing was restored.",
      ),
      { code },
    );
  }
  function fields(value, names) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== names.length ||
      !names.every((name) => Object.hasOwn(value, name))
    )
      throw failure();
  }
  async function digest(bytes) {
    return V.encode(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
  }
  async function digestText(text) {
    const bytes = encoder.encode(text);
    try {
      return await digest(bytes);
    } finally {
      B.releaseScratch(bytes);
    }
  }
  function boundedText(value, max) {
    if (typeof value !== "string" || !value.length) throw failure();
    if (value.length > max || B.utf8Length(value) > max)
      throw failure("backup-set-too-large");
  }
  function checkedSet(input) {
    fields(input, ["manifest", "parts"]);
    boundedText(input.manifest, MAX_MANIFEST_FILE_BYTES);
    if (
      !Array.isArray(input.parts) ||
      !input.parts.length ||
      input.parts.length > MAX_PARTS
    )
      throw failure();
    for (const part of input.parts) boundedText(part, MAX_PART_FILE_BYTES);
    // Strings are immutable; snapshot the list before the first asynchronous step.
    return { manifest: input.manifest, parts: [...input.parts] };
  }
  /** The set label matching the manifest envelope's own generation.
   * @param {string} manifest @returns {[string, number]} */
  function labelFor(manifest) {
    let outer;
    try {
      outer = JSON.parse(manifest);
    } catch {
      throw failure();
    }
    if (outer?.format === B.FORMAT && outer.version === B.VERSION)
      return [FORMAT, VERSION];
    if (outer?.format === B.LEGACY_FORMAT && outer.version === B.LEGACY_VERSION)
      return [LEGACY_FORMAT, LEGACY_VERSION];
    throw failure();
  }
  function preserveAbort(error, signal) {
    signal?.throwIfAborted();
    if (error?.code === "backup-set-too-large") throw error;
    throw failure();
  }

  /** Store exact encrypted strings, including their spelling/whitespace. Never
   * parse/re-serialize a part: its exact bytes are bound by the encrypted manifest.
   * Structural only; callers must authenticate before using any contents.
   * @param {BackupSet} input @returns {string} */
  function serializeFile(input) {
    const files = checkedSet(input);
    const [format, version] = labelFor(files.manifest);
    const text = JSON.stringify({ format, version, ...files });
    boundedText(text, MAX_FILE_BYTES);
    return text;
  }

  /** Same JSON bytes as serializeFile, without a whole-container string and
   * UTF-8 buffer. Each encrypted part is escaped independently and bounded by
   * checkedSet; Blob uses transparent endings to preserve original spelling.
   * Structural only, exactly like serializeFile; not authentication.
   * @param {BackupSet} input @returns {Blob} */
  function serializeBlob(input) {
    const files = checkedSet(input);
    const pieces = [];
    let size = 0;
    for (const [index, part] of files.parts.entries()) {
      const piece = new Blob([index ? "," : "", JSON.stringify(part)]);
      size += piece.size;
      if (size + 2 > MAX_FILE_BYTES) throw failure("backup-set-too-large");
      pieces.push(piece);
    }
    return finishBlob(files.manifest, pieces, size);
  }

  /** Private assembly of already bounded, JSON-quoted encrypted parts. */
  function finishBlob(manifest, pieces, size) {
    const [format, version] = labelFor(manifest);
    const prefix = new Blob([
      `{"format":${JSON.stringify(format)},"version":${version},"manifest":${JSON.stringify(manifest)},"parts":[`,
    ]);
    if (prefix.size + size + 2 > MAX_FILE_BYTES)
      throw failure("backup-set-too-large");
    return new Blob([prefix, ...pieces, "]}"], { type: "application/json" });
  }

  /** Detection and bounded structural checks, NOT authentication.
   * @param {string} text @returns {BackupSet} */
  function parseFile(text) {
    boundedText(text, MAX_FILE_BYTES);
    try {
      const file = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
      fields(file, ["format", "version", "manifest", "parts"]);
      const files = checkedSet({ manifest: file.manifest, parts: file.parts });
      const [format, version] = labelFor(files.manifest);
      if (file.format !== format || file.version !== version) throw failure();
      return files;
    } catch (error) {
      preserveAbort(error);
    }
  }

  /** Untrusted header for presenting an unlock form. The ordinary native-file
   * reader authenticates it before returning any reconstructed data.
   * @param {string} text @returns {VaultHeader} */
  function inspectHeader(text) {
    try {
      const files = parseFile(text);
      const manifest = JSON.parse(files.manifest);
      if (!B.isEnvelope(manifest.format, manifest.version)) throw failure();
      V.validateHeader(manifest.header);
      return manifest.header;
    } catch (error) {
      preserveAbort(error);
    }
  }

  /** @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] */
  async function sealFile(header, key, text, options = {}) {
    const files = await sealText(header, key, text, options);
    options.signal?.throwIfAborted();
    const result = serializeFile(files);
    options.signal?.throwIfAborted();
    return result;
  }

  /** @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] @returns {Promise<Blob>} */
  async function sealBlob(header, key, text, options = {}) {
    const result = await sealDetails(header, key, text, options, false, true);
    options.signal?.throwIfAborted();
    return result.body;
  }

  /** Library transport only: return the codec's own authenticated plaintext
   * facts alongside its encrypted Blob. No caller-supplied digest or mutable
   * plaintext buffer is accepted. The private encoding is cleared before the
   * result reaches callers, who must still bind/hash its ciphertext themselves.
   * @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] */
  async function sealEntryBlob(header, key, text, options = {}) {
    const sealed = await sealDetails(header, key, text, options, true, true);
    options.signal?.throwIfAborted();
    const body =
      sealed.single === null ? sealed.body : new Blob([sealed.single]);
    options.signal?.throwIfAborted();
    return {
      codec: sealed.single === null ? "set" : "single",
      plaintextBytes: sealed.plaintextBytes,
      textLength: sealed.textLength,
      sha256: sealed.sha256,
      body,
    };
  }

  /** @param {string} text @param {string} credential
   * @param {"passphrase"|"recovery"} [method] @param {Options} [options] */
  async function openFile(
    text,
    credential,
    method = "passphrase",
    options = {},
  ) {
    options.signal?.throwIfAborted();
    return openText(parseFile(text), credential, method, options);
  }

  /** @param {string} text @param {VaultHeader} header @param {CryptoKey} key
   * @param {Options} [options] */
  async function openFileWithKey(text, header, key, options = {}) {
    options.signal?.throwIfAborted();
    return openTextWithKey(parseFile(text), header, key, options);
  }

  /** Encrypt a complete validated export, not a raw storage dump. The caller
   * must retain ALL returned parts and manifest as one user-owned backup.
   * @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] @returns {Promise<BackupSet>} */
  async function sealText(header, key, text, options = {}) {
    return (await sealDetails(header, key, text, options)).files;
  }

  /** Shared private encoding, validation and plaintext hash for both APIs.
   * @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] @param {boolean} [allowSingle]
   * @param {boolean} [blobOutput] */
  async function sealDetails(
    header,
    key,
    text,
    options = {},
    allowSingle = false,
    blobOutput = false,
  ) {
    const { signal } = options;
    signal?.throwIfAborted();
    if (typeof text !== "string" || !text.length) throw failure();
    if (text.length > MAX_PLAINTEXT_BYTES)
      throw failure("backup-set-too-large");
    let bytes = encoder.encode(text);
    try {
      if (bytes.length > MAX_PLAINTEXT_BYTES)
        throw failure("backup-set-too-large");
      if (!B.matchesUtf8(text, bytes)) throw failure();
      const safeHeader = JSON.parse(JSON.stringify(header));
      V.validateHeader(safeHeader);
      if (V.generation(safeHeader) !== 2) throw failure();
      const metadata = {
        plaintextBytes: bytes.length,
        textLength: text.length,
        sha256: await digest(bytes),
      };
      signal?.throwIfAborted();
      if (allowSingle && bytes.length <= B.MAX_PLAINTEXT_BYTES) {
        // The single-file codec owns its own encoding. Do not retain this
        // completed preflight buffer throughout its asynchronous encryption.
        B.releaseScratch(bytes);
        bytes = null;
        const single = await B.sealText(safeHeader, key, text, { signal });
        signal?.throwIfAborted();
        return { ...metadata, single, files: null, body: null };
      }
      const parts = [],
        blobParts = [],
        entries = [];
      let blobBytes = 0;
      for (let start = 0; start < bytes.length;) {
        signal?.throwIfAborted();
        let end = Math.min(start + PART_BYTES, bytes.length);
        while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
        const piece = bytes.subarray(start, end);
        const encrypted = await B.sealText(
          safeHeader,
          key,
          decoder.decode(piece),
          { signal },
        );
        signal?.throwIfAborted();
        boundedText(encrypted, MAX_PART_FILE_BYTES);
        entries.push({
          index: entries.length,
          plaintextBytes: piece.length,
          sha256: await digest(piece),
          fileSha256: await digestText(encrypted),
        });
        if (blobOutput) {
          // Ciphertext spelling remains exact, but completed parts no longer
          // accumulate as JS strings alongside the entire plaintext encoding.
          const part = new Blob([
            blobParts.length ? "," : "",
            JSON.stringify(encrypted),
          ]);
          blobBytes += part.size;
          if (blobBytes + 2 > MAX_FILE_BYTES)
            throw failure("backup-set-too-large");
          blobParts.push(part);
        } else parts.push(encrypted);
        start = end;
      }
      const manifest = await B.sealText(
        safeHeader,
        key,
        JSON.stringify({
          format: FORMAT,
          version: VERSION,
          setId: V.encode(crypto.getRandomValues(new Uint8Array(16))),
          ...metadata,
          parts: entries,
        }),
        { signal },
      );
      signal?.throwIfAborted();
      boundedText(manifest, MAX_MANIFEST_FILE_BYTES);
      return {
        ...metadata,
        single: null,
        files: blobOutput ? null : { manifest, parts },
        body: blobOutput ? finishBlob(manifest, blobParts, blobBytes) : null,
      };
    } catch (error) {
      preserveAbort(error, signal);
    } finally {
      if (bytes) B.releaseScratch(bytes);
    }
  }

  /** Verify completeness and authenticate every part before returning any text.
   * File selection order is irrelevant; the encrypted manifest defines order.
   * @param {BackupSet} input @param {string} credential
   * @param {"passphrase"|"recovery"} [method] @param {Options} [options] */
  async function openText(
    input,
    credential,
    method = "passphrase",
    options = {},
  ) {
    const { signal } = options;
    signal?.throwIfAborted();
    let secret;
    try {
      const files = checkedSet(input); // Bound attacker-controlled input before KDF.
      if (!["passphrase", "recovery"].includes(method)) throw failure();
      const outer = JSON.parse(files.manifest);
      if (!B.isEnvelope(outer.format, outer.version)) throw failure();
      V.validateHeader(outer.header);
      secret =
        method === "recovery"
          ? await V.recover(outer.header, credential)
          : await V.unlock(outer.header, credential);
      signal?.throwIfAborted();
      return await openFiles(
        files,
        outer.header,
        await V.importDataKey(secret),
        signal,
      );
    } catch (error) {
      preserveAbort(error, signal);
    } finally {
      secret?.fill(0);
    }
  }

  /** @param {BackupSet} input @param {VaultHeader} header @param {CryptoKey} key
   * @param {Options} [options] */
  async function openTextWithKey(input, header, key, options = {}) {
    options.signal?.throwIfAborted();
    try {
      const files = checkedSet(input);
      const safeHeader = JSON.parse(JSON.stringify(header));
      return await openFiles(files, safeHeader, key, options.signal);
    } catch (error) {
      preserveAbort(error, options.signal);
    }
  }

  async function openFiles(files, header, key, signal) {
    let bytes;
    try {
      const manifest = JSON.parse(
        await B.openTextWithKey(files.manifest, header, key, { signal }),
      );
      signal?.throwIfAborted();
      const current = V.generation(header) === 2;
      fields(manifest, [
        "format",
        "version",
        "setId",
        "plaintextBytes",
        "textLength",
        "sha256",
        "parts",
      ]);
      if (
        manifest.format !== (current ? FORMAT : LEGACY_FORMAT) ||
        manifest.version !== (current ? VERSION : LEGACY_VERSION) ||
        !Number.isSafeInteger(manifest.plaintextBytes) ||
        manifest.plaintextBytes < 1 ||
        manifest.plaintextBytes > MAX_PLAINTEXT_BYTES ||
        !Number.isSafeInteger(manifest.textLength) ||
        manifest.textLength < 1 ||
        manifest.textLength > manifest.plaintextBytes ||
        !Array.isArray(manifest.parts) ||
        manifest.parts.length !== files.parts.length
      )
        throw failure();
      V.decode(manifest.setId, 16);
      V.decode(manifest.sha256, 32);
      let total = 0;
      const expectedFiles = new Set();
      for (const [index, entry] of manifest.parts.entries()) {
        fields(entry, ["index", "plaintextBytes", "sha256", "fileSha256"]);
        if (
          entry.index !== index ||
          !Number.isSafeInteger(entry.plaintextBytes) ||
          entry.plaintextBytes < 1 ||
          entry.plaintextBytes > PART_BYTES ||
          expectedFiles.has(entry.fileSha256)
        )
          throw failure();
        V.decode(entry.sha256, 32);
        V.decode(entry.fileSha256, 32);
        expectedFiles.add(entry.fileSha256);
        total += entry.plaintextBytes;
      }
      if (total !== manifest.plaintextBytes) throw failure();
      const provided = new Map();
      for (const file of files.parts) {
        await B.yieldForInput(signal);
        const hash = await digestText(file);
        if (!expectedFiles.has(hash) || provided.has(hash)) throw failure();
        provided.set(hash, file);
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const entry of manifest.parts) {
        signal?.throwIfAborted();
        const text = await B.openTextWithKey(
          provided.get(entry.fileSha256),
          header,
          key,
          { signal },
        );
        const piece = encoder.encode(text);
        try {
          signal?.throwIfAborted();
          if (
            piece.length !== entry.plaintextBytes ||
            (await digest(piece)) !== entry.sha256
          )
            throw failure();
          bytes.set(piece, offset);
          offset += piece.length;
        } finally {
          B.releaseScratch(piece);
        }
      }
      if ((await digest(bytes)) !== manifest.sha256) throw failure();
      signal?.throwIfAborted();
      const result = decoder.decode(bytes);
      if (result.length !== manifest.textLength) throw failure();
      return result;
    } finally {
      if (bytes) B.releaseScratch(bytes);
    }
  }

  root.MinutesVaultBackupSet = Object.freeze({
    FORMAT,
    VERSION,
    LEGACY_FORMAT,
    LEGACY_VERSION,
    PART_BYTES,
    MAX_PLAINTEXT_BYTES,
    MAX_LAUNCH_PLAINTEXT_BYTES,
    accountLaunchText,
    MAX_PARTS,
    MAX_PART_FILE_BYTES,
    MAX_MANIFEST_FILE_BYTES,
    MAX_FILE_BYTES,
    serializeFile,
    serializeBlob,
    parseFile,
    inspectHeader,
    sealFile,
    sealBlob,
    sealEntryBlob,
    openFile,
    openFileWithKey,
    sealText,
    openText,
    openTextWithKey,
  });
})(typeof self !== "undefined" ? self : globalThis);
