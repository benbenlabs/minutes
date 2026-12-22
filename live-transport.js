/* Trusted worker exchanges a vault credential. Only a short-lived credential
 * reaches the offscreen socket. Importing this module performs no I/O. */
(function (root) {
  "use strict";
  const OPENAI_MODEL = "gpt-live-transcribe";
  const GEMINI_MODEL = "models/gemini-transcribe-live-1";
  const MAX_JSON = 64 * 1024;
  const MAX_TEXT = 8192;
  const OPENAI_AUTH = "https://api.openai.com/v1/realtime/client_secrets";
  const GEMINI_AUTH =
    "https://generativelanguage.googleapis.com/v1beta/auth_tokens";
  const OPENAI_SOCKET = "wss://api.openai.com/v1/realtime?intent=transcription";
  const GEMINI_SOCKET =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
  const failures = new WeakSet();

  function failure(code) {
    const error = Object.assign(new Error(code), { code });
    failures.add(error);
    return error;
  }

  function configuration(provider, terms) {
    if (
      !Array.isArray(terms) ||
      terms.length > 100 ||
      terms.some(
        (term) =>
          typeof term !== "string" ||
          !term.trim() ||
          term.length > 64 ||
          /[<>\r\n]/.test(term),
      )
    )
      throw failure("protocol");
    if (provider === "openai")
      return {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            transcription: {
              model: OPENAI_MODEL,
              ...(terms.length && { keywords: terms }),
            },
            turn_detection: null,
          },
        },
      };
    if (provider === "gemini")
      return {
        model: GEMINI_MODEL,
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: {
          mode: "VERBATIM",
          languageCodes: [],
          ...(terms.length && { customVocabulary: terms }),
        },
      };
    throw failure("protocol");
  }

  function confirmOpenAI(session) {
    const input = session?.audio?.input;
    if (
      session?.type !== "transcription" ||
      input?.transcription?.model !== OPENAI_MODEL ||
      input.turn_detection != null ||
      (input.format &&
        (input.format.rate !== 24000 || input.format.type !== "audio/pcm"))
    ) {
      throw failure("protocol");
    }
  }

  function validateToken(provider, { token, expiresAt }) {
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now() ||
      typeof token !== "string" ||
      token.length > 8192 ||
      !(
        provider === "openai" ? /^ek_[A-Za-z0-9_.-]+$/ : /^auth_tokens\/[!-~]+$/
      ).test(token)
    ) {
      throw failure("auth");
    }
  }

  async function readCredential(response, endpoint, signal) {
    if (response.redirected || (response.url && response.url !== endpoint))
      throw failure("protocol");
    if (!response.ok)
      throw failure(
        response.status === 429
          ? "rate"
          : [401, 403].includes(response.status)
            ? "auth"
            : "provider",
      );
    if (
      !response.body ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers.get("content-type") || "",
      ) ||
      Number(response.headers.get("content-length")) > MAX_JSON
    )
      throw failure("protocol");
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let value = "",
      bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (signal.aborted) throw failure("interrupted");
      if (part.done) return JSON.parse(value + decoder.decode());
      bytes += part.value.byteLength;
      if (bytes > MAX_JSON) throw failure("protocol");
      value += decoder.decode(part.value, { stream: true });
    }
  }

  async function authorize({ provider, key, terms = [], signal }) {
    const setup = configuration(provider, terms);
    const openai = provider === "openai";
    if (
      typeof key !== "string" ||
      !/^[!-~]{16,512}$/.test(key) ||
      key.startsWith("sk-or-") ||
      key.startsWith("sk-") !== openai
    )
      throw failure("auth");
    if (signal?.aborted) throw failure("interrupted");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 10000);
    const now = Date.now();
    const endpoint = openai ? OPENAI_AUTH : GEMINI_AUTH;
    try {
      const response = await root.fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          ...(openai
            ? { Authorization: "Bearer " + key }
            : { "x-goog-api-key": key }),
        },
        body: JSON.stringify(
          openai
            ? {
                session: setup,
                expires_after: { anchor: "created_at", seconds: 60 },
              }
            : {
                uses: 1,
                expireTime: new Date(now + 600000).toISOString(),
                newSessionExpireTime: new Date(now + 60000).toISOString(),
                bidiGenerateContentSetup: setup,
              },
        ),
      });
      const result = await readCredential(
        response,
        endpoint,
        controller.signal,
      );
      if (controller.signal.aborted) throw failure("interrupted");
      if (openai) confirmOpenAI(result.session);
      const auth = openai
        ? { token: result.value, expiresAt: result.expires_at * 1000 }
        : { token: result.name, expiresAt: now + 60000 };
      validateToken(provider, auth);
      if (auth.token.includes(key)) throw failure("auth");
      return auth;
    } catch (error) {
      if (controller.signal.aborted)
        throw failure(signal?.aborted ? "interrupted" : "timeout");
      throw failures.has(error) ? error : failure("provider");
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      controller.abort();
    }
  }

  async function test({ provider, key, signal }) {
    await authorize({ provider, key, signal });
    return true;
  }

  // The service does not supply reliable word offsets. Keep local voice
  // intervals separate from completion arrival, which can be out of order.
  function transcript(openai, prefix, emit) {
    const commits = [];
    const windows = new Map();
    const items = new Map();
    const partials = new Set();
    const seen = new Set();
    let serial = 0,
      current,
      recent,
      start = 0,
      voice = 0,
      last = 0;
    let frames = 0,
      speechFrames = 0;

    function frame(buffer, at) {
      const view = new DataView(buffer);
      let energy = 0;
      for (let i = 0; i < view.byteLength; i += 2) {
        const sample = view.getInt16(i, true) / 32768;
        energy += sample * sample;
      }
      const speaking = energy / (view.byteLength / 2) >= 0.004 ** 2;
      frames++;
      last = at;
      if (speaking) {
        if (!start) start = at - 100;
        voice = at;
        speechFrames++;
      }
      if (!openai) {
        if (speechFrames > 600) throw failure("timeout");
        return false;
      }
      if (
        commits[0]?.at + 20000 < at ||
        commits.length >= 16 ||
        windows.size >= 32 ||
        windows.values().next().value?.at + 30000 < at
      ) {
        throw failure("timeout");
      }
      if (frames < 150 && !(start && at - voice >= 600)) return false;
      commits.push({
        startMs: start || at - frames * 100,
        endMs: voice || at,
        spoken: Boolean(voice),
        at,
      });
      frames = start = voice = speechFrames = 0;
      return true;
    }

    function publish(item, value, final, interval) {
      if (typeof value !== "string" || value.length > MAX_TEXT)
        throw failure("protocol");
      if (item.done) return;
      item.done = final;
      item.text = value;
      if (value.trim()) {
        const startMs = interval?.startMs ?? item.startMs;
        emit({
          type: final ? "final" : "partial",
          text: value,
          eventId: item.id,
          startMs,
          endMs: Math.max(
            startMs,
            interval?.endMs ?? (voice || last || Date.now()),
          ),
        });
      } else if (final && (item.previewed || interval?.spoken)) {
        emit({ type: "gap", code: "unconfirmed", eventId: item.id });
      }
      if (!final && value.trim()) item.previewed = true;
      if (final) item.text = "";
    }

    function createItem() {
      return {
        id: prefix + ":" + ++serial,
        text: "",
        startMs: start || last || Date.now(),
      };
    }

    function receive(event) {
      const eventId = event.event_id ?? event.eventId;
      if (typeof eventId === "string" && eventId.length <= 256) {
        if (seen.has(eventId)) return;
        if (seen.size >= 2048) seen.delete(seen.values().next().value);
        seen.add(eventId);
      }
      if (!openai) {
        const content = event.serverContent;
        const interim = content?.interimInputTranscription;
        const final = content?.inputTranscription;
        if (interim) {
          current ??= createItem();
          publish(current, interim.text ?? "", false, null);
        }
        if (final) {
          // A repeated sentence in a subsequent audio interval is valid.
          if (!current && recent?.at === last && recent?.text === final.text)
            return;
          // A voiced interval may end without any interim text. Silence
          // alone is not evidence that a remark was lost.
          publish(current || createItem(), final.text ?? "", true, {
            spoken: speechFrames > 0,
          });
          recent = { at: last, text: final.text };
          current = null;
          frames = start = voice = speechFrames = 0;
        }
        return;
      }
      const base = "conversation.item.input_audio_transcription.";
      const id = event.item_id;
      if (
        event.type !== "input_audio_buffer.committed" &&
        !event.type?.startsWith(base)
      )
        return;
      if (
        typeof id !== "string" ||
        !id ||
        id.length > 256 ||
        (event.content_index ?? 0) !== 0
      )
        throw failure("protocol");
      if (event.type === "input_audio_buffer.committed") {
        if (windows.has(id) || items.get(id)?.acknowledged) return;
        const window = commits.shift();
        if (!window) throw failure("protocol");
        if (!items.get(id)?.done) windows.set(id, window);
        const item = items.get(id) || createItem();
        item.acknowledged = true;
        items.set(id, item);
        return;
      }
      if (items.size >= 8192) throw failure("protocol");
      const item = items.get(id) || createItem();
      if (item.done) return;
      items.set(id, item);
      if (event.type === base + "delta") {
        partials.add(id);
        if (partials.size > 32) throw failure("protocol");
        if (typeof event.delta !== "string") throw failure("protocol");
        publish(
          item,
          item.text + event.delta,
          false,
          windows.get(id) || commits[0],
        );
      } else if (event.type === base + "completed") {
        partials.delete(id);
        publish(item, event.transcript, true, windows.get(id) || commits[0]);
        windows.delete(id);
      } else if (event.type === base + "failed") {
        partials.delete(id);
        item.done = true;
        item.text = "";
        windows.delete(id);
        emit({ type: "gap", code: "unconfirmed", eventId: item.id });
      }
    }
    return { frame, receive };
  }

  function connect({ provider, auth, terms, prefix, emit, active }) {
    const setup = configuration(provider, terms);
    validateToken(provider, auth);
    const openai = provider === "openai";
    const turns = transcript(openai, prefix, emit);
    const socket = openai
      ? new WebSocket(OPENAI_SOCKET, [
          "realtime",
          "openai-insecure-api-key." + auth.token,
        ])
      : new WebSocket(
          GEMINI_SOCKET + "?access_token=" + encodeURIComponent(auth.token),
        );
    // Both text frames and UTF-8 binary JSON frames are delivered in order.
    socket.binaryType = "arraybuffer";
    let closed = false,
      ready = false;
    function close() {
      if (closed) return;
      closed = true;
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try {
        socket.close();
      } catch {}
    }
    function fail(code) {
      if (closed) return;
      close();
      emit({ type: "error", code });
    }
    function guarded(action) {
      if (closed || !active()) return;
      try {
        action();
      } catch (error) {
        fail(failures.has(error) ? error.code : "protocol");
      }
    }
    function send(payload) {
      if (socket.readyState !== 1) throw failure("disconnected");
      const message = JSON.stringify(payload);
      if (socket.bufferedAmount + message.length > 32768)
        throw failure("backpressure");
      socket.send(message);
    }
    function append(buffer) {
      guarded(() => {
        if (
          !ready ||
          !(buffer instanceof ArrayBuffer) ||
          buffer.byteLength !== (openai ? 4800 : 3200)
        )
          throw failure("protocol");
        const commit = turns.frame(buffer, Date.now());
        const data = btoa(String.fromCharCode(...new Uint8Array(buffer)));
        send(
          openai
            ? { type: "input_audio_buffer.append", audio: data }
            : {
                realtimeInput: {
                  audio: { data, mimeType: "audio/pcm;rate=16000" },
                },
              },
        );
        if (commit) send({ type: "input_audio_buffer.commit" });
      });
    }
    socket.onopen = () =>
      guarded(() =>
        send(openai ? { type: "session.update", session: setup } : { setup }),
      );
    socket.onerror = socket.onclose = () => fail("disconnected");
    socket.onmessage = ({ data }) =>
      guarded(() => {
        if (
          (typeof data === "string" ? data.length : data.byteLength) > MAX_JSON
        )
          throw failure("protocol");
        const event = JSON.parse(
          typeof data === "string"
            ? data
            : new TextDecoder("utf-8", { fatal: true }).decode(data),
        );
        if (event.error || event.type === "error") {
          const code = event.error?.code;
          throw failure(
            code === 429 || code === "rate_limit_exceeded"
              ? "rate"
              : "provider",
          );
        }
        if (event.goAway) throw failure("disconnected");
        if (!ready) {
          if (openai) {
            if (event.type !== "session.updated") return;
            confirmOpenAI(event.session);
          } else if (!event.setupComplete) return;
          ready = true;
          emit({ type: "ready" });
        } else turns.receive(event);
      });
    return { close, append };
  }

  /** @type {any} */ (root).MinutesLiveTransport = Object.freeze({
    authorize,
    test,
    connect,
  });
})(typeof self !== "undefined" ? self : globalThis);
