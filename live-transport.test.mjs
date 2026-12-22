import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";

const source = (name) =>
  readFileSync(new URL("./live-" + name + ".js", import.meta.url), "utf8");
const transport = source("transport"),
  offscreen = source("offscreen"),
  worklet = source("worklet");
const keys = {
  openai: "sk-local-example-0000",
  gemini: "local-example-google-0000",
};
const hints = ["CEQA", "PFOA", "µg/L", "IS/MND"];
const openai = {
  type: "transcription",
  audio: { input: { transcription: { model: "gpt-live-transcribe" } } },
};

function worker(fetch) {
  const self = { fetch };
  vm.runInNewContext(transport, {
    self,
    setTimeout,
    clearTimeout,
    AbortController,
    TextDecoder,
  });
  return self.MinutesLiveTransport;
}

test("no import traffic, bounded session credentials, fixed destinations and exact terms", async () => {
  const calls = [];
  const api = worker(async (url, init) => {
    calls.push({ url, init });
    return Response.json(
      url.includes("api.openai.com")
        ? {
            value: "ek_synthetic",
            expires_at: Math.floor(Date.now() / 1000) + 60,
            session: openai,
            ignored: keys.openai,
          }
        : { name: "auth_tokens/test", ignored: keys.gemini },
    );
  });
  assert.equal(calls.length, 0);
  for (const provider of ["openai", "gemini"]) {
    const key = keys[provider];
    const credential = await api.authorize({ key, provider, terms: hints });
    assert.deepEqual(Object.keys(credential).sort(), ["expiresAt", "token"]);
    assert.ok(!JSON.stringify(credential).includes(key));
    const { url, init } = calls.at(-1);
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.ok(!(url + init.body).includes(key));
    const body = JSON.parse(init.body);
    if (provider === "openai") {
      assert.equal(url, "https://api.openai.com/v1/realtime/client_secrets");
      assert.equal(init.headers.Authorization, "Bearer " + key);
      assert.equal(body.expires_after.seconds, 60);
      assert.equal(body.session.type, "transcription");
      assert.deepEqual(body.session.audio.input.transcription, {
        model: "gpt-live-transcribe",
        keywords: hints,
      });
      assert.equal(body.session.audio.input.turn_detection, null);
    } else {
      assert.equal(
        url,
        "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      );
      assert.equal(init.headers["x-goog-api-key"], key);
      assert.equal(body.uses, 1);
      assert.equal(Date.parse(body.newSessionExpireTime), credential.expiresAt);
      assert.deepEqual(body.bidiGenerateContentSetup, {
        model: "models/gemini-transcribe-live-1",
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: {
          mode: "VERBATIM",
          languageCodes: [],
          customVocabulary: hints,
        },
      });
    }
    assert.equal(await api.test({ provider, key, terms: hints }), true);
    assert.doesNotMatch(
      calls.at(-1).init.body,
      /CEQA|keywords|customVocabulary/,
    );
  }
  assert.equal(calls.length, 4);
});

test("both connection tests reject denied credentials, rate limits and malformed responses without exposing the reply", async () => {
  for (const [provider, key] of Object.entries(keys)) {
    for (const [status, code] of [
      [401, "auth"],
      [403, "auth"],
      [429, "rate"],
      [503, "provider"],
      [200, "protocol"],
    ]) {
      let requests = 0;
      const api = worker(() => {
        requests++;
        return new Response("private response " + key, { status });
      });
      await assert.rejects(api.test({ provider, key }), (error) => {
        assert.equal(error.code, code);
        assert.equal(error.message, code);
        assert.ok(!String(error.stack).includes(key));
        return true;
      });
      assert.equal(requests, 1);
    }
  }
});

test("reject unknown providers, wrong keys, oversized and invalid vocabulary before sending", async () => {
  let traffic = 0;
  const api = worker(() => traffic++);
  const args = { provider: "openai", key: keys.openai };
  for (const override of [
    { provider: "other" },
    { provider: "gemini" },
    { key: keys.gemini },
    { key: "sk-or-local-example-0000" },
    { terms: Array(101).fill("term") },
    { terms: ["x".repeat(65)] },
    { terms: ["strange\nfield"] },
    { terms: ["<b>"] },
    { signal: AbortSignal.abort() },
  ])
    await assert.rejects(api.authorize({ ...args, ...override }));
  assert.equal(traffic, 0);
});

test("auth rejects redirects, wrong session, excessive bytes, expired credentials and late replies with safe errors", async () => {
  const args = { provider: "openai", key: keys.openai };
  const valid = {
    value: "ek_synthetic",
    expires_at: Math.floor(Date.now() / 1000) + 60,
    session: openai,
  };
  for (const [reply, code] of [
    [() => ({ redirected: true }), "protocol"],
    [
      () => Response.json({ ...valid, session: { type: "realtime" } }),
      "protocol",
    ],
    [() => Response.json({ ...valid, value: keys.openai }), "auth"],
    [() => Response.json({ ...valid, expires_at: 0 }), "auth"],
    [() => Response.json({ ...valid, padding: "x".repeat(65536) }), "protocol"],
    [() => new Response(keys.openai, { status: 403 }), "auth"],
    [() => new Response(keys.openai, { status: 429 }), "rate"],
    [
      () => {
        throw new Error(keys.openai);
      },
      "provider",
    ],
  ]) {
    let count = 0;
    const api = worker(() => {
      count++;
      return reply();
    });
    await assert.rejects(api.authorize(args), { message: code, code });
    assert.equal(count, 1);
  }
  const controller = new AbortController();
  const api = worker(() => {
    controller.abort();
    return Response.json(valid);
  });
  await assert.rejects(api.authorize({ ...args, signal: controller.signal }), {
    code: "interrupted",
  });
});

function processor(sampleRate, rate, onmessage) {
  let implementation;
  vm.runInNewContext(worklet, {
    ArrayBuffer,
    sampleRate,
    AudioWorkletProcessor: class {
      port = { postMessage: onmessage };
    },
    registerProcessor(name, ctor) {
      assert.equal(name, "minutes-pcm");
      implementation = ctor;
    },
  });
  return new implementation({ processorOptions: { rate } });
}

function tone(n, hz = 500, amplitude = 0.25, rate = 48000) {
  return Float32Array.from(
    { length: n },
    (_, i) => amplitude * Math.sin((i * 2 * Math.PI * hz) / rate),
  );
}

test("worklet delivers exact 100ms signed little-endian PCM, resamples fractional rates, suppresses aliases and caps unconsumed frames", () => {
  for (const source of [44100, 48000, 96000])
    for (const target of [16000, 24000]) {
      const frames = [];
      const tap = processor(source, target, (frame) => frames.push(frame));
      function rms(hz) {
        const input = tone(source / 10, hz, 0.25, source);
        for (let i = 0; i < input.length; i += 128)
          tap.process([[input.subarray(i, i + 128)]]);
        assert.equal(frames.length, 1);
        const view = new DataView(frames.shift());
        assert.equal(view.byteLength, target / 5);
        tap.port.onmessage({ data: "ack" });
        let sum = 0;
        for (let i = 200; i < view.byteLength; i += 2)
          sum += (view.getInt16(i, true) / 32768) ** 2;
        return Math.sqrt(sum / ((view.byteLength - 200) / 2));
      }
      assert.ok(Math.abs(rms(1000) - 0.177) < 0.002);
      assert.ok(rms(0.7 * target) < 0.003);
      assert.equal(tap.process([[tone(source / 2)]]), false);
      assert.equal(frames.length, 4);
      assert.equal(frames.at(-1), "backpressure");
      assert.equal(tap.process([[tone(128)]]), false);
    }
});

// This VM runs all three real extension scripts. The Chrome port, clock,
// media graph and provider's end of each socket are fully synthetic.
function browser(provider = "openai", options = {}) {
  let now = 1780000000000,
    receive,
    disconnect,
    pagehide,
    timer;
  const messages = [],
    sockets = [],
    taps = [],
    playback = [],
    tracks = [],
    constraints = [];
  const id = "meeting-A";
  const auth = () => ({
    token: provider === "openai" ? "ek_synthetic" : "auth_tokens/test",
    expiresAt: now + 60000,
  });
  const port = {
    onMessage: {
      addListener(cb) {
        receive = cb;
      },
    },
    onDisconnect: {
      addListener(cb) {
        disconnect = cb;
      },
    },
    postMessage(message) {
      messages.push(structuredClone(message));
    },
  };
  class Socket {
    bufferedAmount = 0;
    readyState = 0;
    sent = [];
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      sockets.push(this);
    }
    send(message) {
      this.sent.push(JSON.parse(message));
    }
    close() {
      this.readyState = 3;
    }
    push(message, binary = false) {
      const json = JSON.stringify(message);
      this.onmessage?.({
        data: binary ? new TextEncoder().encode(json).buffer : json,
      });
    }
    ready() {
      this.readyState = 1;
      this.onopen();
      this.push(
        provider === "openai"
          ? { type: "session.updated", session: this.sent[0].session }
          : { setupComplete: {} },
        true,
      );
    }
  }
  class Context {
    destination = {};
    audioWorklet = {
      addModule: async (url) => assert.equal(url, "extension/live-worklet.js"),
    };
    createMediaStreamSource() {
      return {
        connect: (node) =>
          playback.push(node === this.destination ? "output" : "tap"),
        disconnect() {},
      };
    }
    async resume() {
      this.state = "running";
    }
    async close() {
      this.state = "closed";
    }
  }
  class Node {
    constructor(ctx, name, opts) {
      assert.equal(name, "minutes-pcm");
      assert.equal(opts.channelCount, 1);
      this.ctx = ctx;
      this.processor = processor(48000, opts.processorOptions.rate, (data) =>
        this.port.onmessage?.({ data }),
      );
      // Model the asynchronous delivery of worklet acknowledgements.
      this.acks = [];
      this.port = { postMessage: (data) => this.acks.push(data) };
      taps.push(this);
    }
    render(samples) {
      this.processor.process([[samples]]);
      this.acks
        .splice(0)
        .forEach((data) => this.processor.port.onmessage({ data }));
    }
    connect(dest) {
      assert.equal(dest, this.ctx.destination);
    }
    disconnect() {
      this.closed = true;
    }
  }
  const sandbox = {
    self: {
      addEventListener(name, cb) {
        assert.equal(name, "pagehide");
        pagehide = cb;
      },
    },
    chrome: {
      runtime: {
        connect({ name }) {
          assert.equal(name, "minutes-live-audio");
          return port;
        },
        getURL: (name) => "extension/" + name,
      },
    },
    navigator: {
      mediaDevices: {
        async getUserMedia(audio) {
          constraints.push(structuredClone(audio));
          if (options.denied) throw new Error("synthetic-secret");
          if (options.pending) await options.pending;
          const track = {
            readyState: "live",
            stop() {
              this.readyState = "ended";
            },
          };
          tracks.push(track);
          return {
            getAudioTracks: () => [track],
            getTracks: () => [track],
            addEventListener() {},
          };
        },
      },
    },
    Date: { now: () => now },
    WebSocket: Socket,
    AudioContext: Context,
    AudioWorkletNode: Node,
    ArrayBuffer,
    btoa,
    TextDecoder,
    setInterval(fn) {
      timer = fn;
      return 1;
    },
    clearInterval() {
      timer = null;
    },
  };
  const vmScope = vm.createContext(sandbox);
  vm.runInContext(transport, vmScope);
  vm.runInContext(offscreen, vmScope);
  const control = (type, fields = {}) => receive({ type, id, ...fields });
  const start = async (fields = {}) => {
    control("start", {
      provider,
      auth: auth(),
      terms: hints,
      streamId: "tab-handle",
      deadline: now + 3600000,
      ...fields,
    });
    await flush();
  };
  const render = (samples = tone(4800), duration = 100) => {
    now += duration;
    taps.at(-1).render(samples);
  };
  return {
    control,
    start,
    sockets,
    playback,
    messages,
    taps,
    tracks,
    constraints,
    auth,
    render,
    disconnect,
    pagehide,
    get now() {
      return now;
    },
    get ticking() {
      return !!timer;
    },
    advance(ms) {
      now += ms;
      timer?.();
    },
    async ready(fields = {}) {
      await start(fields);
      sockets.at(-1).ready();
      return sockets.at(-1);
    },
    of: (type) => messages.filter((x) => x.type === type),
  };
}

