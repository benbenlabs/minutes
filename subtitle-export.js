/* A subtitle copy has its own transient edits. No write path to the meeting. */
(function attachSubtitleExport(root) {
  "use strict";

  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_CUE = 16000;
  const MAX_EDIT = 240;
  const PAGE = 10;
  const formats = Object.freeze({ srt: "SRT", vtt: "WebVTT" });
  const coordinate =
    /^((transcript-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):(?:paste:)?(srt|vtt)):line-([1-9]\d{0,4}):ms-(0|[1-9]\d{0,9})-([1-9]\d{0,9})$/;
  const unsafe =
    /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029\ufeff\ufffe\uffff]/u;
  class SubtitleIssue extends Error {}
  function reject(message, cue = 0) {
    throw new SubtitleIssue((cue ? "Cue " + cue + " · " : "") + message);
  }

  // This is the only check on the ordinary panel render path. A single cue
  // can invite a preview but cannot establish timing for the remaining cues.
  function eligible(doc) {
    if (doc?.captureStatus !== "ended") return false;
    const first = doc.captions?.[0]?.sourceTurnId;
    return Boolean(
      doc.saveStatus === "saved" &&
      !doc.provenance &&
      typeof first === "string" &&
      coordinate.test(first),
    );
  }

  function source(doc) {
    if (
      !eligible(doc) ||
      typeof doc.id !== "string" ||
      !doc.id ||
      !Number.isSafeInteger(doc.revision) ||
      doc.revision < 1 ||
      !Number.isSafeInteger(doc.startedAt) ||
      doc.startedAt < 0 ||
      !Number.isSafeInteger(doc.endedAt) ||
      doc.endedAt > 253402300799999 ||
      !Array.isArray(doc.captions) ||
      doc.captions.length > 10000 ||
      !Array.isArray(doc.speakers) ||
      !Array.isArray(doc.corrections) ||
      doc.corrections.length > doc.captions.length
    )
      reject("Choose one saved SRT or WebVTT import with up to 10,000 cues.");

    const names = new Map();
    for (const speaker of doc.speakers) {
      if (
        typeof speaker?.id !== "string" ||
        !speaker.id ||
        names.has(speaker.id)
      )
        reject("Check the saved speaker identities before exporting.");
      names.set(speaker.id, speaker.displayName);
    }
    // Keep the exact saved lines. The transcript reader also normalizes
    // whitespace and uses glossary rules, which would change the file.
    const corrections = new Map();
    for (const edit of doc.corrections) {
      if (typeof edit?.text !== "string" || corrections.has(edit.turnId))
        reject("Check the saved corrections before exporting.");
      corrections.set(edit.turnId, edit.text);
    }
    const [, origin, importId, format] = coordinate.exec(
      doc.captions[0].sourceTurnId,
    );
    // Restoring a copy can change doc.id. The import ID in both turn fields
    // stays stable. Never rely on the editable import bookmark or guess ends
    // from the next start, especially for coincident and overlapping cues.
    let lastLine = format === "srt" ? -3 : 0;
    let previousStart = 0;
    let lastEnd = 0;
    let overlaps = 0;
    let named = 0;
    let size = 0;
    const cues = doc.captions.map((turn, index) => {
      const n = index + 1;
      const match =
        typeof turn?.sourceTurnId === "string" &&
        coordinate.exec(turn.sourceTurnId);
      if (
        !match ||
        match[1] !== origin ||
        turn.id !== "turn-" + importId + "-" + n
      )
        reject("Use the original, unmixed subtitle import.", n);
      const line = Number(match[4]);
      const from = Number(match[5]);
      const to = Number(match[6]);
      if (
        line > 60000 ||
        line - lastLine < (format === "srt" ? 4 : 3) ||
        from < previousStart ||
        to <= from ||
        to >= 3600000000 ||
        turn.at !== doc.startedAt + from
      )
        reject(
          "The saved timing is inconsistent. Check the original subtitles.",
          n,
        );
      lastLine = line;
      previousStart = from;
      if (from < lastEnd) overlaps++;
      lastEnd = Math.max(lastEnd, to);

      const text = corrections.has(turn.id)
        ? corrections.get(turn.id)
        : turn.text;
      corrections.delete(turn.id);
      if (typeof text !== "string" || text.length > MAX_CUE)
        reject("Use up to 16,000 characters per cue.", n);
      if ((size += text.length) > MAX_BYTES)
        reject("The saved text exceeds the 2 MiB subtitle limit.");
      const name = turn.speakerId ? names.get(turn.speakerId) : "";
      if (typeof name !== "string" || (!turn.speakerId && turn.rawSpeakerLabel))
        reject("Check the saved speaker for this cue.", n);
      if (turn.speakerId) named++;
      return { from, to, text, name: turn.speakerId ? name : null };
    });
    if (corrections.size || doc.startedAt + lastEnd !== doc.endedAt)
      reject(
        "The saved cues and meeting no longer agree. Check the original subtitles.",
      );
    return {
      id: doc.id,
      revision: doc.revision,
      startedAt: doc.startedAt,
      cues,
      overlaps,
      named,
      format,
      corrections: doc.corrections.length,
    };
  }

  function stamp(ms, format) {
    const two = (value) => String(Math.floor(value)).padStart(2, "0");
    return (
      two(ms / 3600000) +
      ":" +
      two((ms / 60000) % 60) +
      ":" +
      two((ms / 1000) % 60) +
      (format === "srt" ? "," : ".") +
      String(ms % 1000).padStart(3, "0")
    );
  }

  function visible(text) {
    return /\P{White_Space}/u.test(
      text.replace(/\p{Default_Ignorable_Code_Point}/gu, ""),
    );
  }

  function payload(text, format, n) {
    if (
      !visible(text) ||
      text.trim() !== text ||
      text.split("\n").some((line) => !line.trim())
    )
      reject(
        "Remove blank lines and spaces at the start or end of the cue.",
        n,
      );
    if (unsafe.test(text.replaceAll("\n", "")))
      reject("Remove tabs, control characters or direction overrides.", n);
    if (/^\{\s*"/.test(text))
      reject("Use plain caption text instead of JSON.", n);
    // Some SRT players also interpret SSA/ASS overrides and line escapes.
    if (format === "srt" && /\{\s*(?:\\|[yYfFsScCpPoO]:)|\\[Nnh]/.test(text))
      reject(
        "This text may be interpreted as styling in SRT. Choose WebVTT.",
        n,
      );
    return text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function build(track, options = {}) {
    const {
      format = track.format,
      speakers = false,
      find = "",
      replace = "",
    } = options;
    if (typeof format !== "string" || !Object.hasOwn(formats, format))
      reject("Choose SRT or WebVTT.");
    for (const value of [find, replace])
      if (
        typeof value !== "string" ||
        value.length > MAX_EDIT ||
        unsafe.test(value)
      )
        reject(
          "Use one line of up to 240 characters in each field, without control characters.",
        );
    if (replace && !find) reject("Enter text to find or clear both fields.");
    if (find && (!visible(find) || (replace && !visible(replace))))
      reject("Use visible text in each field.");
    if (find && find === replace)
      reject("Choose different replacement text or clear both fields.");

    const srt = format === "srt";
    const blocks = [];
    const video = options.video ? [] : null;
    const changes = [];
    let matches = 0;
    let length = 0;
    let lines = srt ? 0 : 2;
    let escaped = false;
    for (const [index, cue] of track.cues.entries()) {
      const n = index + 1;
      let text = cue.text;
      if (find) {
        const parts = text.split(find);
        const count = parts.length - 1;
        if (count) {
          matches += count;
          if (replace) {
            // Preflight expansion before allocating the result. join treats
            // replacement text such as $& and $1 literally.
            if (text.length + count * (replace.length - find.length) > MAX_CUE)
              reject("This replacement would exceed 16,000 characters.", n);
            text = parts.join(replace);
          }
          changes.push({ n, before: cue.text, after: text });
        }
      }
      if (speakers && cue.name !== null) {
        if (
          cue.name.length > 180 ||
          !visible(cue.name) ||
          unsafe.test(cue.name) ||
          cue.name !== cue.name.trim()
        )
          reject("Check this name in People or turn off speaker names.", n);
        if (!visible(text) || text.trim() !== text)
          reject("Check the saved text and any replacement for this cue.", n);
        text = cue.name + ": " + text;
      }
      // Plain text for local playback, before subtitle-specific escaping.
      if (video) video.push({ from: cue.from, to: cue.to, text });
      const encoded = payload(text, format, n);
      if (encoded !== text) escaped = true;
      const block =
        (srt ? n + "\n" : "") +
        stamp(cue.from, format) +
        " --> " +
        stamp(cue.to, format) +
        "\n" +
        encoded;
      if (block.length > MAX_CUE)
        reject("Timing, names and text must fit within 16,000 characters.", n);
      lines += block.split("\n").length + 1;
      if (lines > 60000)
        reject(
          "The file would exceed 60,000 lines. Try WebVTT or a shorter transcript.",
        );
      const chunk = (!srt && !index ? "WEBVTT\n\n" : "") + block + "\n\n";
      if ((length += chunk.length) > MAX_BYTES)
        reject(
          "The file would exceed 2 MiB. Try shorter text or omit speaker names.",
        );
      blocks.push(chunk);
    }
    const file = blocks.join("");
    const bytes = new TextEncoder().encode(file).length;
    if (bytes > MAX_BYTES)
      reject(
        "The file would exceed 2 MiB. Try shorter text or omit speaker names.",
      );
    return {
      file,
      format,
      blocks,
      bytes,
      escaped,
      changes,
      matches,
      ...(video ? { video } : {}),
    };
  }

  function quantity(number, noun, plural = noun + "s") {
    return number.toLocaleString() + " " + (number === 1 ? noun : plural);
  }

  // Build the dialog only for an explicit preview. Its lifetime also scopes
  // its events and any outstanding private read to this one invocation.
  function mount({ current, canUse, request, announce, download, videoTools }) {
    const trigger = document.getElementById("subtitle-export");
    let active;

    function clear() {
      if (!active) return;
      const view = active;
      active = null;
      view.dismiss();
    }
    function refresh() {
      const doc = current();
      const hidden = !eligible(doc);
      if (trigger.hidden !== hidden) trigger.hidden = hidden;
      if (!active || active.matches(doc)) return;
      clear();
      if (canUse())
        announce(
          "The saved meeting changed. Open Export subtitles again to review it.",
          true,
        );
    }

    function open() {
      if (!canUse() || active || document.querySelector("dialog[open]")) return;
      let track;
      try {
        track = source(current());
      } catch (error) {
        announce(
          error instanceof SubtitleIssue
            ? error.message
            : "Could not verify the subtitle timing.",
          true,
        );
        return;
      }
      let result;
      let clip;
      let timer;
      let checking = false;
      let page = 0;
      let change = 0;
      const view = {
        matches(doc) {
          return (
            eligible(doc) &&
            doc.id === track.id &&
            doc.revision === track.revision &&
            doc.startedAt === track.startedAt
          );
        },
        dismiss() {
          clearTimeout(timer);
          clip?.close();
          track = result = null;
          if (dialog.open) dialog.close();
          find.value = replace.value = "";
          before.textContent = after.textContent = preview.textContent = "";
          dialog.replaceChildren();
          dialog.remove();
          if (
            canUse() &&
            !trigger.hidden &&
            document.activeElement === document.body
          )
            trigger.focus({ preventScroll: true });
        },
      };
      function ready() {
        return (
          active === view && dialog.open && canUse() && view.matches(current())
        );
      }
      function el(parent, tag, text = "", id = "", className = "") {
        const node = document.createElement(tag);
        if (id) node.id = "subtitle-export-" + id;
        if (className) node.className = className;
        if (text) node.textContent = text;
        parent.append(node);
        return node;
      }
      function button(parent, label, id, handler, style = "text-button") {
        const node = el(parent, "button", label, id, style);
        node.type = "button";
        node.addEventListener("click", handler);
        return node;
      }
      function region(parent, tag, name, id, className) {
        const node = el(parent, tag, "", id, className);
        node.tabIndex = 0;
        node.setAttribute("role", "region");
        node.setAttribute("aria-label", name);
        return node;
      }
      function pager(parent, id, label, move) {
        const row = el(parent, "div", "", "", "sx-row sx-pager");
        const previous = button(row, "Previous", id + "-previous", () =>
          move(-1),
        );
        const range = el(row, "span", "", id + "-range");
        range.setAttribute("role", "status");
        const next = button(row, "Next", id + "-next", () => move(1));
        for (const action of [previous, next])
          action.setAttribute("aria-label", action.textContent + " " + label);
        return (start, end, count, text) => {
          const focused = document.activeElement;
          row.hidden = start === 0 && end === count;
          range.textContent = text;
          previous.disabled = start === 0;
          next.disabled = end === count;
          if (focused === next && next.disabled) previous.focus();
          if (focused === previous && previous.disabled) next.focus();
        };
      }

      const dialog = el(
        document.getElementById("workspace"),
        "dialog",
        "",
        "dialog",
        "editor-dialog subtitle-export",
      );
      const header = el(dialog, "header");
      const heading = el(header, "h2", "Export subtitles", "heading");
      dialog.setAttribute("aria-labelledby", heading.id);
      const totals = [quantity(track.cues.length, "cue")];
      if (track.corrections)
        totals.push(quantity(track.corrections, "correction"));
      if (track.overlaps) totals.push(quantity(track.overlaps, "overlap"));
      el(header, "p", totals.join(" · "), "totals");
      const body = el(dialog, "div", "", "", "sx-body");
      const scope = el(
        body,
        "p",
        "The whole saved transcript, including corrections. Filters, selections and glossary rules don’t apply.",
        "scope",
        "sx-muted",
      );
      dialog.setAttribute("aria-describedby", scope.id);
      const settings = el(body, "div", "", "", "sx-row sx-settings");
      const format = el(
        el(settings, "label", "Format"),
        "select",
        "",
        "format",
      );
      for (const type of ["srt", "vtt"])
        el(format, "option", formats[type] + " (." + type + ")").value = type;
      format.value = track.format;
      const speakerRow = el(settings, "label", "", "", "check-label");
      const speakers = el(speakerRow, "input", "", "speakers");
      speakers.type = "checkbox";
      el(speakerRow, "span", "Add speaker names");
      speakerRow.hidden = !track.named;
      const namesHint = el(body, "p", "", "names-hint", "sx-muted");
      namesHint.hidden = true;
      speakers.setAttribute("aria-describedby", namesHint.id);

      const edits = el(body, "section", "", "", "sx-edits");
      const editHeading = el(edits, "div", "", "", "sx-row");
      el(editHeading, "h3", "Change this copy");
      const reset = button(editHeading, "Clear", "reset", () => {
        if (!ready() || checking) return;
        find.value = replace.value = "";
        update();
        find.focus();
      });
      const editHint = el(
        edits,
        "p",
        "Match exact case, even within words. Closing or locking clears these edits. Your meeting stays unchanged.",
        "edit-hint",
        "sx-muted",
      );
      const fields = el(edits, "div", "", "", "sx-fields");
      function entry(label, id) {
        // A textarea preserves pasted line breaks for validation. A
        // single-line input would silently splice separate words together.
        const node = el(el(fields, "label", label), "textarea", "", id);
        node.rows = 1;
        node.autocomplete = "off";
        node.spellcheck = false;
        node.dir = "auto";
        node.setAttribute("autocapitalize", "off");
        node.setAttribute("aria-describedby", editHint.id);
        node.addEventListener("input", schedule);
        node.addEventListener("minutes:paste-rejected", () => {
          if (!ready() || checking) return;
          invalidate();
          error.textContent =
            "That paste was too long. Edit the fields or choose Clear.";
        });
        return node;
      }
      const find = entry("Find", "find");
      const replace = entry("Replace with", "replace");
      const count = el(edits, "p", "", "count");
      count.setAttribute("role", "status");
      const compare = el(edits, "div", "", "compare");
      const cueNumber = el(compare, "p", "", "cue");
      const changeRange = pager(compare, "change", "matching cue", (amount) => {
        if (!ready() || !result) return;
        change += amount;
        showChange();
      });
      el(compare, "strong", "Before");
      const before = region(
        compare,
        "p",
        "Before replacement",
        "before",
        "sx-line",
      );
      el(compare, "strong", "After");
      const after = region(
        compare,
        "p",
        "After replacement",
        "after",
        "sx-line",
      );

      const error = el(body, "p", "", "error");
      error.setAttribute("role", "alert");
      const proof = el(body, "section", "", "proof");
      const proofHeading = el(proof, "div", "", "", "sx-row");
      el(proofHeading, "h3", "Exact file preview");
      const size = el(proofHeading, "span", "", "size", "sx-muted");
      const viewClip = button(
        proofHeading,
        "Check with video",
        "video",
        checkVideo,
      );
      viewClip.setAttribute("aria-haspopup", "dialog");
      const pageRange = pager(proof, "page", "preview page", (amount) => {
        if (!ready() || !result) return;
        page += amount;
        showPage();
      });
      const preview = region(
        proof,
        "pre",
        "Exact subtitle file preview",
        "preview",
        "",
      );
      const escaping = el(proof, "p", "", "escaping", "sx-muted");
      const limits = el(body, "details", "", "", "sx-muted");
      el(limits, "summary", "Timing and format limits");
      el(
        limits,
        "p",
        "Original cue times and overlaps are kept. Plain UTF-8 text only. Styles, positions, source IDs and notes are left out. SRT numbers start at 1. Up to 2 MiB, 60,000 lines and 16,000 characters per cue including timing.",
      );
      const footer = el(dialog, "footer");
      const privacy = el(
        footer,
        "p",
        "Unencrypted file · No upload or sharing",
        "privacy",
      );
      const actions = el(footer, "div", "", "", "sx-row");
      button(
        actions,
        "Close",
        "close",
        () => {
          if (active === view) clear();
        },
        "button button-quiet",
      );
      const save = button(
        actions,
        "",
        "download",
        saveCopy,
        "button button-primary",
      );
      save.setAttribute("aria-describedby", privacy.id);

      function options() {
        return {
          format: format.value,
          speakers: speakers.checked,
          find: find.value,
          replace: replace.value,
        };
      }
      function showPage() {
        const start = page * PAGE;
        const total = result.blocks.length;
        const end = Math.min(start + PAGE, total);
        pageRange(start, end, total, start + 1 + "–" + end + " of " + total);
        preview.textContent = result.blocks.slice(start, end).join("");
        preview.scrollTop = 0;
      }
      function showChange() {
        const total = result.changes.length;
        const pair = result.changes[change];
        cueNumber.textContent = "Cue " + pair.n;
        changeRange(change, change + 1, total, change + 1 + " of " + total);
        before.textContent = pair.before;
        after.textContent = pair.after;
        before.scrollTop = after.scrollTop = 0;
        page = Math.floor((pair.n - 1) / PAGE);
        showPage();
      }
      function invalidate() {
        clearTimeout(timer);
        clip?.close();
        result = null;
        page = change = 0;
        viewClip.disabled =
          save.disabled =
          compare.hidden =
          proof.hidden =
            true;
        before.textContent = after.textContent = preview.textContent = "";
        error.textContent = count.textContent = "";
        reset.disabled = !find.value && !replace.value;
      }
      function schedule() {
        if (!ready() || checking) return;
        invalidate();
        count.textContent = "Updating preview…";
        timer = window.setTimeout(update, 180);
      }
      function update() {
        if (!ready() || checking) return;
        invalidate();
        save.textContent = "Download ." + format.value;
        namesHint.hidden = !track.named;
        namesHint.textContent = speakers.checked
          ? "Saved names precede " +
            quantity(track.named, "cue") +
            ". Find only searches cue text."
          : "Names already in the text stay in the file.";
        try {
          result = build(track, { ...options(), video: true });
        } catch (issue) {
          error.textContent =
            issue instanceof SubtitleIssue
              ? issue.message
              : "Could not prepare the file. Check the saved cues.";
          return;
        }
        if (find.value) {
          count.textContent =
            quantity(result.matches, "match", "matches") +
            " in " +
            quantity(result.changes.length, "cue") +
            "." +
            (!result.matches
              ? " Check case or choose Clear."
              : !replace.value
                ? " Enter a replacement or choose Clear."
                : "");
        }
        proof.hidden = false;
        escaping.hidden = !result.escaped;
        escaping.textContent =
          "The file escapes &, < and > as character references." +
          (format.value === "srt"
            ? " Some SRT players show the codes literally."
            : "");
        size.textContent = quantity(result.bytes, "byte");
        compare.hidden = !replace.value || !result.matches;
        if (compare.hidden) showPage();
        else showChange();
        // A video can carry the same text. Resolve unfinished or unmatched
        // edits before opening either route to a file.
        viewClip.disabled = save.disabled = Boolean(
          find.value && (!result.matches || !replace.value),
        );
      }

      async function verified(chosen, copy) {
        const reply = await request("session:get", { sessionId: track.id });
        if (!ready() || copy !== result) return false;
        const saved = reply?.data?.document;
        return Boolean(
          reply?.ok &&
          !reply.data?.recovery &&
          view.matches(saved) &&
          build(source(saved), chosen).file === copy.file &&
          build(source(current()), options()).file === copy.file,
        );
      }
      function checkVideo() {
        if (
          !ready() ||
          checking ||
          !result ||
          viewClip.disabled ||
          save.disabled ||
          clip
        )
          return;
        const copy = result;
        const chosen = options();
        clip = videoTools.open({
          cues: copy.video,
          index: !compare.hidden ? copy.changes[change].n - 1 : page * PAGE,
          ready: () => ready() && copy === result,
          verify: () => verified(chosen, copy),
          onClose() {
            clip = null;
            if (ready()) viewClip.focus();
          },
        });
      }
      async function saveCopy() {
        if (!ready() || checking || !result || save.disabled || clip) return;
        const chosen = options();
        const fields = [format, speakers, find, replace, reset, save, viewClip];
        checking = true;
        for (const field of fields) field.disabled = true;
        save.textContent = "Checking…";
        error.textContent = "";
        try {
          const ok = await verified(chosen, result);
          if (!ready()) return;
          if (!ok)
            reject(
              "The saved meeting changed. Close this preview and reopen the meeting.",
            );
          download(
            result.file,
            "Minutes-subtitles." + chosen.format,
            chosen.format === "vtt"
              ? "text/vtt;charset=utf-8"
              : "application/x-subrip;charset=utf-8",
          );
          clear();
          announce(
            formats[chosen.format] +
              " download requested. Keep the unencrypted file private.",
          );
        } catch (issue) {
          if (!ready()) return;
          checking = false;
          for (const field of fields) field.disabled = false;
          reset.disabled = !find.value && !replace.value;
          save.textContent = "Download ." + format.value;
          viewClip.disabled = save.disabled = issue instanceof SubtitleIssue;
          error.textContent =
            issue instanceof SubtitleIssue
              ? issue.message
              : "Could not confirm the saved meeting or start the download. Try again.";
          error.tabIndex = -1;
          error.focus();
        }
      }

      format.addEventListener("change", update);
      speakers.addEventListener("change", update);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (active === view) clear();
      });
      dialog.addEventListener("close", () => {
        if (active === view) clear();
      });
      active = view;
      dialog.showModal();
      update();
      format.focus();
    }

    trigger.addEventListener("click", open);
    refresh();
    return Object.freeze({ open, clear, refresh });
  }

  root.MinutesSubtitleExport = Object.freeze({
    eligible,
    source,
    build,
    mount,
  });
})(typeof self !== "undefined" ? self : globalThis);
