/* A private dedicated worker per selected file. Destruction cancels synchronous
 * parsing too; late replies cannot disclose or revive a newer preview. */
(function (root) {
  "use strict";
  /** @param {string} url @param {(phase:string)=>void} [progress]
   * @param {(url:string)=>Worker} [factory] */
  function create(
    url,
    progress = () => {},
    factory = (url) => new Worker(url),
  ) {
    const worker = factory(url);
    const pending = new Map();
    let sequence = 0,
      closed = false;
    let closeReason;
    /** @param {Error} [error] */
    function dispose(
      error = new DOMException(
        "Backup verification was cancelled.",
        "AbortError",
      ),
    ) {
      if (closed) return;
      closed = true;
      closeReason = error;
      worker.terminate();
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(error);
      }
      pending.clear();
    }
    function failed() {
      dispose(
        new Error(
          "The backup reader stopped. Keep the original file and choose it again; no further work was performed.",
        ),
      );
    }
    worker.onerror = (event) => {
      event.preventDefault();
      failed();
    };
    worker.onmessageerror = failed;
    worker.onmessage = ({ data }) => {
      if (closed || data?.version !== 1 || !Number.isSafeInteger(data.id))
        return;
      const item = pending.get(data.id);
      if (!item) return;
      if (
        ["reading", "decrypting", "validating", "ready"].includes(data.phase)
      ) {
        progress(data.phase);
        return;
      }
      clearTimeout(item.timer);
      pending.delete(data.id);
      if (data.ok === true) item.resolve(data.data);
      else
        item.reject(
          Object.assign(
            new Error(
              data.message ||
                "The backup could not be verified. Keep the original file.",
            ),
            { code: data.code },
          ),
        );
    };
    function request(type, payload) {
      // A failed worker remains a visible failure on retry, not a user Cancel.
      if (closed) return Promise.reject(closeReason);
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () =>
            dispose(
              new Error(
                "The backup read did not finish. Keep the original file and choose it again.",
              ),
            ),
          120000,
        );
        pending.set(id, { resolve, reject, timer });
        try {
          worker.postMessage({ version: 1, id, type, ...payload });
        } catch {
          failed();
        }
      });
    }
    return {
      read: (file, existingIds) => request("read", { file, existingIds }),
      unlock: (credential, method) => request("unlock", { credential, method }),
      chunks: (uploadIndex, start) => request("chunks", { uploadIndex, start }),
      nativeChunks: (payloadIndex, start) =>
        request("native-chunks", { payloadIndex, start }),
      dispose,
    };
  }
  root.MinutesBackupClient = Object.freeze({ create });
})(typeof self !== "undefined" ? self : globalThis);
