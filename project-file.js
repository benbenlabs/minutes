/* One project per encrypted file. This codec runs inside a disposable worker.
 * The vault worker owns inventory, permissions, validation and atomic publication.
 * No storage, downloads, network, implicit imports or cross-extension messages. */
(function (root) {
  "use strict";
  const dedicated =
    typeof importScripts === "function" &&
    typeof document === "undefined" &&
    !root.registration;
  if (dedicated && !root.MinutesVaultCore) importScripts("vault-core.js");
  const V = root.MinutesVaultCore;
  const MAGIC = "MNPRJ001";
  const MiB = 1024 * 1024;
  const CHUNK = MiB / 2;
  const TAG = 16;
  const PREAMBLE = 16;
  const LIMITS = Object.freeze({
    header: 2048,
    manifest: 4 * MiB,
    record: 32 * MiB,
    bytes: 768 * MiB,
    file: 776 * MiB,
    records: 20_000,
    meetings: 10_000,
  });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  function failure(code = "project-file-damaged") {
    const messages = {
      "project-file-damaged":
        "The encrypted file is incomplete, changed or invalid. Keep the original.",
      "project-file-version":
        "Choose a Minutes .mnproject backup. Use the original tools for meeting, library and slide backups. A newer project format needs a compatible version of Minutes.",
      "project-file-limit":
        "Project file exceeds a safe size or item limit. Keep the original data.",
      "project-file-source":
        "A record changed or could not be read. Start again from a fresh preview.",
      "project-file-password":
        "Check the separate backup passphrase and the original file.",
      "project-file-pass-rule":
        "Use 12 or more characters, up to 1,024 UTF-8 bytes.",
    };
    return Object.assign(new Error(messages[code]), { code });
  }
  function check(ok, code = "project-file-damaged") {
    if (!ok) throw failure(code);
  }
  function shape(value, fields) {
    check(
      value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === fields.length &&
        fields.every((k) => Object.hasOwn(value, k)),
    );
  }
  function count(value, max, minimum = 0) {
    check(Number.isSafeInteger(value) && value >= minimum);
    check(value <= max, "project-file-limit");
  }
  function label(value, max) {
    check(
      typeof value === "string" &&
        value.trim().length > 0 &&
        value.length <= max &&
        !value.includes("\u0000"),
    );
  }
  function size(bytes) {
    return bytes + Math.ceil(bytes / CHUNK) * TAG;
  }
  // These limits are independent of per-record type and destination limits.
  // Inspect only the encrypted inventory, never an arbitrary named storage key.
  function inspect(manifest) {
    shape(manifest, [
      "version",
      "projectId",
      "name",
      "createdAt",
      "meetings",
      "counts",
      "bytes",
      "records",
    ]);
    check(manifest.version === 1, "project-file-version");
    label(manifest.projectId, 420);
    label(manifest.name, 512);
    count(manifest.createdAt, 8_640_000_000_000_000, 1);
    count(manifest.bytes, LIMITS.bytes, 1);
    const keys = ["meetings", "slides", "actions", "decisions", "reviews"];
    shape(manifest.counts, keys);
    for (const k of keys) count(manifest.counts[k], 10_000_000);
    check(Array.isArray(manifest.meetings) && Array.isArray(manifest.records));
    count(manifest.meetings.length, LIMITS.meetings);
    count(manifest.records.length, LIMITS.records, 1);
    check(manifest.counts.meetings === manifest.meetings.length);
    const meetings = new Set();
    for (const m of manifest.meetings) {
      shape(m, ["id", "title", "startedAt"]);
      label(m.id, 420);
      label(m.title, 1024);
      count(m.startedAt, 8_640_000_000_000_000);
      check(!meetings.has(m.id));
      meetings.add(m.id);
    }
    const ids = new Set();
    let bytes = 0,
      body = 0,
      frames = 0;
    for (const r of manifest.records) {
      shape(r, ["id", "kind", "bytes", "digest"]);
      label(r.id, 420);
      label(r.kind, 64);
      count(r.bytes, LIMITS.record, 2);
      check(!ids.has(r.id));
      ids.add(r.id);
      check(typeof r.digest === "string" && /^[a-f0-9]{64}$/.test(r.digest));
      bytes += r.bytes;
      count(bytes, LIMITS.bytes);
      body += size(r.bytes);
      frames += Math.ceil(r.bytes / CHUNK);
    }
    check(bytes === manifest.bytes);
    return { bytes, body, frames };
  }
  async function sha(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function lengthPrefix(headerBytes, manifestBytes) {
    const p = new Uint8Array(PREAMBLE);
    p.set(encoder.encode(MAGIC));
    const view = new DataView(p.buffer);
    view.setUint32(8, headerBytes);
    view.setUint32(12, manifestBytes);
    return p;
  }

  // The key is freshly generated for this one file. Use a nonce namespace
  // disjoint from the vault header seal, plus a unique uint32 frame counter.
  function stream(header, headerDigest, manifestLength) {
    const base = V.decode(header.seal.iv, 12);
    base[0] ^= 0x80;
    return (sequence, role, manifestDigest, index, id, offset, length) => {
      count(sequence, 0xffffffff);
      const iv = base.slice();
      new DataView(iv.buffer).setUint32(8, sequence);
      const additionalData = encoder.encode(
        JSON.stringify([
          MAGIC,
          headerDigest,
          manifestLength,
          sequence,
          role,
          manifestDigest,
          index,
          id,
          offset,
          length,
        ]),
      );
      return { name: "AES-GCM", iv, additionalData, tagLength: 128 };
    };
  }
  async function importKey(raw) {
    try {
      return await V.importDataKey(raw);
    } finally {
      raw.fill(0);
    }
  }
  function failClosed(error, signal) {
    signal?.throwIfAborted();
    if (error?.code === "vault-passphrase-invalid")
      throw failure("project-file-pass-rule");
    if (error?.code === "vault-unlock-failed")
      throw failure("project-file-password");
    if (
      [
        "project-file-limit",
        "project-file-source",
        "project-file-version",
      ].includes(error?.code)
    )
      throw failure(error.code);
    throw failure();
  }
  // Decoded JSON records can be larger than one vault value. Bound complexity
  // before passing anything to the destination's domain-specific validators.
  function recordShape(record) {
    check(record !== null && typeof record === "object");
    let remaining = 1_000_000;
    function visit(value, depth) {
      check(--remaining >= 0 && depth <= 64, "project-file-limit");
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
      )
        return;
      if (typeof value === "number") {
        check(Number.isFinite(value) && !Object.is(value, -0));
        return;
      }
      check(typeof value === "object");
      const array = Array.isArray(value);
      const prototype = Object.getPrototypeOf(value);
      check(array || prototype === null || prototype === Object.prototype);
      const keys = Object.keys(value);
      check(
        keys.length <= remaining && (!array || keys.length === value.length),
        "project-file-limit",
      );
      for (const key of keys) {
        check(
          key !== "__proto__" && key !== "constructor" && key !== "prototype",
        );
        visit(value[key], depth + 1);
      }
    }
    visit(record, 0);
  }
  async function readBytes(blob, start, length, signal) {
    signal?.throwIfAborted();
    count(length, CHUNK + TAG, 1);
    check(start >= 0 && start + length <= blob.size);
    const bytes = new Uint8Array(
      await blob.slice(start, start + length).arrayBuffer(),
    );
    signal?.throwIfAborted();
    check(bytes.byteLength === length);
    return bytes;
  }
  /** @param {any} options */
  async function seal(options) {
    let { manifest, passphrase, readRecord, signal, progress } = options;
    const blobs = [];
    let manifestBytes, key;
    try {
      signal?.throwIfAborted();
      // Capture a stable snapshot before the first await.
      const summary = inspect(manifest);
      manifestBytes = encoder.encode(V.canonicalJson(manifest));
      count(manifestBytes.length, LIMITS.manifest, 1);
      manifest = JSON.parse(decoder.decode(manifestBytes));
      const manifestDigest = await sha(manifestBytes);
      signal?.throwIfAborted();
      const { header, dataKey } = await V.createVault(passphrase);
      passphrase = null;
      key = await importKey(dataKey);
      const descriptor = encoder.encode(V.canonicalJson(header));
      count(descriptor.length, LIMITS.header, 1);
      const headerDigest = await sha(descriptor);
      const expected =
        PREAMBLE +
        descriptor.length +
        size(manifestBytes.length) +
        summary.body +
        TAG;
      count(expected, LIMITS.file);
      const params = stream(header, headerDigest, manifestBytes.length);
      let sequence = 0,
        written = 0;
      blobs.push(
        new Blob([
          lengthPrefix(descriptor.length, manifestBytes.length),
          descriptor,
        ]),
      );
      async function write(bytes, index, identity) {
        const role = index === -1 ? "manifest" : "record";
        for (let p = 0; p < bytes.length; p += CHUNK) {
          signal?.throwIfAborted();
          const part = bytes.subarray(p, p + CHUNK);
          const encrypted = await crypto.subtle.encrypt(
            params(
              sequence++,
              role,
              index === -1 ? "" : manifestDigest,
              index,
              identity,
              p,
              part.length,
            ),
            key,
            part,
          );
          signal?.throwIfAborted();
          // Keep opaque ciphertext handles only, one plaintext record at a time.
          blobs.push(new Blob([encrypted]));
        }
      }
      await write(manifestBytes, -1, "");
      manifestBytes.fill(0);
      for (const [index, r] of manifest.records.entries()) {
        signal?.throwIfAborted();
        const record = await readRecord(index);
        signal?.throwIfAborted();
        recordShape(record);
        const bytes = encoder.encode(JSON.stringify(record));
        try {
          check(
            bytes.length === r.bytes && (await sha(bytes)) === r.digest,
            "project-file-source",
          );
          await write(bytes, index, r.id);
        } finally {
          bytes.fill(0);
        }
        written += r.bytes;
        progress?.({
          done: index + 1,
          total: manifest.records.length,
          bytes: written,
        });
      }
      signal?.throwIfAborted();
      const tag = await crypto.subtle.encrypt(
        params(
          sequence,
          "commit",
          manifestDigest,
          manifest.records.length,
          "",
          written,
          expected,
        ),
        key,
        new Uint8Array(0),
      );
      signal?.throwIfAborted();
      const file = new Blob([...blobs, tag], {
        type: "application/octet-stream",
      });
      check(file.size === expected);
      return file;
    } catch (error) {
      return failClosed(error, signal);
    } finally {
      key = null;
      passphrase = null;
      manifestBytes?.fill(0);
      blobs.length = 0;
    }
  }

  // Bound attacker-controlled container depth and element count before JSON.parse
  // allocates arrays/objects. The JSON parser remains the syntax authority.
  function parse(bytes) {
    const text = decoder.decode(bytes);
    const containers = [];
    let items = 1,
      quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === "\\") i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "[" || c === "{") {
        check(containers.length < 65, "project-file-limit");
        containers.push(c);
        // Count exactly one node per value, as in recordShape. A nonempty
        // array has its first member here, a map has one value per colon.
        if (c === "[" && text[i + 1] !== "]")
          check(++items <= 1_000_000, "project-file-limit");
      } else if (c === "]" || c === "}") containers.pop();
      else if (c === ":" || (c === "," && containers.at(-1) === "["))
        check(++items <= 1_000_000, "project-file-limit");
    }
    const value = JSON.parse(text);
    check(JSON.stringify(value) === text);
    return value;
  }
  /** onManifest and putRecord may only stage unpublished data. Only a successful
   * return authorizes the caller to validate destination relationships, preview
   * the plan and wait for explicit confirmation. @param {any} options */
  async function open(options) {
    let { blob, passphrase, onManifest, putRecord, signal, progress } = options;
    let key;
    try {
      check(blob instanceof Blob, "project-file-version");
      count(blob.size, LIMITS.file);
      check(blob.size >= PREAMBLE, "project-file-version");
      const prefix = await readBytes(blob, 0, PREAMBLE, signal);
      check(
        encoder.encode(MAGIC).every((byte, i) => prefix[i] === byte),
        "project-file-version",
      );
      const view = new DataView(prefix.buffer);
      const headerLength = view.getUint32(8),
        manifestLength = view.getUint32(12);
      count(headerLength, LIMITS.header, 1);
      count(manifestLength, LIMITS.manifest, 1);
      check(blob.size >= PREAMBLE + headerLength + size(manifestLength) + TAG);
      const descriptor = await readBytes(blob, PREAMBLE, headerLength, signal);
      const header = parse(descriptor);
      V.validateHeader(header);
      check(
        V.generation(header) === 2 &&
          header.password.binding === 2 &&
          header.recovery.binding === 2 &&
          V.canonicalJson(header) === decoder.decode(descriptor),
      );
      const headerDigest = await sha(descriptor);
      signal?.throwIfAborted();
      key = await importKey(await V.unlock(header, passphrase));
      passphrase = null;
      let at = PREAMBLE + headerLength,
        sequence = 0,
        manifestDigest = "";
      const params = stream(header, headerDigest, manifestLength);
      async function read(length, index, id, expectedDigest) {
        const role = index === -1 ? "manifest" : "record";
        const bytes = new Uint8Array(length);
        try {
          for (let p = 0; p < length; p += CHUNK) {
            const n = Math.min(CHUNK, length - p);
            const ciphertext = await readBytes(blob, at, n + TAG, signal);
            at += n + TAG;
            const plain = new Uint8Array(
              await crypto.subtle.decrypt(
                params(sequence++, role, manifestDigest, index, id, p, n),
                key,
                ciphertext,
              ),
            );
            try {
              signal?.throwIfAborted();
              check(plain.length === n);
              bytes.set(plain, p);
            } finally {
              plain.fill(0);
            }
          }
          const digest = await sha(bytes);
          signal?.throwIfAborted();
          if (index === -1) manifestDigest = digest;
          else check(digest === expectedDigest);
          const value = parse(bytes);
          if (index === -1)
            check(V.canonicalJson(value) === decoder.decode(bytes));
          else recordShape(value);
          return value;
        } finally {
          bytes.fill(0);
        }
      }
      const manifest = await read(manifestLength, -1, "", "");
      const summary = inspect(manifest);
      check(at + summary.body + TAG === blob.size);
      const finalSequence = sequence + summary.frames;
      const tag = await readBytes(blob, blob.size - TAG, TAG, signal);
      const final = await crypto.subtle.decrypt(
        params(
          finalSequence,
          "commit",
          manifestDigest,
          manifest.records.length,
          "",
          summary.bytes,
          blob.size,
        ),
        key,
        tag,
      );
      check(final.byteLength === 0);
      signal?.throwIfAborted();
      await onManifest?.(structuredClone(manifest));
      let readTotal = 0;
      for (const [index, r] of manifest.records.entries()) {
        signal?.throwIfAborted();
        const record = await read(r.bytes, index, r.id, r.digest);
        signal?.throwIfAborted();
        await putRecord?.(index, record);
        readTotal += r.bytes;
        progress?.({
          done: index + 1,
          total: manifest.records.length,
          bytes: readTotal,
        });
      }
      signal?.throwIfAborted();
      check(
        sequence === finalSequence &&
          readTotal === summary.bytes &&
          at === blob.size - TAG,
      );
      return manifest;
    } catch (error) {
      return failClosed(error, signal);
    } finally {
      key = null;
      passphrase = null;
    }
  }
  root.MinutesProjectFile = Object.freeze({
    MAGIC,
    LIMITS,
    CHUNK,
    inspect,
    seal,
    open,
  });

  if (dedicated) {
    // Only the private creator owns this worker. Strict backpressure: one record
    // at a time and no next record until the worker has a storage receipt.
    let started = false,
      sequence = 0,
      respond;
    function send(type, fields) {
      return new Promise((resolve) => {
        respond = resolve;
        root.postMessage({ type, seq: ++sequence, ...fields });
      });
    }
    root.onmessage = async ({ data }) => {
      if (started) {
        if (data?.type === "reply" && data.seq === sequence && respond) {
          const done = respond;
          respond = null;
          done(data.record);
        }
        return;
      }
      started = true;
      try {
        const progress = (info) => root.postMessage({ type: "progress", info });
        if (data?.type === "seal") {
          const blob = await seal({
            manifest: data.manifest,
            passphrase: data.passphrase,
            progress,
            readRecord: (index) => send("read", { index }),
          });
          root.postMessage({ type: "sealed", blob });
        } else if (data?.type === "open") {
          await open({
            blob: data.blob,
            passphrase: data.passphrase,
            progress,
            onManifest: (manifest) => send("stage", { manifest }),
            putRecord: (index, record) => send("put", { index, record }),
          });
          root.postMessage({ type: "opened" });
        } else throw failure();
      } catch (error) {
        root.postMessage({
          type: "failed",
          code: error?.code || "project-file-damaged",
        });
      }
    };
  }
})(typeof self !== "undefined" ? self : globalThis);
