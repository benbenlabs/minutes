/* Read-only backup preparation. Runs in a dedicated worker; no storage/network.
 * The panel receives counts and bounded source batches, never the whole library. */
(function (root) {
  "use strict";
  const S = root.MinutesSession;
  const E = root.MinutesReviewEvidence;
  const P = root.MinutesPanelState;
  const B = root.MinutesVaultBackup;
  const C = root.MinutesVaultBackupSet;
  const invalid = () =>
    new Error(
      "The backup could not be verified. Keep the original file; nothing was imported.",
    );
  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return (
      "sha256:" +
      Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")
    );
  }
  /** @param {(phase:string)=>void} [progress] */
  function create(progress = () => {}) {
    let encrypted = null;
    let complete = false;
    let existingIds = [];
    let uploads = null;
    let native = null;
    async function prepare(text) {
      uploads = null;
      progress("validating");
      // Own only the graph produced by exact-source validation, not a second
      // whole plaintext parse held alongside it throughout asynchronous checks.
      const { upload: original, source: parsed } = await E.prepareSource(
        text,
        S,
      );
      const error = P.archiveCompatibilityError(parsed);
      if (error) throw new Error(error);
      const archive =
        ["minutes-archive", "sureminutes-archive", "byline-archive"].includes(
          parsed?.format,
        ) && [1, 2, 3, 4].includes(parsed.formatVersion);
      const records = archive
        ? parsed.documents
        : parsed?.schemaVersion === 2
          ? [{ document: parsed, checksum: null }]
          : null;
      if (
        !Array.isArray(records) ||
        (!records.length && !parsed.reviewEvidence?.uploads?.length)
      )
        throw new Error("No Minutes v2 meetings or retained originals found.");
      if (archive && parsed.documentCount !== records.length)
        throw new Error(
          "The backup's meeting count does not match its contents. Keep the original file; nothing was restored.",
        );
      // Canonical validation authenticates nested originals and website-only
      // recovery metadata too. Preserve every byte of the original text.
      const prepared = [original];
      const evidenceCounts = { committedCount: 1, stagedCount: 0 };
      if ([3, 4].includes(parsed.formatVersion)) {
        const nested =
          parsed.formatVersion === 3
            ? parsed.reviewEvidence
            : parsed.reviewLibrary.state.reviewEvidence;
        const counts = E.validateSnapshotShape(nested);
        evidenceCounts.committedCount += counts.committedCount;
        evidenceCounts.stagedCount = counts.stagedCount;
        prepared.push(...structuredClone(nested.uploads));
      }
      let olderDocuments = 0,
        snapshots = 0;
      const identities = [];
      for (const record of records) {
        if (!record?.document || record.document.schemaVersion !== 2)
          throw invalid();
        if (archive && !/^sha256:[a-f0-9]{64}$/.test(record.checksum || ""))
          throw new Error(
            "A meeting checksum is missing or invalid. Keep the original backup; nothing was restored.",
          );
        if (
          record.checksum &&
          (await sha256(JSON.stringify(record.document, null, 2))) !==
            record.checksum
        )
          throw new Error(
            "A meeting checksum failed. Keep the original backup; nothing was restored.",
          );
        const checked = S.inspectV2Document(
          record.document,
          record.document.captions,
        );
        if (!checked.ok) throw new Error(checked.message);
        if (checked.addedFields.length) olderDocuments++;
        if (record.document.captureStatus !== "ended") snapshots++;
        identities.push({ id: record.document.id });
      }
      const preview = {
        encrypted: false,
        documentCount: records.length,
        identities: P.importIdentitySummary(identities, existingIds),
        sourceId: original.descriptor.id,
        formatVersion: parsed.formatVersion,
        hasReviewData:
          Object.hasOwn(parsed, "reviewLibrary") ||
          Object.hasOwn(parsed, "reviewDraftFields"),
        evidenceCounts,
        olderDocuments,
        snapshots,
        uploads: prepared.map((upload, uploadIndex) => ({
          descriptor: upload.descriptor,
          state: upload.state,
          chunkCount: upload.chunks.length,
          uploadIndex,
        })),
      };
      uploads = prepared; // Publish only after ALL validation succeeds.
      encrypted = null;
      progress("ready");
      return preview;
    }
    return {
      /** @param {Blob} file @param {string[]} ids */
      async read(file, ids) {
        native?.close();
        native = null;
        uploads = null;
        encrypted = null;
        if (
          !(file instanceof Blob) ||
          !Array.isArray(ids) ||
          ids.some((id) => typeof id !== "string")
        )
          throw invalid();
        existingIds = [...ids];
        const prefix = new TextDecoder().decode(
          await file.slice(0, 8).arrayBuffer(),
        );
        if (
          /^MNPRJ[0-9]{3}$/.test(prefix) ||
          ("name" in file &&
            typeof file.name === "string" &&
            /\.mnproject$/i.test(file.name))
        )
          throw new Error(
            "Use Restore project in the Project workspace to open a .mnproject backup. Keep the original file and its separate passphrase.",
          );
        if (root.MinutesVaultLibraryFile.isMagic(prefix)) {
          if (file.size > root.MinutesVaultLibraryFile.MAX_FILE_BYTES)
            throw invalid();
          native = root.MinutesNativeReader.create(file, existingIds, progress);
          encrypted = true;
          return { encrypted: true, native: true };
        }
        if (file.size > C.MAX_FILE_BYTES)
          throw new Error(
            "That backup exceeds the 400 MiB encrypted-file limit. Keep the original file; nothing was imported.",
          );
        existingIds = [...ids];
        progress("reading");
        const bytes = await file.arrayBuffer();
        let text;
        try {
          text = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(bytes);
        } catch {
          throw new Error(
            "The backup is not valid UTF-8. Keep the original file and choose an unmodified Minutes backup. Nothing was imported.",
          );
        }
        let parsed;
        try {
          parsed = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
        } catch {
          throw new Error(
            "The backup is not valid JSON. Keep the original file and choose an unmodified Minutes backup. Nothing was imported.",
          );
        }
        complete = [C.FORMAT, C.LEGACY_FORMAT].includes(parsed?.format);
        if (!complete && bytes.byteLength > B.MAX_FILE_BYTES)
          throw new Error(
            "That plain or older encrypted backup exceeds the 64 MiB file limit. Keep the original file; nothing was imported.",
          );
        if (complete || [B.FORMAT, B.LEGACY_FORMAT].includes(parsed?.format)) {
          encrypted = text;
          return { encrypted: true };
        }
        return prepare(text);
      },
      async unlock(credential, method) {
        if (
          !encrypted ||
          typeof credential !== "string" ||
          credential.length > 1024 ||
          !["passphrase", "recovery"].includes(method)
        )
          throw invalid();
        progress("decrypting");
        if (native) return native.unlock(credential, method);
        const text = await (complete ? C.openFile : B.openText)(
          encrypted,
          credential,
          method,
        );
        // Notify before synchronous parsing so the panel remains cancellable
        // even at the final large JSON/validation stage.
        progress("validating");
        return prepare(text);
      },
      chunks(uploadIndex, start) {
        if (
          !uploads ||
          !Number.isSafeInteger(uploadIndex) ||
          !Number.isSafeInteger(start) ||
          uploadIndex < 0 ||
          start < 0
        )
          throw invalid();
        const upload = uploads[uploadIndex];
        if (!upload || start >= upload.chunks.length) throw invalid();
        return upload.chunks.slice(start, start + E.MAX_BATCH_CHUNKS);
      },
      nativeChunks(payloadIndex, start) {
        if (!native) throw invalid();
        return native.chunks(payloadIndex, start);
      },
      close() {
        native?.close();
        native = null;
        uploads = null;
        encrypted = null;
      },
    };
  }
  root.MinutesBackupReader = Object.freeze({ create });
})(typeof self !== "undefined" ? self : globalThis);