const spoken = (id, kind, extra = {}) => ({
  type: "conversation.item.input_audio_transcription." + kind,
  item_id: id,
  content_index: 0,
  ...extra,
});
const commit = (id) => ({ type: "input_audio_buffer.committed", item_id: id });
const gemini = (text, final = false) => ({
  serverContent: {
    [final ? "inputTranscription" : "interimInputTranscription"]: { text },
  },
});

test("OpenAI tab playback, silence commits, incremental text, duplicate events and reversed completions", async () => {
  const b = browser();
  await b.start();
  assert.deepEqual(b.constraints, [
    {
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: "tab-handle",
        },
      },
      video: false,
    },
  ]);
  assert.deepEqual(b.playback, ["output"]);
  assert.equal(b.taps.length, 0);
  const socket = b.sockets[0];
  assert.equal(
    socket.url,
    "wss://api.openai.com/v1/realtime?intent=transcription",
  );
  assert.deepEqual(
    [...socket.protocols],
    ["realtime", "openai-insecure-api-key.ek_synthetic"],
  );
  socket.ready();
  assert.deepEqual(b.playback, ["output", "tap"]);
  assert.equal(socket.sent[0].type, "session.update");
  assert.deepEqual(
    socket.sent[0].session.audio.input.transcription.keywords,
    hints,
  );
  assert.equal(b.of("ready").length, 1);
  const started = b.now;
  b.render();
  const pcm = Buffer.from(socket.sent[1].audio, "base64");
  assert.equal(pcm.length, 4800);
  assert.ok(pcm.some((x) => x !== 0));
  const first = spoken("a", "delta", { delta: "No", event_id: "d1" });
  socket.push(first);
  socket.push(first);
  socket.push(spoken("a", "delta", { delta: " PFOS", event_id: "d2" }));
  assert.deepEqual(
    b.of("partial").map((p) => p.text),
    ["No", "No PFOS"],
  );
  for (const id of ["a", "b"]) {
    if (id === "b") b.render();
    // The FIR delay leaves the end of the tone in the first silent block.
    for (let i = 0; i < 7; i++) b.render(new Float32Array(4800));
    assert.equal(socket.sent.at(-1).type, "input_audio_buffer.commit");
    socket.push(commit(id));
    socket.push(commit(id));
  }
  socket.push(spoken("b", "completed", { transcript: "0.5 µg/L." }), true);
  socket.push(spoken("a", "completed", { transcript: "No PFOS." }));
  socket.push(spoken("a", "completed", { transcript: "duplicate" }));
  socket.push(spoken("a", "delta", { delta: "late" }));
  const finals = b.of("final");
  assert.deepEqual(
    finals.map((p) => p.text),
    ["0.5 µg/L.", "No PFOS."],
  );
  assert.equal(finals[1].eventId, b.of("partial")[0].eventId);
  assert.equal(finals[1].startMs, started);
  assert.ok(finals[1].endMs < finals[0].startMs);
  assert.equal(b.of("partial").length, 2);
  assert.ok(
    socket.sent.every((m) =>
      [
        "session.update",
        "input_audio_buffer.append",
        "input_audio_buffer.commit",
      ].includes(m.type),
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(b.messages),
    /ek_synthetic|tab-handle|audio|CEQA/,
  );
});

