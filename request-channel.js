/* Private extension-page RPC. No runtime broadcast, secrets, retries or storage. */
(function (root) {
  "use strict";
  const TYPE = "request:dispatch";
  const MAX_BYTES = 8 * 1024 * 1024;
  // A complete, source-verified restore can legitimately exceed 30 seconds.
  // These bounded operations keep a finite deadline below MV3's five-minute
  // event budget. This is not a worker keepalive or permission to replay a job.
  const BACKUP_JOBS = new Set([
    "project:plan",
    "project:check",
    "project:publish",
    "project:verified",
    "project:review-get",
    "project:assign",
    "project:preview",
    "archive:source:commit",
    "archive:source:preview",
    "archive:source:restore",
    "archive:evidence:commit",
    "archive:evidence:restore",
    "archive:evidence:preview",
    "archive:evidence:export",
    "archive:export-encrypted",
    "archive:export-json",
  ]);
  const encoder = new TextEncoder();
  function unavailable() {
    return Object.assign(new Error("The private response was not confirmed."), {
      code: "extension-unavailable",
    });
  }
  function encode(message) {
    const payload = JSON.stringify(message);
    if (
      typeof payload !== "string" ||
      encoder.encode(payload).byteLength >
        MAX_BYTES + (message?.type === "project:put" ? 4096 : 0)
    )
      throw new Error("Request exceeds the private channel safety limit.");
    return payload;
  }
  function createClient(options) {
    const pending = new Set();
    const schedule = options.schedule || setTimeout;
    const cancel = options.cancel || clearTimeout;
    let closed = false;
    function request(message) {
      return new Promise((resolve, reject) => {
        if (closed || pending.size >= 64) return reject(unavailable());
        let channel,
          timer,
          finished = false;
        let stopWatching = () => {};
        function finish(error, result) {
          if (finished) return;
          finished = true;
          cancel(timer);
          stopWatching();
          pending.delete(abort);
          channel?.port1.close();
          channel?.port2.close();
          if (error) reject(error);
          else resolve(result);
        }
        const abort = () => finish(unavailable());
        pending.add(abort);
        timer = schedule(
          abort,
          options.timeoutMs ||
            (message?.type === "ai:oauth"
              ? 180_000
              : message?.type === "ai:generate"
                ? 150_000 // streamed reply: 120 s in the worker plus slack
                : BACKUP_JOBS.has(message?.type)
                  ? 120_000
                  : 30_000),
        );
        // JSON retains the previous wire semantics; arbitrary structured-clone
        // types never enter the mutation router. Encode before async lookup so
        // the caller cannot change the in-flight operation behind its preview.
        let payload;
        try {
          payload = encode(message);
        } catch (error) {
          finish(error);
          return;
        }
        Promise.resolve()
          .then(() => options.registration())
          .then((registration) => {
            if (finished) return;
            const worker = registration?.active;
            if (!worker || worker.scriptURL !== options.workerURL)
              throw unavailable();
            function sendWhenActive() {
              if (finished || worker.state === "activating") return;
              stopWatching();
              try {
                if (worker.state !== "activated") throw unavailable();
                channel = options.channel();
                channel.port1.onmessage = (event) => finish(null, event.data);
                channel.port1.onmessageerror = abort;
                // A transferred MessagePort has exactly the caller and worker
                // as endpoints. A runtime.Port can have multiple receivers.
                worker.postMessage({ type: TYPE, version: 2, payload }, [
                  channel.port2,
                ]);
              } catch (error) {
                finish(error);
              }
            }
            if (worker.state === "activating") {
              worker.addEventListener("statechange", sendWhenActive);
              stopWatching = () =>
                worker.removeEventListener("statechange", sendWhenActive);
            }
            sendWhenActive();
          })
          .catch((error) => finish(error));
      });
    }
    function close() {
      closed = true;
      for (const abort of [...pending]) abort();
    }
    return Object.freeze({ request, close });
  }
  function createHandler(options) {
    return function handle(event) {
      if (event.data?.type !== TYPE) return;
      const work = (async () => {
        const ports = event.ports || [];
        if (ports.length !== 1) {
          for (const port of ports) port.close();
          return;
        }
        const port = ports[0];
        try {
          const wire = event.data;
          const bytes =
            typeof wire.payload === "string"
              ? encoder.encode(wire.payload).byteLength
              : Infinity;
          if (
            wire.version !== 2 ||
            Object.keys(wire).length !== 3 ||
            typeof wire.payload !== "string" ||
            bytes > MAX_BYTES + 4096
          )
            throw Object.assign(
              new Error("Invalid private request envelope."),
              { code: "invalid-message" },
            );
          const message = JSON.parse(wire.payload);
          if (message?.type !== "project:put" && bytes > MAX_BYTES)
            throw Object.assign(
              new Error("Invalid private request envelope."),
              { code: "invalid-message" },
            );
          const sender = await options.sender(event);
          const response = await options.dispatch(message, sender);
          port.postMessage(response);
        } catch (error) {
          try {
            port.postMessage(options.failure(error));
          } catch {
            /* The caller may already have closed. */
          }
        } finally {
          port.close();
        }
      })();
      // Register synchronously; waitUntil keeps this particular request alive,
      // not a periodic keepalive. A lost reply must not replay a mutation.
      event.waitUntil(work);
    };
  }
  async function webSender(event, options) {
    const origin = `chrome-extension://${options.extensionId}`;
    const source = event.source;
    const deny = () => {
      throw Object.assign(new Error("Untrusted private request source."), {
        code: "untrusted-sender",
      });
    };
    if (
      event.origin !== origin ||
      !source ||
      typeof source.id !== "string" ||
      source.type !== "window" ||
      source.frameType !== "top-level"
    )
      deny();
    const client = await options.client(source.id);
    if (
      !client ||
      client.id !== source.id ||
      client.url !== source.url ||
      client.type !== "window" ||
      client.frameType !== "top-level"
    )
      deny();
    const url = new URL(client.url);
    if (
      `${url.protocol}//${url.host}` !== origin ||
      !["/panel.html", "/vault.html"].includes(url.pathname)
    )
      deny();
    // Web Client IDs differ from Chrome documentIds. Do not pretend otherwise:
    // the metadata-only lock acknowledgement stays on Chrome's original path.
    return {
      id: options.extensionId,
      webClientId: client.id,
      url: client.url,
      origin,
      frameId: 0,
      documentLifecycle: "active",
    };
  }
  let client;
  function request(message) {
    if (!client) {
      client = createClient({
        // A page can open during initial installation, before active exists.
        // ready waits for activation; the request deadline still bounds waiting.
        registration: () => navigator.serviceWorker.ready,
        workerURL: chrome.runtime.getURL("background.js"),
        channel: () => new MessageChannel(),
      });
      root.addEventListener("pagehide", () => client.close(), { once: true });
    }
    return client.request(message);
  }
  root.MinutesRequestChannel = Object.freeze({
    TYPE,
    MAX_BYTES,
    createClient,
    createHandler,
    webSender,
    request,
  });
})(typeof self !== "undefined" ? self : globalThis);
