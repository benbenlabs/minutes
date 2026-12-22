/* The worker owns authorization. This document owns one tab audio stream and
 * one provider connection, both tied to a dedicated, expiring worker port. */
(function (root) {
  "use strict";
  const transport = /** @type {any} */ (root).MinutesLiveTransport;
  const port = chrome.runtime.connect({ name: "minutes-live-audio" });
  let session;

  function start({ id, streamId, provider, terms, auth, deadline }) {
    const rate = provider === "openai" ? 24000 : 16000;
    const rollover = (provider === "openai" ? 55 : 9) * 60000;
    let stream, context, source, tap, socket, timer;
    let cycle = 0,
      waiting = false;
    let beat = Date.now(),
      sent = 0,
      lastAudio = 0,
      connected = 0;
    let setupUntil = beat + 15000;

    function post(message) {
      if (session !== current) return;
      try {
        port.postMessage({ ...message, id });
      } catch {
        stop();
      }
    }
    function detach() {
      socket?.close();
      socket = null;
      if (!tap) return;
      tap.port.onmessage = tap.onprocessorerror = null;
      tap.port.postMessage("stop");
      tap.disconnect();
      try {
        source.disconnect(tap);
      } catch {}
      tap = null;
    }
    function stop(message = null) {
      if (session !== current) return;
      if (message) post(message);
      session = null;
      clearInterval(timer);
      detach();
      source?.disconnect();
      for (const track of stream?.getTracks() || []) track.stop();
      context?.close().catch(() => {});
    }
    function error(code) {
      stop({ type: "error", code });
    }
    function active() {
      if (session !== current) return false;
      const now = Date.now();
      if (!Number.isSafeInteger(deadline) || now >= deadline) error("limit");
      else if (now < beat || now - beat >= 12000) error("lease");
      else if (setupUntil && now >= setupUntil) error("timeout");
      else if (tap && now - lastAudio > 1500) error("interrupted");
      return session === current;
    }

    function consume() {
      // A new node per connection prevents the last frame of a previous
      // session or setup-period audio being sent after a rollover.
      tap = new AudioWorkletNode(context, "minutes-pcm", {
        channelCount: 1,
        channelCountMode: "explicit",
        channelInterpretation: "speakers",
        processorOptions: { rate },
      });
      const node = tap;
      node.port.onmessage = ({ data }) => {
        if (tap !== node || !active()) return;
        if (data === "backpressure") return error("backpressure");
        if (
          stream.getAudioTracks()[0]?.readyState !== "live" ||
          stream.getAudioTracks()[0]?.muted ||
          context.state !== "running"
        )
          return error("source");
        lastAudio = Date.now();
        socket.append(data);
        if (data instanceof ArrayBuffer) new Uint8Array(data).fill(0);
        if (tap === node) node.port.postMessage("ack");
      };
      node.onprocessorerror = () => error("capture");
      source.connect(node);
      // The tap outputs only silence. A connected sink keeps it scheduled.
      node.connect(context.destination);
      lastAudio = connected = Date.now();
      setupUntil = 0;
      post({ type: "ready" });
    }

    function open(credential) {
      if (!active()) return;
      waiting = false;
      try {
        socket = transport.connect({
          provider,
          auth: credential,
          terms,
          active,
          prefix: id + ":" + ++cycle,
          emit(message) {
            if (!active()) return;
            if (message.type === "ready") consume();
            else if (message.type === "error") error(message.code);
            else post(message);
          },
        });
      } catch {
        error("auth");
      }
    }

    function tick() {
      if (!active()) return;
      const now = Date.now();
      if (now - sent >= 5000) {
        sent = now;
        post({ type: "heartbeat" });
      }
      if (tap && now - connected >= rollover) {
        detach();
        waiting = true;
        setupUntil = now + 15000;
        post({ type: "gap", code: "rollover" });
        post({ type: "renew" });
      }
    }

    async function capture() {
      if (!active()) return;
      if (
        !["openai", "gemini"].includes(provider) ||
        typeof streamId !== "string" ||
        !streamId
      )
        return error("capture");
      // Mandatory Chrome tab constraints. Never retry with unconstrained audio.
      const audio = {
        mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
      };
      const media = await navigator.mediaDevices.getUserMedia({
        audio: /** @type {MediaTrackConstraints} */ (audio),
        video: false,
      });
      streamId = null;
      if (!active()) {
        for (const track of media.getTracks()) track.stop();
        return;
      }
      stream = media;
      const [track] = stream.getAudioTracks();
      if (stream.getTracks().length !== 1 || track?.readyState !== "live")
        return error("capture");
      track.onended = track.onmute = () => error("source");
      stream.addEventListener("inactive", () => error("source"));
      context = new AudioContext();
      source = context.createMediaStreamSource(media);
      // Restore audio suppressed by Chrome tab capture exactly once, at
      // native playback rate, even during provider setup and rollover.
      source.connect(context.destination);
      await context.resume();
      if (!active()) return;
      await context.audioWorklet.addModule(
        chrome.runtime.getURL("live-worklet.js"),
      );
      open(auth);
      auth = null;
    }

    const current = {
      id,
      stop,
      message(data) {
        if (data.type === "stop")
          return stop({ type: "ended", code: "stopped" });
        if (!active()) return;
        if (data.type === "renew" && waiting) open(data.auth);
        if (data.type === "heartbeat") {
          beat = Date.now();
          if (data.deadline !== undefined) deadline = data.deadline;
          active();
        }
      },
    };
    session = current;
    timer = setInterval(tick, 250);
    tick();
    capture().catch(() => error("capture"));
  }

  port.onMessage.addListener((message) => {
    if (typeof message?.id !== "string" || !message.id) return;
    if (message.type === "start") {
      if (session?.id === message.id) return;
      session?.stop({ type: "ended", code: "replaced" });
      start(message);
    } else if (message.id === session?.id) session.message(message);
  });
  port.onDisconnect.addListener(() => session?.stop());
  root.addEventListener("pagehide", () => session?.stop());
})(self);