test("empty or failed recognition after a voiced turn reports missing coverage without inventing words", async () => {
  const b = browser();
  const socket = await b.ready();
  for (const [id, kind] of [
    ["first", "completed"],
    ["second", "failed"],
  ]) {
    b.render();
    for (let i = 0; i < 7; i++) b.render(new Float32Array(4800));
    socket.push(commit(id));
    socket.push(spoken(id, kind, { transcript: "" }));
  }
  assert.equal(b.of("final").length, 0);
  assert.deepEqual(
    b.of("gap").map((e) => e.code),
    ["unconfirmed", "unconfirmed"],
  );
  assert.equal(socket.readyState, 1);
});

test("Gemini blank finals mark voiced or previewed intervals exactly once, leaving silence alone", async () => {
  const b = browser("gemini");
  const socket = await b.ready();
  b.render(new Float32Array(4800));
  socket.push(gemini("", true));
  assert.equal(b.of("gap").length, 0);
  b.render();
  socket.push(gemini("", true));
  socket.push(gemini("", true));
  assert.deepEqual(
    b.of("gap").map((e) => e.code),
    ["unconfirmed"],
  );
  // Allow filter history to settle before a separate silence-only interval.
  b.render(new Float32Array(4800));
  socket.push(gemini("Confirmed.", true));
  b.render(new Float32Array(4800));
  socket.push(gemini(" ", true));
  assert.equal(b.of("gap").length, 1);
  socket.push(gemini("Proposed"));
  socket.push(gemini("", true));
  assert.deepEqual(
    b.of("gap").map((e) => e.code),
    ["unconfirmed", "unconfirmed"],
  );
  assert.deepEqual(
    b.of("final").map((e) => e.text),
    ["Confirmed."],
  );
  assert.equal(socket.readyState, 1);
});

