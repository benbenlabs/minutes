/* Trusted private RPC integration. Never loaded by a page or Teams collector. */
(function (root) {
  "use strict";
  const PREFIX = "ai:";
  const V = /** @type {any} */ (root).MinutesSlideVisionCore;
  const ORIGIN = "https://openrouter.ai/*";
  const shapes = {
    "ai:status": [],
    "ai:models": [],
    "ai:cancel": [],
    "ai:key": ["requestId", "key"],
    "ai:oauth": ["requestId"],
    "ai:disconnect": ["requestId"],
    "ai:generate": [
      "requestId",
      "model",
      "text",
      "confirmed",
      "sessionId",
      "limit",
      "cost",
    ],
  };
  function failure(code) {
    const messages = {
      "untrusted-sender":
        "Only the active Minutes panel can use AI connections.",
      "invalid-message": "This AI request is invalid. Nothing was sent.",
      "ai-replayed":
        "This AI request was already attempted. Check OpenRouter activity before explicitly starting a new request.",
      "ai-access":
        "Unlock the vault and allow the OpenRouter connection before trying again.",
    };
    return Object.assign(new Error(messages[code]), { code, retryable: false });
  }
  function validate(message) {
    const visual =
      message?.type === "ai:generate" && Object.hasOwn(message, "pictures");
    const fields = visual
      ? [
          ...shapes["ai:generate"],
          "visualConsent",
          "pictures",
          "slideIds",
          "slideRevisions",
          "projectId",
        ]
      : message?.type === "ai:cancel" && Object.hasOwn(message, "target")
        ? ["target"]
        : Object.hasOwn(shapes, message?.type)
          ? shapes[message.type]
          : null;
    if (
      !fields ||
      message.version !== 2 ||
      Object.keys(message).length !== fields.length + 2 ||
      !fields.every((field) => Object.hasOwn(message, field)) ||
      (visual && !V?.validRequest(message)) ||
      new TextEncoder().encode(JSON.stringify(message)).byteLength >
        (visual ? V.MAX_ENCODED + 128 * 1024 : 128 * 1024)
    )
      throw failure("invalid-message");
    if (
      ["requestId", "target"].some(
        (k) =>
          fields.includes(k) &&
          (typeof message[k] !== "string" ||
            !/^[A-Za-z0-9_-]{16,80}$/.test(message[k])),
      )
    )
      throw failure("invalid-message");
    if (
      message.type === "ai:key" &&
      (typeof message.key !== "string" ||
        !/^sk-or-v1-[A-Za-z0-9_-]{16,256}$/.test(message.key))
    )
      throw failure("invalid-message");
    if (
      message.type === "ai:generate" &&
      (message.confirmed !== true ||
        typeof message.sessionId !== "string" ||
        !message.sessionId ||
        message.sessionId.length > 256 ||
        !Number.isFinite(message.limit) ||
        message.limit <= 0 ||
        !Number.isFinite(message.cost) ||
        message.cost <= 0 ||
        typeof message.text !== "string" ||
        !message.text.trim() ||
        message.text.length > root.MinutesOpenRouter.MAX_INPUT ||
        typeof message.model !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(message.model))
    )
      throw failure("invalid-message");
  }
  /** @param {{chrome:any,vault:any,requireAccess:()=>Promise<any>,isPreparing:()=>boolean,isPanel:(sender:any)=>boolean,clientForId:(id:string)=>Promise<any>,reserve:(sessionId:string,cost:number,scope:string,signal:AbortSignal)=>Promise<any>,verifySlides:(sessionId:string,projectId:string|null,ids:string[],signal:AbortSignal,revisions:string[])=>Promise<boolean>,fetchImpl?:typeof fetch}} options */
  function createWorker(options) {
    const api = options.chrome;
    const seen = new Set();
    // Priced catalogues are scoped to a single live panel and connection.
    // After worker retirement, fail closed until a fresh explicit listing.
    const catalogues = new Map();
    const ttl = 15 * 60 * 1000;
    function invalidate() {
      catalogues.clear();
      service.invalidate();
    }
    async function reserve(message, scope, signal) {
      const catalogue = catalogues.get(scope);
      const model = catalogue?.models.find((item) => item.id === message.model);
      const pictures = message.pictures;
      const amount =
        model &&
        (pictures
          ? V.estimate(message.text, pictures.length, model)
          : /** @type {any} */ (root).MinutesLiveAnalysis.estimate(
              message.text,
              model,
            ));
      if (
        !amount ||
        message.cost !== amount ||
        Date.now() < catalogue.at ||
        Date.now() - catalogue.at >= ttl
      )
        throw failure("ai-price");
      if (amount > message.limit) throw failure("ai-budget");
      async function checkSlides() {
        if (!pictures) return;
        try {
          if (
            (await options.verifySlides(
              message.sessionId,
              message.projectId,
              message.slideIds,
              signal,
              message.slideRevisions,
            )) !== true
          )
            throw failure("ai-input");
        } catch {
          throw failure("ai-input");
        }
      }
      if (pictures) {
        try {
          await V.verifyPixels(pictures, signal);
        } catch {
          throw failure("ai-input");
        }
        await checkSlides();
      }
      let budget;
      try {
        budget = await options.reserve(
          message.sessionId,
          amount,
          scope,
          signal,
        );
        if (!budget) throw failure("ai-budget");
      } catch {
        throw failure("ai-budget");
      }
      await checkSlides();
      return { budget, ...(pictures ? { vision: { pictures, model } } : {}) };
    }
    async function live(scope) {
      if (typeof scope !== "string" || !scope)
        throw failure("untrusted-sender");
      let client;
      try {
        client = await options.clientForId(scope);
      } catch {
        throw failure("untrusted-sender");
      }
      if (
        !client ||
        client.id !== scope ||
        client.type !== "window" ||
        client.frameType !== "top-level" ||
        !options.isPanel({ id: api.runtime.id, url: client.url })
      )
        throw failure("untrusted-sender");
    }
    const client = /** @type {any} */ (root).MinutesOpenRouter.createClient({
      // Key, catalogue and OAuth replies stay below Chrome's 30-second fetch
      // response deadline. Generation streams its reply, so its headers arrive
      // at once and the whole reply may take up to two minutes; the request
      // handler keeps the worker alive meanwhile. A killed worker or lost reply
      // must never trigger an auto-resend.
      timeoutMs: 25000,
      generateTimeoutMs: 120000,
      fetchImpl:
        options.fetchImpl || ((input, init) => root.fetch(input, init)),
    });
    const service = /** @type {any} */ (root).MinutesAIService.createService({
      vault: options.vault,
      client,
      authorize: async (network, scope) => {
        // Restore persisted lock intent before trusting the in-memory barrier,
        // including the first request after worker replacement.
        await options.requireAccess();
        if (options.isPreparing()) throw failure("ai-access");
        await live(scope);
        if (
          network &&
          !(await api.permissions?.contains({ origins: [ORIGIN] }))
        )
          throw failure("ai-access");
        if (options.isPreparing()) throw failure("ai-access");
      },
      redirectOrigin: () => api.identity.getRedirectURL(),
      launchOAuth: async (url) => {
        if (
          !(await api.permissions?.contains({
            permissions: ["identity"],
            origins: [ORIGIN],
          }))
        )
          throw failure("ai-access");
        return api.identity.launchWebAuthFlow({ url, interactive: true });
      },
    });
    // Synchronous listener registration. Permission loss revokes in-flight
    // work, not meetings or stored credentials. Disconnect deletes credentials.
    api.permissions?.onRemoved.addListener(invalidate);
    return Object.freeze({
      invalidate,
      async handle(message, sender) {
        if (
          !options.isPanel(sender) ||
          sender.frameId !== 0 ||
          sender.documentLifecycle !== "active" ||
          !sender.webClientId
        )
          throw failure("untrusted-sender");
        validate(message);
        const scope = sender.webClientId;
        await live(scope);
        if (
          message.type === "ai:oauth" &&
          !(await api.permissions?.contains({
            permissions: ["identity"],
            origins: [ORIGIN],
          }))
        )
          throw failure("ai-access");
        if (message.requestId || message.target) {
          // A cancel can reach a waking worker before the much larger
          // image message. Retire that token as well as aborting any fetch.
          const token = `${scope}:${message.requestId || message.target}`;
          if (message.requestId && seen.has(token))
            throw failure("ai-replayed");
          seen.add(token);
          // Bounded replay memory, not a durable billing/idempotency guarantee.
          if (seen.size > 256) seen.delete(seen.values().next().value);
        }
        if (message.type === "ai:status") return service.status(scope);
        if (message.type === "ai:models") {
          const result = await service.models(scope);
          catalogues.set(scope, { models: result.models, at: Date.now() });
          if (catalogues.size > 8)
            catalogues.delete(catalogues.keys().next().value);
          return result;
        }
        if (message.type === "ai:cancel")
          return service.cancel(scope, message.target);
        if (["ai:key", "ai:oauth", "ai:disconnect"].includes(message.type))
          catalogues.clear();
        if (message.type === "ai:key")
          return service.connectKey(message.key, scope);
        if (message.type === "ai:oauth") return service.connectOAuth(scope);
        if (message.type === "ai:disconnect") return service.disconnect(scope);
        // Reading a long streamed reply makes no extension API calls, so the
        // idle timer would retire the worker mid-reply. Chrome documents a
        // cheap API call as the way to reset it; this never resends anything.
        const keepAlive = setInterval(() => {
          try {
            void Promise.resolve(api.runtime?.getPlatformInfo?.()).catch(
              () => undefined,
            );
          } catch {
            /* A missing API only loses the keepalive. */
          }
        }, 20000);
        try {
          return await service.generate(message, scope, (signal) =>
            reserve(message, scope, signal),
          );
        } finally {
          clearInterval(keepAlive);
        }
      },
    });
  }
  /** @type {any} */ (root).MinutesAIWorker = Object.freeze({
    createWorker,
    PREFIX,
  });
})(typeof self !== "undefined" ? self : globalThis);
