/* A rehearsal uses the same suggestion, formatting and citation rules as
   Review. The six examples have no vault access, provider or media interface. */
(function (root) {
  "use strict";
  const S = /** @type {any} */ (root).MinutesSession;
  const R = /** @type {any} */ (root).MinutesMeetingReview;
  const samples = Object.freeze({
    recap: [
      "Neighborhood workshop",
      "We agreed to hold the workshop in the library.",
      "I’ll invite the speakers on Monday.",
      "Do we need a sign-up sheet?",
    ],
    team: [
      "Launch check-in",
      "I finished the new sign-up page.",
      "We agreed to open the preview to the whole team.",
      "I will send everyone the link on Friday.",
    ],
    client: [
      "Brand refresh",
      "We approved the new wordmark.",
      "I’ll send two color options tomorrow.",
      "Which photos can we use in the brochure?",
    ],
    interview: [
      "Research interview",
      "When do you usually plan a trip?",
      "I compare tickets with my friends after work.",
      "I will share my itinerary after this call.",
    ],
    study: [
      "Photography class",
      "Shutter speed controls how long the sensor collects light.",
      "How can we show movement at night?",
      "I’ll bring a tripod to the next class.",
    ],
    "one-on-one": [
      "Weekly check-in",
      "We agreed to pair up for the first presentation.",
      "I will send a draft of my talking points today.",
      "Which parts should we rehearse together?",
    ],
  });
  async function build(base) {
    if (!Object.hasOwn(samples, base)) throw Error("Unknown example");
    const [title, ...lines] = samples[base];
    // This finished example lives only for as long as this dialog.
    const now = new Date(2026, 4, 20, 12).getTime();
    const doc = S.createDocument({ id: "sample-" + base, title, now });
    lines.forEach((text, i) => {
      const at = now + 1000 * [0, 38, 64][i];
      S.applyObservation(doc, {
        sourceTurnId: "example-" + i,
        rawSpeakerLabel: ["Mina", "Sam", "Alex"][i],
        text,
        at,
        updatedAt: at,
      });
    });
    S.commandSession(doc, "end", now + 75000);
    // Supply a synthetic finished snapshot to the pure review functions.
    // No storage or extension message is involved.
    S.markDurablySaved(doc, doc.revision, doc.endedAt);
    doc.saveStatus = "saved";
    const record = await R.scan(null, doc);
    const ctx = R.context(doc);
    const rows = R.shortlist(R.reviewRows(record, ctx), ctx, base);
    const quotes = rows
      .map(({ i, kind }) => {
        const e = R.evidence(ctx, i);
        return {
          i,
          turnId: e.turnId,
          kind,
          text: e.wording,
          speaker: e.speaker,
          time: S.formatClock(e.at - doc.startedAt),
        };
      })
      .sort((a, b) => a.i - b.i);
    function selection(rows) {
      const picks = rows.map(({ i, kind, turnId, text }) => ({
        i,
        kind,
        turnId,
        text,
      }));
      return R.acceptSelection(record, doc, picks);
    }
    return {
      title,
      quotes,
      compose(selected, style, mode) {
        if (
          !Object.hasOwn(R.styles, style) ||
          !["email", "minutes"].includes(mode)
        )
          throw Error("Unknown format");
        const proposal = selection(quotes.filter((q) => selected.has(q.i)));
        const text = R.compose(proposal, doc, [], style, { output: mode })[
          mode
        ];
        return { text, links: R.draftPassages(proposal, ctx, text) };
      },
      // The editor creates its own fictional meeting from the format ID.
      // It never receives the practice dialog's picks, text or draft.
      preview(options) {
        const proposal = selection(quotes);
        return R.compose(proposal, doc, [], options.base, options)[
          options.output
        ];
      },
    };
  }
  function node(parent, tag, text = "", cls = "") {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  function button(parent, text, run, cls = "text-button") {
    const el = node(parent, "button", text, cls);
    el.type = "button";
    el.addEventListener("click", run);
    return el;
  }
  function choice(parent, label, entries, value) {
    const wrap = node(parent, "label");
    node(wrap, "span", label);
    const select = node(wrap, "select");
    for (const [id, text] of Object.entries(entries))
      select.add(new Option(text, id));
    select.value = value;
    return select;
  }
  function mount({ trigger, base, active, customize, backToSetup }) {
    let current;
    function clear() {
      const dialog = current;
      current = null;
      dialog?.close();
      dialog?.remove();
    }
    trigger.addEventListener("click", () => {
      if (!active() || current || document.querySelector("dialog[open]"))
        return;
      const dlg = (current = node(
        document.body,
        "dialog",
        "",
        "editor-dialog practice",
      ));
      dlg.setAttribute("aria-labelledby", "practice-title");
      dlg.setAttribute("aria-describedby", "practice-note");
      const header = node(dlg, "div", "", "practice-header");
      node(header, "h2", "Try a sample").id = "practice-title";
      button(header, "Close", clear, "button button-quiet");
      const main = node(dlg, "div", "", "practice-content");
      const notice = node(
        main,
        "p",
        "Fictional conversation · Nothing is recorded, saved or sent.",
        "practice-note",
      );
      notice.id = "practice-note";
      notice.dataset.icon = "lock-keyhole";
      const source = node(main, "section");
      const destination = node(main, "section");
      const meeting = choice(source, "Sample meeting", R.styles, base());
      const question = node(source, "h3");
      const list = node(source, "div", "", "practice-quotes");
      list.setAttribute("role", "group");
      question.id = "practice-question";
      list.setAttribute("aria-labelledby", question.id);
      const caption = node(source, "p", "", "practice-caption");
      caption.setAttribute("role", "status");
      const controls = node(destination, "div", "", "practice-options");
      const style = choice(controls, "Format", R.styles, "recap");
      const kind = choice(
        controls,
        "Draft",
        { minutes: "Minutes", email: "Follow-up email" },
        "minutes",
      );
      const prompt = node(
        destination,
        "p",
        "Select a speaker and time to check the original words.",
        "practice-caption",
      );
      const result = node(destination, "div", "", "practice-result");
      result.setAttribute("role", "region");
      result.setAttribute("aria-label", "Sample draft");
      const live = node(destination, "span", "", "sr-only");
      live.setAttribute("role", "status");
      const foot = node(dlg, "div", "", "practice-buttons");
      const back = button(foot, "Edit quotes", () => edit());
      const submit = button(
        foot,
        "Quick recap",
        () => recap(true),
        "button button-primary",
      );
      submit.dataset.icon = "clipboard-list";
      const finish = button(
        foot,
        backToSetup ? "Back to setup" : "Customize format",
        () => {
          if (!active() || current !== dlg || destination.hidden) return;
          if (backToSetup) {
            clear();
            backToSetup(style.value);
            return;
          }
          const value = style.value;
          clear();
          trigger.focus({ preventScroll: true });
          void customize(value);
        },
        "button button-primary",
      );
      finish.dataset.icon = backToSetup ? "arrow-left" : "layout-template";
      let example = null,
        serial = 0;
      const selected = new Set(),
        checks = new Map();
      function step(first) {
        source.hidden = submit.hidden = !first;
        destination.hidden = back.hidden = finish.hidden = first;
      }
      function edit(index = undefined) {
        step(true);
        const target = checks.get(index) || meeting;
        target.focus({ preventScroll: true });
        main.scrollTop = 0;
        target.scrollIntoView({ block: "nearest" });
      }
      function count() {
        submit.disabled = !selected.size;
        caption.textContent = submit.disabled
          ? "Select at least one quote."
          : selected.size +
            " of " +
            checks.size +
            " selected. Change your picks to see what stays in the draft.";
      }
      async function refresh() {
        const stamp = ++serial;
        example = null;
        submit.disabled = true;
        list.replaceChildren();
        question.textContent = "";
        selected.clear();
        checks.clear();
        caption.textContent = "Preparing example…";
        const key = meeting.value;
        try {
          const model = await build(key);
          if (current !== dlg || serial !== stamp || !active()) return;
          example = model;
          question.textContent =
            model.title + " · Choose quotes for your recap";
          style.value = key;
          for (const q of example.quotes) {
            const row = node(list, "label", "", "practice-quote");
            const input = node(row, "input");
            input.type = "checkbox";
            input.checked = true;
            const body = node(row, "span");
            node(body, "b", q.speaker + " · " + q.time);
            node(body, "span", q.text);
            checks.set(q.i, input);
            selected.add(q.i);
            input.addEventListener("change", () => {
              if (input.checked) selected.add(q.i);
              else selected.delete(q.i);
              count();
            });
          }
          count();
        } catch {
          if (current === dlg && stamp === serial)
            caption.textContent =
              "This example is unavailable. Try another meeting.";
        }
      }
      function recap(move = false) {
        if (!example || !selected.size || !active() || current !== dlg) return;
        result.replaceChildren();
        try {
          const { text, links } = example.compose(
            selected,
            style.value,
            kind.value,
          );
          let offset = 0;
          for (const link of links) {
            result.append(text.slice(offset, link.citationStart));
            const label = text.slice(link.citationStart, link.end);
            const jump = button(result, label, () => edit(link.index));
            jump.title = "Check this quote";
            offset = link.end;
          }
          result.append(text.slice(offset));
          step(false);
          prompt.hidden = !links.length;
          live.textContent =
            style.selectedOptions[0].text +
            " · " +
            kind.selectedOptions[0].text +
            " · " +
            links.length +
            " linked quotes";
          main.scrollTop = 0;
          if (move) style.focus({ preventScroll: true });
        } catch {
          edit();
          caption.textContent = "Choose another example to try a recap.";
        }
      }
      meeting.addEventListener("change", refresh);
      style.addEventListener("change", () => recap());
      kind.addEventListener("change", () => recap());
      dlg.addEventListener(
        "close",
        () => {
          if (current === dlg) clear();
        },
        { once: true },
      );
      step(true);
      dlg.showModal();
      meeting.focus({ preventScroll: true });
      void refresh();
    });
    return { clear };
  }
  root.MinutesPractice = Object.freeze({ build, mount });
})(/** @type {any} */ (globalThis));
