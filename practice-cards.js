/* A private, disposable copy of the words in the editor. No meeting reader,
   grading, background work or writes. Only opening the dialog reads a note. */
(function (root) {
  "use strict";
  const limit = 16000;
  const question = /[?？؟፧]$/u;
  const visible = /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

  function parse(text) {
    const cards = [];
    let skipped = 0;
    if (text.length > limit) return { cards, skipped, tooLong: true };
    let pending = "";
    for (const raw of text.split(/\r\n?|[\n\u2028\u2029]/u)) {
      const line = raw.trim();
      const written = visible.test(line);
      const asks = question.test(line);
      // A blank line or another question leaves the first one unanswered.
      if (pending) {
        if (written && !asks) {
          cards.push({ front: pending, back: line });
          pending = "";
          continue;
        }
        skipped++;
        pending = "";
      }
      if (!written) continue;
      // Require a space after an ASCII colon so times and links stand alone.
      // A translation may itself be a question on either side of the colon.
      const split = line.search(/:(?=\s)|：/u);
      const front = split > 0 ? line.slice(0, split).trimEnd() : "";
      const back = split > 0 ? line.slice(split + 1).trimStart() : "";
      if (visible.test(front) && visible.test(back))
        cards.push({ front, back });
      else if (asks && visible.test(line.slice(0, -1))) pending = line;
      else skipped++;
    }
    if (pending) skipped++;
    return { cards, skipped, tooLong: false };
  }

  // A card marked Again appears in the next round, never twice in this one.
  function session(all) {
    let round = all,
      again = [],
      index = 0,
      revealed = false;
    return function step(action = "") {
      if (
        action === "restart" ||
        (action === "retry" && index === round.length && again.length)
      ) {
        round = action === "retry" ? again : all;
        again = [];
        index = 0;
        revealed = false;
      } else if (round[index] && action === "show") revealed = true;
      else if (revealed && (action === "again" || action === "got")) {
        if (action === "again") again.push(round[index]);
        index++;
        revealed = false;
      }
      return {
        index,
        total: round.length,
        front: round[index]?.front || "",
        back: revealed ? round[index].back : "",
        repeat: again.length,
      };
    };
  }

  function element(parent, tag, id, text = "") {
    const item = document.createElement(tag);
    item.id = "cards-" + id;
    item.textContent = text;
    parent.append(item);
    return item;
  }
  function button(parent, id, label, run, style = "button button-quiet") {
    const item = element(parent, "button", id, label);
    item.type = "button";
    item.className = style;
    item.addEventListener("click", run);
    return item;
  }
  function quantity(n) {
    return n + (n === 1 ? " card" : " cards");
  }
  function mount({ actions, source, active }) {
    const trigger = button(
      actions,
      "open",
      "Practice cards",
      open,
      "text-button",
    );
    trigger.hidden = true;
    trigger.dataset.icon = "graduation-cap";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.title =
      "Practice from a copy of your notes or just the selected lines";
    let current = null;

    function open() {
      if (current || !active() || document.querySelector("dialog[open]"))
        return;
      const area = source();
      const selected = area && area.selectionEnd > area.selectionStart;
      const length = selected
        ? area.selectionEnd - area.selectionStart
        : area?.textLength || 0;
      // A Brief can exceed the note limit. Never insert a clipped copy.
      const tooLong = length > limit;
      let original =
        !length || tooLong
          ? ""
          : selected
            ? area.value.slice(area.selectionStart, area.selectionEnd)
            : area.value;
      const dialog = element(
        document.getElementById("workspace"),
        "dialog",
        "dialog",
      );
      dialog.className = "editor-dialog";
      const header = element(dialog, "div", "header");
      const title = element(header, "h2", "title", "Practice cards");
      dialog.setAttribute("aria-labelledby", title.id);
      const close = button(header, "close", "Close", dismiss);
      const editor = element(dialog, "div", "editor");
      const label = element(
        editor,
        "label",
        "label",
        original
          ? selected
            ? "Copy of your selection"
            : "Copy of your notes"
          : "Type or paste your own cards",
      );
      const help = element(
        editor,
        "p",
        "help",
        "Write “Term: meaning” on one line, or end a question with ? and put the answer on the next line.",
      );
      if (tooLong)
        element(
          editor,
          "p",
          "limit",
          "Your notes exceed 16,000 characters. Select a shorter part in your notes or paste it here.",
        );
      const field = element(editor, "textarea", "text");
      field.autocomplete = "off";
      field.spellcheck = false;
      field.dir = "auto";
      field.rows = 6;
      field.maxLength = limit;
      field.placeholder =
        "What makes leaves green?\nChlorophyll\n\nBonjour: Hello";
      field.value = original;
      label.htmlFor = field.id;
      const note = element(
        editor,
        "p",
        "privacy",
        "Only in this panel. Closing clears your practice text and leaves your notes unchanged.",
      );
      note.dataset.icon = "lock-keyhole";
      const review = element(dialog, "div", "review");
      const row = element(review, "div", "row");
      const count = element(row, "span", "count");
      button(row, "edit", "Edit text", () => compose(true), "text-button");
      const progress = element(review, "progress", "progress");
      progress.setAttribute("aria-hidden", "true");
      const face = element(review, "div", "face");
      face.setAttribute("role", "region");
      face.setAttribute("aria-label", "Practice card");
      face.tabIndex = 0;
      const front = element(face, "h3", "front");
      front.dir = "auto";
      const response = element(face, "div", "response");
      element(response, "span", "answer", "Answer");
      const back = element(response, "p", "back");
      back.dir = "auto";
      const hint = element(review, "p", "hint");

      const warning = element(dialog, "div", "warning");
      const message = element(
        warning,
        "h3",
        "message",
        "Discard your practice edits?",
      );
      const loss = element(
        warning,
        "p",
        "loss",
        "Changes here haven’t been saved. Your original notes will stay as they are.",
      );

      const footer = element(dialog, "div", "buttons");
      const tally = element(footer, "p", "tally");
      tally.setAttribute("role", "status");
      field.setAttribute(
        "aria-describedby",
        [help.id, tooLong ? "cards-limit" : "", tally.id, note.id]
          .filter(Boolean)
          .join(" "),
      );
      const primary = "button button-primary";
      const start = button(footer, "start", "Start practice", begin, primary);
      start.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
      start.setAttribute(
        "aria-describedby",
        label.id + " " + tally.id + " " + note.id,
      );
      start.title = "Start with Ctrl+Enter or ⌘+Enter";
      const show = button(
        footer,
        "show",
        "Show answer",
        () => play("show"),
        primary,
      );
      show.setAttribute("aria-describedby", count.id + " " + front.id);
      const again = button(footer, "again", "Again", () => play("again"));
      const got = button(footer, "got", "Got it", () => play("got"), primary);
      again.setAttribute("aria-keyshortcuts", "ArrowLeft");
      again.title = "Repeat at the end of this round (←)";
      got.setAttribute("aria-keyshortcuts", "ArrowRight");
      got.title = "Move on (→)";
      got.setAttribute("aria-describedby", response.id + " " + hint.id);
      const restart = button(footer, "restart", "Restart all", () =>
        play("restart"),
      );
      const retry = button(footer, "retry", "", () => play("retry"), primary);
      for (const action of [retry, restart])
        action.setAttribute("aria-describedby", count.id + " " + front.id);
      const keep = button(footer, "keep", "Go back", cancelDismiss, primary);
      keep.setAttribute("aria-describedby", message.id + " " + loss.id);
      const discard = button(footer, "discard", "Discard", clear);

      let step = null,
        previous = null;
      const dirty = () => field.value !== original;
      current = { clear, dirty };
      function stage(body, ...actions) {
        for (const section of [editor, review, warning])
          section.hidden = section !== body;
        for (const action of footer.children)
          action.hidden = !actions.includes(action);
        close.hidden = body === warning;
      }
      function update() {
        const text = field.value;
        const { cards, skipped, tooLong } = parse(text);
        start.disabled = !cards.length;
        let report = quantity(cards.length) + " ready";
        if (skipped)
          report +=
            " · " +
            skipped +
            (skipped === 1 ? " line skipped" : " lines skipped");
        if (text.length === limit)
          report += " · 16,000-character limit reached";
        if (tooLong) report = "Use up to 16,000 characters.";
        if (tally.textContent !== report) tally.textContent = report;
        return cards;
      }
      function compose(focus = false) {
        step = null;
        front.textContent = back.textContent = "";
        stage(editor, tally, start);
        update();
        if (focus) field.focus();
      }
      function begin() {
        if (!active() || editor.hidden || start.disabled) return;
        const cards = update();
        if (!cards.length) return;
        step = session(cards);
        play();
      }
      function play(action = "") {
        if (!active() || !step || !warning.hidden) return;
        const state = step(action);
        const done = state.index === state.total;
        count.textContent = done
          ? "Round complete"
          : "Card " + (state.index + 1) + " of " + state.total;
        progress.max = state.total;
        progress.value = Math.min(state.total, state.index + 1);
        response.hidden = !state.back;
        back.textContent = state.back;
        front.textContent = state.front;
        review.scrollTop = face.scrollTop = 0;
        if (done) {
          const repeat = state.repeat;
          front.textContent = repeat
            ? quantity(repeat) + " to try again"
            : "All cards reviewed";
          hint.textContent = repeat
            ? "Repeat just the cards you marked Again."
            : "No cards left to repeat.";
          retry.textContent = "Repeat " + quantity(repeat);
          restart.className = repeat ? "button button-quiet" : primary;
          stage(review, restart, repeat ? retry : null);
          (repeat ? retry : restart).focus({ preventScroll: true });
        } else if (state.back) {
          hint.textContent = "← Again to repeat later · Got it →";
          stage(review, again, got);
          got.focus({ preventScroll: true });
          if (face.scrollHeight > face.clientHeight)
            face.scrollTop = response.offsetTop;
        } else {
          hint.textContent =
            "Think of your answer, then press Space to reveal it.";
          stage(review, show);
          show.focus({ preventScroll: true });
        }
      }

      function clear() {
        if (current?.clear !== clear) return;
        current = previous = step = null;
        field.value = original = front.textContent = back.textContent = "";
        root.removeEventListener("pagehide", clear);
        dialog.close();
        dialog.remove();
      }
      function dismiss() {
        if (!active()) return;
        if (!warning.hidden) return cancelDismiss();
        if (!dirty()) return clear();
        previous = {
          body: editor.hidden ? review : editor,
          actions: Array.from(footer.children).filter(
            (action) => !action.hidden,
          ),
          focus: document.activeElement,
        };
        stage(warning, keep, discard);
        keep.focus();
      }
      function cancelDismiss() {
        if (!previous || !active()) return;
        stage(previous.body, ...previous.actions);
        previous.focus.focus();
        previous = null;
      }
      field.addEventListener("minutes:paste-rejected", () => {
        start.disabled = true;
        tally.textContent = "Edit the text or reopen the cards to try again.";
      });
      field.addEventListener("input", update);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        dismiss();
      });
      // The panel holds a dirty dialog under the hidden workspace during
      // involuntary vault interruption. Only a verified return can reopen it.
      dialog.addEventListener("close", () => {
        if (!dialog.open && active()) clear();
      });
      root.addEventListener("pagehide", clear);
      dialog.addEventListener("keydown", (event) => {
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.altKey ||
          event.shiftKey
        )
          return;
        if (event.ctrlKey || event.metaKey) {
          if (event.target === field && event.key === "Enter") {
            event.preventDefault();
            if (!event.repeat) begin();
          }
          return;
        }
        if (
          event.repeat &&
          [" ", "Enter", "Escape"].includes(event.key) &&
          event.target !== field
        )
          event.preventDefault();
        if (
          review.hidden ||
          again.hidden ||
          !["ArrowLeft", "ArrowRight"].includes(event.key)
        )
          return;
        event.preventDefault();
        if (!event.repeat) play(event.key === "ArrowLeft" ? "again" : "got");
      });
      compose();
      dialog.showModal();
      (start.disabled ? field : start).focus({ preventScroll: true });
    }
    return {
      open,
      trigger,
      dirty: () => current?.dirty() || false,
      dismissClean() {
        if (current && !current.dirty()) current.clear();
      },
    };
  }
  root.MinutesPracticeCards = Object.freeze({ parse, session, mount });
})(/** @type {any} */ (globalThis));
