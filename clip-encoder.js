/* Export only freshly rendered pixels with in-range presentation times.
 * No source bitstream, trailing packets, audio, track names or file metadata
 * enter the WebM writer. Back-pressure and liveness limits are independent.
 */
(function attachClipEncoder(root) {
  "use strict";

  const maxMs = 120000;
  const maxBytes = 30 * 1024 * 1024;
  const minStep = 84;
  const maxGap = 500;
  const slow =
    "The video skipped too many frames. Try a shorter range with this panel in front.";
  const missing =
    "This browser needs a working VP8 video encoder to make a silent clip.";
  class ClipIssue extends Error {}
  const fail = (message) => new ClipIssue(message);

  function range(start, end, sourceMs) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      !Number.isInteger(sourceMs) ||
      start < 0 ||
      end > sourceMs ||
      sourceMs > 21600000
    )
      throw fail("Use times inside this video.");
    if (end - start < 1000 || end - start > maxMs)
      throw fail("Choose a length from 1 second to 2 minutes.");
    return { start, end, length: end - start };
  }
  function fit(w, h) {
    if (
      !Number.isInteger(w) ||
      !Number.isInteger(h) ||
      w < 2 ||
      h < 2 ||
      w > 4096 ||
      h > 4096 ||
      w * h > 4096 * 2160
    )
      throw fail("Choose a smaller video, up to 4K.");
    const scale = Math.min(1, 1280 / Math.max(w, h), 720 / Math.min(w, h));
    return {
      width: Math.max(2, Math.floor((w * scale) / 2) * 2),
      height: Math.max(2, Math.floor((h * scale) / 2) * 2),
    };
  }
  function supported() {
    return (
      typeof root.VideoEncoder === "function" &&
      typeof root.VideoFrame === "function" &&
      typeof root.VideoEncoder.isConfigSupported === "function"
    );
  }
  function issue(error) {
    return error instanceof ClipIssue
      ? error.message
      : "Could not finish the clip. Check this file in your browser or try a shorter range.";
  }

  // timeupdate, the compositor and JS timers may run at different rates.
  // Only a decoded VideoFrame's own presentation timestamp authorizes it.
  // Values stay in integer microseconds until after the boundary test.
  function timing(span) {
    let last = -1;
    let first = -1;
    let key = -1;
    let count = 0;
    function next(us) {
      if (!Number.isSafeInteger(us))
        throw fail("The video has no reliable frame timing.");
      if (us < span.start * 1000 || us >= span.end * 1000) return null;
      if (last >= 0 && us < last * 1000 - 1000)
        throw fail("Frame times went backwards. Try another file.");
      const source = Math.floor(us / 1000);
      if (last >= 0 && source - last < minStep) return null;
      // A delayed first picture is shown from zero. Measure the gap to
      // the second picture from the cut too, or the two delays add up.
      if (source - (count < 2 ? span.start : last) > maxGap) throw fail(slow);
      if (first < 0) first = source;
      const at = count ? source - span.start : 0;
      const keyFrame = key < 0 || at - key >= 1500;
      if (keyFrame) key = at;
      last = source;
      count++;
      return { at, keyFrame };
    }
    function complete() {
      if (count < 2 || last < 0 || span.end - last > maxGap) throw fail(slow);
      return { count, first, last };
    }
    return { next, complete };
  }

  // The caller owns the local muted element, the cancel signal, and the
  // editable boundaries. The promise settles only after releasing the codec.
  function encode({ video, start, end, signal, ready, progress, cues = null }) {
    return new Promise((resolve, reject) => {
      let encoder = null;
      let stopped = false;
      let finishing = false;
      let timer = null;
      let watchdog = null;
      let canvas = null;
      let bytes = 0;
      let waiting = 0;
      let rendered = -1;
      let startedAt;
      const frames = [];
      const times = [];
      const aborted = () =>
        stop(new DOMException("Clip cancelled", "AbortError"));
      const seekEvents = ["seeked", "loadeddata", "canplay"];
      function detachSeek() {
        for (const event of seekEvents) video.removeEventListener(event, begin);
      }
      function stop(error = null, result = null) {
        if (stopped) return;
        stopped = true;
        signal.removeEventListener("abort", aborted);
        clearTimeout(timer);
        clearTimeout(watchdog);
        video.removeEventListener("ended", tick);
        video.removeEventListener("error", lost);
        detachSeek();
        video.pause();
        try {
          if (encoder && encoder.state !== "closed") encoder.close();
        } catch {
          /* Already stopped. */
        }
        if (canvas) {
          canvas.width = canvas.height = 0;
          canvas = null;
        }
        frames.length = times.length = 0;
        if (error) reject(error);
        else resolve(result);
      }
      function lost() {
        stop(fail("Could not read the selected video."));
      }
      function guard() {
        if (stopped) return false;
        if (signal.aborted || !ready() || document.hidden) {
          aborted();
          return false;
        }
        if (
          !video.muted ||
          video.volume !== 0 ||
          video.playbackRate !== 1 ||
          video.error
        ) {
          lost();
          return false;
        }
        return true;
      }
      function output(chunk) {
        if (stopped) return;
        try {
          const at = times[frames.length];
          if (
            !Number.isInteger(at) ||
            chunk.timestamp !== at * 1000 ||
            !Number.isSafeInteger(chunk.byteLength) ||
            chunk.byteLength <= 0
          )
            throw fail(slow);
          bytes += chunk.byteLength;
          if (bytes > maxBytes)
            throw fail("This clip is too large. Choose a shorter range.");
          const payload = new Uint8Array(chunk.byteLength);
          chunk.copyTo(payload);
          frames.push({ at, key: chunk.type === "key", bytes: payload });
          waiting--;
        } catch (e) {
          stop(e);
        }
      }
      let span, clock, dimensions, pen;
      let ink = null;
      let naturalW, naturalH, durationMs;
      async function finish() {
        if (stopped || finishing) return;
        finishing = true;
        clearTimeout(timer);
        video.pause();
        try {
          const audit = clock.complete();
          ink?.complete();
          await encoder.flush();
          if (!guard()) return;
          if (waiting || frames.length !== audit.count) throw fail(slow);
          const blob = root.MinutesClipWebM.encode({
            ...dimensions,
            frames,
            durationMs: span.length,
          });
          if (guard()) stop(null, { blob, ...dimensions, ...audit });
        } catch (error) {
          stop(error);
        }
      }
      function sample() {
        if (
          video.videoWidth !== naturalW ||
          video.videoHeight !== naturalH ||
          Math.floor(video.duration * 1000) !== durationMs
        )
          throw fail("The source changed. Choose a new video.");
        const frame = new root.VideoFrame(video);
        try {
          const stamp = clock.next(frame.timestamp);
          if (!stamp) return;
          if (
            waiting >= 4 ||
            encoder.encodeQueueSize >= 4 ||
            times.length >= 1500
          )
            throw fail(slow);
          const { width, height } = dimensions;
          pen.fillStyle = "#000";
          pen.fillRect(0, 0, width, height);
          if (ink) {
            // Fit the full image above the permanent caption band. No cropping
            // or obscuring a detail in the original, even in portrait video.
            const scaled = Math.max(
              1,
              Math.min(width, Math.round((width * ink.height) / height)),
            );
            pen.drawImage(
              frame,
              Math.floor((width - scaled) / 2),
              ink.top,
              scaled,
              ink.height,
            );
            ink.paint(stamp.at);
          } else pen.drawImage(frame, 0, 0, width, height);
          const cell = new root.VideoFrame(canvas, {
            timestamp: stamp.at * 1000,
          });
          try {
            times.push(stamp.at);
            waiting++;
            encoder.encode(cell, { keyFrame: stamp.keyFrame });
          } finally {
            cell.close();
          }
        } finally {
          frame.close();
        }
      }
      function tick() {
        clearTimeout(timer);
        if (finishing || !guard()) return;
        try {
          const ms = video.currentTime * 1000;
          if (video.seeking || !Number.isFinite(ms) || ms < span.start - 2)
            throw fail(slow);
          if (video.readyState >= 2) sample();
          if (!guard()) return;
          if (video.ended || ms >= span.end) {
            void finish();
            return;
          }
          if (video.paused && performance.now() - startedAt > 1000)
            throw fail(slow);
          const now = Math.floor(Math.max(0, ms - span.start) / 200);
          if (rendered !== now) {
            rendered = now;
            progress(Math.min(99, Math.floor((now * 20000) / span.length)));
          }
          if (!stopped) timer = setTimeout(tick, 30);
        } catch (error) {
          stop(error);
        }
      }
      function begin() {
        if (!guard() || finishing || startedAt !== undefined) return;
        // Edit range seeks the preview. Its queued seeked event can arrive
        // during the encoder's own seek. Wait for the current frame, while
        // keeping the same error, abort and bounded timeout paths.
        if (video.seeking || video.readyState < 2) return;
        detachSeek();
        startedAt = performance.now();
        try {
          // Sample a settled first frame. For a cut between frames, the
          // preceding picture is skipped and the next one begins at zero.
          sample();
          if (!guard()) return;
          video.addEventListener("ended", tick);
          void video.play().then(tick, lost);
        } catch (error) {
          stop(error);
        }
      }
      async function run() {
        if (!guard()) return;
        signal.addEventListener("abort", aborted, { once: true });
        video.addEventListener("error", lost);
        durationMs = Math.floor(video.duration * 1000);
        span = range(start, end, durationMs);
        clock = timing(span);
        if (!supported()) throw fail(missing);
        video.pause();
        naturalW = video.videoWidth;
        naturalH = video.videoHeight;
        dimensions = fit(naturalW, naturalH);
        watchdog = setTimeout(
          () => stop(fail("This took too long. Try a shorter range.")),
          span.length + 15000,
        );
        /** @type {VideoEncoderConfig} */
        const config = {
          codec: "vp8",
          ...dimensions,
          bitrate: 1500000,
          framerate: 12,
          latencyMode: "realtime",
          hardwareAcceleration: "no-preference",
        };
        const support = await root.VideoEncoder.isConfigSupported(config);
        if (!guard()) return;
        if (!support.supported) throw fail(missing);
        canvas = document.createElement("canvas");
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
        pen = canvas.getContext("2d", { alpha: false });
        if (!pen) throw fail(missing);
        if (cues !== null) {
          if (
            !Array.isArray(cues) ||
            cues.some((cue) => !cue || cue.to > span.length)
          )
            throw fail("A caption runs past the cut. Check the range again.");
          ink = root.MinutesClipInk.layout(pen, dimensions, cues, fail);
        }
        encoder = new root.VideoEncoder({
          output,
          error: () => stop(fail(missing)),
        });
        encoder.configure(support.config);
        for (const event of seekEvents) video.addEventListener(event, begin);
        video.currentTime = span.start / 1000;
        if (!video.seeking && video.readyState >= 2) begin();
      }
      void run().catch((error) => stop(error));
    });
  }
  root.MinutesClipEncoder = Object.freeze({
    range,
    fit,
    timing,
    encode,
    supported,
    issue,
  });
})(typeof self !== "undefined" ? self : globalThis);
