/* Private subscriptions for worker-initiated panel updates. */
(function (root) {
  "use strict";
  const NAME = "minutes-panel-v2";

  function validWatch(message) {
    return Boolean(
      message &&
      message.type === "panel:watch" &&
      message.version === 2 &&
      Number.isSafeInteger(message.watchId) &&
      message.watchId > 0 &&
      (message.sessionId === null ||
        (typeof message.sessionId === "string" &&
          message.sessionId.trim().length > 0)) &&
      (message.tabId === null ||
        (Number.isInteger(message.tabId) && message.tabId >= 0)) &&
      (!Object.hasOwn(message, "noteDelta") || message.noteDelta === true) &&
      Object.keys(message).every((key) =>
        [
          "type",
          "version",
          "watchId",
          "sessionId",
          "tabId",
          "noteDelta",
        ].includes(key),
      ) &&
      new TextEncoder().encode(JSON.stringify(message)).byteLength <=
        128 * 1024,
    );
  }

  function createHub({ trusted, authorize }) {
    const entries = new Set();
    function close(entry) {
      entries.delete(entry);
      entry.active = false;
      try {
        entry.port.disconnect();
      } catch {
        /* Already disconnected. */
      }
    }
    function post(entry, message) {
      try {
        entry.port.postMessage({ ...message, watchId: entry.watchId });
      } catch {
        close(entry);
      }
    }
    function accept(port) {
      if (port.name !== NAME || !trusted(port.sender)) {
        try {
          port.disconnect();
        } catch {
          /* No accepted capability. */
        }
        return;
      }
      const entry = {
        port,
        watchId: 0,
        sessionId: null,
        tabId: null,
        active: false,
        noteDelta: false,
      };
      entries.add(entry);
      port.onDisconnect.addListener(() => {
        entries.delete(entry);
        entry.active = false;
      });
      port.onMessage.addListener((message) => {
        if (!entries.has(entry)) return;
        if (!validWatch(message) || message.watchId <= entry.watchId) {
          close(entry);
          return;
        }
        // Revoke the old selection immediately, before asynchronous authorization.
        entry.active = false;
        entry.watchId = message.watchId;
        Promise.resolve()
          .then(() => authorize())
          .then(() => {
            if (!entries.has(entry) || entry.watchId !== message.watchId)
              return;
            entry.sessionId = message.sessionId;
            entry.tabId = message.tabId;
            entry.noteDelta = message.noteDelta === true;
            entry.active = true;
            post(entry, { type: "panel:ready", version: 2, ok: true });
          })
          .catch((error) => {
            if (!entries.has(entry) || entry.watchId !== message.watchId)
              return;
            post(entry, {
              type: "panel:ready",
              version: 2,
              ok: false,
              code: error?.code || "panel-unavailable",
            });
            close(entry);
          });
      });
    }
    function session(message, fullDocument = null) {
      let compatibility;
      for (const entry of entries) {
        if (!entry.active) continue;
        if (entry.sessionId === message.sessionId) {
          if (message.delta?.noteEdit && !entry.noteDelta) {
            // An older panel would advance its revision while ignoring the
            // unknown payload. Create a baseline only for a verified watcher
            // of this exact meeting that needs it.
            if (!fullDocument) close(entry);
            else {
              compatibility ??= {
                ...message,
                delta: { replace: fullDocument() },
              };
              post(entry, compatibility);
            }
          } else post(entry, message);
        } else if (
          message.delta?.deletedSessionId ||
          (Number.isInteger(entry.tabId) && entry.tabId === message.tabId)
        ) {
          // Deliberately construct this allowlist; never spread transcript deltas.
          post(entry, {
            type: "session:notice",
            version: 2,
            tabId: message.tabId,
            sessionId: message.sessionId,
            revision: message.revision,
            deleted: Boolean(message.delta?.deletedSessionId),
          });
        }
      }
    }
    // An import or combined copy can introduce a new record outside a
    // subscriber's selection. Deliver only an instruction to refresh its
    // own private summary list. No document identifiers, titles or changes.
    function library() {
      for (const entry of entries)
        if (entry.active) post(entry, { type: "library:changed", version: 2 });
    }
    function preferences(revision) {
      if (!Number.isSafeInteger(revision) || revision < 1) return;
      for (const entry of entries)
        if (entry.active)
          post(entry, { type: "preferences:changed", version: 2, revision });
    }
    function connection(message) {
      for (const entry of entries)
        if (
          entry.active &&
          Number.isInteger(entry.tabId) &&
          entry.tabId === message.data?.tabId
        )
          post(entry, message);
    }
    function suspend() {
      for (const entry of [...entries]) close(entry);
    }
    return Object.freeze({
      accept,
      session,
      connection,
      library,
      preferences,
      suspend,
    });
  }

  function createClient({
    connect,
    onMessage,
    onReady,
    onDisconnect,
    onError,
    schedule = setTimeout,
    cancel = clearTimeout,
  }) {
    let port = null,
      desired = null,
      watchId = 0,
      reconnect = null,
      deadline = null;
    let delay = 500,
      paused = true;
    let buffered = [],
      bufferedBytes = 0,
      synchronized = false;
    function retry() {
      if (paused || reconnect !== null) return;
      reconnect = schedule(() => {
        reconnect = null;
        open();
      }, delay);
      delay = Math.min(delay * 2, 30000);
    }
    function drop(retryAllowed = true) {
      const previous = port;
      port = null;
      buffered = [];
      bufferedBytes = 0;
      synchronized = false;
      cancel(deadline);
      deadline = null;
      try {
        previous?.disconnect();
      } catch {
        /* Worker already stopped. */
      }
      onDisconnect();
      if (retryAllowed) retry();
    }
    function subscribe() {
      if (!port || !desired) return;
      watchId += 1;
      buffered = [];
      bufferedBytes = 0;
      synchronized = false;
      onDisconnect(); // The new view is unconfirmed until its own acknowledgement.
      cancel(deadline);
      deadline = schedule(() => drop(), 5000);
      try {
        port.postMessage({
          type: "panel:watch",
          version: 2,
          watchId,
          ...desired,
        });
      } catch {
        drop();
      }
    }
    function open() {
      if (paused || port || !desired) return;
      try {
        const current = connect({ name: NAME });
        port = current;
        current.onDisconnect.addListener(() => {
          if (port !== current) return;
          drop();
        });
        current.onMessage.addListener((message) => {
          if (
            port !== current ||
            paused ||
            message?.version !== 2 ||
            message.watchId !== watchId
          )
            return;
          if (message.type === "panel:ready") {
            cancel(deadline);
            deadline = null;
            if (!message.ok) {
              onError(message.code);
              drop();
              return;
            }
            delay = 500;
            const selection = { ...desired },
              currentWatch = watchId;
            const isCurrent = () =>
              port === current && watchId === currentWatch && !paused;
            Promise.resolve()
              .then(() => onReady(selection, isCurrent))
              .then(() => {
                if (!isCurrent()) return;
                synchronized = true;
                const pending = buffered;
                buffered = [];
                bufferedBytes = 0;
                for (const message of pending) {
                  if (!isCurrent()) break;
                  onMessage(message);
                }
              })
              .catch((error) => {
                if (isCurrent()) {
                  onError(error?.code);
                  drop();
                }
              });
          } else if (
            [
              "session:delta",
              "session:notice",
              "capture:connection",
              "library:changed",
              "preferences:changed",
            ].includes(message.type)
          ) {
            if (synchronized) onMessage(message);
            else {
              bufferedBytes += JSON.stringify(message).length;
              if (buffered.length >= 500 || bufferedBytes > 8 * 1024 * 1024) {
                drop();
                return;
              }
              buffered.push(message);
            }
          }
        });
        subscribe();
      } catch {
        drop();
      }
    }
    function watch(selection) {
      const changed =
        paused ||
        desired?.sessionId !== selection.sessionId ||
        desired?.tabId !== selection.tabId ||
        desired?.noteDelta !== selection.noteDelta;
      desired = { ...selection };
      paused = false;
      if (!port) {
        cancel(reconnect);
        reconnect = null;
        open();
      } else if (changed) subscribe();
    }
    function pause() {
      paused = true;
      cancel(reconnect);
      reconnect = null;
      drop(false);
    }
    return Object.freeze({ watch, pause });
  }
  root.MinutesPanelChannel = Object.freeze({
    NAME,
    validWatch,
    createHub,
    createClient,
  });
})(typeof self !== "undefined" ? self : globalThis);
