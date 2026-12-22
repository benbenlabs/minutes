/* Optional trusted-worker adapter. No requests or storage at module load. */
(function (root) {
  "use strict";
  const ORIGIN = "https://openrouter.ai";
  // About 128k tokens. Generation streams its reply (see generate) so the
  // response headers arrive inside Chrome's 30-second worker fetch deadline.
  const V = /** @type {any} */ (root).MinutesSlideVisionCore;
  const MAX_INPUT = 512000;
  const MAX_RESPONSE_BYTES = 1024 * 1024;
  const MAX_OUTPUT_TOKENS = 1024;
  const OAUTH_LIFETIME = 10 * 60 * 1000;
  const safeErrors = new WeakSet();

  function failure(code) {
    const messages = {
      "ai-input":
        "Review the selected model and text before sending. Nothing was sent.",
      "ai-consent":
        "Confirm the exact text and recipient before sending. Nothing was sent.",
      "ai-key": "Use an OpenRouter API key, not a password or management key.",
      "ai-auth":
        "OpenRouter rejected this connection. Check or reconnect your key.",
      "ai-credit":
        "OpenRouter reports insufficient credits. Check your account before trying again.",
      "ai-rate":
        "OpenRouter is limiting requests. Nothing will retry automatically.",
      "ai-provider":
        "OpenRouter did not complete this request. Check its activity before retrying.",
      "ai-unconfirmed":
        "The response could not be confirmed. A sent request may still be billed. Check OpenRouter activity before retrying.",
      "ai-response":
        "The provider response could not be safely read. Check OpenRouter activity before retrying.",
      "ai-oauth":
        "This connection attempt expired, was cancelled, or did not match. Start Connect OpenRouter again.",
    };
    const error = Object.assign(
      new Error(messages[code] || messages["ai-response"]),
      {
        code,
        retryable: false,
      },
    );
    safeErrors.add(error);
    return error;
  }
  function keyValue(value) {
    if (
      typeof value !== "string" ||
      !/^sk-or-v1-[A-Za-z0-9_-]{16,256}$/.test(value)
    )
      throw failure("ai-key");
    return value;
  }
  function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
  }
  function object(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  /**
   * Caller supplies fetch only in trusted worker code. No storage or permission
   * decisions live here; the integration must authorize every invocation.
   * @param {{fetchImpl?: typeof fetch, cryptoImpl?: Crypto, now?: ()=>number, timeoutMs?:number, generateTimeoutMs?:number}} options
   */
  function createClient(options = {}) {
    const fetchImpl = options.fetchImpl || root.fetch.bind(root);
    const cryptoImpl = options.cryptoImpl || root.crypto;
    const now = options.now || Date.now;
    const timeoutMs = options.timeoutMs ?? 45000;
    // Generation streams, so this bounds the whole reply, not header arrival.
    const generateTimeoutMs = options.generateTimeoutMs ?? timeoutMs;
    for (const value of [timeoutMs, generateTimeoutMs])
      if (!Number.isInteger(value) || value < 1 || value > 240000)
        throw failure("ai-input");

    /**
     * @param {string} endpoint @param {RequestInit} init @param {number} limit
     * @param {{stream?:boolean,timeoutMs?:number}} [mode] stream expects
     * text/event-stream and returns the raw body; otherwise parsed JSON.
     */
    async function request(endpoint, init, limit, mode = {}) {
      // Fixed endpoints only; caller cannot supply a URL, redirect or referrer.
      if (
        ![
          "/api/v1/key",
          "/api/v1/models",
          "/api/v1/auth/keys",
          "/api/v1/chat/completions",
        ].includes(endpoint)
      )
        throw failure("ai-input");
      const controller = new AbortController();
      const upstream = init.signal;
      const abort = () => controller.abort();
      if (upstream?.aborted) throw failure("ai-unconfirmed");
      upstream?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, mode.timeoutMs || timeoutMs);
      const type = mode.stream
        ? /^text\/event-stream(?:\s*;|$)/i
        : /^application\/json(?:\s*;|$)/i;
      let reader;
      try {
        const response = await fetchImpl(ORIGIN + endpoint, {
          ...init,
          signal: controller.signal,
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
        });
        if (controller.signal.aborted) throw failure("ai-unconfirmed");
        if (
          response.redirected ||
          (response.url && response.url !== ORIGIN + endpoint)
        )
          throw failure("ai-response");
        if (!response.ok) {
          // Never display arbitrary provider bodies: they can echo private text.
          throw failure(
            response.status === 401 || response.status === 403
              ? "ai-auth"
              : response.status === 402
                ? "ai-credit"
                : response.status === 429
                  ? "ai-rate"
                  : "ai-provider",
          );
        }
        if (
          !type.test(response.headers.get("content-type") || "") ||
          Number(response.headers.get("content-length")) > limit ||
          !response.body
        )
          throw failure("ai-response");
        reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let length = 0,
          text = "";
        while (true) {
          const part = await reader.read();
          if (controller.signal.aborted) throw failure("ai-unconfirmed");
          if (part.done) break;
          length += part.value.byteLength;
          if (length > limit) throw failure("ai-response");
          text += decoder.decode(part.value, { stream: true });
        }
        text += decoder.decode();
        return mode.stream ? text : JSON.parse(text);
      } catch (error) {
        if (safeErrors.has(error)) throw error;
        throw failure(
          controller.signal.aborted ? "ai-unconfirmed" : "ai-response",
        );
      } finally {
        clearTimeout(timer);
        upstream?.removeEventListener("abort", abort);
        if (reader) {
          try {
            await reader.cancel();
          } catch {
            /* Preserve the safe primary error. */
          }
        }
        controller.abort();
      }
    }

    /** @param {string} key @param {AbortSignal} [signal] */
    async function validateKey(key, signal) {
      const response = await request(
        "/api/v1/key",
        {
          method: "GET",
          headers: { Authorization: `Bearer ${keyValue(key)}` },
          signal,
        },
        32768,
      );
      const data = response?.data;
      if (
        !object(data) ||
        data.is_management_key !== false ||
        data.is_provisioning_key === true
      )
        throw failure("ai-key");
      const amount = (value) =>
        value === null
          ? null
          : typeof value === "number" && Number.isFinite(value) && value >= 0
            ? value
            : undefined;
      const limit = amount(data.limit),
        remaining = amount(data.limit_remaining);
      if (limit === undefined || remaining === undefined)
        throw failure("ai-response");
      // Only explicit safe fields, never the provider's label/echoed key/profile.
      return { limit, remaining };
    }

    /**
     * The integration passes chrome.identity.getRedirectURL() as the origin.
     * A random callback path binds this attempt without relying on undocumented
     * provider handling of a `state` parameter. PKCE is always S256.
     * @param {string} redirectOrigin
     */
    async function beginOAuth(redirectOrigin) {
      if (!/^https:\/\/[a-p]{32}\.chromiumapp\.org\/$/.test(redirectOrigin))
        throw failure("ai-oauth");
      let verifier = base64url(cryptoImpl.getRandomValues(new Uint8Array(32)));
      const nonce = base64url(cryptoImpl.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(
        new Uint8Array(
          await cryptoImpl.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier),
          ),
        ),
      );
      const callback = new URL(`openrouter/${nonce}`, redirectOrigin);
      const authorization = new URL("/auth", ORIGIN);
      authorization.searchParams.set("callback_url", callback.href);
      authorization.searchParams.set("code_challenge", challenge);
      authorization.searchParams.set("code_challenge_method", "S256");
      authorization.searchParams.set("key_label", "Minutes");
      const createdAt = now();
      const controller = new AbortController();
      return Object.freeze({
        authorizationUrl: authorization.href,
        cancel() {
          verifier = "";
          controller.abort();
        },
        /** @param {string} returnedUrl */
        async complete(returnedUrl) {
          const secret = verifier;
          verifier = ""; // Consume before validation/await; never retry an exchange.
          if (
            !secret ||
            controller.signal.aborted ||
            now() < createdAt ||
            now() - createdAt >= OAUTH_LIFETIME
          )
            throw failure("ai-oauth");
          let returned;
          try {
            returned = new URL(returnedUrl);
          } catch {
            throw failure("ai-oauth");
          }
          const codes = returned.searchParams.getAll("code");
          let unexpectedParameter = false;
          returned.searchParams.forEach((_value, name) => {
            if (name !== "code") unexpectedParameter = true;
          });
          if (
            returned.origin !== callback.origin ||
            returned.pathname !== callback.pathname ||
            returned.hash ||
            returned.username ||
            returned.password ||
            unexpectedParameter ||
            codes.length !== 1 ||
            !/^[A-Za-z0-9._~-]{1,2048}$/.test(codes[0])
          )
            throw failure("ai-oauth");
          const response = await request(
            "/api/v1/auth/keys",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                code: codes[0],
                code_verifier: secret,
                code_challenge_method: "S256",
              }),
              signal: controller.signal,
            },
            32768,
          );
          if (controller.signal.aborted) throw failure("ai-oauth");
          return keyValue(response?.key);
        },
      });
    }

    /** Return bounded text-output models and verified image capabilities,
     * never arbitrary descriptions, URLs or provider response fields. */
    async function listModels(key, signal) {
      const response = await request(
        "/api/v1/models",
        {
          method: "GET",
          headers: { Authorization: `Bearer ${keyValue(key)}` },
          signal,
        },
        8 * 1024 * 1024,
      );
      if (
        response?.error ||
        !Array.isArray(response?.data) ||
        response.data.length > 5000
      )
        throw failure("ai-response");
      const models = new Map();
      const rate = (value) =>
        typeof value === "string" &&
        /^\d+(?:\.\d+)?$/.test(value) &&
        value.length <= 40 &&
        Number.isFinite(Number(value))
          ? value
          : null;
      for (const model of response.data) {
        if (
          !object(model) ||
          typeof model.id !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model.id) ||
          typeof model.name !== "string" ||
          !model.name.trim() ||
          model.name.length > 200 ||
          !Array.isArray(model.architecture?.input_modalities) ||
          !model.architecture.input_modalities.includes("text") ||
          !Array.isArray(model.architecture?.output_modalities) ||
          model.architecture.output_modalities.length !== 1 ||
          model.architecture.output_modalities[0] !== "text"
        )
          continue;
        models.set(model.id, {
          id: model.id,
          name: model.name,
          prompt: rate(model.pricing?.prompt),
          completion: rate(model.pricing?.completion),
          request: rate(model.pricing?.request),
          ...V?.visionDetails(model),
        });
      }
      return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * Server-sent events from the completions endpoint, read after the stream
     * has ended: `data:` JSON chunks carrying `choices[0].delta.content`, a
     * final `finish_reason`, optional `: OPENROUTER PROCESSING` comments and a
     * closing `data: [DONE]`. Other SSE fields are ignored; anything that is
     * not that shape is unsafe to show and fails closed.
     * @param {string} raw
     */
    function readStream(raw) {
      let text = "",
        finish = null,
        closed = false;
      for (const event of raw.split(/\r?\n\r?\n/)) {
        const data = [];
        for (const line of event.split(/\r?\n/))
          if (line.startsWith("data:"))
            data.push(line.slice(5).replace(/^ /, ""));
        if (!data.length) continue;
        if (closed) throw failure("ai-response");
        const payload = data.join("\n");
        if (payload.trim() === "[DONE]") {
          closed = true;
          continue;
        }
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          throw failure("ai-response");
        }
        if (!object(chunk)) throw failure("ai-response");
        if (chunk.error) throw failure("ai-provider");
        if (!Array.isArray(chunk.choices)) throw failure("ai-response");
        const choice = chunk.choices[0];
        if (choice === undefined) continue; // usage-only trailer
        if (!object(choice)) throw failure("ai-response");
        if (choice.error) throw failure("ai-provider");
        if (choice.delta != null) {
          if (!object(choice.delta)) throw failure("ai-response");
          if (choice.delta.content != null) {
            if (typeof choice.delta.content !== "string")
              throw failure("ai-response");
            text += choice.delta.content;
          }
        }
        if (choice.finish_reason != null) {
          if (typeof choice.finish_reason !== "string")
            throw failure("ai-response");
          finish = choice.finish_reason;
        }
      }
      return { text, finish };
    }

    /** @param {{key:string,model:string,text:string,confirmed:boolean,signal?:AbortSignal,vision?:{model:any,pictures:string[]}}} input */
    async function generate(input) {
      if (input?.confirmed !== true) throw failure("ai-consent");
      if (
        typeof input.model !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(input.model) ||
        typeof input.text !== "string" ||
        !input.text.trim() ||
        input.text.length > MAX_INPUT
      )
        throw failure("ai-input");
      // Only a worker-verified image approval can construct this envelope.
      // The provider never receives the meeting, project or saved image IDs.
      const visual = input.vision;
      if (
        visual &&
        (!V ||
          visual.model?.id !== input.model ||
          !Array.isArray(visual.pictures) ||
          !V.estimate(input.text, visual.pictures.length, visual.model) ||
          !visual.pictures.every(
            (p) =>
              typeof p === "string" && p.startsWith("data:image/png;base64,"),
          ))
      )
        throw failure("ai-input");
      const content = visual
        ? [
            { type: "text", text: input.text },
            ...visual.pictures.map((url) => ({
              type: "image_url",
              image_url: { url },
            })),
          ]
        : input.text;
      const raw = await request(
        "/api/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${keyValue(input.key)}`,
            "Content-Type": "application/json",
          },
          signal: input.signal,
          body: JSON.stringify({
            model: input.model,
            // The exact reviewed prompt; no hidden transcript or instructions.
            messages: [{ role: "user", content }],
            // Streaming returns headers at once, so a long prompt does not hit
            // Chrome's 30-second response deadline. Nothing is shown until the
            // whole reply has been read and checked.
            stream: true,
            max_tokens: MAX_OUTPUT_TOKENS,
            provider: {
              data_collection: "deny",
              zdr: true,
              allow_fallbacks: false,
              ...(visual ? V.route(visual.model) : {}),
            },
          }),
        },
        MAX_RESPONSE_BYTES,
        { stream: true, timeoutMs: generateTimeoutMs },
      );
      const reply = readStream(raw);
      if (!reply.text.trim() || !["stop", "length"].includes(reply.finish))
        throw failure("ai-response");
      return { text: reply.text, truncated: reply.finish === "length" };
    }
    return Object.freeze({ beginOAuth, validateKey, listModels, generate });
  }
  /** @type {any} */ (root).MinutesOpenRouter = Object.freeze({
    createClient,
    MAX_INPUT,
    MAX_OUTPUT_TOKENS,
  });
})(typeof self !== "undefined" ? self : globalThis);
