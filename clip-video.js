/* Temporary local viewing of a user-chosen video. No file or URL is stored
 * with the transcript. Only the original can be heard, during a fresh hold. */
(function attachClipVideo(root) {
  "use strict";

  const MAX_BYTES = 2 * 1024 ** 3;
  const MAX_SECONDS = 6 * 60 * 60;
  const MAX_MARKS = 32;
  const MAX_LABEL = 200;
  const LISTEN_VOLUME = 0.25;
  const HOLD_MS = 300;
  const CHECK_MS = 1800;
  const LIMIT_MS = 8000;
  const unsupported = "Choose a local WebM or MP4 file this browser can play.";
  const mediaMessage =
    "This browser could not play the file. Try WebM with VP8 or VP9, or a compatible MP4.";

  function clock(ms) {
    function two(value) {
      return String(Math.floor(value)).padStart(2, "0");
    }
    return (
      (ms >= 3600000 ? two(ms / 3600000) + ":" : "") +
      two((ms / 60000) % 60) +
      ":" +
      two((ms / 1000) % 60) +
      "." +
      String(ms % 1000).padStart(3, "0")
    );
  }

  function phrase(text) {
    return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  }

  // The fields are the only working copy of the labels. Keep at most one
  // per millisecond, in video order, without consulting the subtitle track.
  function timeMarks(duration) {
    const rows = [];
    function add(ms, make) {
      if (!Number.isInteger(ms) || ms < 0 || ms > duration) return null;
      let i = 0;
      while (i < rows.length && rows[i].ms < ms) i++;
      if (rows[i]?.ms === ms) return rows[i].field;
      if (rows.length >= MAX_MARKS) return null;
      const field = make(ms, rows[i]?.field);
      rows.splice(i, 0, { ms, field });
      return field;
    }
    function remove(ms) {
      const at = rows.findIndex((row) => row.ms === ms);
      if (at < 0) return;
      rows[at].field.value = "";
      rows.splice(at, 1);
    }
    function text() {
      return rows
        .map(({ ms, field }) => {
          const label = field.value.replace(/\s+/gu, " ").trim();
          return clock(ms) + (label ? "  " + label : "");
        })
        .join("\n");
    }
    function clear() {
      for (const row of rows) row.field.value = "";
      rows.length = 0;
    }
    return {
      add,
      remove,
      text,
      clear,
      get size() {
        return rows.length;
      },
    };
  }

  // Sorted starts alone miss cues with overlapping end times. A max-end
  // tree skips whole expired ranges. Even ten thousand coincident cues
  // paint at most three lines and a notice, with direct access by number.
  function timeline(cues) {
    if (!Array.isArray(cues) || !cues.length || cues.length > 10000)
      throw new RangeError("Invalid cue count.");
    let size = 1;
    while (size < cues.length) size *= 2;
    const end = new Uint32Array(size * 2);
    for (const [i, cue] of cues.entries()) {
      if (
        !Number.isInteger(cue?.from) ||
        !Number.isInteger(cue.to) ||
        cue.from < (i ? cues[i - 1].from : 0) ||
        cue.to <= cue.from ||
        cue.to >= 3600000000 ||
        typeof cue.text !== "string" ||
        !cue.text ||
        cue.text.length > 16000
      )
        throw new RangeError("Inconsistent cue timing.");
      end[size + i] = cue.to;
    }
    for (let n = size - 1; n; n--)
      end[n] = Math.max(end[n * 2], end[n * 2 + 1]);
    function at(ms, selected = -1) {
      const hits = [];
      const pick = cues[selected];
      if (pick && pick.from <= ms && pick.to > ms) hits.push(selected);
      let last = -1;
      function visit(node, left, count) {
        if (
          end[node] <= ms ||
          hits.length > 3 ||
          left >= cues.length ||
          cues[left].from > ms
        )
          return;
        if (count === 1) {
          if (left !== selected) hits.push(left);
          return;
        }
        visit(node * 2, left, count / 2);
        visit(node * 2 + 1, left + count / 2, count / 2);
      }
      visit(1, 0, size);
      let lo = 0;
      let hi = cues.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (cues[mid].from <= ms) {
          last = mid;
          lo = mid + 1;
        } else hi = mid;
      }
      return { visible: hits.slice(0, 3), more: hits.length > 3, last };
    }
    return { at, end: end[1] };
  }

  // A short signature check rules out playlists and text. Native codecs
  // decide compatibility. Never use the name or a supplied URL for playback.
  async function inspect(file) {
    if (!(file instanceof Blob) || file.size < 12) throw new Error(unsupported);
    if (file.size > MAX_BYTES) throw new Error("Choose a video up to 2 GiB.");
    const header = new DataView(await file.slice(0, 12).arrayBuffer());
    const webm = header.getUint32(0) === 0x1a45dfa3;
    const mp4 = header.getUint32(4) === 0x66747970;
    if (!webm && !mp4) throw new Error(unsupported);
    return file.slice(0, file.size, webm ? "video/webm" : "video/mp4");
  }

  function playable(media) {
    const { videoWidth: w, videoHeight: h, duration } = media;
    return (
      Number.isFinite(duration) &&
      duration > 0 &&
      duration <= MAX_SECONDS &&
      w > 0 &&
      h > 0 &&
      w <= 4096 &&
      h <= 4096 &&
      w * h <= 4096 * 2160
    );
  }

  function silence(video) {
    if (!video) return;
    if (!video.muted) video.muted = true;
    if (video.volume !== 0) video.volume = 0;
  }
  function createVideo(allowSound = null) {
    const video = document.createElement("video");
    video.muted = video.defaultMuted = true;
    video.volume = 0;
    video.playsInline = true;
    video.preload = "metadata";
    video.disableRemotePlayback = video.disablePictureInPicture = true;
    video.draggable = false;
    video.tabIndex = -1;
    video.setAttribute("aria-hidden", "true");
    video.addEventListener("contextmenu", (event) => event.preventDefault());
    video.addEventListener("volumechange", () => {
      if (!allowSound?.(video)) silence(video);
    });
    return video;
  }
  function release(video) {
    if (!video) return;
    silence(video);
    const url = video.getAttribute("src");
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    video.remove();
  }

  let showing = null;
  function clear() {
    showing?.close();
  }
  function mute() {
    showing?.mute();
  }
  function open(options) {
    if (!options.ready() || document.getElementById("clip-video")) return null;
    let cues = options.cues || [];
    let index = cues.length ? timeline(cues) : null;
    const tagged = !!index;
    let editor = null;
    let marks = null;
    let selected = Math.min(cues.length - 1, Math.max(0, options.index || 0));
    let player;
    let attempt = 0;
    let duration = 0;
    let closed = false;
    let timer;
    let frame;
    let lastRender = "";
    let lastClock = -1;
    let lastCue = -1;
    const lifetime = new AbortController();
    const signal = lifetime.signal;

    function el(parent, tag, id = "", text = "", style = "") {
      const node = document.createElement(tag);
      if (id) node.id = "clip-" + id;
      if (text) node.textContent = text;
      if (style) node.className = style;
      parent.append(node);
      return node;
    }
    function button(parent, id, text, action, style = "button button-quiet") {
      const node = el(parent, "button", id, text, style);
      node.type = "button";
      node.addEventListener("click", action);
      return node;
    }
    const dialog = el(
      document.getElementById("workspace"),
      "dialog",
      "video",
      "",
      "editor-dialog clip-viewer",
    );
    const header = el(dialog, "header", "", "", "clip-row");
    const title = el(
      header,
      "h2",
      "title",
      tagged ? "Check with video" : "Trim a video",
    );
    dialog.setAttribute("aria-labelledby", title.id);
    const done = button(header, "close", "Done", () => leave());
    // Keep discard confirmation inside the player. A blocking prompt could
    // delay the vault's mandatory teardown or interrupt a silent render.
    const guard = el(header, "div", "discard", "", "clip-row");
    guard.hidden = true;
    const question = el(
      guard,
      "p",
      "discard-question",
      "Discard all time marks?",
    );
    const keep = button(guard, "keep", "Keep marks", () => dismissGuard(true));
    keep.setAttribute("aria-describedby", question.id);
    const accept = button(guard, "discard-yes", "", () => {
      if (guard.hidden || !ready()) return;
      const file = replacement;
      dismissGuard();
      if (file) void load(file);
      else close();
    });
    let replacement = null;
    const body = el(dialog, "div", "body");
    const source = el(body, "div", "source", "", "clip-row");
    const select = button(
      source,
      "choose",
      "Choose video",
      () => {
        if (ready() && guard.hidden && !editor?.busy()) {
          pause();
          input.click();
        }
      },
      "button button-primary",
    );
    const input = el(source, "input", "file");
    input.type = "file";
    input.hidden = true;
    input.accept = ".mp4,.webm,video/webm,video/mp4";
    input.setAttribute("aria-label", "Local video");
    const note = el(source, "p", "private", "Local only · Muted", "clip-muted");
    note.setAttribute("role", "status");
    select.setAttribute("aria-describedby", note.id);
    const intro = el(
      body,
      "p",
      "help",
      tagged
        ? "Choose the video that matches your subtitles. Check corrected wording and timing here. Your video stays in this tab."
        : "Choose a video to make a silent excerpt of up to 2 minutes. Review it here before downloading. Your original stays on this device.",
    );
    const limits = el(
      body,
      "p",
      "limits",
      "WebM or MP4 · Up to 2 GiB, 4K and 6 hours. Playback depends on your browser.",
      "clip-muted",
    );
    const status = el(body, "p", "status", "", "clip-muted");
    status.setAttribute("role", "status");
    const error = el(body, "p", "error");
    error.setAttribute("role", "alert");
    const watch = el(body, "section", "watch");
    watch.setAttribute("aria-label", "Video preview");
    watch.hidden = true;
    const stage = el(watch, "div", "stage");
    const words = el(watch, "div", "words");
    words.tabIndex = 0;
    words.setAttribute("role", "region");
    words.setAttribute("aria-label", "Current subtitle text");
    const controls = el(watch, "div", "playback", "", "clip-row");
    const toggle = button(controls, "play", "Play", play);
    toggle.dataset.icon = "play";
    const listen = el(
      controls,
      "button",
      "listen",
      "Hold to listen",
      "button button-quiet",
    );
    listen.type = "button";
    listen.disabled = true;
    listen.title =
      "During playback, hold this button or press and hold Space or Enter for up to 8 seconds. Release to mute. Clips stay silent.";
    const instructions = el(
      controls,
      "span",
      "listen-help",
      listen.title,
      "sr-only",
    );
    listen.setAttribute("aria-describedby", instructions.id + " " + note.id);
    listen.setAttribute("aria-keyshortcuts", "Space Enter");
    const elapsed = el(controls, "span", "time");
    const seek = el(watch, "input", "seek");
    seek.type = "range";
    seek.min = "0";
    seek.step = "1";
    seek.setAttribute("aria-label", "Video position");
    const guide = el(watch, "div", "guide");
    guide.hidden = !tagged;
    const cueInfo = el(guide, "p", "info", "", "clip-muted");
    const browse = el(watch, "div", "browse", "", "clip-row");
    const previous = button(
      browse,
      "prev",
      "Previous",
      () => jump(selected - 1),
      "text-button",
    );
    const group = el(browse, "div", "jump", "", "clip-row");
    const label = el(group, "label", "", "Cue");
    const number = el(group, "input", "number");
    number.type = "number";
    number.min = "1";
    number.max = String(cues.length);
    number.step = "1";
    label.htmlFor = number.id;
    const go = button(group, "go", "Go", goTo, "text-button");
    const next = button(
      browse,
      "next",
      "Next",
      () => jump(selected + 1),
      "text-button",
    );
    previous.setAttribute("aria-label", "Previous cue");
    next.setAttribute("aria-label", "Next cue");
    go.setAttribute("aria-label", "Go to cue");
    const finder = tagged ? makeFinder() : null;
    const mismatch = el(watch, "p", "warning", "", "clip-muted");
    const hint = el(
      watch,
      "p",
      "hint",
      "Plain text only. Check styles and line wrapping in your publishing tool.",
      "clip-muted",
    );
    hint.hidden = true;
    words.hidden = browse.hidden = cueInfo.hidden = mismatch.hidden = !tagged;
    if (!tagged) stage.className = "clip-solo";
    const valid = () => !closed && dialog.open && options.ready();
    function ready() {
      if (valid()) return true;
      close();
      return false;
    }

    // Neither Play nor a click grants sound. A hold belongs to a single
    // playing source. Releasing it also cancels any outstanding local check.
    let hold = null;
    let localURL = "";
    function stopListening() {
      const prior = hold;
      hold = null;
      silence(player);
      if (!prior) return;
      clearTimeout(prior.delay);
      clearInterval(prior.watch);
      if (prior.pointer != null && listen.hasPointerCapture(prior.pointer))
        listen.releasePointerCapture(prior.pointer);
      listen.textContent = "Hold to listen";
      delete listen.dataset.sound;
      note.textContent = "Local only · Muted";
    }
    function safe(item) {
      const { video } = item;
      return (
        hold === item &&
        video === player &&
        valid() &&
        !document.hidden &&
        document.hasFocus() &&
        document.activeElement === listen &&
        !listen.disabled &&
        !watch.hidden &&
        !editor?.busy() &&
        (!item.on || !options.busy()) &&
        video.isConnected &&
        video.parentNode === stage &&
        !video.srcObject &&
        video.currentSrc === localURL &&
        video.src === localURL &&
        video.defaultMuted &&
        video.disableRemotePlayback &&
        video.disablePictureInPicture &&
        !video.controls &&
        !video.paused &&
        !video.seeking &&
        !video.ended &&
        !video.error &&
        video.readyState >= 3 &&
        video.playbackRate === 1 &&
        performance.now() < item.until
      );
    }
    function allowSound(video) {
      if (hold?.video !== video) return false;
      if (
        hold.on &&
        !video.muted &&
        video.volume === LISTEN_VOLUME &&
        safe(hold)
      )
        return true;
      if (hold.on || !video.muted || video.volume !== 0) stopListening();
      return false;
    }
    async function checkSound(item) {
      if (hold !== item) return;
      if (!safe(item)) return stopListening();
      note.textContent = "Muted · Checking…";
      let allowed;
      try {
        allowed = await options.verifyListen();
      } catch {
        // A missing or interrupted check cannot authorize sound.
      }
      if (hold !== item) return;
      if (allowed !== true || !safe(item) || options.busy()) {
        stopListening();
        note.textContent =
          allowed === "capture" || options.busy()
            ? "Muted · Finish capture"
            : "Muted · Check failed";
        return;
      }
      item.on = true;
      item.until = item.started + LIMIT_MS;
      item.delay = window.setTimeout(() => {
        if (hold === item) stopListening();
      }, item.until - performance.now());
      listen.dataset.sound = "on";
      listen.textContent = "Release to mute";
      note.textContent = "Local only · Sound on";
      item.video.volume = LISTEN_VOLUME;
      item.video.muted = false;
    }
    function beginListening(event) {
      const pointer = event.type === "pointerdown";
      if (
        !event.isTrusted ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        (pointer
          ? !event.isPrimary || event.button !== 0 || event.buttons !== 1
          : event.key !== " " && event.key !== "Enter")
      )
        return;
      event.preventDefault();
      if (
        hold ||
        event.repeat ||
        !player ||
        listen.disabled ||
        !player.muted ||
        player.volume !== 0 ||
        !ready()
      )
        return;
      if (pointer) {
        listen.focus({ preventScroll: true });
        listen.setPointerCapture(event.pointerId);
      }
      const started = performance.now();
      const item = (hold = {
        video: player,
        pointer: event.pointerId,
        key: event.key,
        on: false,
        started,
        until: started + CHECK_MS,
        delay: null,
        watch: null,
      });
      if (!safe(item)) return stopListening();
      item.delay = window.setTimeout(() => void checkSound(item), HOLD_MS);
      item.watch = window.setInterval(() => {
        if (hold !== item || safe(item)) return;
        stopListening();
        if (!item.on && performance.now() >= item.until)
          note.textContent = "Muted · Try again";
      }, 80);
    }
    listen.addEventListener("pointerdown", beginListening);
    listen.addEventListener("keydown", beginListening);
    listen.addEventListener("pointermove", (event) => {
      if (hold?.pointer !== event.pointerId) return;
      if (
        event.buttons !== 1 ||
        document.elementFromPoint(event.clientX, event.clientY) !== listen
      )
        stopListening();
    });
    listen.addEventListener("contextmenu", (event) => event.preventDefault());
    listen.addEventListener("lostpointercapture", stopListening);
    listen.addEventListener("blur", stopListening);
    body.addEventListener("scroll", stopListening);
    for (const type of ["blur", "resize"])
      window.addEventListener(type, stopListening, { signal });
    document.addEventListener("freeze", stopListening, { signal });
    for (const type of ["pointerdown", "pointerup", "pointercancel", "keyup"])
      window.addEventListener(type, stopListening, { capture: true, signal });
    window.addEventListener(
      "keydown",
      (event) => {
        if (hold && !(event.repeat && event.key === hold.key)) stopListening();
      },
      { capture: true, signal },
    );

    function makeFinder() {
      const find = button(
        guide,
        "find",
        "Find words",
        toggleFind,
        "text-button",
      );
      const panel = el(watch, "div", "find-panel");
      panel.setAttribute("role", "search");
      panel.setAttribute("aria-label", "Subtitles");
      find.setAttribute("aria-controls", panel.id);
      // Preserve pasted line breaks as word boundaries.
      const field = el(panel, "div", "find-field");
      const query = el(field, "textarea", "query");
      query.rows = 1;
      query.autocomplete = "off";
      query.spellcheck = false;
      query.dir = "auto";
      query.enterKeyHint = "search";
      query.placeholder = "Word or phrase";
      query.setAttribute("autocapitalize", "off");
      query.setAttribute("aria-label", "Find words in subtitles");
      const clear = button(
        field,
        "find-clear",
        "Clear",
        () => {
          if (!available() || panel.hidden) return;
          reset();
          query.focus();
        },
        "text-button",
      );
      clear.setAttribute("aria-label", "Clear search");
      const actions = el(panel, "div", "find-actions");
      const back = button(
        actions,
        "find-prev",
        "Previous",
        () => move(-1),
        "text-button",
      );
      const count = el(actions, "span", "find-count", "", "clip-muted");
      count.setAttribute("role", "status");
      count.setAttribute("aria-atomic", "true");
      const forward = button(
        actions,
        "find-next",
        "Next",
        () => move(1),
        "text-button",
      );
      back.setAttribute("aria-label", "Previous match");
      forward.setAttribute("aria-label", "Next match");
      const help = el(
        panel,
        "p",
        "find-help",
        "Enter for next · Shift+Enter for previous",
        "clip-muted",
      );
      query.setAttribute("aria-describedby", help.id);

      let lines;
      let matches = [];
      let cursor = -1;
      function available() {
        return ready() && duration && !watch.hidden && !editor?.busy();
      }
      function reset() {
        query.value = count.textContent = "";
        clear.disabled = back.disabled = forward.disabled = true;
        lines = null;
        matches = [];
        cursor = -1;
      }
      function collapse() {
        reset();
        panel.hidden = true;
        browse.hidden = false;
        find.setAttribute("aria-expanded", "false");
        find.textContent = "Find words";
        find.dataset.icon = "search";
      }
      function toggleFind() {
        if (!available()) return;
        if (!panel.hidden) {
          collapse();
          find.focus();
          return;
        }
        panel.hidden = false;
        browse.hidden = true;
        find.setAttribute("aria-expanded", "true");
        find.textContent = "Close find";
        find.dataset.icon = "x";
        query.focus();
        panel.scrollIntoView({ block: "nearest" });
      }
      function search(event) {
        if (!available() || panel.hidden) return;
        matches = [];
        cursor = -1;
        clear.disabled = !query.value;
        back.disabled = forward.disabled = true;
        count.textContent = "";
        if (event.isComposing) return;
        if (
          event.type === "minutes:paste-rejected" ||
          query.value.length > 16000
        ) {
          count.textContent = "Try a shorter phrase";
          return;
        }
        const term = phrase(query.value);
        if (!term) return;
        // Index only the corrected copy, once per search session. One
        // result per cue, even when the phrase occurs several times.
        lines ??= cues.map((cue) => phrase(cue.text));
        for (let i = 0; i < lines.length; i++)
          if (lines[i].includes(term)) matches.push(i);
        back.disabled = forward.disabled = !matches.length;
        count.textContent = !matches.length
          ? "No matches"
          : matches.length +
            (matches.length === 1 ? " matching cue" : " matching cues");
      }
      function move(direction) {
        if (!available() || panel.hidden || !matches.length) return;
        const total = matches.length;
        if (cursor === -1 && direction < 0) cursor = 0;
        cursor = (cursor + direction + total) % total;
        const target = matches[cursor];
        jump(target);
        count.textContent =
          cursor + 1 + " of " + total + " · Cue " + (target + 1);
        panel.scrollIntoView({ block: "nearest" });
      }
      query.addEventListener("focus", () => {
        if (available() && !panel.hidden) pause();
      });
      query.addEventListener("input", search);
      query.addEventListener("compositionend", search);
      query.addEventListener("minutes:paste-rejected", search);
      watch.addEventListener("keydown", (event) => {
        if (
          panel.hidden ||
          event.defaultPrevented ||
          event.isComposing ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey
        )
          return;
        if (event.key === "Escape") {
          event.preventDefault();
          toggleFind();
        } else if (event.target === query && event.key === "Enter") {
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        }
      });
      collapse();
      return { collapse };
    }

    function makeMarks(video) {
      const book = timeMarks(duration);
      const pane = el(watch, "details", "marks");
      const summary = el(pane, "summary", "marks-title", "Time marks");
      const help = el(
        pane,
        "p",
        "marks-help",
        "Temporary marks clear when you close the player, switch videos or request a vault lock, even if canceled. Choose a time to return with playback paused.",
        "clip-muted",
      );
      const actions = el(pane, "div", "marks-actions", "", "clip-row");
      const mark = button(actions, "mark", "Mark this time", () => {
        if (!available()) return;
        pause();
        const field = book.add(Math.min(duration, current()), create);
        if (!field) return;
        update();
        field.focus();
      });
      mark.setAttribute("aria-describedby", help.id);
      const selectText = button(
        actions,
        "marks-select",
        "Select text",
        () => {
          if (!available() || !book.size) return;
          pause();
          plain.value = book.text();
          plain.hidden = copyHelp.hidden = false;
          plain.focus();
          plain.select();
        },
        "text-button",
      );
      const copyHelp = el(
        pane,
        "p",
        "marks-copy-help",
        "Use Copy to keep these times and labels.",
        "clip-muted",
      );
      const plain = el(pane, "textarea", "marks-text");
      plain.readOnly = true;
      plain.autocomplete = "off";
      plain.spellcheck = false;
      plain.rows = 3;
      plain.setAttribute("aria-label", "Time marks as plain text");
      plain.setAttribute("aria-describedby", copyHelp.id);
      const limit = el(pane, "p", "marks-limit", "", "clip-muted");
      limit.setAttribute("role", "status");
      const list = el(pane, "ol", "marks-list");

      function available() {
        return (
          video === player &&
          ready() &&
          pane.open &&
          !watch.hidden &&
          !body.inert &&
          !editor?.busy() &&
          !document.hidden
        );
      }
      function clearText() {
        plain.value = "";
        plain.hidden = copyHelp.hidden = true;
      }
      function update() {
        clearText();
        summary.textContent =
          "Time marks" + (book.size ? " (" + book.size + ")" : "");
        list.hidden = selectText.hidden = !book.size;
        mark.disabled = book.size >= MAX_MARKS;
        limit.textContent = mark.disabled
          ? "All " + MAX_MARKS + " marks are in use. Remove one to add another."
          : "";
      }
      function create(ms, nextField) {
        const time = clock(ms);
        // A timestamp can belong to multiple subtitles. Preserve the user's
        // chosen line when returning to a mark inside overlapping cues.
        const cue = cues[selected];
        const pinned = cue && cue.from <= ms && ms < cue.to ? selected : -1;
        const row = el(list, "li");
        if (nextField) list.insertBefore(row, nextField.parentNode);
        const go = button(row, "", time, () => {
          if (!available() || !row.isConnected) return;
          if (pinned >= 0) selected = pinned;
          set(ms, pinned >= 0);
          toggle.focus();
          stage.scrollIntoView({ block: "nearest" });
        });
        go.setAttribute("aria-label", "Go to " + time);
        const field = el(row, "input");
        field.type = "text";
        field.maxLength = MAX_LABEL;
        field.autocomplete = "off";
        field.spellcheck = false;
        field.dir = "auto";
        field.placeholder = "Label (optional)";
        field.setAttribute("aria-label", "Label (optional) for " + time);
        field.addEventListener("input", clearText);
        field.addEventListener("focus", () => {
          if (!video.paused && available()) pause();
        });
        const remove = button(
          row,
          "",
          "Remove",
          () => {
            if (!available() || !row.isConnected) return;
            book.remove(ms);
            row.remove();
            update();
            mark.focus();
          },
          "text-button",
        );
        remove.setAttribute("aria-label", "Remove mark at " + time);
        return field;
      }
      update();
      return {
        get size() {
          return book.size;
        },
        clear() {
          book.clear();
          clearText();
          pane.replaceChildren();
          pane.remove();
        },
      };
    }

    function stopFrames() {
      if (frame != null) player?.cancelVideoFrameCallback(frame);
      frame = null;
    }
    function pause() {
      stopListening();
      listen.disabled = true;
      stopFrames();
      player?.pause();
      toggle.textContent = "Play";
      toggle.dataset.icon = "play";
    }
    function dismissGuard(restore = false) {
      const origin = replacement ? select : done;
      replacement = null;
      guard.hidden = true;
      body.inert = done.hidden = false;
      if (restore) origin.focus({ preventScroll: true });
    }
    function leave(file = null) {
      if (!ready() || !guard.hidden || (file && editor?.busy())) return;
      if (!marks?.size) {
        if (file) void load(file);
        else close();
        return;
      }
      if (!editor?.busy()) pause();
      replacement = file;
      body.inert = done.hidden = true;
      guard.hidden = false;
      accept.textContent = file ? "Discard and switch" : "Discard and close";
      keep.focus();
    }
    function discard() {
      stopListening();
      dismissGuard();
      marks?.clear();
      marks = null;
      ++attempt;
      clearTimeout(timer);
      finder?.collapse();
      editor?.clear();
      editor = null;
      source.hidden = false;
      pause();
      const old = player;
      player = null;
      localURL = "";
      release(old);
      watch.hidden = true;
      select.textContent = "Choose video";
      note.textContent = "Local only · Muted";
      select.className = "button button-primary";
      intro.hidden = limits.hidden = false;
      duration = 0;
      lastClock = lastCue = -1;
      lastRender = "";
      words.replaceChildren();
      cueInfo.textContent =
        elapsed.textContent =
        mismatch.textContent =
        status.textContent =
        error.textContent =
          "";
    }
    function close() {
      if (closed) return;
      closed = true;
      showing = null;
      lifetime.abort();
      discard();
      input.value = "";
      cues = index = null;
      if (dialog.open) dialog.close();
      dialog.replaceChildren();
      dialog.remove();
      options.onClose?.();
      options = null;
    }

    // The cue number can point to a neighbour in a gap or to a search
    // result beyond the video. Only a visible, paused cue can set a cut.
    function syncCue() {
      if (!index || !editor?.setCue) return;
      const cue = cues[selected];
      editor.setCue(
        player.paused &&
          lastClock < duration &&
          cue.from <= lastClock &&
          lastClock < cue.to
          ? selected
          : -1,
      );
    }
    function show(ms, force = false) {
      if (!duration || !ready()) return;
      ms = Math.max(0, Math.min(duration, ms));
      if (ms !== lastClock) {
        seek.value = String(ms);
        const time = clock(ms);
        seek.setAttribute("aria-valuetext", time);
        elapsed.textContent = time + " / " + clock(duration);
        lastClock = ms;
      } else if (!force) {
        if (player.paused) syncCue();
        return;
      }
      if (!index) return;
      const state = index.at(ms, selected);
      if (!state.visible.includes(selected) && state.last >= 0 && !force)
        selected = state.visible[0] ?? state.last;
      if (lastCue !== selected || force) {
        const cue = cues[selected];
        cueInfo.textContent =
          "Cue " +
          (selected + 1) +
          " of " +
          cues.length +
          " · " +
          clock(cue.from) +
          " – " +
          clock(cue.to);
        if (document.activeElement !== number || force)
          number.value = String(selected + 1);
        previous.disabled = selected === 0;
        next.disabled = selected === cues.length - 1;
        lastCue = selected;
      }
      if (player.paused) syncCue();
      const key = state.visible.join(",") + "/" + state.more;
      if (key === lastRender) return;
      lastRender = key;
      words.replaceChildren();
      for (const id of state.visible) {
        const line = el(words, "p", "", cues[id].text);
        line.dir = "auto";
      }
      if (state.more)
        el(
          words,
          "p",
          "",
          "More cues overlap here. Choose a number to check another.",
        );
      if (!state.visible.length)
        el(words, "p", "", "No subtitle here", "clip-muted");
      words.scrollTop = 0;
    }

    function current() {
      return Math.round(player.currentTime * 1000);
    }
    function play() {
      if (!ready() || !duration || document.hidden || editor?.busy()) return;
      const video = player;
      if (!video.paused) {
        pause();
        return;
      }
      stopListening();
      note.textContent = "Local only · Muted";
      error.textContent = "";
      void video.play().catch(() => {
        if (video === player && !video.ended && ready() && video.paused)
          error.textContent = "Playback stopped. Choose Play to try again.";
      });
    }
    function loop() {
      if (
        !duration ||
        !ready() ||
        player.paused ||
        !player.requestVideoFrameCallback
      )
        return;
      frame = player.requestVideoFrameCallback(() => {
        frame = null;
        if (!ready() || !duration || player.paused || editor?.busy()) return;
        const ms = current();
        if (Math.abs(ms - lastClock) >= 40) show(ms);
        loop();
      });
    }
    function set(ms, force = false) {
      if (editor?.busy() || !player || !duration) return;
      pause();
      player.currentTime = ms / 1000;
      error.textContent = "";
      show(ms, force);
    }
    function jump(to) {
      if (
        !ready() ||
        editor?.busy() ||
        !duration ||
        to < 0 ||
        to >= cues.length
      )
        return;
      const focused = document.activeElement;
      selected = to;
      const start = cues[to].from;
      if (start >= duration) {
        set(duration, true);
        error.textContent = "Cue " + (to + 1) + " starts beyond the video.";
      } else set(start, true);
      if (previous.disabled && focused === previous) next.focus();
      if (next.disabled && focused === next) previous.focus();
    }
    function goTo() {
      if (!duration || !ready()) return;
      if (!number.value || !number.validity.valid) {
        error.textContent = "Enter a cue number from 1 to " + cues.length + ".";
        number.focus();
        return;
      }
      jump(number.valueAsNumber - 1);
    }
    function changed() {
      if (!ready() || !duration) return;
      set(Number(seek.value));
    }
    seek.addEventListener("input", changed);
    seek.addEventListener("keydown", (e) => {
      if (!ready() || !duration) return;
      const dir = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[
        e.key
      ];
      if (!dir) return;
      e.preventDefault();
      set(
        Math.max(
          0,
          Math.min(
            duration,
            Number(seek.value) + dir * (e.shiftKey ? 1000 : 100),
          ),
        ),
      );
    });
    number.addEventListener("focus", pause);
    number.addEventListener("keydown", (e) => {
      if (!e.isComposing && e.key === "Enter") {
        e.preventDefault();
        goTo();
      }
    });

    function failed(message) {
      discard();
      error.textContent = message;
      select.focus();
    }
    async function load(file) {
      if (!ready() || !file || editor?.busy()) return;
      discard();
      const id = attempt;
      const live = () => id === attempt && ready();
      status.textContent = "Checking video…";
      let blob;
      try {
        blob = await inspect(file);
      } catch (e) {
        if (live())
          failed(
            [unsupported, "Choose a video up to 2 GiB."].includes(e.message)
              ? e.message
              : unsupported,
          );
        return;
      }
      if (!live()) return;
      player = createVideo(allowSound);
      const video = player;
      stage.append(video);
      function metadata() {
        if (!live()) return;
        if (!playable(video)) {
          failed(
            "Choose a playable video up to 4K and 6 hours with a known duration.",
          );
          return;
        }
        duration = Math.floor(video.duration * 1000);
        if (duration < 1) {
          failed(mediaMessage);
          return;
        }
        clearTimeout(timer);
        intro.hidden = limits.hidden = true;
        select.textContent = "Change video";
        select.className = "text-button";
        status.textContent = "";
        watch.hidden = false;
        seek.max = String(duration);
        hint.hidden = !tagged;
        mismatch.textContent =
          index && index.end > duration
            ? "Some subtitles extend beyond the video. Check that the file matches."
            : "";
        if (index) jump(selected);
        else set(0);
        marks = makeMarks(video);
        editor = root.MinutesClipEditor.mount({
          body,
          source,
          watch,
          video,
          el,
          button,
          ready,
          options,
          createVideo,
          release,
          pause,
          clock,
          seek: set,
        });
        syncCue();
        toggle.focus({ preventScroll: true });
        body.scrollTop = 0;
      }
      video.addEventListener("loadedmetadata", metadata, { once: true });
      for (const type of [
        "pause",
        "seeking",
        "waiting",
        "stalled",
        "emptied",
        "abort",
        "ended",
        "error",
        "ratechange",
      ])
        video.addEventListener(type, () => {
          if (video !== player) return;
          stopListening();
          listen.disabled = true;
        });
      video.addEventListener("playing", () => {
        if (video === player && live() && !editor?.busy() && !video.paused)
          listen.disabled = typeof options.verifyListen !== "function";
      });
      video.addEventListener("error", () => {
        if (live()) failed(mediaMessage);
      });
      for (const kind of ["durationchange", "resize"])
        video.addEventListener(kind, () => {
          if (
            live() &&
            duration &&
            (!playable(video) || Math.floor(video.duration * 1000) !== duration)
          )
            failed(
              "Video duration or dimensions changed. Choose another file.",
            );
        });
      video.addEventListener("play", () => {
        if (!live() || document.hidden) {
          video.pause();
          return;
        }
        if (editor?.busy()) return;
        syncCue();
        toggle.textContent = "Pause";
        toggle.dataset.icon = "pause";
        stopFrames();
        loop();
      });
      video.addEventListener("pause", () => {
        if (!live() || editor?.busy()) return;
        stopFrames();
        toggle.textContent = "Play";
        toggle.dataset.icon = "play";
        if (duration && !video.seeking) show(current());
      });
      for (const kind of ["seeked", "timeupdate", "ended"])
        video.addEventListener(kind, () => {
          if (live() && duration && !video.seeking && !editor?.busy())
            show(current());
        });
      timer = window.setTimeout(() => {
        if (live()) failed(mediaMessage);
      }, 15000);
      localURL = URL.createObjectURL(blob);
      video.src = localURL;
      video.load();
    }

    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) leave(file);
    });
    // Canceling a replacement file picker must leave the old video and
    // range intact. Its cancel event bubbles to the dialog in Chromium.
    input.addEventListener("cancel", (event) => {
      event.stopPropagation();
      if (valid() && !editor?.busy()) select.focus({ preventScroll: true });
    });
    dialog.addEventListener("cancel", (event) => {
      if (event.target !== dialog) return;
      event.preventDefault();
      if (guard.hidden) leave();
      else dismissGuard(true);
    });
    dialog.addEventListener("close", close);
    window.addEventListener("pagehide", close, { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) {
          editor?.pause();
          pause();
        }
      },
      { signal },
    );
    dialog.showModal();
    select.focus();
    showing = Object.freeze({ close, mute: stopListening });
    return showing;
  }

  root.MinutesClipVideo = Object.freeze({
    open,
    clear,
    mute,
    inspect,
    playable,
    timeline,
    timeMarks,
    clock,
  });
})(typeof self !== "undefined" ? self : globalThis);
