/* Native Web Crypto only. This module never reads storage or sends messages. */
(function (root) {
  "use strict";

  // Format v2 (docs/FORMAT_V2.md). Writers emit only v2; readers accept v1
  // forever because its names are bound into existing AES-GCM additional data.
  const FORMAT = "minutes-vault";
  const VERSION = 2;
  const RECORD_FORMAT = "minutes-vault-record";
  const RECOVERY_PREFIX = "MNRK2";
  const LEGACY_FORMAT = "sureminutes-vault";
  const LEGACY_VERSION = 1;
  const LEGACY_RECORD_FORMAT = "sureminutes-vault-record";
  const LEGACY_RECOVERY_PREFIX = "SMRK1";
  const ITERATIONS = 600_000;
  const MAX_RECORD_BYTES = 8 * 1024 * 1024;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });

  /** @typedef {{iv: string, data: string}} Envelope */
  /** @typedef {Envelope & {format: string, version: number, vaultId: string}} VaultRecord */
  /** A v2 wrap's binding names the header generation whose identity
   * authenticates it: 1 keeps an upgraded vault's original wrap valid.
   * @typedef {{format: string, version: number, vaultId: string,
   * password: {kdf: string, iterations: number, salt: string, wrapped: Envelope, binding?: number},
   * recovery: {kdf: string, salt: string, wrapped: Envelope, binding?: number}, seal: Envelope}} VaultHeader */

  /** Privacy-safe errors: never include input, platform exception or ciphertext. */
  function failure(code) {
    const messages = {
      "vault-format-invalid":
        "This vault format is damaged or unsupported. Keep the original data; do not reset the vault.",
      "vault-integrity-failed":
        "An encrypted record could not be verified. Nothing was repaired or replaced. Keep your backup and retry.",
      "vault-unlock-failed":
        "The vault could not be unlocked. Check your passphrase or recovery key. If it is correct, keep the original data for recovery.",
      "vault-passphrase-invalid":
        "Use a passphrase of at least 12 characters, at most 1,024 UTF-8 bytes, with valid Unicode. Spaces count and are preserved.",
      "vault-recovery-invalid":
        "The recovery key is incomplete or has a typing error. Paste the complete Minutes recovery key.",
      "vault-value-invalid":
        "This record cannot be encrypted without changing its data. The original has not been replaced.",
    };
    return Object.assign(
      new Error(messages[code] || "The vault operation failed safely."),
      { code },
    );
  }

  /** @param {Uint8Array<ArrayBuffer>} bytes */
  function encode(bytes) {
    // Optional platform acceleration; Chrome 116 keeps the byte-identical
    // fallback below. Neither path changes the unpadded base64url wire format.
    const modern = /** @type {any} */ (bytes);
    if (typeof modern.toBase64 === "function")
      return modern.toBase64({ alphabet: "base64url", omitPadding: true });
    // Chunking avoids apply/spread argument limits for large caption records.
    let binary = "";
    for (let start = 0; start < bytes.length; start += 8192) {
      binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
    }
    return btoa(binary)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
  }

  /** @param {unknown} value @param {number} minBytes @param {number} [maxBytes]
   * @returns {Uint8Array<ArrayBuffer>} */
  function decode(value, minBytes, maxBytes = minBytes) {
    if (
      typeof value !== "string" ||
      value.length > Math.ceil((maxBytes * 4) / 3) ||
      !/^[A-Za-z0-9_-]+$/.test(value)
    ) {
      throw failure("vault-format-invalid");
    }
    try {
      const modern = /** @type {any} */ (Uint8Array);
      let bytes;
      if (typeof modern.fromBase64 === "function") {
        // Loose handling accepts the existing unpadded final quartet. It does
        // NOT establish validity: our alphabet, exact size and canonical
        // re-encoding checks still reject whitespace, padding and overflow bits.
        bytes = modern.fromBase64(value, {
          alphabet: "base64url",
          lastChunkHandling: "loose",
        });
      } else {
        const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
        bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++)
          bytes[index] = binary.charCodeAt(index);
      }
      if (
        bytes.length < minBytes ||
        bytes.length > maxBytes ||
        encode(bytes) !== value
      )
        throw new Error();
      return bytes;
    } catch {
      throw failure("vault-format-invalid");
    }
  }

  /** @param {number} length @returns {Uint8Array<ArrayBuffer>} */
  function randomBytes(length) {
    return crypto.getRandomValues(new Uint8Array(length));
  }

  /** Reject anything JSON would silently coerce, omit or execute via toJSON. */
  function jsonText(value, canonical = false) {
    const seen = new Set();
    let nodes = 0;
    function visit(item, depth) {
      if (++nodes > 1_000_000 || depth > 64)
        throw failure("vault-value-invalid");
      if (
        item === null ||
        typeof item === "string" ||
        typeof item === "boolean"
      )
        return item;
      if (
        typeof item === "number" &&
        Number.isFinite(item) &&
        !Object.is(item, -0)
      )
        return item;
      if (typeof item !== "object" || seen.has(item))
        throw failure("vault-value-invalid");
      const array = Array.isArray(item);
      const proto = Object.getPrototypeOf(item);
      if (
        !array &&
        proto !== null &&
        (Object.getPrototypeOf(proto) !== null ||
          Object.prototype.toString.call(item) !== "[object Object]")
      )
        throw failure("vault-value-invalid");
      const keys = Reflect.ownKeys(item);
      if (keys.some((key) => typeof key !== "string"))
        throw failure("vault-value-invalid");
      if (
        array &&
        (keys.length !== item.length + 1 ||
          !keys.every(
            (key) =>
              key === "length" ||
              (/^(0|[1-9][0-9]*)$/.test(String(key)) &&
                Number(key) < item.length),
          ))
      )
        throw failure("vault-value-invalid");
      seen.add(item);
      const result = array ? [] : Object.create(null);
      for (const key of canonical && !array ? keys.sort() : keys) {
        if (array && key === "length") continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
          throw failure("vault-value-invalid");
        result[key] = visit(descriptor.value, depth + 1);
      }
      seen.delete(item);
      return result;
    }
    const text = JSON.stringify(visit(value, 0));
    if (encoder.encode(text).length > MAX_RECORD_BYTES)
      throw failure("vault-value-invalid");
    return text;
  }

  /** @param {unknown} value */
  const canonicalJson = (value) => jsonText(value, true);

  function exactKeys(value, keys) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(value, key))
    )
      throw failure("vault-format-invalid");
  }

  function validateEnvelope(value, bytes) {
    exactKeys(value, ["iv", "data"]);
    decode(value.iv, 12);
    decode(value.data, bytes + 16);
  }

  /** 1 for a format-v1 header, 2 for format v2. Does not validate the rest.
   * @param {VaultHeader} header */
  function generation(header) {
    if (header?.format === FORMAT && header.version === VERSION) return 2;
    if (header?.format === LEGACY_FORMAT && header.version === LEGACY_VERSION)
      return 1;
    throw failure("vault-format-invalid");
  }
  const identity = (value) =>
    value === 1 ? [LEGACY_FORMAT, LEGACY_VERSION] : [FORMAT, VERSION];

  /** @param {VaultHeader} header */
  function validateHeader(header) {
    exactKeys(header, [
      "format",
      "version",
      "vaultId",
      "password",
      "recovery",
      "seal",
    ]);
    const current = generation(header) === 2;
    decode(header.vaultId, 16);
    const bound = current ? ["binding"] : [];
    exactKeys(header.password, [
      "kdf",
      "iterations",
      "salt",
      "wrapped",
      ...bound,
    ]);
    exactKeys(header.recovery, ["kdf", "salt", "wrapped", ...bound]);
    // Both formats pin the work factor, bounding attacker-controlled KDF work.
    if (
      header.password.kdf !== "PBKDF2-SHA-256" ||
      header.password.iterations !== ITERATIONS ||
      header.recovery.kdf !== "HKDF-SHA-256" ||
      (current &&
        (![1, 2].includes(header.password.binding) ||
          ![1, 2].includes(header.recovery.binding)))
    )
      throw failure("vault-format-invalid");
    decode(header.password.salt, 32);
    decode(header.recovery.salt, 32);
    validateEnvelope(header.password.wrapped, 32);
    validateEnvelope(header.recovery.wrapped, 32);
    validateEnvelope(header.seal, 0);
  }

  /** Additional data under one generation's identity (format and version). */
  function bound(value, header, purpose, ...parts) {
    return encoder.encode(
      JSON.stringify([...identity(value), header.vaultId, purpose, ...parts]),
    );
  }
  function aad(header, purpose, ...parts) {
    return bound(generation(header), header, purpose, ...parts);
  }
  // A v1 header's wraps are always v1-bound; a v2 wrap states its binding.
  const wrapBinding = (header, wrap) =>
    generation(header) === 1 ? 1 : wrap.binding;

  /** @param {Uint8Array<ArrayBuffer>} secret */
  async function importDataKey(secret) {
    if (!(secret instanceof Uint8Array) || secret.length !== 32)
      throw failure("vault-format-invalid");
    return crypto.subtle.importKey("raw", secret, { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);
  }

  /** @param {CryptoKey} key
   * @param {Uint8Array<ArrayBuffer>} bytes
   * @param {Uint8Array<ArrayBuffer>} additionalData
   * @returns {Promise<Envelope>} */
  async function encrypt(key, bytes, additionalData) {
    const iv = randomBytes(12);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData, tagLength: 128 },
      key,
      bytes,
    );
    return { iv: encode(iv), data: encode(new Uint8Array(encrypted)) };
  }

  /** @param {CryptoKey} key
   * @param {Envelope} envelope
   * @param {Uint8Array<ArrayBuffer>} additionalData */
  async function decrypt(key, envelope, additionalData) {
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: decode(envelope.iv, 12),
            additionalData,
            tagLength: 128,
          },
          key,
          decode(envelope.data, 16, MAX_RECORD_BYTES + 16),
        ),
      );
    } catch {
      throw failure("vault-integrity-failed");
    }
  }

  function passphraseBytes(passphrase) {
    if (
      typeof passphrase !== "string" ||
      passphrase.length > 1024 ||
      Array.from(passphrase).length < 12
    )
      throw failure("vault-passphrase-invalid");
    const bytes = encoder.encode(passphrase);
    if (bytes.length > 1024 || decoder.decode(bytes) !== passphrase) {
      bytes.fill(0);
      throw failure("vault-passphrase-invalid");
    }
    return bytes;
  }

  async function passwordKey(passphrase, password) {
    const bytes = passphraseBytes(passphrase);
    try {
      const material = await crypto.subtle.importKey(
        "raw",
        bytes,
        "PBKDF2",
        false,
        ["deriveKey"],
      );
      return await crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: decode(password.salt, 32),
          iterations: ITERATIONS,
          hash: "SHA-256",
        },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    } finally {
      bytes.fill(0);
    }
  }

  async function recoveryKey(secret, header) {
    const material = await crypto.subtle.importKey(
      "raw",
      secret,
      "HKDF",
      false,
      ["deriveKey"],
    );
    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: decode(header.recovery.salt, 32),
        info: bound(
          wrapBinding(header, header.recovery),
          header,
          "recovery-key",
        ),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }

  // Typo detection only, domain-separated by the key's own printed prefix.
  async function checksum(secret, prefix) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(`${prefix}:${encode(secret)}`),
    );
    return encode(new Uint8Array(digest).slice(0, 6));
  }

  function passwordAad(header) {
    return bound(
      wrapBinding(header, header.password),
      header,
      "password",
      header.password.kdf,
      header.password.iterations,
      header.password.salt,
    );
  }
  function recoveryAad(header) {
    return bound(
      wrapBinding(header, header.recovery),
      header,
      "recovery",
      header.recovery.kdf,
      header.recovery.salt,
    );
  }
  function sealAad(header) {
    // The seal covers each v2 wrap's binding, so none can be relabelled.
    return aad(
      header,
      "header",
      canonicalJson({
        format: header.format,
        version: header.version,
        vaultId: header.vaultId,
        password: header.password,
        recovery: header.recovery,
      }),
    );
  }
  function requireCurrent(header) {
    validateHeader(header);
    if (generation(header) !== 2) throw failure("vault-format-invalid");
  }
  /** Wrap the data key for a passphrase under the v2 identity.
   * @param {Uint8Array<ArrayBuffer>} dataKey @param {string} passphrase */
  async function passwordWrap(header, dataKey, passphrase) {
    const password = {
      kdf: "PBKDF2-SHA-256",
      iterations: ITERATIONS,
      salt: encode(randomBytes(32)),
      wrapped: null,
      binding: 2,
    };
    password.wrapped = await encrypt(
      await passwordKey(passphrase, password),
      dataKey,
      passwordAad({ ...header, password }),
    );
    return password;
  }

  /** @param {VaultHeader} header @param {Uint8Array<ArrayBuffer>} dataKey */
  async function verifyKey(header, dataKey) {
    validateHeader(header);
    const key = await importDataKey(dataKey);
    await decrypt(key, header.seal, sealAad(header));
    return key;
  }

  /** Caller owns returned secret bytes; never persist them outside trusted session memory.
   * @param {string} passphrase */
  async function createVault(passphrase) {
    passphraseBytes(passphrase).fill(0);
    const dataKey = randomBytes(32);
    const recoverySecret = randomBytes(32);
    /** @type {VaultHeader} */
    const header = {
      format: FORMAT,
      version: VERSION,
      vaultId: encode(randomBytes(16)),
      password: null,
      recovery: {
        kdf: "HKDF-SHA-256",
        salt: encode(randomBytes(32)),
        wrapped: null,
        binding: 2,
      },
      seal: null,
    };
    try {
      header.password = await passwordWrap(header, dataKey, passphrase);
      header.recovery.wrapped = await encrypt(
        await recoveryKey(recoverySecret, header),
        dataKey,
        recoveryAad(header),
      );
      header.seal = await encrypt(
        await importDataKey(dataKey),
        new Uint8Array(0),
        sealAad(header),
      );
      const recoveryCode = `${RECOVERY_PREFIX}-${encode(recoverySecret)}-${await checksum(recoverySecret, RECOVERY_PREFIX)}`;
      return { header, dataKey, recoveryCode };
    } catch (error) {
      dataKey.fill(0);
      throw error;
    } finally {
      recoverySecret.fill(0);
    }
  }

  /** @param {VaultHeader} header @param {string} passphrase
   * @returns {Promise<Uint8Array<ArrayBuffer>>} */
  async function unlock(header, passphrase) {
    validateHeader(header);
    let secret;
    try {
      secret = await decrypt(
        await passwordKey(passphrase, header.password),
        header.password.wrapped,
        passwordAad(header),
      );
      await verifyKey(header, secret);
      return secret;
    } catch (error) {
      secret?.fill(0);
      if (error.code === "vault-passphrase-invalid") throw error;
      throw failure("vault-unlock-failed");
    }
  }

  /** @param {VaultHeader} header @param {string} recoveryCode
   * @returns {Promise<Uint8Array<ArrayBuffer>>} */
  async function recover(header, recoveryCode) {
    validateHeader(header);
    if (typeof recoveryCode !== "string" || recoveryCode.length > 256)
      throw failure("vault-recovery-invalid");
    // Either printed generation unlocks either binding: the secret is the key.
    const match = /^(SMRK1|MNRK2)-([A-Za-z0-9_-]{43})-([A-Za-z0-9_-]{8})$/.exec(
      recoveryCode.trim(),
    );
    if (!match) throw failure("vault-recovery-invalid");
    let recoverySecret;
    let secret;
    try {
      try {
        recoverySecret = decode(match[2], 32);
        if ((await checksum(recoverySecret, match[1])) !== match[3])
          throw new Error();
      } catch {
        throw failure("vault-recovery-invalid");
      }
      secret = await decrypt(
        await recoveryKey(recoverySecret, header),
        header.recovery.wrapped,
        recoveryAad(header),
      );
      await verifyKey(header, secret);
      return secret;
    } catch (error) {
      secret?.fill(0);
      if (error.code === "vault-recovery-invalid") throw error;
      throw failure("vault-unlock-failed");
    } finally {
      recoverySecret?.fill(0);
    }
  }

  /** @param {VaultHeader} header @param {Uint8Array<ArrayBuffer>} dataKey
   * @param {string} passphrase @returns {Promise<VaultHeader>} */
  async function changePassphrase(header, dataKey, passphrase) {
    requireCurrent(header);
    const key = await verifyKey(header, dataKey);
    const next = JSON.parse(JSON.stringify(header));
    next.password = await passwordWrap(next, dataKey, passphrase);
    next.seal = await encrypt(key, new Uint8Array(0), sealAad(next));
    return next;
  }

  /** Build the v2 header for an existing v1 vault: same vault ID and data key.
   * With a passphrase (the one just verified) its wrap is rebuilt under v2;
   * without one the v1-bound wrap is kept. The recovery wrap needs the recovery
   * secret to rebuild, so it always stays v1-bound and SMRK1 keys keep working.
   * @param {VaultHeader} header @param {Uint8Array<ArrayBuffer>} dataKey
   * @param {string} [passphrase] @returns {Promise<VaultHeader>} */
  async function upgradeHeader(header, dataKey, passphrase) {
    validateHeader(header);
    if (generation(header) !== 1) throw failure("vault-format-invalid");
    const key = await verifyKey(header, dataKey);
    const legacy = JSON.parse(JSON.stringify(header));
    /** @type {VaultHeader} */
    const next = {
      format: FORMAT,
      version: VERSION,
      vaultId: legacy.vaultId,
      password: { ...legacy.password, binding: 1 },
      recovery: { ...legacy.recovery, binding: 1 },
      seal: null,
    };
    if (passphrase !== undefined)
      next.password = await passwordWrap(next, dataKey, passphrase);
    next.seal = await encrypt(key, new Uint8Array(0), sealAad(next));
    validateHeader(next);
    return next;
  }

  function validateSlot(slot) {
    if (
      typeof slot !== "string" ||
      !slot.length ||
      slot.length > 1024 ||
      decoder.decode(encoder.encode(slot)) !== slot
    )
      throw failure("vault-format-invalid");
  }

  // Writers emit only v2, so sealing under a v1 header is refused.
  async function sealBytes(header, key, slot, bytes) {
    try {
      requireCurrent(header);
      return {
        format: RECORD_FORMAT,
        version: VERSION,
        vaultId: header.vaultId,
        ...(await encrypt(key, bytes, aad(header, "record", slot))),
      };
    } finally {
      bytes.fill(0);
    }
  }
  /** @param {VaultHeader} header @param {CryptoKey} key @param {string} slot
   * @param {unknown} value @returns {Promise<VaultRecord>} */
  async function sealRecord(header, key, slot, value) {
    requireCurrent(header);
    validateSlot(slot);
    return sealBytes(header, key, slot, encoder.encode(jsonText(value)));
  }
  /** Re-seal an exact plaintext from openRecordText without reserializing it,
   * so a format upgrade can prove byte equality. It must be one JSON value.
   * @param {VaultHeader} header @param {CryptoKey} key @param {string} slot
   * @param {string} text @returns {Promise<VaultRecord>} */
  async function sealRecordText(header, key, slot, text) {
    requireCurrent(header);
    validateSlot(slot);
    if (typeof text !== "string") throw failure("vault-value-invalid");
    const bytes = encoder.encode(text);
    try {
      if (bytes.length > MAX_RECORD_BYTES || decoder.decode(bytes) !== text)
        throw failure("vault-value-invalid");
      JSON.parse(text);
    } catch (error) {
      bytes.fill(0);
      throw error?.code ? error : failure("vault-value-invalid");
    }
    return sealBytes(header, key, slot, bytes);
  }

  /** The record's generation must match its header's: a file or vault is
   * entirely v1 or entirely v2. */
  async function openBytes(header, key, slot, record) {
    validateHeader(header);
    validateSlot(slot);
    exactKeys(record, ["format", "version", "vaultId", "iv", "data"]);
    const current = generation(header) === 2;
    if (
      record.format !== (current ? RECORD_FORMAT : LEGACY_RECORD_FORMAT) ||
      record.version !== (current ? VERSION : LEGACY_VERSION) ||
      record.vaultId !== header.vaultId
    )
      throw failure("vault-format-invalid");
    decode(record.iv, 12);
    decode(record.data, 16, MAX_RECORD_BYTES + 16);
    return decrypt(key, record, aad(header, "record", slot));
  }
  /** @param {VaultHeader} header @param {CryptoKey} key @param {string} slot
   * @param {VaultRecord} record @returns {Promise<unknown>} */
  async function openRecord(header, key, slot, record) {
    const bytes = await openBytes(header, key, slot, record);
    try {
      return JSON.parse(decoder.decode(bytes));
    } catch {
      throw failure("vault-integrity-failed");
    } finally {
      bytes.fill(0);
    }
  }
  /** The exact authenticated plaintext, validated as JSON but not reparsed
   * into the result. @returns {Promise<string>} */
  async function openRecordText(header, key, slot, record) {
    const bytes = await openBytes(header, key, slot, record);
    try {
      const text = decoder.decode(bytes);
      JSON.parse(text);
      return text;
    } catch {
      throw failure("vault-integrity-failed");
    } finally {
      bytes.fill(0);
    }
  }

  /** @param {VaultHeader} header */
  async function fingerprint(header) {
    validateHeader(header);
    return digestValue(header);
  }
  /** @param {unknown} value */
  async function digestValue(value) {
    const bytes = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(canonicalJson(value)),
      ),
    );
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  }

  root.MinutesVaultCore = Object.freeze({
    FORMAT,
    VERSION,
    RECORD_FORMAT,
    RECOVERY_PREFIX,
    LEGACY_FORMAT,
    LEGACY_VERSION,
    LEGACY_RECORD_FORMAT,
    LEGACY_RECOVERY_PREFIX,
    ITERATIONS,
    MAX_RECORD_BYTES,
    createVault,
    generation,
    validateHeader,
    importDataKey,
    verifyKey,
    unlock,
    recover,
    changePassphrase,
    upgradeHeader,
    sealRecord,
    sealRecordText,
    openRecord,
    openRecordText,
    fingerprint,
    digestValue,
    canonicalJson,
    encode,
    decode,
  });
})(typeof self !== "undefined" ? self : globalThis);