test("Gemini constrained socket sends only 16k mono PCM and treats interim hypotheses as replacements", async () => {
  const b = browser("gemini");
  const socket = await b.ready();
  assert.equal(
    socket.url,
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Ftest",
  );
  assert.deepEqual(socket.sent[0].setup.inputAudioTranscription, {
    mode: "VERBATIM",
    languageCodes: [],
    customVocabulary: hints,
  });
  assert.deepEqual(socket.sent[0].setup.generationConfig.responseModalities, [
    "TEXT",
  ]);
  b.render();
  const { data, mimeType } = socket.sent[1].realtimeInput.audio;
  assert.equal(mimeType, "audio/pcm;rate=16000");
  assert.equal(Buffer.from(data, "base64").length, 3200);
  socket.push(gemini("See"));
  socket.push(gemini("CEQA"), true);
  socket.push(gemini("CEQA.", true));
  socket.push(gemini("CEQA.", true));
  b.render();
  socket.push(gemini("CEQA.", true));
  assert.deepEqual(
    b.of("partial").map((e) => e.text),
    ["See", "CEQA"],
  );
  assert.deepEqual(
    b.of("final").map((e) => e.text),
    ["CEQA.", "CEQA."],
  );
  assert.equal(b.of("partial")[1].eventId, b.of("final")[0].eventId);
  assert.notEqual(b.of("final")[0].eventId, b.of("final")[1].eventId);
  assert.doesNotMatch(
    JSON.stringify(b.messages),
    /auth_tokens|tab-handle|audio|customVocabulary/,
  );
});

