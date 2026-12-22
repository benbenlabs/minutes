/* Portable encrypted files. Native AES-GCM; no storage, messaging or network. */
(function (root) {
  "use strict";
  const V = root.MinutesVaultCore;
  /** @typedef {Awaited<ReturnType<typeof V.createVault>>["header"]} VaultHeader */
  // Format v2 (docs/FORMAT_V2.md): written only under a v2 header. v1 files
  // are read forever, entirely as v1 (header, additional data and records).
  const FORMAT = "minutes-encrypted-backup";
  const VERSION = 2;
  const LEGACY_FORMAT = "sureminutes-encrypted-backup";
  const LEGACY_VERSION = 1;
  const CHUNK_BYTES = 512 * 1024;
  const MAX_PLAINTEXT_BYTES = 40 * 1024 * 1024;
  const MAX_FILE_BYTES = 64 * 1024 * 1024;
  const MAX_CHUNKS = MAX_PLAINTEXT_BYTES / CHUNK_BYTES;
  const encoder = new TextEncoder();
  // A leading BOM is part of an immutable original, not formatting to discard.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  /** @typedef {{signal?:AbortSignal}} Options */

  /** Real task boundaries let input/lock events run; resolved crypto promises
   * alone can starve the browser. Prefer a normal timer task: boosted scheduler
   * continuations can defer extension storage/port callbacks even while input
   * is responsive. This also supports Chrome 116. @param {AbortSignal} [signal] */
  async function yieldForInput(signal) {
    signal?.throwIfAborted();
    const host = /** @type {any} */ (globalThis);
    if (typeof host.setTimeout === "function")
      await new Promise((resolve) => host.setTimeout(resolve, 0));
    else if (typeof host.scheduler?.yield === "function")
      await host.scheduler.yield();
    signal?.throwIfAborted();
  }

  function failure(code = "backup-integrity-failed") {
    return Object.assign(
      new Error(
        code === "backup-too-large"
          ? "This file exceeds the encrypted backup limit (40 MB of meeting data, 64 MB per file). Export individual meetings separately; nothing was changed."
          : "This encrypted backup is incomplete, damaged or unsupported. Keep the original file. Nothing was imported.",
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
  /** True for either generation's envelope label; the header must match it.
   * @param {unknown} format @param {unknown} version */
  const isEnvelope = (format, version) =>
    (format === FORMAT && version === VERSION) ||
    (format === LEGACY_FORMAT && version === LEGACY_VERSION);
  const slot = (file) =>
    JSON.stringify([file.format, file.version, file.backupId, "manifest"]);
  const aad = (file, index) =>
    encoder.encode(
      JSON.stringify([
        file.format,
        file.version,
        file.header.vaultId,
        file.backupId,
        "chunk",
        index,
      ]),
    );
  async function digest(bytes) {
    return V.encode(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
  }

  /** Release only a private, complete allocation after its last use, including
   * all asynchronous users. Never call on a borrowed view, key or live payload.
   * Zero first even if the runtime lacks ArrayBuffer.transfer. Transfer to
   * length zero detaches the old backing store without creating another copy.
   * @param {Uint8Array} bytes */
  function releaseScratch(bytes) {
    bytes.fill(0);
    const buffer = /** @type {any} */ (bytes.buffer);
    if (
      bytes.byteLength >= 64 * 1024 &&
      bytes.byteLength === buffer.byteLength &&
      typeof buffer.transfer === "function"
    )
      buffer.transfer(0);
  }

  /** Count exact UTF-8 bytes without allocating a second file-sized buffer.
   * One extra input unit exposes a surrogate pair crossing the window edge.
   * encodeInto stops at the last complete scalar that fits the destination.
   * @param {string} text */
  function utf8Length(text) {
    const size = 64 * 1024;
    if (text.length < size / 3) {
      const bytes = encoder.encode(text);
      const length = bytes.byteLength;
      bytes.fill(0);
      return length;
    }
    const scratch = new Uint8Array(size);
    try {
      let total = 0;
      for (let offset = 0; offset < text.length;) {
        const { read, written } = encoder.encodeInto(
          text.slice(offset, offset + size + 1),
          scratch,
        );
        offset += read;
        total += written;
      }
      return total;
    } finally {
      releaseScratch(scratch);
    }
  }

  async function checkedFile(text, signal) {
    if (typeof text !== "string") throw failure();
    if (text.length > MAX_FILE_BYTES || utf8Length(text) > MAX_FILE_BYTES)
      throw failure("backup-too-large");
    try {
      // Only the outer JSON envelope permits harmless leading BOM/whitespace.
      // Authenticated fields and decrypted original text are never normalized.
      const file = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
      fields(file, [
        "format",
        "version",
        "header",
        "backupId",
        "manifest",
        "chunks",
      ]);
      if (!isEnvelope(file.format, file.version)) throw failure();
      V.validateHeader(file.header);
      if (V.generation(file.header) !== (file.format === FORMAT ? 2 : 1))
        throw failure();
      V.decode(file.backupId, 16);
      fields(file.manifest, ["format", "version", "vaultId", "iv", "data"]);
      V.decode(file.manifest.iv, 12);
      V.decode(file.manifest.data, 16, 2048);
      if (
        !Array.isArray(file.chunks) ||
        !file.chunks.length ||
        file.chunks.length > MAX_CHUNKS
      )
        throw failure();
      for (const chunk of file.chunks) {
        // Base64 canonicality checks copy a bounded ciphertext chunk. Yield
        // before each one in a multi-chunk file instead of validating up to
        // 40 MiB in one task. A single <=512 KiB chunk stays bounded without an
        // extra timer for every small recovery record. All chunks are still
        // checked before KDF/authentication or plaintext.
        if (file.chunks.length > 1) await yieldForInput(signal);
        fields(chunk, ["iv", "data"]);
        V.decode(chunk.iv, 12);
        releaseScratch(V.decode(chunk.data, 17, CHUNK_BYTES + 16));
      }
      return file;
    } catch {
      signal?.throwIfAborted();
      throw failure();
    }
  }

  /** Exact UTF-8 round-trip validation without a second whole plaintext string.
   * A local streaming decoder preserves split characters and BOM spelling, and
   * cannot leave state behind after a failed check. No normalization is allowed.
   * @param {string} text @param {Uint8Array} bytes */
  function matchesUtf8(text, bytes) {
    const check = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let offset = 0;
    for (let start = 0; start < bytes.length; start += 128 * 1024) {
      const part = check.decode(bytes.subarray(start, start + 128 * 1024), {
        stream: true,
      });
      if (!text.startsWith(part, offset)) return false;
      offset += part.length;
    }
    const tail = check.decode();
    return (
      text.startsWith(tail, offset) && offset + tail.length === text.length
    );
  }

  /** The input is an already validated, public lossless archive, never a storage dump.
   * @param {VaultHeader} header @param {CryptoKey} key @param {string} text
   * @param {Options} [options] */
  async function sealText(header, key, text, options = {}) {
    const { signal } = options;
    signal?.throwIfAborted();
    if (typeof text !== "string" || !text.length) throw failure();
    if (text.length > MAX_PLAINTEXT_BYTES) throw failure("backup-too-large");
    const bytes = encoder.encode(text);
    try {
      if (bytes.length > MAX_PLAINTEXT_BYTES) throw failure("backup-too-large");
      // Never silently substitute invalid Unicode in the portable representation.
      if (!matchesUtf8(text, bytes)) throw failure();
      V.validateHeader(header);
      if (V.generation(header) !== 2) throw failure();
      const file = {
        format: FORMAT,
        version: VERSION,
        header: JSON.parse(JSON.stringify(header)),
        backupId: V.encode(crypto.getRandomValues(new Uint8Array(16))),
        manifest: null,
        chunks: [],
      };
      for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
        await yieldForInput(signal);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv,
            tagLength: 128,
            additionalData: aad(file, file.chunks.length),
          },
          key,
          bytes.subarray(start, start + CHUNK_BYTES),
        );
        const chunk = new Uint8Array(encrypted);
        try {
          signal?.throwIfAborted();
          file.chunks.push({ iv: V.encode(iv), data: V.encode(chunk) });
        } finally {
          releaseScratch(chunk);
        }
      }
      // Count, final byte length and full digest are authenticated, so no prefix,
      // reordered or cross-backup chunk collection can be returned as a backup.
      file.manifest = await V.sealRecord(header, key, slot(file), {
        chunkBytes: CHUNK_BYTES,
        chunkCount: file.chunks.length,
        plaintextBytes: bytes.length,
        sha256: await digest(bytes),
      });
      const serialized = JSON.stringify(file);
      signal?.throwIfAborted();
      if (utf8Length(serialized) > MAX_FILE_BYTES)
        throw failure("backup-too-large");
      return serialized;
    } finally {
      releaseScratch(bytes);
    }
  }

  /** Verify all bytes before returning anything. No persistent writes or partial output.
   * @param {string} text @param {string} credential
   * @param {"passphrase" | "recovery"} [method] @param {Options} [options] */
  async function openText(
    text,
    credential,
    method = "passphrase",
    options = {},
  ) {
    const { signal } = options;
    signal?.throwIfAborted();
    const file = await checkedFile(text, signal); // Bound work before the KDF.
    if (!["passphrase", "recovery"].includes(method)) throw failure();
    const secret =
      method === "recovery"
        ? await V.recover(file.header, credential)
        : await V.unlock(file.header, credential);
    try {
      signal?.throwIfAborted();
      const key = await V.importDataKey(secret);
      return await openFile(file, key, signal);
    } finally {
      secret.fill(0);
    }
  }

  /** Use only an already-unlocked in-memory key and its authenticated header.
   * Exact header binding rejects replaced credentials even with the same data key.
   * No key is persisted, exported or returned.
   * @param {string} text @param {VaultHeader} header @param {CryptoKey} key
   * @param {Options} [options] */
  async function openTextWithKey(text, header, key, options = {}) {
    options.signal?.throwIfAborted();
    const file = await checkedFile(text, options.signal);
    if ((await V.fingerprint(file.header)) !== (await V.fingerprint(header)))
      throw failure();
    return openFile(file, key, options.signal);
  }

  async function openFile(file, key, signal) {
    let bytes;
    try {
      signal?.throwIfAborted();
      const manifest =
        /** @type {{chunkBytes: number, chunkCount: number, plaintextBytes: number, sha256: string}} */ (
          await V.openRecord(file.header, key, slot(file), file.manifest)
        );
      fields(manifest, [
        "chunkBytes",
        "chunkCount",
        "plaintextBytes",
        "sha256",
      ]);
      if (
        manifest.chunkBytes !== CHUNK_BYTES ||
        manifest.chunkCount !== file.chunks.length ||
        !Number.isSafeInteger(manifest.plaintextBytes) ||
        manifest.plaintextBytes < 1 ||
        manifest.plaintextBytes > MAX_PLAINTEXT_BYTES ||
        Math.ceil(manifest.plaintextBytes / CHUNK_BYTES) !== manifest.chunkCount
      )
        throw failure();
      V.decode(manifest.sha256, 32);
      bytes = new Uint8Array(manifest.plaintextBytes);
      for (let index = 0; index < file.chunks.length; index += 1) {
        await yieldForInput(signal);
        const chunk = file.chunks[index];
        const ciphertext = V.decode(chunk.data, 17, CHUNK_BYTES + 16);
        let decrypted;
        try {
          decrypted = new Uint8Array(
            await crypto.subtle.decrypt(
              {
                name: "AES-GCM",
                iv: V.decode(chunk.iv, 12),
                tagLength: 128,
                additionalData: aad(file, index),
              },
              key,
              ciphertext,
            ),
          );
          signal?.throwIfAborted();
          const offset = index * CHUNK_BYTES;
          if (decrypted.length !== Math.min(CHUNK_BYTES, bytes.length - offset))
            throw failure();
          bytes.set(decrypted, offset);
        } finally {
          releaseScratch(ciphertext);
          if (decrypted) releaseScratch(decrypted);
        }
      }
      if ((await digest(bytes)) !== manifest.sha256) throw failure();
      signal?.throwIfAborted();
      return decoder.decode(bytes);
    } catch {
      signal?.throwIfAborted();
      throw failure();
    } finally {
      if (bytes) releaseScratch(bytes);
    }
  }
  root.MinutesVaultBackup = Object.freeze({
    FORMAT,
    VERSION,
    LEGACY_FORMAT,
    LEGACY_VERSION,
    isEnvelope,
    CHUNK_BYTES,
    MAX_FILE_BYTES,
    MAX_PLAINTEXT_BYTES,
    yieldForInput,
    matchesUtf8,
    releaseScratch,
    utf8Length,
    sealText,
    openText,
    openTextWithKey,
  });
})(typeof self !== "undefined" ? self : globalThis);
