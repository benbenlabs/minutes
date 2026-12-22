/* Versioned multi-payload encrypted transport. No transcript interpretation,
 * storage, network or downloads. Existing native codecs remain unchanged. */
/* eslint no-useless-assignment: "error" */
(function (root) {
  "use strict";
  const V = root.MinutesVaultCore;
  const B = root.MinutesVaultBackup;
  const C = root.MinutesVaultBackupSet;
  // Format v2 (docs/FORMAT_V2.md). The magic selects the generation of the
  // whole file: header, entry envelopes and manifest. v1 files are read forever.
  const MAGIC = "MNBNDL02";
  const FORMAT = "minutes-encrypted-library";
  const VERSION = 2;
  const LEGACY_MAGIC = "SMBNDL01";
  const LEGACY_FORMAT = "sureminutes-encrypted-library";
  const LEGACY_VERSION = 1;
  /** Detection only, never proof of authenticity. @param {string} value */
  const isMagic = (value) => value === MAGIC || value === LEGACY_MAGIC;
  const MAX_ENTRY_BYTES = C.MAX_PLAINTEXT_BYTES;
  const MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024;
  const MAX_ENTRIES = 2048;
  const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  /** @typedef {Awaited<ReturnType<typeof V.createVault>>["header"]} VaultHeader */
  /** @typedef {{signal?:AbortSignal}} Options */
  function failure(code = "library-file-invalid") {
    return Object.assign(
      new Error(
        code === "library-file-too-large"
          ? "This complete library exceeds the bounded library-file capacity. Nothing was exported or restored. Keep the original files and browser profile."
          : "This encrypted library file is incomplete, changed or unsupported. Keep the original file; nothing was restored.",
      ),
      { code },
    );
  }
  function rethrow(error, signal) {
    signal?.throwIfAborted();
    if (error?.code === "library-file-too-large") throw error;
    if (error?.code === "backup-set-too-large")
      throw failure("library-file-too-large");
    throw failure();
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
  function integer(value, max) {
    return Number.isSafeInteger(value) && value >= 1 && value <= max;
  }
  async function hash(bytes) {
    return V.encode(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
  }
  function prefix(length) {
    if (!integer(length, 0xffffffff)) throw failure();
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, length);
    return bytes;
  }
  function lifecycle(external) {
    const controller = new AbortController();
    const abort = () => controller.abort(external.reason);
    if (external?.aborted) abort();
    else external?.addEventListener("abort", abort, { once: true });
    return {
      signal: controller.signal,
      close() {
        external?.removeEventListener("abort", abort);
        controller.abort();
      },
    };
  }

  /** Append one immutable payload at a time. Any failed append invalidates the
   * whole writer: finish can never quietly omit a failed source/document.
   * @param {VaultHeader} inputHeader @param {CryptoKey} inputKey
   * @param {Options} [options] */
  function createWriter(inputHeader, inputKey, options = {}) {
    let header = JSON.parse(JSON.stringify(inputHeader));
    V.validateHeader(header);
    if (V.generation(header) !== 2) throw failure();
    let key = inputKey;
    const life = lifecycle(options.signal),
      signal = life.signal;
    let bodies = [],
      entries = [],
      bodyBytes = 0,
      plaintextBytes = 0;
    let busy = false,
      finished = false,
      failed = null;
    function close() {
      life.close();
      bodies = [];
      entries = [];
      key = null;
      header = null;
    }
    function start() {
      if (failed) throw failed;
      signal.throwIfAborted();
      if (busy || finished) throw failure();
      busy = true;
    }
    async function run(operation) {
      if (failed) throw failed;
      try {
        start();
        return await operation();
      } catch (error) {
        // Preserve a caller's AbortError, but never disclose raw parse/crypto text.
        try {
          rethrow(error, signal);
        } catch (reason) {
          failed = reason;
          close();
          throw reason;
        }
      } finally {
        busy = false;
      }
    }
    return Object.freeze({
      /** @param {string} text @returns {Promise<number>} */
      append: (text) =>
        run(async () => {
          if (typeof text !== "string" || !text.length) throw failure();
          if (text.length > MAX_ENTRY_BYTES || entries.length >= MAX_ENTRIES)
            throw failure("library-file-too-large");
          // Reuse the codec's verified size/hash rather than materializing and
          // hashing another complete plaintext copy in this transport wrapper.
          const { body, ...metadata } = await C.sealEntryBlob(
            header,
            key,
            text,
            { signal },
          );
          const entry = {
            index: entries.length,
            ...metadata,
            fileBytes: body.size,
            fileSha256: "",
          };
          signal.throwIfAborted();
          if (
            entry.fileBytes > C.MAX_FILE_BYTES ||
            bodyBytes + 4 + body.size + 12 > MAX_FILE_BYTES
          )
            throw failure("library-file-too-large");
          // Web Crypto still needs a complete ciphertext buffer for SHA-256.
          // It is temporary; do not retain a duplicate buffer alongside the Blob.
          const ciphertext = new Uint8Array(await body.arrayBuffer());
          try {
            entry.fileSha256 = await hash(ciphertext);
          } finally {
            B.releaseScratch(ciphertext);
          }
          signal.throwIfAborted();
          bodies.push(body);
          entries.push(entry);
          bodyBytes += 4 + entry.fileBytes;
          plaintextBytes += entry.plaintextBytes;
          return entry.index;
        }),
      /** @returns {Promise<Blob>} */
      finish: () =>
        run(async () => {
          if (!entries.length) throw failure();
          const manifest = await B.sealText(
            header,
            key,
            JSON.stringify({
              format: FORMAT,
              version: VERSION,
              bundleId: V.encode(crypto.getRandomValues(new Uint8Array(16))),
              plaintextBytes,
              entries,
            }),
            { signal },
          );
          const manifestBytes = encoder.encode(manifest);
          if (
            manifestBytes.length > MAX_MANIFEST_BYTES ||
            12 + manifestBytes.length + bodyBytes > MAX_FILE_BYTES
          )
            throw failure("library-file-too-large");
          signal.throwIfAborted();
          // Composite immutable Blobs avoid a whole-library JSON string/buffer.
          const file = new Blob(
            [
              MAGIC,
              prefix(manifestBytes.length),
              manifestBytes,
              ...bodies.flatMap((body) => [prefix(body.size), body]),
            ],
            { type: "application/octet-stream" },
          );
          finished = true;
          close();
          return file;
        }),
      close,
    });
  }

  async function frame(file, offset, max) {
    if (offset + 4 > file.size) throw failure();
    const bytes = await file.slice(offset, offset + 4).arrayBuffer();
    const size = new DataView(bytes).getUint32(0);
    if (!integer(size, max) || offset + 4 + size > file.size) throw failure();
    return { offset: offset + 4, size, end: offset + 4 + size };
  }
  async function intake(input) {
    if (!(input instanceof Blob)) throw failure();
    // Snapshot the native immutable file; do not trust subclass read methods.
    const file = Blob.prototype.slice.call(input);
    if (file.size > MAX_FILE_BYTES) throw failure("library-file-too-large");
    if (file.size < 12) throw failure();
    const magic = decoder.decode(await file.slice(0, 8).arrayBuffer());
    if (!isMagic(magic)) throw failure();
    const current = magic === MAGIC;
    const first = await frame(file, 8, MAX_MANIFEST_BYTES);
    const encrypted = decoder.decode(
      await file.slice(first.offset, first.end).arrayBuffer(),
    );
    const outer = JSON.parse(encrypted);
    if (
      outer.format !== (current ? B.FORMAT : B.LEGACY_FORMAT) ||
      outer.version !== (current ? B.VERSION : B.LEGACY_VERSION)
    )
      throw failure();
    V.validateHeader(outer.header);
    return { file, first, encrypted, header: outer.header, current };
  }
  function validateManifest(manifest, current) {
    fields(manifest, [
      "format",
      "version",
      "bundleId",
      "plaintextBytes",
      "entries",
    ]);
    if (
      manifest.format !== (current ? FORMAT : LEGACY_FORMAT) ||
      manifest.version !== (current ? VERSION : LEGACY_VERSION) ||
      !integer(manifest.plaintextBytes, MAX_FILE_BYTES) ||
      !Array.isArray(manifest.entries) ||
      !integer(manifest.entries.length, MAX_ENTRIES)
    )
      throw failure();
    V.decode(manifest.bundleId, 16);
    let total = 0;
    for (const [index, entry] of manifest.entries.entries()) {
      fields(entry, [
        "index",
        "codec",
        "plaintextBytes",
        "textLength",
        "sha256",
        "fileBytes",
        "fileSha256",
      ]);
      if (
        entry.index !== index ||
        !["single", "set"].includes(entry.codec) ||
        !integer(
          entry.plaintextBytes,
          entry.codec === "single" ? B.MAX_PLAINTEXT_BYTES : MAX_ENTRY_BYTES,
        ) ||
        !integer(entry.textLength, entry.plaintextBytes) ||
        !integer(
          entry.fileBytes,
          entry.codec === "single" ? B.MAX_FILE_BYTES : C.MAX_FILE_BYTES,
        )
      )
        throw failure();
      V.decode(entry.sha256, 32);
      V.decode(entry.fileSha256, 32);
      total += entry.plaintextBytes;
    }
    if (total !== manifest.plaintextBytes) throw failure();
  }

  async function openPrepared(prepared, inputHeader, inputKey, options) {
    const life = lifecycle(options.signal),
      signal = life.signal;
    let key = inputKey,
      header = JSON.parse(JSON.stringify(inputHeader));
    let file = prepared.file;
    let busy = false;
    function close() {
      life.close();
      key = null;
      header = null;
      file = null;
    }
    try {
      signal.throwIfAborted();
      const manifest = JSON.parse(
        await B.openTextWithKey(prepared.encrypted, header, key, { signal }),
      );
      validateManifest(manifest, prepared.current);
      let offset = prepared.first.end;
      const frames = [];
      for (const entry of manifest.entries) {
        signal.throwIfAborted();
        const piece = await frame(file, offset, C.MAX_FILE_BYTES);
        if (piece.size !== entry.fileBytes) throw failure();
        frames.push(piece);
        offset = piece.end;
      }
      if (offset !== file.size) throw failure();
      async function read(index) {
        signal.throwIfAborted();
        const piece = frames[index],
          entry = manifest.entries[index];
        const encryptedBytes = new Uint8Array(
          await file.slice(piece.offset, piece.end).arrayBuffer(),
        );
        let encrypted;
        try {
          signal.throwIfAborted();
          if ((await hash(encryptedBytes)) !== entry.fileSha256)
            throw failure();
          encrypted = decoder.decode(encryptedBytes);
        } finally {
          B.releaseScratch(encryptedBytes);
        }
        const text = await (
          entry.codec === "set" ? C.openFileWithKey : B.openTextWithKey
        )(encrypted, header, key, { signal });
        const bytes = encoder.encode(text);
        try {
          if (
            bytes.length !== entry.plaintextBytes ||
            text.length !== entry.textLength ||
            (await hash(bytes)) !== entry.sha256
          )
            throw failure();
          signal.throwIfAborted();
          return text;
        } finally {
          B.releaseScratch(bytes);
        }
      }
      // A valid first payload never makes a corrupt/incomplete library usable.
      // Authenticate all entries before giving the caller any read capability.
      for (let index = 0; index < frames.length; index++) {
        await B.yieldForInput(signal);
        await read(index);
      }
      signal.throwIfAborted();
      return Object.freeze({
        entryCount: frames.length,
        plaintextBytes: manifest.plaintextBytes,
        /** @param {number} index */
        async read(index) {
          signal.throwIfAborted();
          if (
            busy ||
            !Number.isSafeInteger(index) ||
            index < 0 ||
            index >= frames.length
          )
            throw failure();
          busy = true;
          try {
            return await read(index);
          } catch (error) {
            rethrow(error, signal);
          } finally {
            busy = false;
          }
        },
        close,
      });
    } catch (error) {
      try {
        rethrow(error, signal);
      } finally {
        close();
      }
    }
  }

  /** @param {Blob} file @param {string} credential
   * @param {"passphrase"|"recovery"} [method] @param {Options} [options] */
  async function open(file, credential, method = "passphrase", options = {}) {
    let secret;
    try {
      options.signal?.throwIfAborted();
      if (!["passphrase", "recovery"].includes(method)) throw failure();
      const prepared = await intake(file);
      options.signal?.throwIfAborted();
      secret = await (method === "recovery" ? V.recover : V.unlock)(
        prepared.header,
        credential,
      );
      return await openPrepared(
        prepared,
        prepared.header,
        await V.importDataKey(secret),
        options,
      );
    } catch (error) {
      rethrow(error, options.signal);
    } finally {
      secret?.fill(0);
    }
  }
  /** @param {Blob} file @param {VaultHeader} header @param {CryptoKey} key
   * @param {Options} [options] */
  async function openWithKey(file, header, key, options = {}) {
    try {
      options.signal?.throwIfAborted();
      const safeHeader = JSON.parse(JSON.stringify(header));
      V.validateHeader(safeHeader);
      return await openPrepared(await intake(file), safeHeader, key, options);
    } catch (error) {
      rethrow(error, options.signal);
    }
  }
  root.MinutesVaultLibraryFile = Object.freeze({
    MAGIC,
    FORMAT,
    VERSION,
    LEGACY_MAGIC,
    LEGACY_FORMAT,
    LEGACY_VERSION,
    isMagic,
    MAX_ENTRY_BYTES,
    MAX_FILE_BYTES,
    MAX_ENTRIES,
    MAX_MANIFEST_BYTES,
    createWriter,
    open,
    openWithKey,
  });
})(typeof self !== "undefined" ? self : globalThis);
