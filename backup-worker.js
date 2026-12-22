/* Dedicated extension-page worker, not the MV3 background service worker.
 * No runtime messaging, storage, fetch, keys at rest or public endpoint. */
importScripts(
  "session.js",
  "review-evidence.js",
  "panel-state.js",
  "vault-core.js",
  "vault-backup.js",
  "vault-backup-set.js",
  "vault-library-file.js",
  "vault-library-catalog.js",
  "library-evidence.js",
  "native-reader.js",
  "backup-reader.js",
);
(function (host) {
  "use strict";
  let activeId = 0,
    busy = false;
  const reader = host.MinutesBackupReader.create((phase) => {
    host.postMessage({ version: 1, id: activeId, phase });
  });
  host.onmessage = async ({ data }) => {
    if (
      !data ||
      data.version !== 1 ||
      !Number.isSafeInteger(data.id) ||
      data.id < 1
    )
      return;
    if (busy) {
      host.postMessage({
        version: 1,
        id: data.id,
        ok: false,
        message:
          "The backup reader is busy. Wait for the current read or cancel it.",
      });
      return;
    }
    activeId = data.id;
    busy = true;
    try {
      let result;
      if (data.type === "read")
        result = await reader.read(data.file, data.existingIds);
      else if (data.type === "unlock")
        result = await reader.unlock(data.credential, data.method);
      else if (data.type === "chunks")
        result = reader.chunks(data.uploadIndex, data.start);
      else if (data.type === "native-chunks")
        result = await reader.nativeChunks(data.payloadIndex, data.start);
      else throw new Error("Unsupported backup read request.");
      host.postMessage({ version: 1, id: data.id, ok: true, data: result });
    } catch (error) {
      host.postMessage({
        version: 1,
        id: data.id,
        ok: false,
        code:
          typeof error?.code === "string" ? error.code : "backup-read-failed",
        message:
          typeof error?.message === "string"
            ? error.message
            : "The backup could not be read. Keep the original file; nothing was imported.",
      });
    } finally {
      busy = false;
    }
  };
})(/** @type {any} */ (self));
