/* A deliberately separate review step for a local silent excerpt.
 * Only the newly encoded copy is selectable for download. */
(function attachClipEditor(root) {
  "use strict";

  const E = root.MinutesClipEncoder;
  const blocked =
    "Finish capture before making a clip. You can still check this video.";
  const interrupted =
    "The clip was cancelled. Keep this tab in view to try again.";
  const stale =
    "The source or vault changed. Reopen the video and check the range again.";

  // Both export paths share the same whole-cue cut. Work with the corrected
  // plain text from the subtitle preview. Never paint escaped SRT markup.
  function classify(cues, range, collect) {
    const included = [];
    let partial = 0;
    let leading = -1;
    let trailing = -1;
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const { from, to } = cue;
      if (from >= range.end || to <= range.start) continue;
      if (from < range.start || to > range.end) {
        partial++;
        // Starts are sorted, but a later cue can finish before an earlier one.
        if (from < range.start && leading < 0) leading = i;
        if (to > range.end && (trailing < 0 || to > cues[trailing].to))
          trailing = i;
        continue;
      }
      if (collect)
        included.push({
          from: from - range.start,
          to: to - range.start,
          text: cue.text,
        });
    }
    return { included, partial, leading, trailing };
  }
  function inside(cues, range) {
    const { included, partial } = classify(cues, range, true);
    return { included, partial };
  }
  function captions(cues, range) {
    if (!cues?.length) return null;
    const { included, partial } = inside(cues, range);
    if (!included.length) return { partial, count: 0, file: "" };
    const { file } = root.MinutesSubtitleExport.build({
      format: "srt",
      cues: included,
    });
    return { partial, count: included.length, file };
  }

  function mount({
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
    seek,
  }) {
    const duration = Math.floor(video.duration * 1000);
    const initial = Math.max(
      0,
      Math.min(Math.round(video.currentTime * 1000), duration - 1000),
    );
    const tagged = !!options.cues?.length;
    const container = el(body, "section", "cut");
    container.setAttribute("aria-label", "Trim video");
    const pane = el(container, "details", "trim");
    const label = el(pane, "summary", "trim-label", "Make a silent clip");
    pane.open = !tagged;
    if (!E.supported() || duration < 1000) {
      label.textContent = "Clip export unavailable";
      el(
        pane,
        "p",
        "",
        duration < 1000
          ? "Choose a video at least one second long."
          : "Video export requires VP8 encoding in this browser. You can still check the video.",
        "clip-muted",
      );
      return {
        clear() {
          container.remove();
        },
        pause() {},
        busy: () => false,
      };
    }
    const tools = el(pane, "div", "ranges");
    const setCue = tagged ? cueControls() : null;
    function cueControls() {
      const marks = el(tools, "div", "cue-actions");
      const hint = el(
        tools,
        "p",
        "cue-help",
        "Pause on a caption to use its start or end.",
        "clip-muted",
      );
      let selected;
      const first = button(marks, "cue-from", "", () => mark("from", start));
      const last = button(marks, "cue-to", "", () => mark("to", end));
      function mark(edge, input) {
        if (
          !available() ||
          busy() ||
          !pane.open ||
          document.hidden ||
          !video.paused
        )
          return;
        const cue = options.cues[selected];
        if (!cue || cue[edge] > duration) return;
        // Leave the other endpoint alone, even for a temporarily invalid cut.
        input.value = String(cue[edge] / 1000);
        changed();
      }
      return (index) => {
        if (index === selected) return;
        selected = index;
        const cue = options.cues[index];
        marks.hidden = !cue;
        hint.hidden = !!cue;
        if (!cue) return;
        first.textContent = "Start with cue " + (index + 1);
        last.textContent = "End with cue " + (index + 1);
        el(first, "span", "", clock(cue.from));
        el(last, "span", "", clock(cue.to));
        last.disabled = cue.to > duration;
      };
    }
    el(
      tools,
      "p",
      "",
      tagged
        ? "Choose 1 second to 2 minutes. No sound. You can save a separate .srt after review."
        : "Choose 1 second to 2 minutes. Pictures only, with no sound. For captions, open an imported SRT or VTT and choose Export subtitles → Check with video.",
      "clip-muted",
    );
    const row = el(tools, "div", "fields");
    const start = field("from", "From", initial);
    const end = field("to", "To", Math.min(duration, initial + 30000));
    function field(id, title, ms) {
      const group = el(row, "div");
      const prompt = el(group, "label", "", title + " (seconds)");
      const input = el(group, "input", id);
      prompt.htmlFor = input.id;
      input.type = "number";
      input.step = "0.001";
      input.min = "0";
      input.max = String(duration / 1000);
      input.value = String(ms / 1000);
      input.required = true;
      input.inputMode = "decimal";
      input.autocomplete = "off";
      input.addEventListener("input", changed);
      const action = id === "from" ? "Start" : "End";
      const mark = button(
        group,
        "set-" + id,
        action + (tagged ? " at playhead" : " here"),
        () => {
          if (!available() || current || working) return;
          pause();
          input.value = String(
            Math.max(
              0,
              Math.min(duration, Math.round(video.currentTime * 1000)),
            ) / 1000,
          );
          changed();
        },
        "text-button",
      );
      if (!tagged)
        mark.setAttribute("aria-label", action + " here at video position");
      return input;
    }
    const rail = el(tools, "div", "selection");
    rail.setAttribute("aria-hidden", "true");
    const fill = el(rail, "span");
    const summary = el(tools, "p", "span", "", "clip-muted");
    summary.setAttribute("role", "status");
    const burn = tagged
      ? el(tools, "label", "words-label", "", "check-label")
      : null;
    const burnCheck = tagged ? el(burn, "input", "include-words") : null;
    const inkInfo = tagged
      ? el(tools, "p", "words-info", "", "clip-muted")
      : null;
    const inkCopy = tagged ? el(tools, "pre", "words-copy") : null;
    if (tagged) {
      burnCheck.type = "checkbox";
      burnCheck.autocomplete = "off";
      burnCheck.checked = false;
      burnCheck.setAttribute("aria-describedby", inkInfo.id);
      burnCheck.addEventListener("change", changed);
      burn.append("Show captions in the video");
      inkInfo.setAttribute("role", "status");
      inkCopy.dir = "auto";
      inkCopy.tabIndex = 0;
      inkCopy.setAttribute("role", "region");
      inkCopy.setAttribute(
        "aria-label",
        "Captions that will appear below the picture",
      );
    }
    const action = el(tools, "div", "", "", "clip-row");
    const make = button(
      action,
      "make",
      "Make review copy",
      prepare,
      "button button-primary",
    );
    const check = button(
      action,
      "check-range",
      "Go to start",
      () => {
        const value = range();
        if (available() && value && !working && !current) {
          seek(value.start);
          watch.scrollIntoView({ block: "start" });
          document.getElementById("clip-play")?.focus({ preventScroll: true });
        }
      },
      "text-button",
    );
    const progress = el(container, "div", "progress");
    progress.hidden = true;
    const progressTitle = el(
      progress,
      "h3",
      "progress-title",
      "Preparing your clip",
    );
    const bar = el(progress, "progress", "bar");
    bar.max = 100;
    bar.value = 0;
    bar.setAttribute("aria-labelledby", progressTitle.id);
    const progressText = el(progress, "p", "work", "", "clip-muted");
    const cancel = button(progress, "cancel", "Cancel", () =>
      cancelWork("Clip cancelled. No file was downloaded.", true),
    );
    const proof = el(container, "section", "review");
    proof.hidden = true;
    const heading = el(proof, "h3", "review-heading", "Check the silent copy");
    proof.setAttribute("aria-labelledby", heading.id);
    const details = el(proof, "p", "review-details", "", "clip-muted");
    const surface = el(proof, "div", "out");
    const playback = el(proof, "div", "review-row", "", "clip-row");
    const toggle = button(playback, "replay", "Play", review);
    toggle.dataset.icon = "play";
    const counter = el(playback, "span", "counter", "", "clip-muted");
    const position = el(proof, "input", "position");
    position.type = "range";
    position.min = "0";
    position.step = "1";
    position.setAttribute("aria-label", "Clip position");
    position.addEventListener("input", () => {
      if (!available() || !current?.loaded || writing) return;
      current.media.pause();
      current.media.currentTime = position.valueAsNumber / 1000;
      tick(current);
    });
    const confirm = el(proof, "label", "confirm", "", "check-label");
    const consent = el(confirm, "input", "consent");
    consent.type = "checkbox";
    const consentText = document.createTextNode("");
    confirm.append(consentText);
    consent.addEventListener("change", actions);
    const privacy = el(
      proof,
      "p",
      "public",
      "Unencrypted WebM · No audio or subtitle track",
      "clip-muted",
    );
    const buttons = el(proof, "div", "", "", "clip-row");
    const edit = button(buttons, "edit", "Edit range", () => {
      if (!available() || !current || writing) return;
      reset("", "", true);
    });
    const save = button(
      buttons,
      "download",
      "Download clip",
      () => void download(false),
      "button button-primary",
    );
    save.setAttribute("aria-describedby", privacy.id);
    const sidecar = el(proof, "details", "sidecar");
    sidecar.hidden = !tagged;
    const subtitleTitle = el(sidecar, "summary", "", "Matching subtitles");
    const counts = el(sidecar, "p", "srt-info", "", "clip-muted");
    const copy = el(sidecar, "pre", "srt");
    copy.dir = "auto";
    copy.tabIndex = 0;
    copy.setAttribute("role", "region");
    copy.setAttribute("aria-label", "Exact clip subtitle file");
    const approval = el(sidecar, "label", "", "", "check-label");
    const shareText = el(approval, "input", "srt-consent");
    shareText.type = "checkbox";
    approval.append("I checked the words and names in this unencrypted file.");
    shareText.addEventListener("change", actions);
    const saveText = button(
      sidecar,
      "srt-download",
      "Download .srt",
      () => void download(true),
    );
    // Toggle is queued after disclosure. Never show stale or empty output
    // controls in the interval between activation and rendering the text.
    copy.hidden = approval.hidden = saveText.hidden = true;
    subtitleTitle.addEventListener("click", () => {
      if (!current) return;
      copy.hidden = approval.hidden = saveText.hidden = true;
      shareText.checked = false;
      saveText.disabled = true;
    });
    sidecar.addEventListener("toggle", subtitleProof);
    const notice = el(container, "p", "notice", "", "clip-muted");
    notice.setAttribute("role", "status");
    const error = el(container, "p", "failure");
    error.setAttribute("role", "alert");
    error.tabIndex = -1;
    let disposed = false;
    let working = null;
    let current = null;
    let writing = false;
    let serial = 0;
    let loadTimer = null;
    let abortReason = "";
    function available() {
      return !disposed && ready();
    }
    function range() {
      if (!start.validity.valid || !end.validity.valid) return null;
      try {
        return {
          ...E.range(
            Math.round(start.valueAsNumber * 1000),
            Math.round(end.valueAsNumber * 1000),
            duration,
          ),
          words: !!burnCheck?.checked,
        };
      } catch {
        return null;
      }
    }
    function same(value) {
      const proposed = range();
      return (
        proposed &&
        proposed.start === value.start &&
        proposed.end === value.end &&
        proposed.words === value.words
      );
    }
    function captionText(cues) {
      return cues
        .map((cue) => clock(cue.from) + " – " + clock(cue.to) + "\n" + cue.text)
        .join("\n\n");
    }
    function edgeText(leading, trailing) {
      const first = options.cues[leading];
      const last = options.cues[trailing];
      if (first && leading === trailing)
        return ` Cue ${leading + 1} runs from ${clock(first.from)} to ${clock(first.to)}.`;
      return (
        (first ? ` Cue ${leading + 1} starts at ${clock(first.from)}.` : "") +
        (last ? ` Cue ${trailing + 1} ends at ${clock(last.to)}.` : "")
      );
    }
    function wordPreview(value) {
      if (!tagged) return;
      inkInfo.hidden = true;
      inkCopy.hidden = true;
      inkCopy.textContent = inkInfo.textContent = "";
      if (!value) return;
      const { included, partial, leading, trailing } = classify(
        options.cues,
        value,
        value.words,
      );
      if (!value.words && !partial) return;
      inkInfo.hidden = false;
      const edges = edgeText(leading, trailing);
      if (!value.words) {
        inkInfo.textContent =
          "The .srt leaves out " +
          partial +
          (partial === 1 ? " cue" : " cues") +
          " crossing the cut." +
          edges;
        return;
      }
      const omitted = partial
        ? " " + partial + " crossing the cut left out." + edges
        : "";
      if (!included.length) {
        inkInfo.textContent =
          "No complete captions here." +
          omitted +
          " Adjust the range or turn captions off.";
        make.disabled = true;
        return;
      }
      if (
        included.length > 1500 ||
        included.reduce((n, c) => n + c.text.length, 0) > 64000
      ) {
        inkInfo.textContent =
          "Too many words to show in the video. Shorten the range or keep the .srt separate." +
          omitted;
        make.disabled = true;
        return;
      }
      inkInfo.textContent =
        included.length +
        (included.length === 1 ? " caption" : " captions") +
        " permanently added below the picture." +
        omitted +
        " Check names and wording. Preview times start at the cut.";
      inkCopy.textContent = captionText(included);
      inkCopy.hidden = false;
      inkCopy.scrollTop = 0;
    }
    function changed() {
      if (disposed) return;
      if (current || working) {
        reset("", "The range changed. Make another copy to review.", false);
        return;
      }
      const value = range();
      notice.textContent = error.textContent = "";
      make.disabled = check.disabled = !value;
      fill.hidden = !value;
      wordPreview(value);
      if (!value) {
        summary.textContent =
          "Use times from 0 to " +
          duration / 1000 +
          " seconds, 1 to 120 seconds apart.";
        if (tagged && start.validity.valid && end.validity.valid) {
          const seconds = end.valueAsNumber - start.valueAsNumber;
          summary.textContent =
            seconds <= 0
              ? "Choose an end after the start."
              : seconds < 1
                ? "Choose an earlier start or later end for at least 1 second."
                : "Choose a shorter range of up to 2 minutes.";
        }
        summary.classList.add("clip-issue");
        return;
      }
      summary.classList.remove("clip-issue");
      fill.style.left = (value.start / duration) * 100 + "%";
      fill.style.width = (value.length / duration) * 100 + "%";
      summary.textContent =
        clock(value.start) +
        " – " +
        clock(value.end) +
        " · " +
        value.length / 1000 +
        " s";
    }
    function clearProof() {
      ++serial;
      writing = false;
      clearTimeout(loadTimer);
      const old = current;
      current = null;
      if (old) release(old.media);
      consent.checked = shareText.checked = false;
      sidecar.open = false;
      copy.hidden = approval.hidden = saveText.hidden = true;
      copy.textContent =
        counts.textContent =
        details.textContent =
        counter.textContent =
          "";
      save.disabled = saveText.disabled = true;
    }
    function reset(message = "", noticeText = "", focus = false) {
      if (disposed) return;
      const pending = working;
      working = null;
      pending?.abort();
      clearProof();
      pause();
      pane.hidden = source.hidden = watch.hidden = false;
      proof.hidden = progress.hidden = true;
      changed();
      error.textContent = message;
      notice.textContent = noticeText;
      const value = range();
      if (value && video.readyState >= 1) seek(value.start);
      if (focus) {
        if (message) error.focus();
        else if (make.disabled) start.focus();
        else make.focus();
      }
    }
    function cancelWork(message, focus = false) {
      if (!working && !(current && !current.loaded)) return;
      reset("", message, focus);
    }
    function busy() {
      return !!working || !!current;
    }
    function suspend() {
      cancelWork(interrupted);
      if (current) {
        current.media.pause();
        consent.checked = shareText.checked = false;
        serial++;
        writing = false;
        notice.textContent = "Check the copy again before downloading.";
        actions();
      }
    }
    function clear() {
      if (disposed) return;
      disposed = true;
      working?.abort();
      working = null;
      clearProof();
      container.replaceChildren();
      container.remove();
    }
    async function prepare() {
      const value = range();
      if (!value || !pane.open || !available() || busy() || document.hidden)
        return;
      if (make.disabled) return;
      const cues = value.words ? inside(options.cues, value).included : null;
      if (
        cues &&
        (!cues.length ||
          inkCopy.hidden ||
          inkCopy.textContent !== captionText(cues))
      ) {
        changed();
        error.textContent = "The captions changed. Check the wording again.";
        error.focus();
        return;
      }
      const job = (working = new AbortController());
      const alive = () =>
        working === job && available() && !document.hidden && same(value);
      pause();
      notice.textContent = error.textContent = "";
      proof.hidden = pane.hidden = source.hidden = watch.hidden = true;
      progress.hidden = false;
      bar.value = 0;
      progressText.textContent = "Checking local access…";
      cancel.focus();
      try {
        const allowed = await options.verify(true);
        if (!alive()) return;
        if (!allowed || options.busy()) {
          reset(options.busy() ? blocked : stale, "", true);
          return;
        }
        progressText.textContent =
          "Keep this panel open for about " +
          Math.ceil(value.length / 1000) +
          " seconds. Your video stays here.";
        const result = await E.encode({
          video,
          start: value.start,
          end: value.end,
          cues,
          signal: job.signal,
          ready: () => {
            if (!alive()) return false;
            if (options.busy()) {
              abortReason = blocked;
              return false;
            }
            return true;
          },
          progress: (value) => {
            bar.value = value;
          },
        });
        if (!alive()) return;
        reveal(value, result, cues?.length ?? 0);
        working = null;
      } catch (problem) {
        if (working === job && available()) {
          const text =
            abortReason ||
            (job.signal.aborted || document.hidden
              ? interrupted
              : E.issue(problem));
          reset(text, "", true);
        }
      } finally {
        abortReason = "";
        if (working === job) cancelWork(interrupted);
      }
    }

    function actions() {
      const enabled = !!current?.loaded && !writing;
      consent.disabled = toggle.disabled = position.disabled = !enabled;
      edit.disabled = writing;
      save.disabled = !enabled || !consent.checked;
      shareText.disabled = !enabled || !current?.subtitle?.file;
      saveText.disabled =
        shareText.disabled || !shareText.checked || !sidecar.open;
    }
    function subtitleProof() {
      if (!available() || !current) return;
      shareText.checked = false;
      current.subtitle = null;
      copy.textContent = counts.textContent = "";
      copy.hidden = approval.hidden = saveText.hidden = true;
      if (sidecar.open && tagged) {
        try {
          const result = captions(options.cues, current.range);
          current.subtitle = result;
          counts.textContent =
            (result.count
              ? result.count +
                (result.count === 1 ? " complete cue" : " complete cues") +
                " · Times start at the cut."
              : "No complete cues are inside this clip.") +
            (result.partial
              ? " " + result.partial + " crossing the boundary left out."
              : "");
          if (result.file) {
            copy.textContent = result.file;
            copy.scrollTop = 0;
            copy.hidden = approval.hidden = saveText.hidden = false;
          }
        } catch {
          counts.textContent =
            "These cues cannot be exported as a matching SRT. Try a shorter range.";
        }
      }
      actions();
    }
    function tick(projection) {
      if (current !== projection || !available()) return;
      const at = Math.min(
        current.range.length,
        Math.round(current.media.currentTime * 1000),
      );
      position.value = String(at);
      position.setAttribute("aria-valuetext", clock(at));
      counter.textContent = clock(at) + " / " + clock(current.range.length);
      const paused = current.media.paused;
      toggle.textContent = paused ? "Play" : "Pause";
      toggle.dataset.icon = paused ? "play" : "pause";
    }
    function review() {
      if (!current?.loaded || writing || !available() || document.hidden)
        return;
      const item = current;
      if (!item.media.paused) {
        item.media.pause();
        return;
      }
      error.textContent = "";
      void item.media.play().catch(() => {
        if (item === current && available())
          error.textContent = "Playback stopped. Choose Play to try again.";
      });
    }
    function reveal(value, result, wordCount) {
      const media = createVideo();
      const projection = (current = {
        range: value,
        media,
        blob: result.blob,
        loaded: false,
        subtitle: null,
      });
      const intact = () => projection === current && available();
      surface.append(media);
      function failure() {
        if (intact())
          reset(
            "Could not check the encoded video. Try another range.",
            "",
            true,
          );
      }
      media.addEventListener("error", failure);
      loadTimer = window.setTimeout(failure, 15000);
      media.addEventListener(
        "loadeddata",
        () => {
          if (!intact()) return;
          if (
            !Number.isFinite(media.duration) ||
            Math.abs(media.duration * 1000 - value.length) > 2 ||
            media.videoWidth !== result.width ||
            media.videoHeight !== result.height
          ) {
            failure();
            return;
          }
          clearTimeout(loadTimer);
          progress.hidden = true;
          proof.hidden = false;
          projection.loaded = true;
          consentText.textContent = value.words
            ? "I checked the pictures, names and captions for private details."
            : "I checked the pictures for private details.";
          privacy.textContent = value.words
            ? "Unencrypted WebM · No audio · " +
              wordCount +
              (wordCount === 1 ? " caption" : " captions") +
              " in the picture. They can’t be switched off."
            : "Unencrypted WebM · No audio or subtitle track";
          details.textContent =
            clock(value.start) +
            " – " +
            clock(value.end) +
            " · " +
            result.width +
            " × " +
            result.height +
            " · " +
            Math.ceil(result.blob.size / 1024).toLocaleString() +
            " KB";
          position.max = String(value.length);
          tick(projection);
          actions();
          toggle.focus({ preventScroll: true });
          body.scrollTop = 0;
        },
        { once: true },
      );
      for (const type of ["play", "pause", "ended", "timeupdate", "seeked"])
        media.addEventListener(type, () => {
          if (intact()) tick(projection);
        });
      progressText.textContent = "Checking the silent copy…";
      bar.value = 100;
      media.preload = "auto";
      media.src = URL.createObjectURL(result.blob);
      media.load();
    }
    async function download(subtitle) {
      const item = current;
      if (
        !item?.loaded ||
        writing ||
        !available() ||
        document.hidden ||
        !same(item.range)
      )
        return;
      const button = subtitle ? saveText : save;
      const agree = subtitle ? shareText : consent;
      if (
        button.disabled ||
        !agree.checked ||
        (subtitle && (!item.subtitle?.file || !sidecar.open))
      )
        return;
      const token = ++serial;
      writing = true;
      actions();
      item.media.pause();
      error.textContent = "";
      notice.textContent = "Checking local access…";
      try {
        const ok = await options.verify(false);
        if (item !== current || serial !== token || !available()) return;
        if (!ok) {
          reset(stale, "", true);
          return;
        }
        if (!agree.checked || !same(item.range) || document.hidden) {
          notice.textContent = "Download cancelled.";
          return;
        }
        if (subtitle) {
          if (
            !sidecar.open ||
            !item.subtitle?.file ||
            item.subtitle.file !== copy.textContent
          ) {
            notice.textContent = "Check the subtitles again.";
            return;
          }
          options.download(
            item.subtitle.file,
            "Minutes-clip.srt",
            "application/x-subrip;charset=utf-8",
          );
        } else options.download(item.blob, "Minutes-clip.webm", "video/webm");
        notice.textContent = subtitle
          ? "Subtitle download requested."
          : "Silent video download requested.";
        agree.checked = false;
        notice.tabIndex = -1;
        notice.focus();
      } catch {
        if (item === current && serial === token && available()) {
          error.textContent =
            "Could not check the source or start the download. Try again.";
          error.focus();
          notice.textContent = "";
        }
      } finally {
        if (item === current && serial === token) {
          writing = false;
          actions();
        }
      }
    }
    changed();
    return { clear, pause: suspend, busy, setCue };
  }

  root.MinutesClipEditor = Object.freeze({ mount, captions, inside });
})(typeof self !== "undefined" ? self : globalThis);
