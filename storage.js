/* Durable, chunked storage for TranscriptDocumentV2. */
(function attachMinutesStorage(root) {
  "use strict";

  // Format v2 logical keys inside the vault (docs/FORMAT_V2.md). The vault
  // upgrade maps byline:v2:* to minutes:v3:* and the two Byline 1.x records,
  // session and byline:v1:migration-backup, to minutes:v1:*.
  const PREFIX = "minutes:v3:";
  const INDEX_KEY = `${PREFIX}index`;
  const SETTINGS_KEY = `${PREFIX}settings`;
  const V1_KEY = "minutes:v1:session";
  const V1_BACKUP_KEY = "minutes:v1:migration-backup";
  // Names these two records had in Byline 1.x storage. A migration journal
  // written before the upgrade still names its backup by the old key.
  const LEGACY_V1_NAMES = Object.freeze({
    [V1_KEY]: "session",
    [V1_BACKUP_KEY]: "byline:v1:migration-backup",
  });
  // Each encrypted record can be several MiB. Keep logical reads aligned with
  // the vault's eight-record physical batches instead of collecting 100 chunks.
  const READ_BATCH_CHUNKS = 8;

  function migrationFailure() {
    return Object.assign(
      new Error(
        "The legacy upgrade could not be verified. Keep the existing source, backups and staged copies in this browser profile; do not clear extension data or reinstall. Retry reading after a temporary storage failure, or export the original legacy records for separately reviewed recovery.",
      ),
      { code: "migration-verification-failed" },
    );
  }

  // Key order may change in Chrome storage. Values and array order may not.
  function sameStoredValue(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object")
      return false;
    if (Array.isArray(a) || Array.isArray(b))
      return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((value, index) => sameStoredValue(value, b[index]))
      );
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(
        (key) => Object.hasOwn(b, key) && sameStoredValue(a[key], b[key]),
      )
    );
  }

  // The caller owns an already canonicalized graph. Use native scalar quoting
  // and native property enumeration; do not retain another whole-document JSON
  // string alongside the byte buffer required by Web Crypto.
  function evidenceBytes(value) {
    const encoder = new TextEncoder();
    const native = Symbol("native serialization required");
    function* pieces(item) {
      if (item === null || typeof item !== "object") {
        if (["undefined", "function", "symbol", "bigint"].includes(typeof item))
          throw native;
        yield JSON.stringify(item);
        return;
      }
      if (typeof item.toJSON === "function") throw native;
      const array = Array.isArray(item);
      yield array ? "[" : "{";
      let first = true;
      const keys = array
        ? Array.from({ length: item.length }, (_, i) => i)
        : Object.keys(item);
      for (const key of keys) {
        if (!first) yield ",";
        first = false;
        if (!array) {
          yield JSON.stringify(key);
          yield ":";
        }
        yield* pieces(item[key]);
      }
      yield array ? "]" : "}";
    }
    let length = 0;
    try {
      for (const piece of pieces(value))
        length += encoder.encode(piece).byteLength;
    } catch (error) {
      if (error !== native) throw error;
      // Preserve historical generic-input semantics (including omitted fields,
      // sparse arrays, custom toJSON and native BigInt errors). Validated JSON
      // meeting documents use the fragment path without this full serialization.
      return encoder.encode(JSON.stringify(value));
    }
    const bytes = new Uint8Array(length);
    try {
      let offset = 0;
      for (const piece of pieces(value)) {
        const { read, written } = encoder.encodeInto(
          piece,
          bytes.subarray(offset),
        );
        if (read !== piece.length)
          throw new Error("Fingerprint encoding failed.");
        offset += written;
      }
      if (offset !== length) throw new Error("Fingerprint encoding failed.");
      return bytes;
    } catch (error) {
      bytes.fill(0);
      throw error;
    }
  }

  async function evidenceHash(value) {
    const canonical = (item) => {
      if (Array.isArray(item)) return item.map(canonical);
      if (item && typeof item === "object")
        return Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, canonical(item[key])]),
        );
      return item;
    };
    const bytes = evidenceBytes(canonical(value));
    try {
      return Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
    } finally {
      bytes.fill(0);
    }
  }

  function damagedStorage() {
    return Object.assign(
      new Error(
        "Meeting storage is incomplete or damaged. Keep this browser profile; do not clear extension data or reinstall. Retry reading, or restore a verified JSON backup as a separate copy. Stored evidence has not been overwritten.",
      ),
      { code: "storage-corrupt" },
    );
  }

  function readStoredIndex(value) {
    if (value === undefined) return emptyIndex();
    if (
      !value ||
      value.schemaVersion !== 2 ||
      !Array.isArray(value.sessionIds) ||
      value.sessionIds.some((id) => typeof id !== "string" || !id) ||
      !value.activeByTab ||
      typeof value.activeByTab !== "object" ||
      Array.isArray(value.activeByTab) ||
      Object.values(value.activeByTab).some(
        (id) => typeof id !== "string" || !value.sessionIds.includes(id),
      )
    )
      throw damagedStorage();
    return normalizeIndex(value);
  }

  function defaultSettings() {
    return {
      schemaVersion: 2,
      disclosureAcceptedAt: null,
      captureMode: "ask",
      autoEnableCaptions: false,
      appearance: "system",
      aiModel: null,
      aiInviteDismissedAt: null,
    };
  }

  function normalizeSettings(value) {
    const input = value && typeof value === "object" ? value : {};
    return {
      schemaVersion: 2,
      disclosureAcceptedAt: Number.isFinite(input.disclosureAcceptedAt)
        ? Number(input.disclosureAcceptedAt)
        : null,
      captureMode: input.captureMode === "auto" ? "auto" : "ask",
      autoEnableCaptions: input.autoEnableCaptions === true,
      appearance:
        input.appearance === "light" || input.appearance === "dark"
          ? input.appearance
          : "system",
      // The OpenRouter model id chosen last time; additive since 2.1.3, so
      // older builds drop it and newer builds default it to null.
      aiModel:
        typeof input.aiModel === "string" &&
        input.aiModel.length > 0 &&
        input.aiModel.length <= 200
          ? input.aiModel
          : null,
      // When the one-time "Want AI drafts?" card was dismissed; additive since 2.1.5.
      aiInviteDismissedAt: Number.isFinite(input.aiInviteDismissedAt)
        ? Number(input.aiInviteDismissedAt)
        : null,
    };
  }

  function emptyIndex() {
    return {
      schemaVersion: 2,
      sessionIds: [],
      activeByTab: {},
      migration: null,
    };
  }

  function normalizeIndex(value) {
    if (!value || value.schemaVersion !== 2) return emptyIndex();
    return {
      schemaVersion: 2,
      sessionIds: Array.isArray(value.sessionIds)
        ? [
            ...new Set(
              value.sessionIds.filter((id) => typeof id === "string" && id),
            ),
          ]
        : [],
      activeByTab:
        value.activeByTab && typeof value.activeByTab === "object"
          ? { ...value.activeByTab }
          : {},
      migration:
        value.migration && typeof value.migration === "object"
          ? { ...value.migration }
          : null,
    };
  }

  function metadataKey(sessionId) {
    return `${PREFIX}session:${sessionId}`;
  }

  function chunkKey(sessionId, chunkIndex) {
    return `${PREFIX}captions:${sessionId}:${chunkIndex}`;
  }

  function validImportOperationId(value) {
    return (
      typeof value === "string" &&
      /^import-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        value,
      )
    );
  }

  function importReceiptKey(operationId) {
    if (!validImportOperationId(operationId)) throw damagedStorage();
    return `${PREFIX}import:${operationId}`;
  }

  function validImportReceipt(value, operationId) {
    return Boolean(
      value &&
      value.schemaVersion === 1 &&
      value.operationId === operationId &&
      (value.state === "deleted" ||
        (["staged", "committed"].includes(value.state) &&
          typeof value.targetId === "string" &&
          value.targetId &&
          typeof value.conflict === "boolean" &&
          typeof value.sourceDigest === "string" &&
          /^[a-f0-9]{64}$/.test(value.sourceDigest) &&
          typeof value.documentDigest === "string" &&
          /^[a-f0-9]{64}$/.test(value.documentDigest))),
    );
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function withRetry(operation, attempts) {
    let lastError;
    const count = Math.max(1, attempts || 3);
    for (let attempt = 0; attempt < count; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        if (typeof error?.code === "string" && error.code.startsWith("vault-"))
          throw error;
        lastError = error;
        if (attempt + 1 < count) await wait(30 * 2 ** attempt);
      }
    }
    throw lastError || new Error("Storage operation failed");
  }

  function createRepository(storageArea, sessionCore, options) {
    if (!storageArea || !sessionCore)
      throw new Error("Storage and transcript core are required");
    const chunkSize =
      Number(options && options.chunkSize) ||
      sessionCore.CAPTION_CHUNK_SIZE ||
      100;
    const retryAttempts = Number(options && options.retryAttempts) || 3;

    async function readOperation(operation) {
      try {
        return await withRetry(operation, retryAttempts);
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        if (typeof error?.code === "string" && error.code.startsWith("vault-"))
          throw error;
        throw Object.assign(
          new Error(
            "Chrome could not read local meeting storage. Keep this browser profile and retry. Do not clear extension data or reinstall; no empty library has been saved.",
          ),
          { code: "storage-read-failed" },
        );
      }
    }
    const read = (keys) => readOperation(() => storageArea.get(keys));

    async function write(value) {
      await withRetry(() => storageArea.set(value), retryAttempts);
    }

    async function remove(keys) {
      await withRetry(() => storageArea.remove(keys), retryAttempts);
    }

    async function loadIndex() {
      const result = await read(INDEX_KEY);
      return checkedStoredIndex(result && result[INDEX_KEY]);
    }

    async function checkedStoredIndex(value) {
      if (value === undefined) {
        // A genuinely new install is empty; a lost index with surviving records
        // is not. This extra scan runs only when the small index is absent.
        const keys =
          typeof storageArea.getKeys === "function"
            ? await readOperation(async () => {
                const names = await storageArea.getKeys();
                if (
                  !Array.isArray(names) ||
                  names.some((name) => typeof name !== "string")
                )
                  throw new Error("Invalid storage key enumeration");
                return names;
              })
            : Object.keys(await read(null));
        if (
          keys.some(
            (key) =>
              key.startsWith(`${PREFIX}session:`) ||
              key.startsWith(`${PREFIX}captions:`),
          )
        )
          throw damagedStorage();
      }
      return readStoredIndex(value);
    }

    async function loadSettings() {
      const result = await read(SETTINGS_KEY);
      return normalizeSettings(result && result[SETTINGS_KEY]);
    }

    async function exportLegacyRecovery() {
      // Read only the original legacy records, never a full browser-storage dump.
      // Malformed/conflicting values are evidence: do not normalize or choose one.
      const values = await read([V1_KEY, V1_BACKUP_KEY]);
      // Records keep the names they had in Byline 1.x storage.
      const records = Object.fromEntries(
        [V1_KEY, V1_BACKUP_KEY]
          .filter((key) => Object.hasOwn(values, key))
          .map((key) => [LEGACY_V1_NAMES[key], values[key]]),
      );
      if (!Object.keys(records).length)
        throw Object.assign(
          new Error(
            "No original legacy records are available to export. Keep this browser profile and your existing backups.",
          ),
          {
            code: "legacy-recovery-unavailable",
          },
        );
      return {
        format: "minutes-legacy-recovery",
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        records,
      };
    }

    async function saveSettings(settings) {
      const normalized = normalizeSettings(settings);
      await write({ [SETTINGS_KEY]: normalized });
      return normalized;
    }

    function toMetadata(document, internal) {
      // Export all the same review fields without cloning and discarding every
      // turn. The caption chunks are snapshotted separately by saveDocument.
      const captionCount = document.captions.length;
      const metadata = sessionCore.exportableDocument({
        ...document,
        captions: [],
      });
      delete metadata.captions;
      return {
        ...metadata,
        captionCount,
        chunkCount: Math.ceil(captionCount / chunkSize),
        internal:
          internal && typeof internal === "object" ? { ...internal } : {},
      };
    }

    // A large meeting is safe to stage when each actual logical record fits.
    // The caller reserves headroom for import metadata below the vault's limit.
    // This is a read-only size preflight, not a quota or durable-save guarantee.
    function canStoreDocument(document, maxRecordBytes) {
      if (!Array.isArray(document?.captions)) return false;
      if (!Number.isSafeInteger(maxRecordBytes) || maxRecordBytes <= 0)
        return false;
      try {
        const encoder = new TextEncoder();
        const fits = (value) =>
          encoder.encode(JSON.stringify(value)).byteLength <= maxRecordBytes;
        if (!fits(toMetadata(document, {}))) return false;
        for (
          let start = 0;
          start < document.captions.length;
          start += chunkSize
        )
          if (!fits(document.captions.slice(start, start + chunkSize)))
            return false;
        return true;
      } catch {
        return false;
      }
    }

    function receiptPayload(receipt) {
      if (!receipt) return {};
      const key = importReceiptKey(receipt.operationId);
      if (!validImportReceipt(receipt, receipt.operationId))
        throw damagedStorage();
      return { [key]: receipt };
    }

    async function loadImportReceipt(operationId) {
      const key = importReceiptKey(operationId);
      const values = await read(key);
      if (!Object.hasOwn(values, key)) return null;
      if (!validImportReceipt(values[key], operationId)) throw damagedStorage();
      return values[key];
    }

    async function saveIndex(index, importReceipt) {
      await write({
        [INDEX_KEY]: normalizeIndex(index),
        ...receiptPayload(importReceipt),
      });
    }

    async function saveDocument(document, saveOptions) {
      const input = saveOptions || {};
      if (
        !sessionCore.inspectV2Document(document, document?.captions, {
          validateOnly: true,
          captureOwner:
            !input.full && Array.isArray(input.changedIndexes)
              ? input.captureOwner
              : null,
        }).ok
      )
        throw damagedStorage();
      const payload = {
        [metadataKey(document.id)]: toMetadata(document, input.internal),
        ...receiptPayload(input.importReceipt),
      };
      if (input.index) payload[INDEX_KEY] = normalizeIndex(input.index);

      const chunkIndexes = new Set();
      if (input.full || !Array.isArray(input.changedIndexes)) {
        for (
          let index = 0;
          index < Math.ceil(document.captions.length / chunkSize);
          index += 1
        ) {
          chunkIndexes.add(index);
        }
      } else {
        input.changedIndexes.forEach((index) => {
          if (Number.isInteger(index) && index >= 0)
            chunkIndexes.add(Math.floor(index / chunkSize));
        });
      }
      for (const index of chunkIndexes) {
        payload[chunkKey(document.id, index)] = document.captions
          .slice(index * chunkSize, (index + 1) * chunkSize)
          .map((turn) => ({ ...turn }));
      }
      await write(payload);
    }

    function validMetadata(metadata, sessionId) {
      return Boolean(
        metadata &&
        metadata.schemaVersion === 2 &&
        metadata.id === sessionId &&
        typeof metadata.title === "string" &&
        Array.isArray(metadata.speakers) &&
        metadata.speakers.every(
          (speaker) => speaker && typeof speaker.displayName === "string",
        ) &&
        Number.isSafeInteger(metadata.captionCount) &&
        metadata.captionCount >= 0 &&
        Number.isSafeInteger(metadata.chunkCount) &&
        metadata.chunkCount >= 0 &&
        metadata.chunkCount === Math.ceil(metadata.captionCount / chunkSize) &&
        sessionCore.inspectV2Document(metadata, [], {
          stored: true,
          metadataOnly: true,
        }).ok,
      );
    }

    async function loadDocument(sessionId, options) {
      const metaResult = await read(metadataKey(sessionId));
      const metadata = metaResult && metaResult[metadataKey(sessionId)];
      if (metadata === undefined && !options?.required) return null;
      if (!validMetadata(metadata, sessionId)) throw damagedStorage();
      const chunkCount = metadata.chunkCount;
      const captionCount = metadata.captionCount;
      const captions = [];
      // Bound each read/allocation even if a damaged counter is enormous.
      for (let start = 0; start < chunkCount; start += READ_BATCH_CHUNKS) {
        const keys = [];
        for (
          let index = start;
          index < Math.min(start + READ_BATCH_CHUNKS, chunkCount);
          index++
        )
          keys.push(chunkKey(sessionId, index));
        const chunks = await read(keys);
        for (let offset = 0; offset < keys.length; offset++) {
          const chunk = chunks[keys[offset]];
          const expectedLength = Math.min(
            chunkSize,
            captionCount - (start + offset) * chunkSize,
          );
          if (!Array.isArray(chunk) || chunk.length !== expectedLength)
            throw damagedStorage();
          captions.push(...chunk);
        }
      }
      const document = sessionCore.hydrateDocument(metadata, captions, {
        stored: true,
      });
      if (!document || document.captions.length !== captionCount)
        throw damagedStorage();
      return document ? { document, internal: metadata.internal || {} } : null;
    }

    async function hasDocument(sessionId) {
      const key = metadataKey(sessionId);
      const result = await read(key);
      return Object.hasOwn(result, key);
    }

    /** Verify a just-written document without materializing a second transcript.
     * The trusted writer must serialize caption mutations across this operation,
     * as with loadDocument. The metadata fence additionally detects revision/
     * publication changes; this is not a transaction over arbitrary external writes.
     * Every chunk still passes through the authenticated storage adapter.
     * @returns {Promise<boolean>} */
    async function verifyDocument(input) {
      // Validate all cross-turn references/identities once and snapshot caller
      // arrays before the first await. Caption strings remain immutable values.
      const checked = sessionCore.inspectV2Document(input, input?.captions);
      if (!checked.ok) throw damagedStorage();
      const expected = checked.document;
      const key = metadataKey(expected.id);
      const values = await read(key);
      const metadata = values && values[key];
      if (metadata === undefined) return false;
      if (!validMetadata(metadata, expected.id)) throw damagedStorage();
      const inspected = sessionCore.inspectV2Document(metadata, [], {
        stored: true,
        metadataOnly: true,
      });
      if (
        !inspected.ok ||
        metadata.captionCount !== expected.captions.length ||
        !sessionCore.sameDocumentEvidence(inspected.document, {
          ...expected,
          captions: [],
        })
      )
        return false;
      // A separate async frame returns only a boolean. Its decrypted chunk is
      // not held by this caller while the next storage read is pending.
      async function matchesChunk(index) {
        const chunkName = chunkKey(expected.id, index);
        const result = await read(chunkName);
        const chunk = result && result[chunkName];
        const start = index * chunkSize;
        const count = Math.min(chunkSize, expected.captions.length - start);
        if (!Array.isArray(chunk) || chunk.length !== count)
          throw damagedStorage();
        for (let offset = 0; offset < count; offset++) {
          // Exact equality against the fully validated expectation also proves
          // global IDs and references, without collecting a second turn array.
          if (
            !Object.hasOwn(chunk, offset) ||
            !sameStoredValue(chunk[offset], expected.captions[start + offset])
          )
            return false;
        }
        return true;
      }
      for (let index = 0; index < metadata.chunkCount; index++)
        if (!(await matchesChunk(index))) return false;
      const finalMetadata = await read(key);
      return sameStoredValue(finalMetadata && finalMetadata[key], metadata);
    }

    async function listSummaries(index) {
      const ids = normalizeIndex(index).sessionIds;
      if (!ids.length) return [];
      const keys = ids.map(metadataKey);
      const result = await read(keys);
      return ids.map((id) => {
        const meta = result[metadataKey(id)];
        if (!validMetadata(meta, id))
          return {
            id,
            title:
              typeof meta?.title === "string"
                ? meta.title
                : "Meeting needs recovery",
            captureStatus: null,
            saveStatus: "error",
            captionCount: null,
            startedAt: null,
            updatedAt: null,
            endedAt: null,
            revision: null,
            speakerNames: [],
            interruptionCount: 0,
            annotationCount: 0,
            hasBrief: false,
            storageIssue: {
              code: "storage-corrupt",
              message: damagedStorage().message,
            },
          };
        return {
          id: meta.id,
          title: meta.title,
          captureStatus: meta.captureStatus,
          saveStatus: meta.saveStatus,
          startedAt: meta.startedAt,
          updatedAt: meta.updatedAt,
          endedAt: meta.endedAt,
          captionCount: Number(meta.captionCount) || 0,
          revision: Number(meta.revision) || 0,
          speakerNames: Array.isArray(meta.speakers)
            ? meta.speakers
                .map((speaker) =>
                  sessionCore.normalizeWhitespace(speaker.displayName),
                )
                .filter(Boolean)
            : [],
          interruptionCount: sessionCore.meetingReceipt(
            sessionCore.hydrateDocument(meta, [], {
              stored: true,
              metadataOnly: true,
            }),
          ).interruptionCount,
          annotationCount: Array.isArray(meta.annotations)
            ? meta.annotations.length
            : 0,
          hasBrief: Boolean(meta.meetingBrief && meta.meetingBrief.overview),
          ...(meta.provenance?.kind === "combined"
            ? {
                provenance: {
                  kind: "combined",
                  sourceSessionIds: [
                    ...new Set(
                      (Array.isArray(meta.provenance.sourceSessionIds)
                        ? meta.provenance.sourceSessionIds
                        : []
                      )
                        .map(sessionCore.normalizeWhitespace)
                        .filter(Boolean),
                    ),
                  ],
                  combinedAt: Number.isFinite(meta.provenance.combinedAt)
                    ? Number(meta.provenance.combinedAt)
                    : Number(meta.updatedAt) || Number(meta.startedAt) || 0,
                },
              }
            : {}),
        };
      });
    }

    async function deleteDocument(sessionId, index, erase = undefined) {
      let tombstone = {};
      const metaResult = await read(metadataKey(sessionId));
      const metadata = metaResult[metadataKey(sessionId)];
      const operationId = metadata?.internal?.archiveImport?.operationId;
      if (operationId !== undefined) {
        const receipt = await loadImportReceipt(operationId);
        if (
          receipt &&
          receipt.state !== "deleted" &&
          receipt.targetId !== sessionId
        )
          throw damagedStorage();
        // Keep only an opaque retry tombstone: a lost reply must not resurrect
        // an explicitly deleted meeting. It contains no transcript or source ID.
        tombstone = receiptPayload({
          schemaVersion: 1,
          operationId,
          state: "deleted",
        });
        if (!erase) await write(tombstone);
      }
      const keys = [metadataKey(sessionId)];
      const count = Math.max(0, Number(metadata && metadata.chunkCount) || 0);
      for (let chunk = 0; chunk < count; chunk += 1)
        keys.push(chunkKey(sessionId, chunk));
      if (!erase) await remove(keys);
      const next = normalizeIndex(index);
      next.sessionIds = next.sessionIds.filter((id) => id !== sessionId);
      for (const [tabId, id] of Object.entries(next.activeByTab)) {
        if (id === sessionId) delete next.activeByTab[tabId];
      }
      if (erase)
        await erase(sessionId, keys, { ...tombstone, [INDEX_KEY]: next });
      else await saveIndex(next);
      return next;
    }

    async function migrateV1CopyFirst() {
      // Do not blindly retry a mutation that might have committed partially.
      // The next initialization re-reads the journal and validates every piece.
      const commitIndex = (next) =>
        storageArea.set({ [INDEX_KEY]: normalizeIndex(next) });
      const values = await read([INDEX_KEY, V1_KEY, V1_BACKUP_KEY]);
      let index = await checkedStoredIndex(values[INDEX_KEY]);
      const legacy = values[V1_KEY];
      let journal = index.migration;
      const timestamp = (value) =>
        Number.isFinite(value) && value >= 0 && value <= 8.64e15;
      const legacyRecord = (value) =>
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Array.isArray(value.captions) &&
        value.captions.every(
          (item) =>
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            typeof item.text === "string" &&
            (item.name === undefined || typeof item.name === "string") &&
            (item.at === undefined || timestamp(item.at)),
        ) &&
        (value.title === undefined || typeof value.title === "string") &&
        (value.aliases === undefined ||
          (value.aliases &&
            typeof value.aliases === "object" &&
            !Array.isArray(value.aliases) &&
            Object.values(value.aliases).every(
              (label) => typeof label === "string",
            ))) &&
        ["startedAt", "updatedAt", "endedAt"].every(
          (key) =>
            value[key] === undefined ||
            value[key] === null ||
            timestamp(value[key]),
        );
      if (
        journal &&
        (![V1_BACKUP_KEY, LEGACY_V1_NAMES[V1_BACKUP_KEY]].includes(
          journal.backupKey,
        ) ||
          journal.sourceSchemaVersion !== 1 ||
          typeof journal.sessionId !== "string" ||
          !journal.sessionId.trim())
      )
        throw migrationFailure();
      if (
        journal?.verificationVersion === 1 &&
        ((journal.state === "copying" &&
          (!journal.cleanupPending ||
            index.sessionIds.includes(journal.sessionId))) ||
          (journal.state === "verified" &&
            journal.cleanupPending &&
            !index.sessionIds.includes(journal.sessionId)))
      )
        throw migrationFailure();
      if (
        journal?.verificationVersion !== undefined &&
        (journal.verificationVersion !== 1 ||
          !["copying", "verified"].includes(journal.state) ||
          typeof journal.cleanupPending !== "boolean" ||
          !timestamp(journal.conversionAt) ||
          !timestamp(journal.copiedAt) ||
          !/^[a-f0-9]{64}$/.test(journal.sourceSha256) ||
          !/^[a-f0-9]{64}$/.test(journal.documentSha256))
      )
        throw migrationFailure();
      // A completed migration may since have been edited or explicitly deleted.
      // Never re-create it merely because its retained backup still exists.
      if (journal?.state === "verified" && journal.cleanupPending !== true) {
        if (legacy !== undefined) throw migrationFailure();
        return { index, migrated: null };
      }
      if (!journal && legacy === undefined) return { index, migrated: null };
      if (legacy !== undefined && !legacyRecord(legacy))
        throw migrationFailure();
      const backup = values[V1_BACKUP_KEY];
      if (journal && !legacyRecord(backup)) throw migrationFailure();
      if (
        backup !== undefined &&
        (!legacyRecord(backup) ||
          (legacy !== undefined && !sameStoredValue(legacy, backup)))
      )
        throw migrationFailure();
      const source = backup === undefined ? legacy : backup;
      if (!legacyRecord(source)) throw migrationFailure();

      let conversionAt = journal?.conversionAt;
      const oldCopied =
        journal?.verificationVersion === undefined &&
        journal?.state === "copied";
      if (journal && journal.verificationVersion === undefined && !oldCopied)
        throw migrationFailure();
      if (oldCopied) {
        // Earlier builds encoded the actual conversion time in the deterministic
        // meeting ID; copiedAt was recorded later and can differ by milliseconds.
        const match = /^meeting-([0-9a-z]+)-[0-9a-z]+$/.exec(journal.sessionId);
        conversionAt = match ? parseInt(match[1], 36) : NaN;
        if (
          !timestamp(conversionAt) ||
          sessionCore.migrateV1(source, { now: conversionAt }).id !==
            journal.sessionId
        )
          throw migrationFailure();
      }
      if (!journal) conversionAt = Date.now();
      const migrated = sessionCore.migrateV1(source, {
        now: conversionAt,
        id: journal?.sessionId,
      });
      if (journal && migrated.id !== journal.sessionId)
        throw migrationFailure();
      // Automatic upgrades must not silently filter damaged legacy rows. The
      // separate legacy importer can offer reviewed recovery of a copied file.
      if (
        migrated.captions.length !== source.captions.length ||
        !sessionCore.inspectV2Document(migrated, migrated.captions).ok
      )
        throw migrationFailure();

      const stored = await read(null);
      const belongsTo = (key, id) =>
        key === metadataKey(id) || key.startsWith(`${PREFIX}captions:${id}:`);
      if (!journal) {
        const baseId = migrated.id;
        let suffix = 1;
        while (
          index.sessionIds.includes(migrated.id) ||
          Object.keys(stored).some((key) => belongsTo(key, migrated.id))
        )
          migrated.id = `${baseId}-copy-${suffix++}`;
      }
      const sourceSha256 = await evidenceHash(source);
      const documentSha256 = await evidenceHash(
        sessionCore.exportableDocument(migrated),
      );
      if (
        journal?.verificationVersion === 1 &&
        (journal.sourceSha256 !== sourceSha256 ||
          journal.documentSha256 !== documentSha256)
      )
        throw migrationFailure();
      if (legacy !== undefined && !sameStoredValue(stored[V1_KEY], legacy))
        throw migrationFailure();
      if (
        backup !== undefined &&
        !sameStoredValue(stored[V1_BACKUP_KEY], backup)
      )
        throw migrationFailure();

      const payload = {
        [metadataKey(migrated.id)]: toMetadata(migrated, {
          migratedFromV1: true,
        }),
      };
      for (
        let offset = 0;
        offset < migrated.captions.length;
        offset += chunkSize
      )
        payload[chunkKey(migrated.id, offset / chunkSize)] = migrated.captions
          .slice(offset, offset + chunkSize)
          .map((turn) => ({ ...turn }));
      // Resume partial writes by filling only absent pieces. Existing conflicting
      // metadata/chunks, including unexpected extra chunks, are never overwritten.
      for (const key of Object.keys(stored).filter((key) =>
        belongsTo(key, migrated.id),
      ))
        if (
          !Object.hasOwn(payload, key) ||
          !sameStoredValue(stored[key], payload[key])
        )
          throw migrationFailure();

      if (backup === undefined) {
        await storageArea.set({ [V1_BACKUP_KEY]: source });
        const verifiedBackup = await read(V1_BACKUP_KEY);
        if (!sameStoredValue(verifiedBackup[V1_BACKUP_KEY], source))
          throw migrationFailure();
      }
      if (!journal || oldCopied) {
        if (Object.values(index.activeByTab).includes(migrated.id))
          throw migrationFailure();
        journal = {
          state: "copying",
          sourceSchemaVersion: 1,
          backupKey: V1_BACKUP_KEY,
          sessionId: migrated.id,
          copiedAt: journal?.copiedAt ?? conversionAt,
          conversionAt,
          verificationVersion: 1,
          sourceSha256,
          documentSha256,
          cleanupPending: true,
        };
        index = {
          ...index,
          sessionIds: index.sessionIds.filter((id) => id !== migrated.id),
          migration: journal,
        };
        // Persist identity and verification inputs before writing any caption.
        await commitIndex(index);
      }
      const missing = Object.fromEntries(
        Object.entries(payload).filter(([key]) => !Object.hasOwn(stored, key)),
      );
      if (Object.keys(missing).length) await storageArea.set(missing);

      const verified = await loadDocument(migrated.id);
      if (
        !verified ||
        !sessionCore.sameDocumentEvidence(verified.document, migrated)
      )
        throw migrationFailure();
      if (journal.state !== "verified") {
        journal = { ...journal, state: "verified", verifiedAt: Date.now() };
        index = {
          ...index,
          sessionIds: [
            migrated.id,
            ...index.sessionIds.filter((id) => id !== migrated.id),
          ],
          migration: journal,
        };
        await commitIndex(index);
      }
      const beforeCleanup = await read([V1_KEY, V1_BACKUP_KEY, INDEX_KEY]);
      if (
        !sameStoredValue(beforeCleanup[V1_BACKUP_KEY], source) ||
        (beforeCleanup[V1_KEY] !== undefined &&
          !sameStoredValue(beforeCleanup[V1_KEY], source)) ||
        !sameStoredValue(beforeCleanup[INDEX_KEY], normalizeIndex(index))
      )
        throw migrationFailure();
      if (beforeCleanup[V1_KEY] !== undefined) await storageArea.remove(V1_KEY);
      if ((await read(V1_KEY))[V1_KEY] !== undefined) throw migrationFailure();
      index = { ...index, migration: { ...journal, cleanupPending: false } };
      await commitIndex(index);
      if (
        !sameStoredValue(
          (await read(INDEX_KEY))[INDEX_KEY],
          normalizeIndex(index),
        )
      )
        throw migrationFailure();
      return { index, migrated };
    }

    return Object.freeze({
      chunkSize,
      loadIndex,
      saveIndex,
      loadImportReceipt,
      loadSettings,
      saveSettings,
      saveDocument,
      canStoreDocument,
      loadDocument,
      verifyDocument,
      hasDocument,
      listSummaries,
      deleteDocument,
      migrateV1CopyFirst,
      exportLegacyRecovery,
    });
  }

  root.MinutesStorage = Object.freeze({
    PREFIX,
    INDEX_KEY,
    SETTINGS_KEY,
    V1_KEY,
    V1_BACKUP_KEY,
    emptyIndex,
    normalizeIndex,
    defaultSettings,
    normalizeSettings,
    metadataKey,
    chunkKey,
    validImportOperationId,
    evidenceHash,
    createRepository,
  });
})(typeof self !== "undefined" ? self : globalThis);