test("Stop, track loss, worker disconnect, expired budget, sleep and backpressure release resources and ignore late events", async () => {
  for (const action of [
    "stop",
    "mute",
    "ended",
    "disconnect",
    "pagehide",
    "lease",
    "limit",
    "slow",
    "network",
    "malformed",
    "rate",
    "oversized",
  ]) {
    const b = browser("gemini");
    const socket = await b.ready();
    b.render();
    const track = b.tracks[0],
      tap = b.taps[0],
      lateFrame = tap.port.onmessage,
      lateResult = socket.onmessage;
    switch (action) {
      case "stop":
        b.control("stop");
        break;
      case "mute":
        track.onmute();
        break;
      case "ended":
        track.onended();
        break;
      case "disconnect":
        b.disconnect();
        break;
      case "pagehide":
        b.pagehide();
        break;
      case "lease":
        b.advance(12500);
        break;
      case "limit":
        b.control("heartbeat", { deadline: b.now + 50 });
        b.render();
        break;
      case "slow":
        socket.bufferedAmount = 32000;
        b.render();
        break;
      case "network":
        socket.onclose({ reason: "synthetic-secret" });
        break;
      case "rate":
        socket.push({ error: { code: 429, message: "synthetic-secret" } });
        break;
      case "malformed":
        socket.onmessage({ data: "synthetic-secret" });
        break;
      case "oversized":
        socket.push(gemini("x".repeat(8193)));
        break;
    }
    assert.equal(b.ticking, false, action);
    assert.equal(track.readyState, "ended", action);
    assert.equal(tap.ctx.state, "closed", action);
    assert.ok(tap.closed, action);
    assert.equal(socket.readyState, 3, action);
    lateFrame({ data: new ArrayBuffer(3200) });
    lateResult({ data: JSON.stringify(gemini("late", true)) });
    assert.equal(socket.sent.length, 2);
    assert.equal(b.of("final").length, 0);
    assert.doesNotMatch(
      JSON.stringify(b.messages),
      /synthetic-secret|auth_tokens/,
    );
  }
});

