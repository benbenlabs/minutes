/* Trusted-worker storage adapter. Not loaded by Teams content scripts. */
(function (root) {
  "use strict";
  // Format v2 (docs/FORMAT_V2.md). Only v2 is written; the v1 vault is read
  // for the upgrade and stays untouched until the owner's verified cleanup.
  const CONTROL_KEY = "minutes:vault:control";
  const SESSION_KEY = "minutes:vault:unlocked";
  const PREFIX = "minutes:vault:v2:";
  const CONTROL_FORMAT = "minutes-vault-control";
  const CATALOG_FORMAT = "minutes-vault-catalog";
  const TOMBSTONE_FORMAT = "minutes-vault-moved";
  const LEGACY = Object.freeze({
    CONTROL_KEY: "sureminutes:vault:control",
    PREFIX: "sureminutes:vault:v1:",
    CONTROL_FORMAT: "sureminutes-vault-control",
    CATALOG_FORMAT: "sureminutes-vault-catalog",
  });
  // Private records (docs/FORMAT_V2.md): managed logical keys that the meeting
  // area, the read view, exports and backups never return. Only the trusted
  // worker services access them through separate, scoped capabilities.
  const PRIVATE_PREFIX = "minutes:v3:private:";
  const AI_CONNECTION_KEY = `${PRIVATE_PREFIX}openrouter`;
  function liveKey(suffix) {
    if (typeof suffix !== "string" || !/^[a-zA-Z0-9._:-]{1,360}$/.test(suffix))
      throw error("vault-private-record");
    return `${PRIVATE_PREFIX}live:v1:${suffix}`;
  }
  const V = root.MinutesVaultCore;
  // Keep physical IPC/read-back buffers bounded even when a logical transaction
  // spans a large meeting. Publication still occurs only at the catalog pointer.
  const PHYSICAL_BATCH_RECORDS = 8;

  // Logical keys of a v2 catalog, and of a v1 catalog or pre-vault plaintext.
  const managed = (key) =>
    key === "minutes:v1:session" ||
    key === "minutes:v1:migration-backup" ||
    key.startsWith("minutes:v3:");
  const legacyManaged = (key) =>
    key === "session" ||
    key === "byline:v1:migration-backup" ||
    key.startsWith("byline:v2:");
  /** The v2 logical key for a v1 one (a bijection; see FORMAT_V2.md). */
  function logicalName(key) {
    if (key === "session") return "minutes:v1:session";
    if (key === "byline:v1:migration-backup")
      return "minutes:v1:migration-backup";
    if (key.startsWith("byline:v2:"))
      return `minutes:v3:${key.slice("byline:v2:".length)}`;
    throw error("vault-storage-corrupt");
  }
  const owned = (key) =>
    key === CONTROL_KEY ||
    key.startsWith(PREFIX) ||
    key === LEGACY.CONTROL_KEY ||
    key.startsWith(LEGACY.PREFIX);
  const isLegacy = (control) => control.format === LEGACY.CONTROL_FORMAT;
  const privateRecord = (key) =>
    typeof key === "string" && key.startsWith(PRIVATE_PREFIX);
  // Credentials share the authenticated vault transaction, never its meeting
  // read/export capability. This controller remains trusted-worker-only.
  function connectionRecord(value) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 3 ||
      value.schemaVersion !== 1 ||
      value.provider !== "openrouter" ||
      typeof value.key !== "string" ||
      !/^sk-or-v1-[A-Za-z0-9_-]{16,256}$/.test(value.key)
    )
      throw error("vault-connection-invalid");
    return { schemaVersion: 1, provider: "openrouter", key: value.key };
  }
  // A library/write batch can exceed the per-record limit. Compare its JSON
  // structure without serializing the whole library into one bounded record.
  function same(left, right) {
    if (left === right) return true;
    if (
      !left ||
      !right ||
      typeof left !== "object" ||
      typeof right !== "object" ||
      Array.isArray(left) !== Array.isArray(right)
    )
      return false;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) => Object.hasOwn(right, key) && same(left[key], right[key]),
      )
    );
  }
  const id = () => V.encode(crypto.getRandomValues(new Uint8Array(16)));

  function error(code) {
    const messages = {
      "vault-connection-invalid":
        "The AI connection could not be saved or read safely. Reconnect from AI settings; your meetings are unchanged.",
      "vault-private-record":
        "Connection credentials are not available through meeting storage or exports.",
      "vault-locked": "Unlock Minutes to view meetings or capture captions.",
      "vault-setup-required":
        "Set up your local vault before capturing captions.",
      "vault-already-exists":
        "A vault already exists. Unlock or recover it; do not replace it.",
      "vault-storage-failed":
        "The vault could not be saved or read back. Keep this window open and retry. Existing copies were not intentionally replaced.",
      "vault-session-failed":
        "Chrome could not update the temporary unlock key. Reload the extension to clear session memory, then unlock again.",
      "vault-storage-corrupt":
        "The vault is incomplete or damaged. Keep the browser profile and backups. Do not reset or reinstall Minutes.",
      "vault-migration-pending":
        "Finish the verified encrypted copy before viewing meetings or capturing captions.",
      "vault-migration-changed":
        "The original records changed during migration. No original copies were removed. Retry the encrypted copy.",
      "vault-cleanup-confirmation":
        "Confirm removal of the verified unencrypted copies first.",
      "vault-change-requires-lock":
        "Pause and lock the vault before changing its passphrase.",
      "vault-passphrase-unconfirmed":
        "The passphrase change could not be confirmed. Keep both passphrases: try unlocking with the new one first, then the previous one. Keep the recovery key and do not reset the vault.",
      "vault-export-busy":
        "Another library export is using the vault. Finish or cancel it before starting another.",
      "vault-export-invalid":
        "The library export could not be prepared safely. Nothing was exported. Keep the vault and original backups.",
      "vault-upgrade-storage":
        "Minutes could not save the upgraded copy of your vault. Your meetings are unchanged in the previous format and nothing was removed. Free some disk space, keep this browser profile, then unlock again to retry.",
      "vault-upgrade-required":
        "Unlock once to finish upgrading the vault format, then change the passphrase.",
      "vault-legacy-changed":
        "An older Minutes build saved changes to the previous-format copy after this vault was upgraded. Both copies are kept and nothing was removed. Export a backup from the older build and restore it here to bring those meetings in.",
    };
    return Object.assign(
      new Error(
        messages[code] || "The vault operation could not finish safely.",
      ),
      { code },
    );
  }

  function validatePointers(control) {
    V.decode(control.epoch, 16);
    if (control.phase === "ready") {
      V.decode(control.catalogId, 16);
      if (control.sourceCatalogId !== null)
        V.decode(control.sourceCatalogId, 16);
    } else if (control.catalogId !== null || control.sourceCatalogId !== null)
      throw error("vault-storage-corrupt");
  }
  /** v2 control. "copying" copies pre-vault plaintext; "upgrading" copies a v1
   * vault. legacy records the v1 source of an upgrade, or null. */
  function validateControl(control) {
    if (
      !control ||
      control.format !== CONTROL_FORMAT ||
      control.version !== 2 ||
      !["copying", "upgrading", "ready"].includes(control.phase) ||
      Object.keys(control).length !== 8 ||
      !Object.hasOwn(control, "legacy")
    )
      throw error("vault-storage-corrupt");
    try {
      V.validateHeader(control.header);
      if (V.generation(control.header) !== 2) throw new Error();
      validatePointers(control);
      if (control.legacy !== null) {
        const legacy = control.legacy;
        if (
          !legacy ||
          typeof legacy !== "object" ||
          Object.keys(legacy).length !== 3 ||
          !/^[0-9a-f]{64}$/.test(legacy.headerHash)
        )
          throw new Error();
        for (const name of ["catalogId", "sourceCatalogId"])
          if (legacy[name] !== null) V.decode(legacy[name], 16);
      } else if (control.phase === "upgrading") throw new Error();
    } catch {
      throw error("vault-storage-corrupt");
    }
  }
  /** v1 control, read-only. */
  function validateLegacyControl(control) {
    if (
      !control ||
      control.format !== LEGACY.CONTROL_FORMAT ||
      control.version !== 1 ||
      !["copying", "ready"].includes(control.phase) ||
      Object.keys(control).length !== 7
    )
      throw error("vault-storage-corrupt");
    try {
      V.validateHeader(control.header);
      if (V.generation(control.header) !== 1) throw new Error();
      validatePointers(control);
    } catch {
      throw error("vault-storage-corrupt");
    }
  }
  /** Written over the v1 control so an older build fails closed. pending lists
   * the v1 records a verified cleanup has still to remove. */
  function validateTombstone(value) {
    try {
      if (
        !value ||
        value.format !== TOMBSTONE_FORMAT ||
        value.version !== 2 ||
        value.movedTo !== CONTROL_KEY ||
        Object.keys(value).length !== 5 ||
        !Array.isArray(value.pending) ||
        value.pending.some(
          (name) =>
            typeof name !== "string" ||
            !name.startsWith(`${LEGACY.PREFIX}${value.vaultId}:`),
        )
      )
        throw new Error();
      V.decode(value.vaultId, 16);
    } catch {
      throw error("vault-storage-corrupt");
    }
  }
  const tombstone = (vaultId, pending = []) => ({
    format: TOMBSTONE_FORMAT,
    version: 2,
    vaultId,
    movedTo: CONTROL_KEY,
    pending,
  });

  /**
   * One controller in the MV3 worker is the only writer. Its queue serializes
   * reads, copy-on-write commits, lock and migration. Do not instantiate in panels.
   * @param {{get: Function, getKeys?: Function, set: Function, remove: Function, setAccessLevel: Function}} local
   * @param {{get: Function, set: Function, remove: Function, setAccessLevel: Function}} session
   * @param {(pending: boolean) => unknown} [onMaintenance]
   */
  function createController(local, session, onMaintenance = () => undefined) {
    let queue = Promise.resolve();
    let accessPromise;
    let denySession = false;
    let lastMaintenanceNotice;
    // One authenticated catalog and, when present, its retained setup copy.
    // Never cache a key, a session entry or any meeting payload here. Every
    // operation checks live authorization and exact stored ciphertext first.
    let catalogCache = null;
    function forgetCatalogs() {
      catalogCache = null;
    }
    // Ephemeral readers never stand in for durable meeting/upload state. Their
    // record pins disappear with this worker; the authenticated retirement plan
    // persists, so a subsequent worker can safely finish deferred cleanup.
    const readViews = new Set();
    async function notifyMaintenance(pending) {
      if (lastMaintenanceNotice === pending) return;
      lastMaintenanceNotice = pending;
      try {
        await onMaintenance(pending);
      } catch {
        // UI delivery cannot undo a committed save. Status derives the warning
        // again from the authenticated catalog after a missed notification.
      }
    }
    function run(operation) {
      const next = queue.catch(() => undefined).then(operation);
      // Sequencing must not retain the caller's plaintext/result or error.
      queue = next.then(() => undefined, forgetCatalogs);
      return next;
    }
    async function secureAccess() {
      if (!accessPromise) {
        accessPromise = Promise.all([
          local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
          session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
        ]).catch(() => {
          accessPromise = null;
          throw error("vault-session-failed");
        });
      }
      await accessPromise;
    }
    async function read(area, keys) {
      try {
        return await area.get(keys);
      } catch {
        throw error(
          area === session ? "vault-session-failed" : "vault-storage-failed",
        );
      }
    }
    async function storedKeys() {
      // getKeys is Chrome 130+. Keep the Chrome 116 fallback; never read full
      // transcript ciphertext just to count keys when enumeration is available.
      if (typeof local.getKeys !== "function")
        return Object.keys(await read(local, null));
      try {
        const names = await local.getKeys();
        if (
          !Array.isArray(names) ||
          names.some((name) => typeof name !== "string")
        )
          throw new Error();
        return names;
      } catch {
        throw error("vault-storage-failed");
      }
    }
    /** Both generations' controls. A v1 control without a v2 one is a vault
     * awaiting its format upgrade; a tombstone without a v2 one is damage. */
    async function controls() {
      await secureAccess();
      const stored = await read(local, [CONTROL_KEY, LEGACY.CONTROL_KEY]);
      const control = stored[CONTROL_KEY] ?? null;
      const old = stored[LEGACY.CONTROL_KEY] ?? null;
      if (catalogCache && !same(catalogCache.control, control))
        forgetCatalogs();
      if (control) validateControl(control);
      let legacy = null,
        moved = null;
      if (old?.format === TOMBSTONE_FORMAT) {
        validateTombstone(old);
        moved = old;
      } else if (old) {
        validateLegacyControl(old);
        legacy = old;
      }
      if (!control && !legacy) {
        if (moved || (await storedKeys()).some(owned))
          throw error("vault-storage-corrupt");
      }
      return { control, legacy, moved };
    }
    async function controlRecord() {
      return (await controls()).control;
    }
    const path = (control, kind, recordId) =>
      `${isLegacy(control) ? LEGACY.PREFIX : PREFIX}${control.header.vaultId}:${kind}:${recordId}`;
    const recordSlot = (logicalKey, recordId) =>
      JSON.stringify(["stored-record", logicalKey, recordId]);
    const catalogSlot = (catalogId) => JSON.stringify(["catalog", catalogId]);

    // An API rejection can occur after a write committed. Acknowledge only the
    // exact read-back, never blindly repeat a pointer change or assume rollback.
    async function writeVerified(area, payload) {
      try {
        await area.set(payload);
      } catch {
        /* Read back an ambiguous result. */
      }
      const actual = await read(area, Object.keys(payload));
      if (!same(actual, payload))
        throw error(
          area === session ? "vault-session-failed" : "vault-storage-failed",
        );
      return actual;
    }
    async function commitControl(previous, next) {
      const actual = await controlRecord();
      if (!same(actual, previous)) throw error("vault-storage-corrupt");
      await writeVerified(local, { [CONTROL_KEY]: next });
    }
    async function unlockKey(control) {
      if (!control) throw error("vault-setup-required");
      if (denySession) throw error("vault-locked");
      const values = await read(session, SESSION_KEY);
      const entry = values[SESSION_KEY];
      if (!entry) throw error("vault-locked");
      let secret;
      try {
        if (
          entry.version !== 1 ||
          entry.vaultId !== control.header.vaultId ||
          entry.epoch !== control.epoch ||
          entry.headerHash !== (await V.fingerprint(control.header))
        )
          throw error("vault-locked");
        secret = V.decode(entry.key, 32);
        return await V.verifyKey(control.header, secret);
      } catch {
        throw error("vault-locked");
      } finally {
        secret?.fill(0);
      }
    }
    async function remember(control, secret) {
      forgetCatalogs();
      await V.verifyKey(control.header, secret);
      await writeVerified(session, {
        [SESSION_KEY]: {
          version: 1,
          vaultId: control.header.vaultId,
          epoch: control.epoch,
          headerHash: await V.fingerprint(control.header),
          key: V.encode(secret),
        },
      });
      denySession = false;
    }

    async function catalog(control, key, catalogId = control.catalogId) {
      const physicalKey = path(control, "catalog", catalogId);
      const value = (await read(local, physicalKey))[physicalKey];
      if (!value) throw error("vault-storage-corrupt");
      // A storage-change event or a matching pointer alone cannot detect a
      // missing/replaced catalog. Reuse only the exact authenticated envelope,
      // bound to the same validated control, including its epoch and header.
      if (isLegacy(control)) return openCatalog(control, key, catalogId, value);
      if (!catalogCache || !same(catalogCache.control, control))
        catalogCache = { control };
      const slot = catalogId === control.catalogId ? "current" : "source";
      const cached = catalogCache[slot];
      if (cached && same(cached.envelope, value)) return cached.verified;
      const verified = await openCatalog(control, key, catalogId, value);
      catalogCache[slot] = { envelope: value, verified };
      return verified;
    }
    async function openCatalog(control, key, catalogId, value) {
      const payload = await V.openRecord(
        control.header,
        key,
        catalogSlot(catalogId),
        value,
      );
      // A v1 vault also has the earlier bare-array catalog; v2 has only v3.
      const v1 = isLegacy(control);
      const legacy = v1 && Array.isArray(payload);
      if (
        !legacy &&
        (!payload ||
          payload.format !== (v1 ? LEGACY.CATALOG_FORMAT : CATALOG_FORMAT) ||
          payload.version !== (v1 ? 2 : 3) ||
          Object.keys(payload).length !== 4)
      )
        throw error("vault-storage-corrupt");
      const entries = legacy ? payload : payload.entries;
      const retired = legacy ? { records: [], catalogs: [] } : payload.retired;
      const seenKeys = new Set();
      const seenIds = new Set();
      if (!Array.isArray(entries)) throw error("vault-storage-corrupt");
      for (const entry of entries) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string" ||
          !(v1 ? legacyManaged : managed)(entry[0]) ||
          seenKeys.has(entry[0]) ||
          seenIds.has(entry[1])
        )
          throw error("vault-storage-corrupt");
        V.decode(entry[1], 16);
        seenKeys.add(entry[0]);
        seenIds.add(entry[1]);
      }
      if (!retired || Object.keys(retired).length !== 2)
        throw error("vault-storage-corrupt");
      for (const kind of ["records", "catalogs"]) {
        if (
          !Array.isArray(retired[kind]) ||
          new Set(retired[kind]).size !== retired[kind].length
        )
          throw error("vault-storage-corrupt");
        for (const recordId of retired[kind]) V.decode(recordId, 16);
      }
      if (
        retired.records.some((recordId) => seenIds.has(recordId)) ||
        retired.catalogs.includes(catalogId)
      )
        throw error("vault-storage-corrupt");
      return { entries: new Map(entries), retired };
    }
    async function readEntries(control, key, entries) {
      const result = Object.create(null);
      const pairs = Array.from(entries);
      for (
        let start = 0;
        start < pairs.length;
        start += PHYSICAL_BATCH_RECORDS
      ) {
        const batch = pairs.slice(start, start + PHYSICAL_BATCH_RECORDS);
        const values = await read(
          local,
          batch.map(([, recordId]) => path(control, "record", recordId)),
        );
        for (const [logicalKey, recordId] of batch) {
          const envelope = values[path(control, "record", recordId)];
          if (!envelope) throw error("vault-storage-corrupt");
          result[logicalKey] = await V.openRecord(
            control.header,
            key,
            recordSlot(logicalKey, recordId),
            envelope,
          );
        }
      }
      return result;
    }
    async function stageRecords(control, key, values, base = new Map()) {
      const entries = new Map(base);
      let payload = {};
      for (const [logicalKey, value] of Object.entries(values)) {
        if (!managed(logicalKey)) throw error("vault-storage-corrupt");
        const recordId = id();
        entries.set(logicalKey, recordId);
        payload[path(control, "record", recordId)] = await V.sealRecord(
          control.header,
          key,
          recordSlot(logicalKey, recordId),
          value,
        );
        if (Object.keys(payload).length === PHYSICAL_BATCH_RECORDS) {
          await writeVerified(local, payload);
          payload = {};
        }
      }
      if (Object.keys(payload).length) await writeVerified(local, payload);
      return entries;
    }
    async function stageCatalog(
      control,
      key,
      entries,
      retired = { records: [], catalogs: [] },
    ) {
      const catalogId = id();
      const physicalKey = path(control, "catalog", catalogId);
      // Only these controller-built string pairs and retirement lists enter
      // this fixed schema. Serialize once without walking every property of
      // every pair through the general-purpose record copier. sealRecordText
      // enforces the same UTF-8 size limit. Incoming records still go through
      // the strict value validator and the complete catalog is checked below.
      const pairs = Array.from(entries);
      const text = JSON.stringify({
        format: CATALOG_FORMAT,
        version: 3,
        entries: pairs,
        retired,
      });
      const actual = await writeVerified(local, {
        [physicalKey]: await V.sealRecordText(
          control.header,
          key,
          catalogSlot(catalogId),
          text,
        ),
      });
      // Authenticate the exact bytes just read back before publishing the
      // pointer. A second storage read would transfer the full catalog again.
      const envelope = actual[physicalKey];
      const verified = await openCatalog(control, key, catalogId, envelope);
      if (
        verified.entries.size !== pairs.length ||
        !same(verified.retired, retired)
      )
        throw error("vault-storage-corrupt");
      let index = 0;
      for (const [name, recordId] of verified.entries) {
        const pair = pairs[index++];
        if (pair[0] !== name || pair[1] !== recordId)
          throw error("vault-storage-corrupt");
      }
      return { catalogId, envelope, verified };
    }
    async function removeCiphertext(names) {
      const removable = names.filter(
        (name) => !Array.from(readViews).some((view) => view.names.has(name)),
      );
      const deferred = removable.length !== names.length;
      if (!removable.length) return { deferred, removed: 0 };
      try {
        await local.remove(removable);
      } catch {
        /* Check actual remaining keys. */
      }
      if (Object.keys(await read(local, removable)).length)
        throw error("vault-storage-failed");
      return { deferred, removed: removable.length };
    }
    function retirementNames(control, retired) {
      return [
        ...retired.records.map((recordId) => path(control, "record", recordId)),
        ...retired.catalogs.map((catalogId) =>
          path(control, "catalog", catalogId),
        ),
      ];
    }
    async function planRetirement(
      previous,
      key,
      entries,
      nextEntries,
      retired,
      releaseSource = false,
    ) {
      const sourceEntries = previous.sourceCatalogId
        ? previous.sourceCatalogId === previous.catalogId
          ? entries
          : (await catalog(previous, key, previous.sourceCatalogId)).entries
        : new Map();
      const keep = new Set([
        ...nextEntries.values(),
        ...(releaseSource ? [] : sourceEntries.values()),
      ]);
      const records = [
        ...new Set([
          ...retired.records,
          ...entries.values(),
          ...(releaseSource ? sourceEntries.values() : []),
        ]),
      ].filter((recordId) => !keep.has(recordId));
      const catalogs = [
        ...new Set([
          ...retired.catalogs,
          previous.catalogId,
          ...(releaseSource && previous.sourceCatalogId
            ? [previous.sourceCatalogId]
            : []),
        ]),
      ].filter(
        (catalogId) => releaseSource || catalogId !== previous.sourceCatalogId,
      );
      // The current catalog was just read and authenticated. Avoid fetching
      // that entire envelope again to establish that its name exists.
      const candidates = retirementNames(previous, {
        records,
        catalogs: catalogs.filter((id) => id !== previous.catalogId),
      });
      const present = new Set(
        candidates.length ? Object.keys(await read(local, candidates)) : [],
      );
      return {
        records: records.filter((recordId) =>
          present.has(path(previous, "record", recordId)),
        ),
        catalogs: catalogs.filter(
          (catalogId) =>
            catalogId === previous.catalogId ||
            present.has(path(previous, "catalog", catalogId)),
        ),
      };
    }
    function reachableNames(control, entries, sourceEntries) {
      return new Set([
        path(control, "catalog", control.catalogId),
        ...(control.sourceCatalogId
          ? [path(control, "catalog", control.sourceCatalogId)]
          : []),
        ...[...entries.values(), ...sourceEntries.values()].map((recordId) =>
          path(control, "record", recordId),
        ),
      ]);
    }
    async function maintenanceState(control, key, current, names) {
      const sourceEntries = control.sourceCatalogId
        ? control.sourceCatalogId === control.catalogId
          ? current.entries
          : (await catalog(control, key, control.sourceCatalogId)).entries
        : new Map();
      const keep = reachableNames(control, current.entries, sourceEntries);
      const planned = new Set(retirementNames(control, current.retired));
      // An authenticated but semantically unsafe retirement plan is rejected.
      if ([...planned].some((name) => keep.has(name)))
        throw error("vault-storage-corrupt");
      return {
        maintenancePending: names.some((name) => planned.has(name)),
        recoveryCopiesRemain: names.some(
          (name) =>
            name.startsWith(`${PREFIX}${control.header.vaultId}:`) &&
            !keep.has(name) &&
            !planned.has(name),
        ),
      };
    }
    async function compactNow() {
      const { control, key, entries, retired } = await active();
      const sourceEntries = control.sourceCatalogId
        ? (await catalog(control, key, control.sourceCatalogId)).entries
        : new Map();
      // Verify reachable evidence before retiring proven obsolete copies.
      await readEntries(control, key, entries);
      await readEntries(control, key, sourceEntries);
      const keep = reachableNames(control, entries, sourceEntries);
      const planned = retirementNames(control, retired);
      if (planned.some((name) => keep.has(name)))
        throw error("vault-storage-corrupt");
      // The retirement list is authenticated alongside the active entries and
      // becomes authoritative in the same commit as the new catalog pointer.
      // Unreferenced staged records without that proof remain recovery evidence.
      const stored = await read(local, planned);
      const names = Object.keys(stored);
      // Unexpected/future-format records are recovery evidence, not disposable.
      for (const name of names) {
        const value = stored[name];
        if (
          value?.format !== V.RECORD_FORMAT ||
          value.version !== V.VERSION ||
          value.vaultId !== control.header.vaultId
        )
          throw error("vault-storage-corrupt");
      }
      let cleanup;
      try {
        cleanup = await removeCiphertext(names);
      } catch (cause) {
        await notifyMaintenance(true);
        throw cause;
      }
      await notifyMaintenance(cleanup.deferred);
      return { removedCiphertextRecords: cleanup.removed };
    }
    /** Pre-vault plaintext originals, under their v1 names. Only builds before
     * the vault wrote these; v2 copies them under v2 logical names. */
    async function originals() {
      return Object.fromEntries(
        Object.entries(await read(local, null)).filter(([name]) =>
          legacyManaged(name),
        ),
      );
    }
    const renamed = (values) =>
      Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          logicalName(name),
          value,
        ]),
      );
    async function migrate(control, key) {
      if (control.phase !== "copying") return control;
      const source = await originals();
      const expected = renamed(source);
      const entries = await stageRecords(control, key, expected);
      const { catalogId } = await stageCatalog(control, key, entries);
      const copy = await readEntries(control, key, entries);
      if (!same(expected, copy) || !same(source, await originals()))
        throw error("vault-migration-changed");
      const next = {
        ...control,
        phase: "ready",
        catalogId,
        // A brand-new, empty vault has no original data to retain or retire.
        sourceCatalogId: entries.size ? catalogId : null,
      };
      await commitControl(control, next);
      return next;
    }

    /** Where an upgrade came from; compared to detect an older build's later
     * writes, which are kept and never merged or deleted automatically. */
    async function legacySource(legacy) {
      return {
        catalogId: legacy.catalogId,
        sourceCatalogId: legacy.sourceCatalogId,
        headerHash: await V.fingerprint(legacy.header),
      };
    }
    async function legacyChanged(control, legacy) {
      if (!legacy) return false;
      return (
        !control.legacy ||
        legacy.header.vaultId !== control.header.vaultId ||
        !same(await legacySource(legacy), control.legacy)
      );
    }
    /** Old builds see this tombstone and fail closed instead of offering a
     * second, empty vault. Best effort: status still works without it. */
    async function ensureTombstone(control) {
      try {
        const { legacy, moved } = await controls();
        if (legacy || moved) return;
        await writeVerified(local, {
          [LEGACY.CONTROL_KEY]: tombstone(control.header.vaultId),
        });
      } catch {
        // Retried on the next unlock; never blocks access to the vault.
      }
    }
    /** v1 control → v2 control, after the credential was verified against the
     * v1 header. Nothing v1 is written. The session key is stored before the
     * copy so a worker restart resumes without asking again. */
    async function beginUpgrade(legacy, secret, passphrase) {
      const header = await V.upgradeHeader(legacy.header, secret, passphrase);
      const control = {
        format: CONTROL_FORMAT,
        version: 2,
        header,
        // An unfinished v1 setup copy is redone from the plaintext originals.
        phase: legacy.phase === "ready" ? "upgrading" : "copying",
        epoch: id(),
        catalogId: null,
        sourceCatalogId: null,
        legacy: await legacySource(legacy),
      };
      await commitControl(null, control);
      await remember(control, secret);
      return control;
    }
    async function removeNames(names) {
      if (!names.length) return;
      try {
        await local.remove(names);
      } catch {
        /* Verify what remains. */
      }
      if (Object.keys(await read(local, names)).length)
        throw error("vault-storage-failed");
    }
    /** Copies left by an interrupted upgrade. Never referenced by a committed
     * control (the phase is still "upgrading"); the v1 vault stays authoritative. */
    async function removeStaged(control) {
      if (control.phase !== "upgrading") throw error("vault-storage-corrupt");
      const prefix = `${PREFIX}${control.header.vaultId}:`;
      await removeNames(
        (await storedKeys()).filter((name) => name.startsWith(prefix)),
      );
    }
    /** v1 record IDs → their logical keys, across active and setup catalogs. */
    function legacyRecords(...catalogs) {
      const records = new Map();
      for (const entries of catalogs)
        for (const [logicalKey, recordId] of entries) {
          if (records.has(recordId) && records.get(recordId) !== logicalKey)
            throw error("vault-storage-corrupt");
          records.set(recordId, logicalKey);
        }
      return records;
    }
    async function legacyCatalogs(legacy, key) {
      const active = (await catalog(legacy, key)).entries;
      const source = legacy.sourceCatalogId
        ? legacy.sourceCatalogId === legacy.catalogId
          ? active
          : (await catalog(legacy, key, legacy.sourceCatalogId)).entries
        : null;
      return { active, source };
    }
    async function legacyText(legacy, key, logicalKey, recordId) {
      const name = path(legacy, "record", recordId);
      const envelope = (await read(local, name))[name];
      if (!envelope) throw error("vault-storage-corrupt");
      return V.openRecordText(
        legacy.header,
        key,
        recordSlot(logicalKey, recordId),
        envelope,
      );
    }
    /** Format upgrade (docs/FORMAT_V2.md, steps 4-8): re-seal every v1 record's
     * exact plaintext under its v2 name, verify byte equality, then commit. */
    async function upgrade(control, key) {
      if (control.phase !== "upgrading") return control;
      const { legacy } = await controls();
      if (await legacyChanged(control, legacy))
        throw error("vault-migration-changed");
      try {
        await removeStaged(control);
        const { active: activeV1, source: sourceV1 } = await legacyCatalogs(
          legacy,
          key,
        );
        const records = legacyRecords(activeV1, sourceV1 ?? new Map());
        const copies = new Map();
        let payload = {};
        for (const [recordId, logicalKey] of records) {
          const name = logicalName(logicalKey);
          const copyId = id();
          copies.set(recordId, { name, copyId });
          payload[path(control, "record", copyId)] = await V.sealRecordText(
            control.header,
            key,
            recordSlot(name, copyId),
            await legacyText(legacy, key, logicalKey, recordId),
          );
          if (Object.keys(payload).length === PHYSICAL_BATCH_RECORDS) {
            await writeVerified(local, payload);
            payload = {};
          }
        }
        if (Object.keys(payload).length) await writeVerified(local, payload);
        const entries = (source) =>
          new Map(
            Array.from(source, ([, recordId]) => [
              copies.get(recordId).name,
              copies.get(recordId).copyId,
            ]),
          );
        const { catalogId } = await stageCatalog(
          control,
          key,
          entries(activeV1),
        );
        const sourceCatalogId = !sourceV1
          ? null
          : sourceV1 === activeV1
            ? catalogId
            : (await stageCatalog(control, key, entries(sourceV1))).catalogId;
        // Fresh decryptions of both generations must match byte for byte.
        for (const [recordId, logicalKey] of records) {
          const { name, copyId } = copies.get(recordId);
          const stored = path(control, "record", copyId);
          const envelope = (await read(local, stored))[stored];
          if (
            !envelope ||
            (await V.openRecordText(
              control.header,
              key,
              recordSlot(name, copyId),
              envelope,
            )) !== (await legacyText(legacy, key, logicalKey, recordId))
          )
            throw error("vault-storage-corrupt");
        }
        if (await legacyChanged(control, (await controls()).legacy))
          throw error("vault-migration-changed");
        const next = { ...control, phase: "ready", catalogId, sourceCatalogId };
        await commitControl(control, next);
        return next;
      } catch (cause) {
        // Nothing v1 was touched. Free this attempt's copies when possible;
        // otherwise the next attempt removes them first.
        try {
          if ((await controlRecord())?.phase === "upgrading")
            await removeStaged(control);
        } catch {
          // Left for the next attempt.
        }
        if (cause?.code === "vault-storage-failed")
          throw error("vault-upgrade-storage");
        throw cause;
      }
    }
    async function resumeCopy(control, key) {
      return control.phase === "upgrading"
        ? upgrade(control, key)
        : migrate(control, key);
    }

    async function statusNow() {
      const { control, legacy, moved } = await controls();
      const names = await storedKeys();
      const plaintextCopiesRemain = names.some(legacyManaged);
      if (!control) {
        if (!legacy) return { state: "setup-required", plaintextCopiesRemain };
        return {
          state: "locked",
          plaintextCopiesRemain,
          formatUpgradePending: true,
        };
      }
      const formatUpgradePending = control.phase === "upgrading";
      let key;
      try {
        key = await unlockKey(control);
      } catch (cause) {
        if (cause.code !== "vault-locked") throw cause;
        forgetCatalogs();
        return {
          state: "locked",
          plaintextCopiesRemain,
          migrationPending: control.phase !== "ready",
          formatUpgradePending,
        };
      }
      const maintenance =
        control.phase === "ready"
          ? await maintenanceState(
              control,
              key,
              await catalog(control, key),
              names,
            )
          : { maintenancePending: false, recoveryCopiesRemain: false };
      const legacyPrefix = `${LEGACY.PREFIX}${control.header.vaultId}:`;
      const pending = new Set(moved?.pending ?? []);
      return {
        state: control.phase === "ready" ? "unlocked" : "migration-pending",
        plaintextCopiesRemain,
        ...maintenance,
        setupBackupRetained: control.sourceCatalogId !== null,
        formatUpgradePending,
        legacyFormatRetained:
          control.phase === "ready" && (Boolean(legacy) || pending.size > 0),
        legacyChangedAfterUpgrade: await legacyChanged(control, legacy),
        // Unreferenced v1 copies (interrupted older-build writes) cannot be
        // re-encrypted without their catalog entry; they are kept, not deleted.
        legacyRecoveryCopiesRemain:
          !legacy &&
          names.some(
            (name) => name.startsWith(legacyPrefix) && !pending.has(name),
          ),
      };
    }
    async function active() {
      const control = await controlRecord();
      const key = await unlockKey(control);
      if (control.phase !== "ready") throw error("vault-migration-pending");
      return { control, key, ...(await catalog(control, key)) };
    }

    /** Worker-only coherent, revocable read capability. No raw key or write API.
     * Reads yield the vault queue after at most eight physical records; the
     * potentially long file encryption runs outside it. Caller must close in a
     * finally block if it does not invoke sealLibrary (which closes itself).
     * @param {{signal?:AbortSignal}} [options] */
    function openReadView(options = {}) {
      const signal = options.signal;
      return run(async () => {
        signal?.throwIfAborted();
        if (readViews.size) throw error("vault-export-busy");
        const snapshot = await active();
        signal?.throwIfAborted();
        const control = snapshot.control,
          entries = new Map(
            [...snapshot.entries].filter(([name]) => !privateRecord(name)),
          );
        let key = snapshot.key,
          closed = false,
          sealing = false;
        const cancellation = new AbortController();
        const pin = {
          names: new Set(
            Array.from(entries.values(), (recordId) =>
              path(control, "record", recordId),
            ),
          ),
          close: () => {
            if (closed) return;
            closed = true;
            key = null;
            cancellation.abort();
            signal?.removeEventListener("abort", pin.close);
            readViews.delete(pin);
            pin.names.clear();
            entries.clear();
          },
        };
        const check = () => {
          signal?.throwIfAborted();
          cancellation.signal.throwIfAborted();
        };
        const verifyAccess = async () => {
          check();
          const current = await controlRecord();
          await unlockKey(current);
          if (
            current.phase !== "ready" ||
            current.epoch !== control.epoch ||
            !same(current.header, control.header)
          )
            throw error("vault-locked");
          check();
        };
        const guarded = (work) =>
          run(async () => {
            try {
              await verifyAccess();
              const value = await work();
              await verifyAccess();
              return value;
            } catch (cause) {
              pin.close();
              throw cause;
            }
          });
        const readArea = Object.freeze({
          getKeys: () => guarded(async () => Array.from(entries.keys())),
          get: async (requested) => {
            try {
              check();
              // Explicit key selection prevents a caller from materializing the
              // entire library as a plaintext recovery object by accident.
              if (typeof requested !== "string" && !Array.isArray(requested))
                throw error("vault-export-invalid");
              const names = Array.from(
                new Set(
                  typeof requested === "string" ? [requested] : requested,
                ),
              );
              if (
                names.some(
                  (name) =>
                    typeof name !== "string" ||
                    !managed(name) ||
                    privateRecord(name),
                )
              )
                throw error("vault-export-invalid");
              const result = Object.create(null);
              if (!names.length) await guarded(async () => undefined);
              for (let start = 0; start < names.length; start += 8) {
                const batch = names.slice(start, start + 8);
                Object.assign(
                  result,
                  await guarded(() =>
                    readEntries(
                      control,
                      key,
                      new Map(
                        batch
                          .filter((name) => entries.has(name))
                          .map((name) => [name, entries.get(name)]),
                      ),
                    ),
                  ),
                );
              }
              check();
              return result;
            } catch (cause) {
              pin.close();
              throw cause;
            }
          },
        });
        readViews.add(pin);
        signal?.addEventListener("abort", pin.close, { once: true });
        return Object.freeze({
          area: readArea,
          close: pin.close,
          sealLibrary: async (input, sessionCore) => {
            check();
            if (sealing) throw error("vault-export-busy");
            sealing = true;
            try {
              await guarded(async () => undefined);
              if (
                typeof root.MinutesVaultLibraryCatalog?.writeNative !==
                "function"
              )
                throw error("vault-export-invalid");
              const file = await root.MinutesVaultLibraryCatalog.writeNative(
                input,
                control.header,
                key,
                sessionCore,
                { signal: cancellation.signal },
              );
              await guarded(async () => undefined);
              return file;
            } finally {
              pin.close();
            }
          },
        });
      });
    }

    async function publishChanges(current, nextEntries, signal = undefined) {
      const { control, key, entries, retired } = current;
      const planned = await planRetirement(
        control,
        key,
        entries,
        nextEntries,
        retired,
      );
      const staged = await stageCatalog(control, key, nextEntries, planned);
      signal?.throwIfAborted();
      const next = { ...control, catalogId: staged.catalogId };
      await commitControl(control, next);
      // Only a verified pointer change promotes a staged catalog. Preserve a
      // setup snapshot when the very first write supersedes it.
      const source =
        control.sourceCatalogId === control.catalogId
          ? catalogCache?.current
          : catalogCache?.source;
      catalogCache = { control: next, current: staged, source };
      // The save is already durable. Cleanup failure must not misreport it as
      // unsaved or cause a second transcript mutation; expose maintenance state.
      try {
        const cleanup = await removeCiphertext(
          retirementNames(control, planned),
        );
        await notifyMaintenance(cleanup.deferred);
      } catch {
        await notifyMaintenance(true);
      }
    }

    const internalArea = Object.freeze({
      get: (keys = null) =>
        run(async () => {
          const { control, key, entries } = await active();
          if (
            keys !== null &&
            (Array.isArray(keys) ? keys : [keys]).some(privateRecord)
          )
            throw error("vault-private-record");
          const selected =
            keys === null
              ? new Map([...entries].filter(([name]) => !privateRecord(name)))
              : new Map(
                  (Array.isArray(keys) ? keys : [keys])
                    .filter((name) => entries.has(name))
                    .map((name) => [name, entries.get(name)]),
                );
          return readEntries(control, key, selected);
        }),
      // Enumerate authenticated logical keys without decrypting all meeting
      // payloads. This is our adapter API, independent of Chrome's getKeys version.
      getKeys: () =>
        run(async () =>
          Array.from((await active()).entries.keys()).filter(
            (name) => !privateRecord(name),
          ),
        ),
      set: (values, options = {}) =>
        run(async () => {
          options.signal?.throwIfAborted();
          const current = await active();
          // Validate the complete write before staging any new ciphertext.
          for (const [name, value] of Object.entries(values)) {
            if (!managed(name)) throw error("vault-storage-corrupt");
            V.canonicalJson(value);
          }
          if (!Object.keys(values).length) return;
          const nextEntries = await stageRecords(
            current.control,
            current.key,
            values,
            current.entries,
          );
          for (const name of options.drop || []) nextEntries.delete(name);
          await publishChanges(current, nextEntries, options.signal);
        }),
      remove: (keys) =>
        run(async () => {
          const current = await active();
          // Never mutate a verified map. A failed delete must leave it intact.
          const nextEntries = new Map(current.entries);
          for (const name of Array.isArray(keys) ? keys : [keys]) {
            if (!managed(name)) throw error("vault-storage-corrupt");
            nextEntries.delete(name);
          }
          await publishChanges(current, nextEntries);
        }),
    });

    const area = Object.freeze({
      get: internalArea.get,
      getKeys: internalArea.getKeys,
      set: async (values) => {
        const snapshot = structuredClone(values);
        if (Object.keys(snapshot).some(privateRecord))
          throw error("vault-private-record");
        return internalArea.set(snapshot);
      },
      remove: async (keys) => {
        const snapshot = Array.isArray(keys) ? [...keys] : [keys];
        if (snapshot.some(privateRecord)) throw error("vault-private-record");
        return internalArea.remove(snapshot);
      },
    });

    // Project import has two distinct phases. Incoming, untrusted rows are
    // encrypted under throwaway slots, outside both catalogs. Validated rows
    // are then re-sealed for their final logical names. Only the final pointer
    // publishes them. No job retains the unlock key between messages.
    const projectMarker = "project-stage-v1";
    const allowedProjectKey = (name) =>
      /^minutes:v3:(?:index$|(?:captions|session):)/.test(name) ||
      (name.startsWith(liveKey("x").slice(0, -1)) &&
        /^(?:projects|slides-directory-1|continuity-1|board:[a-f0-9-]{36}|verified:[a-f0-9-]{36}|m-[0-9a-f]{64}(?::(?:\d+|analysis|review|slides(?::[a-f0-9-]{36}(?::t)?)?))?)$/.test(
          name.slice(liveKey("x").length - 1),
        ));
    async function clearProjectMarkers(current, ids) {
      if (!ids.length) return;
      const { control, key, entries } = current;
      const source = control.sourceCatalogId
        ? (await catalog(control, key, control.sourceCatalogId)).entries
        : new Map();
      const keep = reachableNames(control, entries, source);
      for (let start = 0; start < ids.length; start += 32) {
        const group = ids.slice(start, start + 32);
        const names = group.map((token) => path(control, projectMarker, token));
        const found = await read(local, names);
        const remove = [],
          checked = [];
        for (const token of group) {
          const name = path(control, projectMarker, token);
          if (!found[name]) continue;
          const receipt = await V.openRecord(
            control.header,
            key,
            JSON.stringify([projectMarker, token]),
            found[name],
          );
          if (receipt?.version !== 1 || receipt.id !== token)
            throw error("vault-storage-corrupt");
          V.decode(token, 16);
          const target = path(control, "record", token);
          if (!keep.has(target)) remove.push(target);
          checked.push(name);
        }
        // If cleanup fails, the authenticated markers remain for the next
        // unlock. Never sweep untracked ciphertext by prefix.
        if (remove.length) await removeNames(remove);
        if (checked.length) await removeNames(checked);
      }
    }
    const projectIO = Object.freeze({
      recover: () =>
        run(async () => {
          const current = await active();
          const prefix = path(current.control, projectMarker, "");
          const ids = (await storedKeys())
            .filter((n) => n.startsWith(prefix))
            .map((n) => n.slice(prefix.length));
          await clearProjectMarkers(current, ids);
        }),
      // Opaque identities let the worker compare precisely the scoped rows
      // read for an export, even across intervening edits in another meeting.
      stamps: () =>
        run(async () => {
          const { entries } = await active();
          return new Map([...entries].filter(([n]) => allowedProjectKey(n)));
        }),
      liveName: (suffix) => {
        const name = liveKey(suffix);
        if (!allowedProjectKey(name)) throw error("vault-private-record");
        return name;
      },
      start: () =>
        run(async () => {
          const snapshot = await active();
          const identity = snapshot.control.header.vaultId;
          const epoch = snapshot.control.epoch;
          const pending = new Set(),
            prepared = new Map(),
            incoming = new Map();
          const expected = snapshot.entries;
          let closed = false;
          function assertIdentity(current) {
            if (
              closed ||
              current.control.header.vaultId !== identity ||
              current.control.epoch !== epoch
            )
              throw error("vault-locked");
          }
          async function put(name, value, temporary = false) {
            if (!temporary && !allowedProjectKey(name))
              throw error("vault-private-record");
            const target = temporary ? incoming : prepared;
            if (target.has(name)) throw error("vault-storage-corrupt");
            return run(async () => {
              const current = await active();
              assertIdentity(current);
              const { control, key } = current;
              const rid = id();
              const slot = recordSlot(name, rid);
              const markerSlot = JSON.stringify([projectMarker, rid]);
              const marker = await V.sealRecord(
                control.header,
                key,
                markerSlot,
                { version: 1, id: rid },
              );
              const sealed = await V.sealRecord(
                control.header,
                key,
                slot,
                value,
              );
              pending.add(rid);
              await writeVerified(local, {
                [path(control, projectMarker, rid)]: marker,
              });
              await writeVerified(local, {
                [path(control, "record", rid)]: sealed,
              });
              target.set(name, rid);
            });
          }
          return Object.freeze({
            input: (position, value) => put("input:" + position, value, true),
            read: (position) =>
              run(async () => {
                const current = await active();
                assertIdentity(current);
                const name = "input:" + position;
                if (!incoming.has(name)) throw error("vault-storage-corrupt");
                return (
                  await readEntries(
                    current.control,
                    current.key,
                    new Map([[name, incoming.get(name)]]),
                  )
                )[name];
              }),
            public: (name, value) => {
              if (privateRecord(name)) throw error("vault-private-record");
              return put(name, value);
            },
            private: (suffix, value) =>
              put(liveKey(suffix), { version: 1, value }),
            publish: (signal) =>
              run(async () => {
                const current = await active();
                assertIdentity(current);
                signal.throwIfAborted();
                const next = new Map(current.entries);
                for (const [name, rid] of prepared) {
                  if (expected.get(name) !== next.get(name))
                    throw Object.assign(
                      new Error("Destination changed. Reopen the file."),
                      { code: "project-changed" },
                    );
                  if (
                    next.has(name) &&
                    ![
                      "minutes:v3:index",
                      liveKey("projects"),
                      liveKey("slides-directory-1"),
                      liveKey("continuity-1"),
                    ].includes(name)
                  )
                    throw error("vault-storage-corrupt");
                  next.set(name, rid);
                }
                await publishChanges(current, next, signal);
                closed = true;
              }),
            discard: () =>
              run(async () => {
                closed = true;
                const current = await active();
                if (current.control.header.vaultId !== identity) return;
                await clearProjectMarkers(current, [...pending]);
                pending.clear();
                incoming.clear();
                prepared.clear();
              }),
          });
        }),
    });

    return Object.freeze({
      area,
      projectIO,
      openReadView,
      // Versioned, worker-only records. Keep this namespace disjoint from
      // OpenRouter and from every export / meeting read capability.
      live: Object.freeze({
        read: (suffix) =>
          run(async () => {
            const name = liveKey(suffix);
            const { control, key, entries } = await active();
            if (!entries.has(name)) return null;
            const values = await readEntries(
              control,
              key,
              new Map([[name, entries.get(name)]]),
            );
            const envelope = values[name];
            if (envelope?.version !== 1) throw error("vault-storage-corrupt");
            return envelope.value;
          }),
        // The worker's repository may add meeting payloads so a finalized
        // turn and its evidence publish behind one authenticated pointer.
        write: (batch, signal, payload = {}, drop = []) => {
          const records = structuredClone(payload);
          if (
            Object.keys(records).some(
              (k) => !/^minutes:v3:(?:session|captions):/.test(k),
            )
          )
            throw error("vault-private-record");
          for (const [name, value] of Object.entries(batch))
            records[liveKey(name)] = {
              version: 1,
              value: structuredClone(value),
            };
          return internalArea.set(records, { signal, drop: drop.map(liveKey) });
        },
        // Restricted archive deletion. Make the public index, retry receipt,
        // private slide directory and all removed records one publication.
        erase: (keys, payload, batch, names) => {
          if (
            keys.some((k) => !/^minutes:v3:(?:session|captions):/.test(k)) ||
            Object.keys(payload).some(
              (k) =>
                k !== "minutes:v3:index" && !k.startsWith("minutes:v3:import:"),
            ) ||
            !Object.hasOwn(payload, "minutes:v3:index")
          )
            throw error("vault-private-record");
          const records = structuredClone(payload);
          for (const [name, value] of Object.entries(batch))
            records[liveKey(name)] = {
              version: 1,
              value: structuredClone(value),
            };
          return internalArea.set(records, {
            drop: [...keys, ...names.map(liveKey)],
          });
        },
        remove: (names) => internalArea.remove(names.map(liveKey)),
      }),
      // Raw credentials may be used only by the trusted connection service.
      // Never return this record through panel/content messaging or diagnostics.
      readAIConnection: () =>
        run(async () => {
          const { control, key, entries } = await active();
          if (!entries.has(AI_CONNECTION_KEY)) return null;
          const values = await readEntries(
            control,
            key,
            new Map([[AI_CONNECTION_KEY, entries.get(AI_CONNECTION_KEY)]]),
          );
          return connectionRecord(values[AI_CONNECTION_KEY]);
        }),
      saveAIConnection: async (value, options = {}) =>
        internalArea.set(
          { [AI_CONNECTION_KEY]: connectionRecord(value) },
          { signal: options.signal },
        ),
      removeAIConnection: () => internalArea.remove(AI_CONNECTION_KEY),
      status: () => run(statusNow),
      requireUnlocked: () =>
        run(async () => {
          await active();
          return { state: "unlocked" };
        }),
      // The worker supplies only its validated public archive. The data key
      // never leaves this controller; panels receive ciphertext, not key bytes.
      exportBackup: (text) =>
        run(async () => {
          const { control, key } = await active();
          const single = root.MinutesVaultBackup;
          // Preserve existing small-file compatibility. Larger complete files
          // use the same authenticated set codec as the review app. Selection
          // uses UTF-8 bytes, not UTF-16 code units; neither path writes storage.
          // Keep encryption inside this queue so lock/key changes cannot finish
          // halfway through an authorized export or admit a new locked export.
          const large =
            typeof text === "string" &&
            (text.length > single.MAX_PLAINTEXT_BYTES ||
              new TextEncoder().encode(text).length >
                single.MAX_PLAINTEXT_BYTES);
          if (large)
            return root.MinutesVaultBackupSet.sealFile(
              control.header,
              key,
              text,
            );
          return single.sealText(control.header, key, text);
        }),
      // Call only after the trusted setup UI confirms the recovery key was saved.
      // The core prepares this header/key pair without touching existing storage.
      install: (header, dataKey) =>
        run(async () => {
          const { control: existing, legacy } = await controls();
          if (existing || legacy) throw error("vault-already-exists");
          const key = await V.verifyKey(header, dataKey);
          const control = {
            format: CONTROL_FORMAT,
            version: 2,
            header,
            phase: "copying",
            epoch: id(),
            catalogId: null,
            sourceCatalogId: null,
            legacy: null,
          };
          await commitControl(null, control);
          await remember(control, dataKey);
          await ensureTombstone(control);
          await migrate(control, key);
          return statusNow();
        }),
      // The first unlock of a v1 vault upgrades its format (FORMAT_V2.md).
      unlock: (passphrase) =>
        run(async () => {
          const { control, legacy } = await controls();
          if (!control && !legacy) throw error("vault-setup-required");
          const secret = await V.unlock((control ?? legacy).header, passphrase);
          try {
            let current = control;
            if (current) await remember(current, secret);
            else current = await beginUpgrade(legacy, secret, passphrase);
            await ensureTombstone(current);
            // An interrupted setup copy keeps its explicit Resume action.
            if (current.phase === "upgrading")
              await upgrade(current, await V.importDataKey(secret));
          } finally {
            secret.fill(0);
          }
          return statusNow();
        }),
      changePassphrase: (currentPassphrase, newPassphrase) =>
        run(async () => {
          const { control, legacy } = await controls();
          if (!control)
            throw error(
              legacy ? "vault-upgrade-required" : "vault-setup-required",
            );
          let unlocked = false;
          try {
            await unlockKey(control);
            unlocked = true;
          } catch (cause) {
            if (cause.code !== "vault-locked") throw cause;
          }
          if (unlocked) throw error("vault-change-requires-lock");
          const secret = await V.unlock(control.header, currentPassphrase);
          try {
            const next = {
              ...control,
              header: await V.changePassphrase(
                control.header,
                secret,
                newPassphrase,
              ),
              epoch: id(),
            };
            // Capture and panel drafts were already drained by the lock barrier.
            // Do not persist an unlock key or resume capture as a side effect.
            denySession = true;
            forgetCatalogs();
            try {
              await session.remove(SESSION_KEY);
              if (Object.hasOwn(await read(session, SESSION_KEY), SESSION_KEY))
                throw new Error();
            } catch {
              throw error("vault-session-failed");
            }
            try {
              await commitControl(control, next);
            } catch {
              // A rejected/read-back-failed write may already have committed.
              // Never claim the old password still works or blindly roll it back.
              throw error("vault-passphrase-unconfirmed");
            }
            return { state: "locked" };
          } finally {
            secret.fill(0);
          }
        }),
      recover: (recoveryCode, newPassphrase) =>
        run(async () => {
          const { control, legacy } = await controls();
          if (!control && !legacy) throw error("vault-setup-required");
          const secret = await V.recover(
            (control ?? legacy).header,
            recoveryCode,
          );
          try {
            let next;
            if (control) {
              next = {
                ...control,
                header: await V.changePassphrase(
                  control.header,
                  secret,
                  newPassphrase,
                ),
                epoch: id(),
              };
              await commitControl(control, next);
              await remember(next, secret);
            } else next = await beginUpgrade(legacy, secret, newPassphrase);
            await ensureTombstone(next);
            if (next.phase === "upgrading")
              await upgrade(next, await V.importDataKey(secret));
          } finally {
            secret.fill(0);
          }
          return statusNow();
        }),
      lock: () => {
        // Revoke pending read/encryption work immediately, even if a bounded
        // earlier storage read has not yet released the controller queue.
        for (const view of readViews) view.close();
        return run(async () => {
          // An openReadView already ahead of this lock may have completed its
          // initial authenticated read after the immediate revocation above.
          for (const view of readViews) view.close();
          denySession = true;
          forgetCatalogs();
          let control;
          let legacy = null;
          let durableError;
          // Invalidate the stored session key before removing it. A failed removal
          // cannot silently unlock again after a worker restart.
          try {
            ({ control, legacy } = await controls());
            if (control)
              await commitControl(control, { ...control, epoch: id() });
          } catch (cause) {
            durableError = cause;
          }
          // If disk I/O failed, still try the independent in-memory key removal.
          try {
            await session.remove(SESSION_KEY);
          } catch {
            throw error("vault-session-failed");
          }
          if (Object.hasOwn(await read(session, SESSION_KEY), SESSION_KEY))
            throw error("vault-session-failed");
          if (durableError) throw durableError;
          return { state: control || legacy ? "locked" : "setup-required" };
        });
      },
      resumeMigration: () =>
        run(async () => {
          const control = await controlRecord();
          const key = await unlockKey(control);
          await resumeCopy(control, key);
          return statusNow();
        }),
      compact: () => run(compactNow),
      // Integration calls this only after the migrated repository has hydrated
      // successfully and the owner confirms retiring its encrypted setup backup.
      finalizeMigration: (confirmed = false) =>
        run(async () => {
          if (confirmed !== true) throw error("vault-cleanup-confirmation");
          const { control, key, entries, retired } = await active();
          if (Object.keys(await originals()).length)
            throw error("vault-migration-changed");
          await readEntries(control, key, entries);
          if (control.sourceCatalogId !== null) {
            const planned = await planRetirement(
              control,
              key,
              entries,
              entries,
              retired,
              true,
            );
            const { catalogId } = await stageCatalog(
              control,
              key,
              entries,
              planned,
            );
            await commitControl(control, {
              ...control,
              catalogId,
              sourceCatalogId: null,
            });
          }
          await compactNow();
          return statusNow();
        }),
      removeVerifiedOriginals: (confirmed = false) =>
        run(async () => {
          if (confirmed !== true) throw error("vault-cleanup-confirmation");
          const { control, key } = await active();
          if (control.sourceCatalogId === null) {
            if (Object.keys(await originals()).length)
              throw error("vault-migration-changed");
            return statusNow();
          }
          const sourceCatalog = await catalog(
            control,
            key,
            control.sourceCatalogId,
          );
          const source = await readEntries(control, key, sourceCatalog.entries);
          const current = await originals();
          // Plaintext originals keep v1 names; the setup copy holds v2 names.
          for (const [name, value] of Object.entries(current)) {
            const copy = logicalName(name);
            if (!Object.hasOwn(source, copy) || !same(value, source[copy]))
              throw error("vault-migration-changed");
          }
          const names = Object.keys(current);
          if (names.length) {
            try {
              await local.remove(names);
            } catch {
              /* Verify partial cleanup. */
            }
            if (Object.keys(await originals()).length)
              throw error("vault-storage-failed");
          }
          return statusNow();
        }),
      /** Explicit, verified removal of the retained v1 vault after an upgrade
       * (FORMAT_V2.md, Cleanup). Refuses if an older build changed it. Removes
       * only v1 records its catalogs reach or retire, after a tombstone that
       * lists them, so an interrupted removal resumes and old builds fail closed. */
      removeLegacyFormat: (confirmed = false) =>
        run(async () => {
          if (confirmed !== true) throw error("vault-cleanup-confirmation");
          const { control, key, entries } = await active();
          const { legacy, moved } = await controls();
          if (await legacyChanged(control, legacy))
            throw error("vault-legacy-changed");
          let pending = moved?.pending ?? [];
          if (legacy) {
            // Every current v2 record must decrypt before any v1 copy goes.
            await readEntries(control, key, entries);
            if (control.sourceCatalogId)
              await readEntries(
                control,
                key,
                (await catalog(control, key, control.sourceCatalogId)).entries,
              );
            const v1 = await catalog(legacy, key);
            const { active: activeV1, source: sourceV1 } = await legacyCatalogs(
              legacy,
              key,
            );
            const reached = legacyRecords(activeV1, sourceV1 ?? new Map());
            const names = new Set([
              path(legacy, "catalog", legacy.catalogId),
              ...(legacy.sourceCatalogId
                ? [path(legacy, "catalog", legacy.sourceCatalogId)]
                : []),
              ...[...reached.keys(), ...v1.retired.records].map((recordId) =>
                path(legacy, "record", recordId),
              ),
              ...v1.retired.catalogs.map((catalogId) =>
                path(legacy, "catalog", catalogId),
              ),
            ]);
            const present = new Set(await storedKeys());
            pending = [...names].filter((name) => present.has(name));
            await writeVerified(local, {
              [LEGACY.CONTROL_KEY]: tombstone(control.header.vaultId, pending),
            });
          }
          if (pending.length) {
            await removeNames(pending);
            await writeVerified(local, {
              [LEGACY.CONTROL_KEY]: tombstone(control.header.vaultId),
            });
          }
          return statusNow();
        }),
    });
  }

  root.MinutesVaultStorage = Object.freeze({
    CONTROL_KEY,
    SESSION_KEY,
    PREFIX,
    PRIVATE_PREFIX,
    LEGACY,
    managed,
    legacyManaged,
    logicalName,
    createController,
  });
})(typeof self !== "undefined" ? self : globalThis);