test("no fallback on permission denial, late acquisition after stop, expired token or wrong handshake", async () => {
  const denied = browser("gemini", { denied: true });
  await denied.start();
  assert.equal(denied.constraints.length, 1);
  assert.equal(denied.sockets.length, 0);
  assert.equal(denied.of("error")[0].code, "capture");
  const { promise, resolve } = Promise.withResolvers();
  const pending = browser("openai", { pending: promise });
  await pending.start();
  pending.control("stop");
  resolve();
  await flush();
  assert.equal(pending.tracks[0].readyState, "ended");
  assert.equal(pending.sockets.length, 0);
  const expired = browser();
  await expired.start({
    auth: { token: "ek_synthetic", expiresAt: expired.now - 1 },
  });
  assert.equal(expired.sockets.length, 0);
  assert.equal(expired.of("error")[0].code, "auth");
  const mismatch = browser();
  await mismatch.start();
  mismatch.sockets[0].push({
    type: "session.updated",
    session: { type: "realtime" },
  });
  assert.equal(mismatch.of("error")[0].code, "protocol");
  assert.equal(mismatch.taps.length, 0);
});

test("a second meeting invalidates the first capture, a stale stop cannot stop its successor", async () => {
  const b = browser("gemini");
  const first = await b.ready();
  const second = await b.ready({ id: "meeting-B", streamId: "second-handle" });
  b.control("stop");
  b.render();
  first.push(gemini("stale", true));
  second.push(gemini("new", true));
  assert.equal(b.tracks[0].readyState, "ended");
  assert.equal(b.tracks[1].readyState, "live");
  assert.deepEqual(
    b.of("final").map((e) => e.id),
    ["meeting-B"],
  );
});

test("both adapters roll over on the same tab after a visible gap without replay or overlapping streams", async () => {
  for (const provider of ["gemini", "openai"]) {
    const b = browser(provider);
    const socket = await b.ready({ deadline: b.now + 30000 });
    const boundary = b.now + (provider === "openai" ? 55 : 9) * 60000;
    const silence = new ArrayBuffer(provider === "openai" ? 4800 : 3200);
    // Accelerated fake clock. Deliver a single synthetic frame per second
    // directly to the node so a full 55-minute session stays cheap to test.
    let counter = 0;
    while (b.now < boundary) {
      b.advance(1000);
      if (!b.of("renew").length) {
        b.taps[0].port.onmessage({ data: silence });
        if (socket.sent.at(-1).type === "input_audio_buffer.commit") {
          const id = "item-" + ++counter;
          socket.push(commit(id));
          socket.push(spoken(id, "completed", { transcript: "" }));
        }
      }
      if ((boundary - b.now) % 5000 === 0)
        b.control("heartbeat", { deadline: b.now + 30000 });
    }
    assert.equal(b.of("renew").length, 1);
    assert.equal(b.of("gap")[0].code, "rollover");
    assert.equal(socket.readyState, 3);
    assert.equal(b.tracks[0].readyState, "live");
    b.control("renew", { auth: b.auth() });
    const next = b.sockets.at(-1);
    next.ready();
    assert.equal(next.sent.length, 1);
    assert.equal(b.of("ready").length, 2);
    assert.deepEqual(b.playback, ["output", "tap", "tap"]);
    assert.equal(b.constraints.length, 1);
    b.render();
    assert.equal(next.sent.length, 2);
    b.control("stop");
    assert.equal(b.tracks[0].readyState, "ended");
  }
});

test("renewal timeout stops capture and ignores stale renewal without retries", async () => {
  const b = browser("gemini");
  await b.ready();
  for (let i = 0; i < 555; i++) {
    b.advance(1000);
    if (i % 5 === 0) b.control("heartbeat");
    if (!b.taps[0].closed)
      b.taps[0].port.onmessage({ data: new ArrayBuffer(3200) });
  }
  b.control("renew", { auth: b.auth() });
  assert.equal(b.of("error")[0].code, "timeout");
  assert.equal(b.sockets.length, 1);
  assert.equal(b.tracks[0].readyState, "ended");
});
