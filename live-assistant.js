/* Private, opt-in panel workspace. Local analysis runs independently of
   capture. The only external request with meeting data uses the ordinary
   one-use OpenRouter preview contract and the shared spending ledger. */
(function (root) {
  "use strict";
  const A = /** @type {any} */ (root).MinutesLiveAnalysis;
  const S = /** @type {any} */ (root).MinutesSession;
  const languages = /** @type {any} */ (root).MinutesDecisionPhrases;

  function node(parent, tag, text = "", className = "") {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent, label, click, id = "", primary = false) {
    const control = node(
      parent,
      "button",
      label,
      primary ? "button button-primary" : "button button-quiet",
    );
    control.type = "button";
    if (id) control.id = "analysis-" + id;
    control.addEventListener("click", click);
    return control;
  }
  function field(parent, id, label, tag = "input", type = "text") {
    const line = node(
      parent,
      "label",
      "",
      type === "checkbox" ? "check-label" : "backup-field",
    );
    const input = node(line, tag);
    if (tag === "input") input.type = type;
    input.id = "analysis-" + id;
    const title = node(line, "span", label);
    if (type !== "checkbox") line.prepend(title);
    return input;
  }
  function choice(select, label, value) {
    node(select, "option", label).value = value;
  }
  function status(parent) {
    const el = node(parent, "p", "", "analysis-status");
    el.setAttribute("role", "status");
    return el;
  }

  // A shared weekday, number, speaker or decision verb is not a subject.
  // Require a literal subject word and change language in the same sentence.
  // These are excerpts for comparison, never a replacement decision.
  let sentences;
  function segment(text) {
    sentences ??= new Intl.Segmenter("en", { granularity: "sentence" });
    return sentences.segment(text);
  }
  const common = new Set(
    [
      "about after again all also and any are been before being but can could did does for from had has have here how into its just new next now old only our please same should some still than that the their them then there these they this those was were what when which will with would you your",
      "agree agreed approve approved change changed correction decide decided decision get give going held hold keep make move moved plan planned put set start take use used using vote voted",
      "date day days deadline hour hours last meeting minute minutes min mins month months schedule second seconds time today tomorrow week weeks year years yesterday",
      "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december",
      "jan feb mar apr jun jul aug sep sept oct nov dec",
      "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion first third fourth fifth half quarter",
    ]
      .join(" ")
      .split(" "),
  );
  function subjects(sentence) {
    return (sentence.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter(
      (word) => word.length >= 3 && /^\p{L}/u.test(word) && !common.has(word),
    );
  }
  const changeWords =
    /\b(?:correction|instead|rather than|no longer|on hold|still open|moved|changed|postponed|delayed|rescheduled|replaced|reversed|withdrawn|revoked|rescinded|superseded|reopened|deferred|cancell?ed|(?:decided|agreed|voted) to (?:change|move|replace|cancel|postpone|reschedule)|(?:not|never|wasn['’]t|isn['’]t) (?:approved|agreed|decided|final|going ahead)|(?:did not|didn['’]t) (?:approve|agree|decide))\b/i;
  const cues = /** @type {any} */ (root).MinutesLiveCore.review;
  // “We did not agree” can contradict a decision. “It wasn’t moved”
  // negates the change itself, so it cannot supply a new update.
  const negatedChange =
    /\b(?:not|never|cannot|[a-z]+n['’]t)\s+(?:(?:be|been|being|actually|yet|getting|going to)\s+){0,3}(?:moved|changed|reversed|cancell?ed|postponed|replaced|rescheduled|withdrawn|revoked|rescinded|superseded|reopened|delayed|deferred|on hold)\b/i;
  // The digest reuses an entry only while the exact turn and wording match.
  // Weak keys let replaced entries and expired windows fall away.
  const changes = new WeakMap();
  function laterPassages(entry) {
    if (changes.has(entry)) return changes.get(entry);
    const passages = [];
    if (changeWords.test(entry.text)) {
      for (const { segment: sentence } of segment(entry.text)) {
        if (
          changeWords.test(sentence) &&
          !cues.question.test(sentence) &&
          !cues.isConditional(sentence) &&
          !negatedChange.test(sentence)
        )
          passages.push({
            sentence: sentence.trim(),
            words: subjects(sentence),
          });
      }
      passages.reverse();
    }
    if (entry.kind) changes.set(entry, passages);
    return passages;
  }
  function decisionChecks(anchors, newestFirst, language = null) {
    const found = new Map();
    const pending = new Map();
    for (const { turn, text } of anchors) {
      const english = text.search(A.decisionWords);
      const cue = english >= 0 ? english : (language?.index(text) ?? -1);
      if (cue < 0) continue;
      const sentence = segment(text).containing(cue).segment.trim();
      // Only English has the topic matching and later-change rules. Keep a
      // chosen second language as a source-linked quotation, never a verdict.
      if (english < 0) {
        found.set(turn.id, {
          turn,
          text,
          sentence,
          later: null,
          cue: language.cue,
        });
        continue;
      }
      const words = new Set(subjects(sentence));
      found.set(turn.id, { turn, text, sentence, later: null });
      if (words.size) pending.set(turn.id, words);
    }
    if (!pending.size) return found;
    for (const entry of newestFirst) {
      // Stop at each source, even for turns with identical timestamps.
      pending.delete(entry.turn.id);
      if (!pending.size) break;
      for (const { sentence, words } of laterPassages(entry)) {
        for (const [id, topic] of pending) {
          const check = found.get(id);
          if (
            entry.turn.at < check.turn.at ||
            !words.some((w) => topic.has(w)) ||
            sentence.toLowerCase() === check.sentence.toLowerCase()
          )
            continue;
          check.later = { turn: entry.turn, text: entry.text, sentence };
          pending.delete(id);
        }
      }
      if (!pending.size) break;
    }
    return found;
  }
  // A newer remark may disagree without repeating any subject words, or
  // may be about something else entirely. Show it independently of the
  // comparison. Use only the settled entries in the current local window.
  function catchUpQuotes(update, post = false, language = null) {
    const decisions = new Set(
      update.highlights
        .filter((item) => item.kind === "decision")
        .map((item) => item.refs[0]),
    );
    const checks = decisionChecks(
      update.entries.filter((entry) => decisions.has(entry.turn.id)),
      update.entries,
      language,
    );
    const lead = checks.get(update.recent?.turn.id);
    const newest = update.entries[0];
    const current =
      !post &&
      lead &&
      newest.turn !== lead.turn &&
      newest.turn !== lead.later?.turn
        ? newest
        : null;
    // Keep distinct hints, next steps and questions in their groups, but
    // don't repeat the same source as an unclassified recent remark.
    const shown = new Set(
      Array.from(checks.values(), (check) => check.later?.turn.id),
    );
    if (current) shown.add(current.turn.id);
    const others = update.highlights.filter(
      (item) =>
        item.kind === "acronym" ||
        (item.refs[0] !== update.recent?.turn.id &&
          !(item.kind === "summary" && shown.has(item.refs[0]))),
    );
    return { lead, current, checks, others };
  }
  // Use the same settled window for the links and the elapsed range. Speech
  // and Teams captions can arrive out of timestamp order.
  function summarySources(entries, startedAt = null) {
    const turns = new Map();
    let first = Infinity;
    let last = -Infinity;
    for (const { turn } of entries) {
      turns.set(turn.id, turn);
      if (startedAt === null) continue;
      first = Math.min(first, turn.at);
      last = Math.max(last, turn.at);
    }
    if (!turns.size || startedAt === null) return { turns, elapsed: "" };
    const from = S.formatClock(first - startedAt);
    const to = S.formatClock(last - startedAt);
    return { turns, elapsed: from === to ? from : from + " – " + to };
  }
  // Anchor both directions to the first page the reader requested. Appends
  // must not move a page, including the short first page of the meeting.
  function summaryPage(total, page, move) {
    const width = A.windowSize;
    const edge = page?.edge ?? total - width;
    if (move === "latest" || edge <= 0 || edge > total - width) return null;
    if (move === "newer") {
      if (!page || page.end >= total - width) return page;
      // Fill any gap that opened while the reader was on this page. Keep
      // the current page fixed and never repeat a turn from the next one.
      return {
        start: page.end,
        end: Math.min(page.end + width, total - width),
        edge,
      };
    }
    const end = page?.start ?? edge;
    if (!end) return page;
    return { start: Math.max(0, end - width), end, edge };
  }
  // Only an explicit search streams the full meeting, stopping at the
  // oldest unmatched decision.
  function* searchEvidence(doc, now) {
    const resolve = S.createTextResolver(doc);
    for (let i = doc.captions.length - 1; i >= 0; --i) {
      if (A.waitForTurn(doc, i, now)) continue;
      const turn = doc.captions[i];
      yield { turn, text: resolve(turn) };
    }
  }

  // Flags are invitations to check wording, never inferred corrections.
  function flaggedTurns(doc) {
    const known = new Set(
      doc.speakers.filter((s) => s.kind === "person").map((s) => s.id),
    );
    const edited = new Set(doc.corrections.map((c) => c.turnId));
    return doc.captions.map((turn) => ({
      turn,
      terms:
        edited.has(turn.id) || /\b[A-Z]{2,}(?:[/-][A-Z]+)?\b/.test(turn.text),
      measurements: /\d/.test(turn.text),
      unknown: !known.has(turn.speakerId),
    }));
  }
  function reviewStats(doc) {
    const totals = { terms: 0, measurements: 0, unknown: 0, ai: 0 };
    for (const row of flaggedTurns(doc)) {
      if (row.terms) totals.terms++;
      if (row.measurements) totals.measurements++;
      if (row.unknown) totals.unknown++;
      if (row.turn.sourceTurnId?.startsWith("live:")) totals.ai++;
    }
    return totals;
  }
  function reviewTurns(
    doc,
    {
      scope,
      topic = "",
      speaker = "",
      slide = "",
      from = 0,
      to = Infinity,
      issue = "any",
    },
  ) {
    switch (scope) {
      case "speaker":
        return doc.captions.filter((t) => t.speakerId === speaker);
      case "topic": {
        const needle = topic.trim().toLowerCase();
        if (!needle) return [];
        const resolve = S.createTextResolver(doc);
        return doc.captions.filter(
          (t) =>
            t.text.toLowerCase().includes(needle) ||
            resolve(t).toLowerCase().includes(needle),
        );
      }
      case "time":
        return doc.captions.filter(
          (t) =>
            t.at - doc.startedAt >= from * 60000 &&
            t.at - doc.startedAt < to * 60000,
        );
      case "slide":
        return doc.captions.filter((t) => t.id === slide);
      case "issues":
        return flaggedTurns(doc)
          .filter((row) =>
            issue === "any"
              ? row.unknown || row.terms || row.measurements
              : row[issue],
          )
          .map((row) => row.turn);
      case "all":
        return doc.captions;
      default:
        return [];
    }
  }

  function mount(options) {
    const { host, request } = options;
    const dialog = host.closest("dialog");
    const links = dialog?.querySelector(".assistant-links");
    host.classList.add("analysis-workspace");
    const doc = options.document;
    const project = options.project;
    const transcriptTab = document.getElementById("transcript-tab");
    const transcriptSearch = /** @type {HTMLInputElement|null} */ (
      document.getElementById("search")
    );
    function canSearchTranscript() {
      const hidden = transcriptSearch?.closest("[hidden]");
      return (
        transcriptTab &&
        !transcriptTab.matches(":disabled") &&
        transcriptSearch &&
        !transcriptSearch.disabled &&
        (!hidden || hidden.id === "view-transcript")
      );
    }
    let state = null;
    function matches(s) {
      const current = doc();
      return Boolean(
        s &&
        s === state &&
        s.sessionId === current?.id &&
        s.post === (current.captureStatus === "ended") &&
        s.projectId === (project()?.id ?? null),
      );
    }
    function clear() {
      state?.dispose();
      state = null;
      // Keep the panel's original buttons and their listeners across meetings.
      if (links) host.after(links);
      host.replaceChildren();
    }
    function open() {
      if (matches(state)) {
        state.shortcut.hidden = !canSearchTranscript();
        state.refresh();
        return;
      }
      clear();
      const source = doc();
      if (!source) {
        node(host, "p", "Open a meeting first.");
        return;
      }
      const sessionId = source.id;
      const post = source.captureStatus === "ended";
      const projectId = project()?.id ?? null;
      const s = (state = {
        sessionId,
        projectId,
        post,
        shortcut: null,
        language: null,
        languageField: null,
        changeLanguage: null,
        dispose: () => {},
        refresh: () => {},
        close: () => {},
      });
      const intro = node(host, "div", "", "analysis-intro");
      const context = node(intro, "div", "", "analysis-context");
      node(context, "p", source.title, "analysis-title");
      const badge = node(context, "span", "Local by default", "analysis-local");
      badge.dataset.icon = "shield-check";
      const description = node(
        intro,
        "p",
        post
          ? "Find quotes in saved text on this device. Decision hints use English phrases. You can search the transcript with review off."
          : "Find decisions and next steps on this device. Hints use English phrases. You can search the transcript with assistance off.",
        "analysis-description",
      );
      description.id = "analysis-description";
      const enabled = field(
        intro,
        "enabled",
        post ? "Review saved text" : "Live assistance for this meeting",
        "input",
        "checkbox",
      );
      enabled.setAttribute("aria-describedby", description.id);
      // Use the panel's substring search, including text without word breaks.
      // Keep the current filters and leave the assistant's opt-in untouched.
      const shortcut = (s.shortcut = button(
        intro,
        "Search transcript in any language",
        () => {
          if (!dialog?.open || !matches(s) || !canSearchTranscript()) return;
          dialog.close();
          // Meeting assistance can also open from Speech.
          const speech = document.getElementById("live-dialog");
          if (speech instanceof HTMLDialogElement && speech.open)
            speech.close();
          if (!transcriptTab.hasAttribute("aria-current"))
            transcriptTab.click();
          transcriptSearch.focus({ preventScroll: true });
          transcriptSearch.select();
          // Switching views can first scroll to the live tail.
          requestAnimationFrame(() => {
            if (document.activeElement === transcriptSearch && matches(s))
              transcriptSearch.scrollIntoView({
                block: "center",
                behavior: "instant",
              });
          });
        },
        "transcript",
      ));
      shortcut.hidden = !canSearchTranscript();
      shortcut.className = "text-button";
      shortcut.dataset.icon = "arrow-up-right";
      if (transcriptSearch)
        shortcut.setAttribute("aria-controls", transcriptSearch.id);
      // Leave this section empty until opt-in. Keep the actual reading and
      // tab order together, including when assistance is switched off again.
      const local = node(host, "section", "", "analysis-stack");
      local.setAttribute("aria-label", "Local questions and quotes");
      const settings = node(host, "div", "", "analysis-settings");
      // Session-only, separate from Teams caption settings, the speech
      // provider and recap language. A selection never enables assistance.
      if (languages) {
        const panel = node(settings, "details", "", "analysis-language");
        panel.id = "analysis-language";
        const heading = node(panel, "summary");
        const pick = (s.languageField = field(
          panel,
          "language-pick",
          "Also look for decisions in",
          "select",
        ));
        choice(pick, "English only", "en");
        for (const item of languages.choices) choice(pick, item.name, item.id);
        const example = node(panel, "div", "", "analysis-example");
        node(example, "span", "Example", "analysis-hint");
        const sample = node(example, "bdi");
        sample.setAttribute("role", "status");
        const hint = node(
          panel,
          "p",
          "For this Assistant only. Other hints, including later changes, use English. This leaves captions, translation and speech settings unchanged.",
          "analysis-hint",
        );
        hint.id = "analysis-language-help";
        pick.setAttribute("aria-describedby", hint.id);
        const initial = description.textContent;
        function selected() {
          const add = s.language;
          heading.textContent =
            "Decision phrases · English" +
            (add ? " + " + add.name.split(" (")[0] : "");
          sample.textContent = add?.sample || "We decided to meet on Monday.";
          sample.lang = add?.id || "en";
          if (!add) {
            description.textContent = initial;
            return;
          }
          description.textContent = post
            ? "Review saved text on this device. "
            : "Catch up on this device. ";
          description.textContent +=
            "Decision hints use English and " +
            add.name.split(" (")[0] +
            " phrases. Search the transcript with " +
            (post ? "review" : "assistance") +
            " off.";
        }
        pick.addEventListener("change", () => {
          if (!matches(s) || pick.disabled || !dialog?.open) {
            pick.value = s.language?.id || "en";
            return;
          }
          const next = languages.get(pick.value);
          if (next === s.language) return;
          s.language = next;
          selected();
          s.changeLanguage?.();
        });
        selected();
      }
      const tools = node(settings, "div", "", "analysis-tools");
      const privacy = node(tools, "details", "", "analysis-privacy");
      node(privacy, "summary", "Privacy and limits");
      const more = button(
        tools,
        "Optional AI",
        () => {
          const heading = host.querySelector("#analysis-cloud h3");
          heading?.focus({ preventScroll: true });
          heading?.scrollIntoView({ block: "start" });
        },
        "more",
      );
      more.className = "text-button";
      more.hidden = true;
      more.setAttribute(
        "aria-label",
        "Optional AI · Review OpenRouter options",
      );
      node(
        privacy,
        "p",
        post
          ? "No audio is replayed. Saved revisions stay in this vault, outside meeting backups."
          : "The summary updates while Ask Minutes is open. Turning it off leaves capture running. Teams captions settle for 3–6 seconds before appearing here.",
        "analysis-hint",
      );
      node(
        privacy,
        "p",
        "Ask Minutes shows up to eight quotes per search. Transcript search checks the full meeting on this device. The summary follows the latest 120 turns. Earlier shows up to 120 older turns at a time on this device. Acronym hints come from a reference list. Specialist hints use only terms enabled in your project.",
        "analysis-hint",
      );
      node(
        privacy,
        "p",
        "These are phrase matches. For English decisions, Minutes can also show a later change with a shared topic word. Quotes can concern different subjects. Check the transcript for missed updates.",
        "analysis-hint",
      );
      node(
        privacy,
        "p",
        "Sending text to OpenRouter requires a separate preview and approval. Turning this off, switching meetings or projects, locking the vault or leaving the panel clears unsaved work.",
        "analysis-hint",
      );
      if (links) settings.append(links);
      const body = node(host, "div", "", "analysis-stack");
      enabled.addEventListener("change", () => {
        s.dispose();
        local.replaceChildren();
        body.replaceChildren();
        if (enabled.checked && s.languageField)
          s.languageField.closest("details").open = false;
        description.hidden = enabled.checked;
        more.hidden = !enabled.checked;
        if (enabled.checked && matches(s)) {
          const workspace = createWorkspace(local, body, s, enabled);
          Object.assign(s, workspace);
          workspace.refresh();
        } else
          Object.assign(s, {
            dispose: () => {},
            refresh: () => {},
            close: () => {},
          });
      });
    }

    function createWorkspace(local, body, s, enabled) {
      const { sessionId, projectId, post } = s;
      let generation = 0;
      let active = true;
      let busy = "";
      let inProvider = false;
      let timer = null;
      let queued = false;
      let deferredDigest = false;
      function deferDigest() {
        clearTimeout(timer);
        timer = null;
        queued = false;
        deferredDigest = true;
      }
      let preview = null;
      let catalogue = [];
      let listedAt = 0;
      let result = null;
      let history = null;
      let saved = false;
      let projectTerms = project()?.terms?.slice() || [];
      const newDigest = () =>
        A.createDigest({ projectTerms, language: s.language });
      let digest = newDigest();
      let page = null;
      const busySaving = () =>
        /** @type {any} */ (globalThis).MinutesCaptureHealth?.limited();
      const retryMessage =
        "Caption saves have priority. Retry after capture catches up.";
      const valid = () => active && matches(s) && enabled.checked;
      const visible = () => valid() && (!dialog || dialog.open);
      const controls = [s.shortcut];
      if (s.languageField) {
        s.languageField.disabled = false;
        controls.push(s.languageField);
      }
      const progress = status(local);
      const announce = (text) => {
        progress.textContent = text;
      };
      const copies = node(body, "section", "", "analysis-stack");
      const output = node(body, "section", "", "analysis-stack");
      const cloud = node(body, "section", "", "analysis-stack");
      cloud.id = "analysis-cloud";
      if (!post) cloud.classList.add("analysis-optional");
      const note = status(body);
      note.id = "analysis-feedback";
      const cancel = button(body, "Cancel request", () => suspend(), "cancel");
      cancel.hidden = true;
      const feedback = (text) => {
        note.textContent = text;
      };
      // The panel replaces its speaker array on identity updates. Keep a
      // single lookup for this workspace across caption-only repaints.
      let speakerList, resolveSpeaker;
      function displayName(turn) {
        const current = doc();
        if (!resolveSpeaker || speakerList !== current.speakers) {
          resolveSpeaker = S.createSpeakerResolver(current);
          speakerList = current.speakers;
        }
        return resolveSpeaker(turn);
      }
      function reference(parent, id, turn, verify = false) {
        if (!turn) {
          node(parent, "span", "Source unavailable");
          return;
        }
        const speaker = displayName(turn);
        const time = S.formatClock(turn.at - doc().startedAt);
        const link = button(parent, "", () => {
          if (!visible() || !link.isConnected || turn.id !== id) return;
          const position = page?.sources.get(id)?.position;
          if (
            position === undefined
              ? !doc().captions.some((t) => t.id === id)
              : doc().captions[position] !== turn
          )
            return;
          dialog?.close();
          options.jump(id);
        });
        link.className = "text-button analysis-link";
        link.dataset.ref = id;
        if (verify) {
          // One native button and focus target for the action and its source.
          link.classList.add("analysis-verify");
          node(link, "span", "Check transcript").dataset.icon =
            "arrow-up-right";
          link.append(" ");
          const source = node(link, "span");
          node(source, "bdi", speaker);
          source.append(" · " + time);
          return;
        }
        const label = speaker + " · " + time;
        link.textContent = label;
        link.dataset.icon = "arrow-up-right";
        link.setAttribute("aria-label", "Go to " + label);
      }
      // A rolling repaint must not close a comparison under the reader or
      // move keyboard focus to a different source when the list reorders.
      /** @param {HTMLElement} parent */
      function rememberEvidence(parent) {
        const active = parent.contains(document.activeElement)
          ? document.activeElement
          : null;
        const ref = active?.getAttribute("data-ref");
        const summary = active?.closest("details")?.dataset.quote;
        const open = new Set(
          Array.from(parent.querySelectorAll("details"))
            .filter((detail) => detail.open)
            .map((detail) => detail.dataset.quote),
        );
        return (fallback) => {
          let target;
          if (open.size || summary) {
            for (const detail of Array.from(
              parent.querySelectorAll("details"),
            )) {
              if (open.has(detail.dataset.quote)) detail.open = true;
              if (summary && detail.dataset.quote === summary)
                target ??= detail.querySelector("summary");
            }
          }
          if (!active) return;
          if (ref)
            target = Array.from(parent.querySelectorAll("button")).find(
              (button) => button.dataset.ref === ref,
            );
          (target || fallback).focus({ preventScroll: true });
        };
      }
      function passage(parent, source, cue = source.cue || A.decisionWords) {
        const { turn, text, sentence } = source;
        const reviewed = text !== S.normalizeWhitespace(turn.text);
        let excerpt = text;
        const limit = sentence ? 350 : 180;
        if (text.length > limit) {
          const from = sentence
            ? Math.max(
                0,
                Math.min(sentence.length - limit, sentence.search(cue) - 80),
              )
            : 0;
          const part = (sentence || text)
            .slice(from, from + limit)
            .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
          excerpt =
            (text.startsWith(part) ? "" : "…") +
            part +
            (sentence && text.endsWith(part) ? "" : "…");
        }
        node(parent, "p", excerpt, "analysis-wording");
        if (reviewed) node(parent, "span", "Reviewed wording", "analysis-hint");
        if (reviewed || excerpt !== text) {
          const full = node(parent, "details", "", "analysis-full");
          full.dataset.quote = turn.id;
          node(
            full,
            "summary",
            reviewed ? "Compare with captured wording" : "Read full remark",
          );
          if (excerpt !== text) node(full, "p", text, "analysis-wording");
          if (reviewed) {
            node(full, "span", "Captured wording", "analysis-hint");
            node(full, "p", turn.text, "analysis-wording");
          }
        }
      }
      function laterQuote(parent, later) {
        if (!later) return;
        const row = node(parent, "div", "", "analysis-later");
        const head = node(row, "div", "", "analysis-latest-head");
        node(head, "strong", "Possible later change");
        reference(head, later.turn.id, later.turn);
        passage(row, later, changeWords);
      }
      function items(
        parent,
        rows,
        turns,
        local = false,
        checks = null,
        sources = null,
      ) {
        const localLabels = {
          summary: sources ? "Other remarks" : "Recent remarks",
          decision: sources
            ? "Possible decisions"
            : "Earlier possible decisions",
          action: "Possible next steps",
          question: "Questions raised",
          acronym: "Possible acronym meanings",
        };
        const byKind = new Map();
        for (const item of rows) {
          let group = byKind.get(item.kind);
          if (!group) {
            group = node(parent, "section", "", "analysis-group");
            node(
              group,
              local ? "h3" : "h4",
              (local && localLabels[item.kind]) || A.labels[item.kind],
            );
            if (local && item.kind === "acronym")
              node(
                group,
                "p",
                "From the built-in reference list. Check how each term was used in the linked remark.",
                "analysis-hint",
              );
            byKind.set(item.kind, group);
          }
          const block = node(group, "div", "", "analysis-quote");
          const check = item.kind === "decision" && checks?.get(item.refs[0]);
          const source = sources?.get(item.refs[0]);
          if (check) passage(block, check);
          else if (source && item.kind !== "acronym") passage(block, source);
          else node(block, "p", item.text);
          if (item.kind === "action" && item.owner)
            node(
              block,
              "p",
              "Owner · " + item.owner + "  /  Due · " + item.date,
              "analysis-hint",
            );
          for (const id of item.refs) reference(block, id, turns.get(id));
          if (check) laterQuote(block, check.later);
        }
      }

      // Watches belong only to this live workspace. Neither the question
      // field nor project vocabulary participates in adding a phrase.
      function watchWords(parent, refresh) {
        const details = node(parent, "details");
        details.id = "analysis-watch";
        const title = node(details, "summary", "Watch words · Any language");
        const hint = node(
          details,
          "p",
          "Latest match in the last 120 turns while open. Matches text anywhere, ignoring case. Your choice of decision phrases is separate.",
          "analysis-hint",
        );
        hint.id = "analysis-watch-hint";
        const editor = node(details, "div", "", "analysis-watch-editor");
        const input = field(editor, "phrase", "Name or phrase · Up to 3");
        input.autocomplete = "off";
        input.spellcheck = false;
        input.autocapitalize = "off";
        input.dir = "auto";
        input.setAttribute("aria-describedby", hint.id);
        button(editor, "Add", add, "watch-add");
        const notice = status(details);
        node(
          details,
          "p",
          "Your list stays in this Assistant, separate from Speech vocabulary.",
          "analysis-hint",
        );
        const list = node(details, "div", "", "analysis-stack");
        list.id = "analysis-watch-list";
        const watches = new Map();
        function resize() {
          const full = watches.size === 3;
          editor.hidden = full;
          notice.textContent = full ? "Remove a phrase to add another." : "";
          title.textContent =
            "Watch words · " +
            (watches.size ? watches.size + " of 3" : "Any language");
          (full ? title : input).focus();
        }
        function add() {
          if (!visible() || !details.open || watches.size >= 3) return;
          const rule = A.createPhraseWatch(input.value);
          const key = rule?.phrase.toLowerCase();
          if (!rule || watches.has(key)) {
            notice.textContent = rule
              ? "Already watching that phrase."
              : "Enter a name or phrase of up to 80 characters.";
            input.focus();
            return;
          }
          input.value = "";
          const row = node(list, "div", "", "analysis-quote");
          const head = node(row, "div", "", "analysis-latest-head");
          node(head, "bdi", rule.phrase);
          const remove = button(head, "Remove", () => {
            if (!visible() || !details.open) return;
            watches.delete(key);
            row.remove();
            resize();
          });
          remove.className = "text-button";
          remove.setAttribute("aria-label", "Remove " + rule.phrase);
          const result = node(row, "div");
          watches.set(key, { rule, result });
          resize();
          refresh();
        }
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            add();
          }
        });
        input.addEventListener("input", () => (notice.textContent = ""));
        details.addEventListener("toggle", () => {
          if (visible() && details.open && watches.size) refresh();
        });
        return {
          update(entries) {
            if (!details.open) return;
            for (const watch of watches.values()) {
              const { rule, result } = watch;
              const hit = entries && rule.latest(entries);
              const name = hit && displayName(hit.turn);
              const paused = !entries;
              if (
                watch.hit === hit &&
                watch.name === name &&
                watch.paused === paused
              )
                continue;
              Object.assign(watch, { hit, name, paused });
              const restore = rememberEvidence(result);
              result.replaceChildren();
              if (hit) {
                const quote = node(result, "p", hit.before);
                node(quote, "mark", hit.match);
                quote.append(hit.after);
                reference(result, hit.turn.id, hit.turn);
                if (hit.reviewed)
                  node(result, "span", "Reviewed wording", "analysis-hint");
              } else {
                node(
                  result,
                  "span",
                  paused ? "Paused while captions save." : "No recent match.",
                  "analysis-hint",
                );
              }
              restore(title);
            }
          },
          clear() {
            watches.clear();
            input.value = "";
            list.replaceChildren();
          },
        };
      }

      let question, digestBox, historyPicker, ask, catchUp, checkQuotes, watch;
      if (post) {
        copies.hidden = true;
        node(copies, "h3", "Review revisions");
        historyPicker = field(copies, "history", "Encrypted copies", "select");
        historyPicker.addEventListener("change", () => {
          if (!visible() || busy || !history) return;
          result =
            history.revisions.find((r) => r.id === historyPicker.value) || null;
          saved = Boolean(result);
          renderResult();
        });
        controls.push(historyPicker);
      }
      {
        const quick = node(local, "div", "", "analysis-prompts");
        quick.setAttribute("role", "group");
        quick.setAttribute("aria-label", "Try a local question");
        const latest = document.createElement("section");
        latest.className = "analysis-latest";
        latest.id = "analysis-latest";
        const latestHead = node(latest, "div", "", "analysis-latest-head");
        const latestTitle = node(latestHead, "h3");
        latestTitle.tabIndex = -1;
        const latestSource = node(latestHead, "div");
        const latestText = node(latest, "p");
        const latestEvidence = node(latest, "div", "", "analysis-evidence");
        const qualifier = node(latest, "p", "", "analysis-hint");
        let previousQuote;
        function showRecent(recent, paused = false, check = null) {
          const name = recent && displayName(recent.turn);
          const later = check?.later;
          const laterName = later && displayName(later.turn);
          if (
            recent &&
            previousQuote?.turn === recent.turn &&
            previousQuote.name === name &&
            previousQuote.text === recent.text &&
            previousQuote.full === check?.text &&
            previousQuote.later?.turn === later?.turn &&
            previousQuote.later?.text === later?.text &&
            previousQuote.laterName === laterName &&
            previousQuote.reviewed === recent.reviewed &&
            previousQuote.decision === recent.decision
          )
            return;
          const restore = rememberEvidence(latest);
          previousQuote = recent && {
            ...recent,
            name,
            full: check?.text,
            later,
            laterName,
          };
          latestSource.replaceChildren();
          latestEvidence.replaceChildren();
          latestEvidence.hidden = !check;
          latestText.hidden = Boolean(check);
          if (check) {
            passage(latestEvidence, check);
            if (!post)
              reference(latestEvidence, check.turn.id, check.turn, true);
            laterQuote(latestEvidence, later);
          }
          latest.dataset.state = !recent
            ? "waiting"
            : recent.decision
              ? "decision"
              : "remark";
          latestTitle.textContent = paused
            ? "Saving captions"
            : !recent
              ? post
                ? "No saved remarks"
                : "Waiting for captions"
              : recent.decision
                ? "Latest possible decision"
                : "Latest remark";
          latestText.textContent = check
            ? ""
            : recent
              ? recent.text
              : paused
                ? "Your summary will resume when saves catch up."
                : post
                  ? "There’s no saved text to summarize."
                  : "Teams captions need 3–6 seconds without edits before quotes appear.";
          qualifier.textContent = [
            recent && !recent.decision
              ? s.language
                ? "No selected decision phrase matched in recent remarks."
                : "No English decision phrase matched in recent remarks."
              : recent && !post
                ? check?.cue
                  ? "Phrase match only. Check later remarks for changes."
                  : "English cues can miss changes."
                : "",
            !check && recent?.reviewed ? "Reviewed wording." : "",
          ]
            .filter(Boolean)
            .join(" ");
          qualifier.hidden = !qualifier.textContent;
          if (recent && (!check || post))
            reference(latestSource, recent.turn.id, recent.turn);
          restore(latestTitle);
        }
        const search = node(local, "div", "", "analysis-search");
        question = field(
          search,
          "question",
          "Find up to " + A.maxMatches + " quotes",
        );
        question.maxLength = 500;
        question.placeholder = "Name, topic or question";
        question.autocomplete = "off";
        question.spellcheck = false;
        question.dir = "auto";
        question.setAttribute("aria-controls", "analysis-answers");
        const reset = button(
          search,
          "Clear",
          () => {
            if (!visible() || busy) return;
            question.value = "";
            question.dispatchEvent(new Event("input"));
            question.focus();
          },
          "clear",
        );
        reset.className = "text-button";
        reset.hidden = true;
        reset.setAttribute("aria-label", "Clear question and results");
        catchUp = button(
          quick,
          "Catch me up",
          () => {
            if (!visible() || busy) return;
            if (question.value) {
              question.value = "";
              question.dispatchEvent(new Event("input"));
            }
            if (page) showPage(null);
            summary.open = true;
            heading.focus({ preventScroll: true });
            (pager.hidden ? latest : pager).scrollIntoView({ block: "start" });
          },
          "catch-up",
        );
        catchUp.dataset.icon = "list-checks";
        catchUp.setAttribute(
          "aria-controls",
          post
            ? "analysis-latest analysis-summary"
            : "analysis-latest analysis-current analysis-summary",
        );
        controls.push(catchUp);
        const style = /** @type {any} */ (
          root
        ).MinutesExperience?.meetingStyle?.();
        const suggestions = A.prompts(style);
        for (const suggestion of suggestions) {
          const suggestionButton = button(
            quick,
            suggestion.question,
            () => {
              if (!visible() || busy) return;
              question.value = suggestion.question;
              question.dispatchEvent(new Event("input"));
              find();
            },
            "try-" + suggestion.key,
          );
          suggestionButton.setAttribute("aria-controls", "analysis-answers");
          controls.push(suggestionButton);
        }
        ask = button(search, "Find", find, "ask");
        ask.dataset.icon = "search";
        ask.setAttribute("aria-label", "Find remarks locally");
        ask.setAttribute("aria-controls", "analysis-answers");
        controls.push(reset, ask);
        const count = status(local);
        count.id = "analysis-count";
        const answers = node(local, "div", "", "analysis-stack");
        answers.id = "analysis-answers";
        let waitingForFirstQuotes = false;
        let quotes = [];
        let quoteRevision;
        function clearQuotes() {
          waitingForFirstQuotes = false;
          quotes = [];
          answers.replaceChildren();
          count.textContent = "";
        }
        // At most eight search hits, each with at most one later quote.
        // Appending unrelated captions must never trigger a meeting-wide search.
        checkQuotes = (delta, termsChanged) => {
          if (!quotes.length) return;
          const changed =
            termsChanged ||
            ((!delta || delta.replace || post) &&
              doc().revision !== quoteRevision) ||
            delta?.documentPatch?.corrections ||
            delta?.documentPatch?.glossary ||
            delta?.turns?.some((t) => quotes.some((q) => q.id === t.id)) ||
            delta?.speakers?.some((person) =>
              quotes.some(
                (q) =>
                  q.speakerId === person.id && q.name !== person.displayName,
              ),
            );
          quoteRevision = doc().revision;
          if (!changed) return;
          if (visible() && answers.contains(document.activeElement))
            question.focus();
          clearQuotes();
          count.textContent = termsChanged
            ? "Project terms changed. Search again for current hints."
            : "The transcript changed. Search again for current quotes.";
        };
        function find() {
          if (!visible() || busy) return;
          clearQuotes();
          if (!question.value.trim()) {
            count.textContent = "Choose a suggestion or enter a few words.";
            question.focus();
            return;
          }
          if (busySaving()) {
            count.textContent = retryMessage;
            return;
          }
          const now = Date.now();
          const { matches, label } = A.localSearch(
            doc(),
            question.value,
            now,
            s.language,
          );
          if (!matches.length) {
            waitingForFirstQuotes =
              !post &&
              latest.dataset.state === "waiting" &&
              doc().captions.length > 0 &&
              doc().captions.length <= A.windowSize;
            count.textContent = waitingForFirstQuotes
              ? "Waiting for captions to settle. Your search will run again when the first quotes are ready."
              : !doc().captions.length
                ? post
                  ? "No saved remarks to search in this meeting."
                  : "No captions yet. Try again after someone speaks."
                : label
                  ? "No matching quotes for “" +
                    label +
                    (s.language && label === "Possible decisions"
                      ? "” using selected phrases. Try a speaker or the words they used."
                      : "” using English phrases. Try a speaker or the words they used.")
                  : "No matching quotes in this meeting. Try a first name or words from the meeting.";
            return;
          }
          count.textContent =
            "Local · " +
            (matches.length === A.maxMatches
              ? label
                ? "Latest "
                : "Top "
              : "") +
            matches.length +
            (matches.length === 1 ? " matching quote" : " matching quotes") +
            (label ? " · " + label : " · This meeting");
          const rows = A.answer(matches, projectTerms, s.language);
          const decisionIds = new Set(
            rows
              .filter((row) => row.kind === "decision")
              .map((row) => row.refs[0]),
          );
          const checks = decisionChecks(
            matches.filter((row) => decisionIds.has(row.turn.id)),
            searchEvidence(doc(), now),
            s.language,
          );
          if (checks.size && !post)
            count.textContent += " · Search again for updates.";
          quoteRevision = doc().revision;
          if (!label && rows.some((row) => row.kind === "conflict"))
            node(
              answers,
              "p",
              "Dates, values or wording differ. Check the quotes in context.",
              "analysis-warning",
            );
          for (const { turn, text } of matches) {
            quotes.push({
              id: turn.id,
              speakerId: turn.speakerId,
              name: displayName(turn),
            });
            const block = node(answers, "div", "", "analysis-quote");
            reference(block, turn.id, turn);
            const check = checks.get(turn.id);
            if (check) {
              passage(block, check);
              laterQuote(block, check.later);
              if (check.later) {
                const source = check.later.turn;
                quotes.push({
                  id: source.id,
                  speakerId: source.speakerId,
                  name: displayName(source),
                });
              }
              continue;
            }
            if (text !== S.normalizeWhitespace(turn.text))
              node(block, "span", "Reviewed wording", "analysis-hint");
            node(
              block,
              "p",
              text.length > 350 ? text.slice(0, 350) + "…" : text,
            );
            if (text.length > 350) {
              const full = node(block, "details", "", "analysis-full");
              node(full, "summary", "Read full remark");
              node(full, "p", text);
            }
          }
          const meanings = new Set(
            rows.filter((row) => row.kind === "acronym").map((row) => row.text),
          );
          if (meanings.size) {
            const terms = node(answers, "details");
            node(terms, "summary", "Possible acronym meanings");
            node(
              terms,
              "p",
              "From a built-in reference list. Check the meaning in this meeting.",
              "analysis-hint",
            );
            for (const meaning of meanings) node(terms, "p", String(meaning));
          }
        }
        const pager = node(local, "div", "", "analysis-prompts analysis-pages");
        pager.setAttribute("role", "group");
        pager.setAttribute("aria-label", "Browse local highlights");
        function pageButton(label, move) {
          const control = button(
            pager,
            label,
            () => {
              if (!visible() || busy || pager.hidden) return;
              const next = summaryPage(doc().captions.length, page, move);
              if (next !== page) showPage(next);
            },
            "page-" + move,
          );
          control.setAttribute(
            "aria-controls",
            "analysis-earlier analysis-latest analysis-summary",
          );
          controls.push(control);
          return control;
        }
        const earlier = pageButton("Earlier", "earlier");
        const resume = pageButton("Latest", "latest");
        const newer = pageButton("Newer", "newer");
        const range = status(local);
        const older = node(local, "section", "", "analysis-stack");
        older.id = "analysis-earlier";
        older.setAttribute("aria-label", "Earlier highlights");
        const hint = node(older, "p", "", "analysis-hint");
        const retry = button(
          older,
          "Refresh this page",
          () => {
            if (visible() && !busy && page) showPage(page);
          },
          "page-refresh",
        );
        controls.push(retry);
        const excerpts = node(older, "div", "", "analysis-stack");
        local.append(latest);
        const currentRemark = post
          ? null
          : node(local, "section", "", "analysis-latest");
        if (currentRemark) currentRemark.id = "analysis-current";
        let previousRemark;
        function showCurrent(entry) {
          if (!currentRemark) return;
          const name = entry && displayName(entry.turn);
          if (
            previousRemark &&
            previousRemark.entry === entry &&
            previousRemark.name === name
          )
            return;
          const restore = rememberEvidence(currentRemark);
          previousRemark = { entry, name };
          currentRemark.replaceChildren();
          currentRemark.hidden = latest.hidden || !entry;
          if (!entry) return restore(latestTitle);
          const head = node(currentRemark, "div", "", "analysis-latest-head");
          const title = node(head, "h3", "Latest remark");
          title.tabIndex = -1;
          reference(head, entry.turn.id, entry.turn);
          passage(currentRemark, entry);
          restore(title);
        }
        const summary = node(local, "details");
        summary.id = "analysis-summary";
        summary.open = !post;
        const heading = node(summary, "summary", "Running summary");
        heading.setAttribute(
          "aria-describedby",
          currentRemark ? latest.id + " " + currentRemark.id : latest.id,
        );
        function showSummary() {
          const searching = Boolean(question.value.trim());
          pager.hidden = searching || doc().captions.length <= A.windowSize;
          summary.hidden = latest.hidden = Boolean(page || searching);
          if (currentRemark)
            currentRemark.hidden = latest.hidden || !previousRemark?.entry;
        }
        function showPage(next) {
          if (next && busySaving()) {
            (page ? hint : range).textContent = retryMessage;
            return;
          }
          const restoreFocus = older.contains(document.activeElement);
          const current = doc();
          const snapshot =
            next &&
            digest.earlier(
              current,
              next.end,
              Date.now(),
              refreshWording,
              next.start,
            );
          if (next && !snapshot) next = null;
          const leaving = !!page && !next;
          page = next;
          showSummary();
          // Leave focus on the pressed button, including at both boundaries.
          earlier.setAttribute("aria-disabled", String(page?.start === 0));
          resume.setAttribute("aria-disabled", String(!page));
          newer.setAttribute(
            "aria-disabled",
            String(!page || page.end >= current.captions.length - A.windowSize),
          );
          older.hidden = !page;
          excerpts.replaceChildren();
          if (!page) {
            range.textContent = "";
            if (leaving && repaint) tick(true);
            if (restoreFocus)
              (pager.hidden ? catchUp : earlier).focus({ preventScroll: true });
            return;
          }
          const { entries, highlights, count } = snapshot;
          const { turns, elapsed } = summarySources(entries, current.startedAt);
          page.startedAt = current.startedAt;
          page.captions = current.captions;
          page.length = current.captions.length;
          page.revision = current.revision;
          page.corrections = current.corrections;
          page.glossary = current.glossary;
          page.sources = new Map(
            entries.map((entry) => [entry.turn.id, entry]),
          );
          page.speakers = new Map(
            entries.map(({ turn }) => [turn.speakerId, displayName(turn)]),
          );
          page.stale = false;
          range.textContent =
            (page.end === page.start + 1
              ? "Turn " + page.end
              : "Turns " + (page.start + 1) + "–" + page.end) +
            (elapsed ? " · " + elapsed : "");
          hint.textContent =
            "Highlights and possible changes cover only this page. Choose Latest to return to recent remarks.";
          const waiting = count < page.end - page.start;
          retry.hidden = !waiting && document.activeElement !== retry;
          if (waiting) hint.textContent += " Some captions are still settling.";
          const { checks } = catchUpQuotes(snapshot, true, s.language);
          items(excerpts, highlights, turns, true, checks, page.sources);
        }
        function markChanged() {
          if (!page || page.stale) return;
          page.stale = true;
          retry.hidden = false;
          hint.textContent =
            "These highlights changed. Refresh this page to check the latest wording.";
          if (excerpts.contains(document.activeElement))
            retry.focus({ preventScroll: true });
          excerpts.replaceChildren();
          page.sources.clear();
        }
        if (!post) watch = watchWords(local, tick);
        question.addEventListener("input", () => {
          clearQuotes();
          if (page || range.textContent) showPage(null);
          else showSummary();
          reset.hidden = !question.value;
          quick.hidden = Boolean(
            question.value.trim() &&
            !suggestions.some((s) => s.question === question.value),
          );
        });
        question.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            ask.click();
          }
        });
        const summaryHint = node(
          summary,
          "p",
          post
            ? "Local excerpts. Select a speaker and time to read the transcript."
            : "Select a speaker to open the transcript.",
          "analysis-hint",
        );
        digestBox = node(summary, "div", "", "analysis-stack");
        digestBox.id = "analysis-digest";
        let digestRevision;
        let refreshWording = false;
        let repaint = false;
        showPage(null);
        function tick(force = false) {
          clearTimeout(timer);
          timer = null;
          queued = false;
          if (!valid()) return;
          if (!visible()) return deferDigest();
          if (busySaving()) {
            repaint = true;
            watch?.update(null);
            showRecent(null, true);
            showCurrent(null);
            heading.textContent = "Highlights paused while captions save";
            timer = setTimeout(() => tick(true), 2_000);
            return;
          }
          const current = doc();
          const short = current.captions.length <= A.windowSize;
          if (pager.hidden !== short && !question.value.trim())
            pager.hidden = short;
          digestRevision = current.revision;
          const update = digest.update(current, Date.now(), refreshWording);
          refreshWording = false;
          watch?.update(update.entries);
          if (page) {
            // Watches keep running. Leave the hidden recent list alone.
            repaint = true;
          } else if (update.changed || force || repaint) {
            repaint = false;
            const {
              lead,
              current: remark,
              checks,
              others,
            } = catchUpQuotes(update, post, s.language);
            showRecent(update.recent, false, lead);
            showCurrent(remark);
            const { turns, elapsed } = summarySources(
              update.entries,
              post ? null : current.startedAt,
            );
            summaryHint.hidden = !update.count;
            heading.textContent =
              (post ? "Local highlights" : "Running summary") +
              (update.count
                ? " · " +
                  update.count +
                  (update.count === 1 ? " recent turn" : " recent turns")
                : "");
            if (elapsed) {
              heading.append(" ");
              const span = node(heading, "span", elapsed, "analysis-elapsed");
              span.dataset.icon = "clock3";
            }
            const restore = rememberEvidence(digestBox);
            digestBox.replaceChildren();
            if (!update.count)
              node(
                digestBox,
                "p",
                post
                  ? "No saved remarks in this meeting."
                  : "Keep the panel open for automatic updates.",
              );
            if (update.count && !others.length) {
              summaryHint.hidden = true;
              node(
                digestBox,
                "p",
                post && update.count === 1
                  ? "The remark above is the only saved text."
                  : post
                    ? "See the quotes above."
                    : "More highlights will appear as captions settle.",
                "analysis-hint",
              );
            }
            items(digestBox, others, turns, true, checks);
            restore(heading);
          }
          // Retry an explicit early search once, on the existing summary tick.
          // Never start a background search or scan an expanding meeting.
          if (waitingForFirstQuotes && update.count) {
            waitingForFirstQuotes = false;
            if (visible() && !busy && current.captions.length <= A.windowSize)
              find();
            else
              count.textContent =
                "Captions are ready. Search again for current quotes.";
          }
          if (Number.isFinite(update.wait))
            timer = setTimeout(
              () => tick(),
              Math.max(200, Math.min(update.wait, 6000)),
            );
        }
        s.changeLanguage = () => {
          if (!valid()) return;
          const searched = question.value.trim() !== "";
          clearQuotes();
          if (searched)
            count.textContent =
              "Decision phrases changed. Search again for current quotes.";
          previousQuote = null;
          digest = newDigest();
          markChanged();
          tick(true);
        };
        tick(true);
        // Throttle bursts and avoid data-wide work while streaming.
        s.updateDigest = (delta, termsChanged) => {
          // The user's draft and quote checks remain active while the
          // assistant is closed. Rebuild the bounded window once on return,
          // never a timer or hidden list per batch of incoming captions.
          if (!visible()) return deferDigest();
          if (page) {
            const current = doc();
            // The initial subscription can deliver the same saved copy after
            // the reader has already paged back. Refresh just this page and
            // its links from the verified baseline, preserving keyboard focus.
            const sameCopy =
              post &&
              !deferredDigest &&
              !page.stale &&
              !busySaving() &&
              !termsChanged &&
              page.captions !== current.captions &&
              page.startedAt === current.startedAt &&
              page.revision === current.revision &&
              page.length === current.captions.length;
            const unknownEdit =
              !delta &&
              page.revision !== current.revision &&
              page.length === current.captions.length;
            const atLatest = page.end >= current.captions.length - A.windowSize;
            if (newer.getAttribute("aria-disabled") !== String(atLatest))
              newer.setAttribute("aria-disabled", String(atLatest));
            page.length = current.captions.length;
            page.revision = current.revision;
            refreshWording ||= unknownEdit || sameCopy;
            if (sameCopy) {
              const restore = rememberEvidence(excerpts);
              showPage(page);
              restore(earlier);
            } else if (
              deferredDigest ||
              delta?.replace ||
              page.captions !== current.captions ||
              Math.max(page.edge, page.end) + A.windowSize >
                page.captions.length
            )
              showPage(null);
            else if (
              unknownEdit ||
              termsChanged ||
              page.corrections !== current.corrections ||
              page.glossary !== current.glossary ||
              delta?.documentPatch?.corrections ||
              delta?.documentPatch?.glossary ||
              delta?.turns?.some((turn) => page.sources.has(turn.id)) ||
              delta?.speakers?.some(
                (person) =>
                  page.speakers.has(person.id) &&
                  page.speakers.get(person.id) !== person.displayName,
              )
            )
              markChanged();
          }
          if (deferredDigest) {
            deferredDigest = false;
            refreshWording = true;
            tick(true);
            return;
          }
          repaint ||= Boolean(delta?.speakers?.length);
          refreshWording ||= Boolean(
            termsChanged ||
            delta?.documentPatch?.corrections ||
            delta?.documentPatch?.glossary ||
            delta?.replace ||
            (post && digestRevision !== doc().revision),
          );
          if (post) {
            if (refreshWording || delta?.speakers?.length) tick(true);
            return;
          }
          if (queued) return;
          queued = true;
          clearTimeout(timer);
          timer = setTimeout(() => tick(), 650);
        };
      }
      const cloudHeading = node(
        cloud,
        "h3",
        post ? "Prepare a new revision" : "Optional AI with OpenRouter",
      );
      cloudHeading.tabIndex = -1;
      node(
        cloud,
        "p",
        "Review the exact text before sharing. Only an approved request sends meeting text to OpenRouter and your chosen model provider.",
        "analysis-hint",
      );
      const task = field(cloud, "task", "Task", "select");
      if (post) {
        choice(task, "Compare wording and terminology", "review");
        choice(task, "Minutes, summary, decisions and actions", "minutes");
      } else {
        choice(task, "Summarize recent highlights", "update");
        choice(task, "Answer my question using matching turns", "ask");
      }
      let start, end, selectBatch, refreshBatch;
      if (post) {
        const picker = node(cloud, "div", "", "analysis-stack");
        const scope = field(picker, "scope", "Review by", "select");
        for (const [value, label] of [
          ["all", "All saved turns in batches"],
          ["time", "Time range"],
          ["topic", "Topic or phrase"],
          ["speaker", "Speaker"],
          ["slide", "Linked slide"],
          ["issues", "Issues to check"],
        ])
          choice(scope, label, value);
        const topic = field(picker, "topic", "Find wording");
        topic.autocomplete = "off";
        const speaker = field(picker, "speaker", "Speaker", "select");
        for (const person of doc().speakers)
          choice(speaker, person.displayName, person.id);
        const slide = field(
          picker,
          "slide",
          "Slide · linked turn only",
          "select",
        );
        for (const m of options.moments?.() || [])
          choice(slide, m.label, m.turnId);
        const issue = field(picker, "issue", "Flag", "select");
        choice(issue, "Any flag", "any");
        choice(issue, "Uncertain speaker", "unknown");
        choice(issue, "Acronyms or edited terms", "terms");
        choice(issue, "Numbers & measurements", "measurements");
        const minutes = node(picker, "div", "", "analysis-range");
        const from = field(minutes, "from", "From minute", "input", "number");
        const to = field(minutes, "to", "Before minute", "input", "number");
        from.value = "0";
        to.value = "10";
        from.min = to.min = "0";
        const total = status(picker);
        total.id = "analysis-coverage";
        const pages = node(picker, "div", "", "analysis-range");
        const previous = button(
          pages,
          "Previous batch",
          () => page(-1),
          "previous",
        );
        const next = button(pages, "Next batch", () => page(1), "next");
        const custom = node(picker, "details");
        node(custom, "summary", "Adjust batch positions");
        const range = node(custom, "div", "", "analysis-range");
        start = field(range, "start", "First match", "input", "number");
        end = field(range, "end", "Last match", "input", "number");
        start.min = end.min = "1";
        const inspect = node(picker, "details");
        node(inspect, "summary", "Read selected turns locally");
        const excerpts = node(
          inspect,
          "div",
          "",
          "analysis-stack analysis-excerpts",
        );
        const mark = button(
          inspect,
          "Mark batch reviewed",
          () => {
            if (!visible() || busy) return;
            for (const t of batch()) checked.add(t.id);
            paint();
          },
          "reviewed",
        );
        let matches = [],
          revision = -1;
        const checked = new Set();
        const pageSize = 100;
        function batch() {
          const a = start.valueAsNumber,
            b = end.valueAsNumber;
          if (
            !Number.isInteger(a) ||
            !Number.isInteger(b) ||
            a < 1 ||
            b < a ||
            b > matches.length ||
            b - a >= 500
          )
            return [];
          return matches.slice(a - 1, b);
        }
        function paint() {
          const rows = batch();
          const label = rows.length
            ? "Matches " +
              start.value +
              "–" +
              end.value +
              " of " +
              matches.length +
              " · " +
              S.formatClock(rows[0].at - doc().startedAt) +
              "–" +
              S.formatClock(rows.at(-1).at - doc().startedAt)
            : matches.length
              ? "Choose 1–500 matching turns."
              : "No matches. Try another selection.";
          total.textContent =
            label +
            " · " +
            checked.size +
            " of " +
            doc().captions.length +
            " turns marked reviewed in this session.";
          previous.disabled = busy || !(start.valueAsNumber > 1);
          next.disabled = busy || !(end.valueAsNumber < matches.length);
          mark.disabled =
            busy || !rows.length || rows.every((row) => checked.has(row.id));
          excerpts.replaceChildren();
          if (inspect.open && rows.length) {
            const resolve = S.createTextResolver(doc());
            for (const turn of rows) {
              const item = node(excerpts, "div", "", "analysis-quote");
              reference(item, turn.id, turn);
              node(item, "p", resolve(turn));
            }
          }
        }
        function page(step) {
          if (busy) return;
          const first =
            step === 1
              ? end.valueAsNumber + 1
              : Math.max(1, start.valueAsNumber - pageSize);
          const last =
            step === -1
              ? start.valueAsNumber - 1
              : Math.min(matches.length, first + pageSize - 1);
          start.value = String(first);
          end.value = String(last);
          discardPreview();
          paint();
        }
        function filter(reset = true) {
          if (doc().revision !== revision) checked.clear();
          revision = doc().revision;
          for (const [name, field] of Object.entries({
            topic,
            speaker,
            slide,
            issues: issue,
          }))
            field.parentElement.hidden = scope.value !== name;
          minutes.hidden = scope.value !== "time";
          matches = reviewTurns(doc(), {
            scope: scope.value,
            topic: topic.value,
            speaker: speaker.value,
            slide: slide.value,
            from: from.valueAsNumber,
            to: to.valueAsNumber,
            issue: issue.value,
          });
          start.max = end.max = String(matches.length);
          start.value = matches.length ? "1" : "";
          end.value = matches.length
            ? String(Math.min(pageSize, matches.length))
            : "";
          if (reset) discardPreview();
          paint();
        }
        for (const input of [scope, speaker, slide, issue, topic, from, to]) {
          controls.push(input);
          input.addEventListener(
            input.tagName === "SELECT" ? "change" : "input",
            () => filter(),
          );
        }
        for (const input of [start, end])
          input.addEventListener("input", paint);
        inspect.addEventListener("toggle", paint);
        filter(false);
        selectBatch = () => {
          const rows = batch();
          if (!rows.length || revision !== doc().revision)
            throw Error("Choose 1–500 current matches.");
          const subset = { ...doc(), captions: rows };
          A.savedRange(subset, 1, rows.length);
          return subset;
        };
        refreshBatch = () => {
          if (revision !== doc().revision) filter();
          else paint();
        };
      }
      const include = field(
        cloud,
        "project",
        "Include project name and terms",
        "input",
        "checkbox",
      );
      if (projectId === null) include.parentElement.hidden = true;
      const build = button(
        cloud,
        "Preview exact text",
        () => void prepare(),
        "preview",
      );
      const sharing = node(cloud, "section", "", "analysis-stack");
      sharing.hidden = true;
      const scope = node(sharing, "p");
      const comparison = node(sharing, "details");
      const previewText = field(
        sharing,
        "text",
        "Exact message to OpenRouter",
        "textarea",
      );
      previewText.readOnly = true;
      previewText.rows = 9;
      previewText.spellcheck = false;
      node(
        sharing,
        "p",
        "Load models with your OpenRouter connection in Settings. Listing models sends no meeting text.",
        "analysis-hint",
      );
      const load = button(
        sharing,
        "Load OpenRouter models",
        () => void loadModels(),
        "models",
      );
      const model = field(sharing, "model", "OpenRouter model", "select");
      choice(model, "Choose a model", "");
      const price = node(sharing, "p", "", "analysis-price");
      price.setAttribute("aria-live", "polite");
      const limit = field(
        sharing,
        "limit",
        "Maximum estimate for this request (USD)",
        "input",
        "number",
      );
      limit.min = "0.000001";
      limit.step = "any";
      limit.value = "0.25";
      node(
        sharing,
        "p",
        "Your meeting and monthly limits also apply. We reserve for the whole preview, 1,024 output tokens, the listed fee and 25% extra. Actual billing may differ. A cancellation cannot recall shared text or guarantee a refund.",
        "analysis-hint",
      );
      const consent = field(
        sharing,
        "consent",
        "I reviewed this exact text, selected model and estimate. I authorize OpenRouter and its model provider to process it once, with possible charges.",
        "input",
        "checkbox",
      );
      const send = button(
        sharing,
        "Send approved text",
        () => void generate(),
        "send",
        true,
      );
      controls.push(
        ...[
          question,
          task,
          start,
          end,
          include,
          build,
          load,
          model,
          limit,
          consent,
        ].filter(Boolean),
      );
      for (const input of [question, task, start, end, include].filter(Boolean))
        input.addEventListener("input", discardPreview);
      model.addEventListener("change", pricing);
      limit.addEventListener("input", pricing);
      consent.addEventListener("change", updateControls);

      const selected = () => catalogue.find((item) => item.id === model.value);
      const estimate = () =>
        preview ? A.estimate(preview.text, selected()) : null;
      function discardPreview() {
        consent.checked = false;
        preview = null;
        previewText.value = "";
        comparison.replaceChildren();
        sharing.hidden = true;
        feedback("");
        emphasis();
      }
      function emphasis() {
        const savingDraft = Boolean(post && result && !saved);
        const sending =
          !savingDraft && !sharing.hidden && !send.disabled && consent.checked;
        const searching = Boolean(question.value.trim());
        for (const [control, primary] of [
          [catchUp, !searching && !sending && !savingDraft],
          [ask, searching && !sending && !savingDraft],
          [send, sending],
        ]) {
          control.classList.toggle("button-primary", primary);
          control.classList.toggle("button-quiet", !primary);
        }
      }
      function updateControls() {
        const amount = estimate();
        for (const control of controls) control.disabled = Boolean(busy);
        refreshBatch?.();
        if (post)
          historyPicker.disabled = Boolean(
            busy || (result && !saved) || !history?.revisions.length,
          );
        for (const control of output.querySelectorAll("button[data-write]"))
          control.disabled = Boolean(busy);
        enabled.disabled = busy === "save" || busy === "edit";
        send.disabled = Boolean(
          busy ||
          !consent.checked ||
          amount === null ||
          !Number.isFinite(limit.valueAsNumber) ||
          limit.valueAsNumber < amount,
        );
        cancel.hidden = !busy || enabled.disabled;
        emphasis();
      }
      function pricing() {
        consent.checked = false;
        const chosen = selected();
        const amount = estimate();
        price.textContent = !chosen
          ? "Choose a model to see the estimate."
          : amount === null
            ? "Missing prices. Choose a model with all rates listed."
            : "OpenRouter · " +
              chosen.id +
              " · reserve $" +
              amount.toFixed(6) +
              " USD" +
              (limit.valueAsNumber >= amount
                ? "."
                : " exceeds the per-request limit.");
        updateControls();
      }
      function startWork(operation, message) {
        busy = operation;
        consent.checked = false;
        feedback(message);
        updateControls();
        const token = ++generation;
        return () => token === generation && valid();
      }
      function finish() {
        inProvider = false;
        busy = "";
        updateControls();
      }
      function suspend() {
        consent.checked = false;
        if (enabled.disabled) return;
        generation++;
        if (inProvider) void request("ai:cancel", {}).catch(() => {});
        if (busy)
          feedback(
            "Cancelled. A reservation or charge may remain. Check usage before trying again.",
          );
        finish();
      }
      async function prepare() {
        if (busySaving()) return announce(retryMessage);
        if (!visible() || busy) return;
        discardPreview();
        const current = startWork("preview", "Building the preview locally…");
        try {
          const revision = doc().revision;
          const subset = post ? selectBatch() : doc();
          const evidence = post
            ? await options.evidence(
                subset.captions.map((turn) => turn.id),
                () => current() && visible() && doc().revision === revision,
              )
            : [];
          if (!current() || !visible()) return;
          if (post && doc().revision !== revision)
            throw new Error("The meeting changed. Build a fresh preview.");
          preview = A.makePreview(subset, {
            task: task.value,
            question: question?.value,
            project: include.checked && projectId !== null ? project() : null,
            evidence,
          });
          previewText.value = preview.text;
          sharing.hidden = false;
          const alternatives = preview.rows.filter(
            (row) => row.evidence.alternate,
          );
          scope.textContent =
            preview.rows.length +
            " selected turns · " +
            (include.checked ? "with project terms" : "no project context") +
            (post ? " · " + alternatives.length + " alternate versions" : "") +
            ". This snapshot stays fixed as the meeting changes.";
          comparison.hidden = !alternatives.length;
          if (alternatives.length) {
            node(comparison, "summary", "Compare source differences");
            const shown = alternatives.slice(0, 25);
            const turns = A.citedTurns(
              doc(),
              shown.map((row) => row.captionId),
            );
            for (const row of shown) {
              const item = node(comparison, "div", "", "analysis-quote");
              reference(item, row.captionId, turns.get(row.captionId));
              node(item, "p", row.evidence.source + " · " + row.raw);
              node(item, "p", "Alternate · " + row.evidence.alternate);
              node(
                item,
                "p",
                A.warning(row.raw, row.evidence.alternate),
                "analysis-warning",
              );
            }
            if (alternatives.length > 25)
              node(
                comparison,
                "p",
                "First 25 differences shown here. The full selection appears in the preview.",
              );
          }
          pricing();
          feedback("Preview ready. No meeting text sent.");
          previewText.focus();
        } catch (error) {
          if (current())
            feedback(error.message || "Could not prepare the preview.");
        } finally {
          if (current()) finish();
        }
      }
      async function loadModels() {
        if (!visible() || !preview || busy) return;
        const current = startWork("models", "Loading OpenRouter models…");
        try {
          inProvider = true;
          const response = await request("ai:models", {});
          if (!current() || !visible()) return;
          catalogue = response.models;
          listedAt = Date.now();
          model.replaceChildren();
          choice(model, "Choose a model", "");
          for (const item of catalogue) choice(model, item.name, item.id);
          pricing();
          feedback(catalogue.length + " models listed. No meeting text sent.");
        } catch (error) {
          if (current()) feedback(error.message);
        } finally {
          if (current()) finish();
        }
      }
      async function generate() {
        if (busySaving()) return announce(retryMessage);
        const chosen = selected(),
          cost = estimate();
        if (
          !visible() ||
          busy ||
          !preview ||
          !chosen ||
          cost === null ||
          !consent.checked ||
          !(limit.valueAsNumber >= cost) ||
          preview.text !== previewText.value
        )
          return;
        if (Date.now() - listedAt > 900000) {
          feedback("Load models again for fresh prices.");
          pricing();
          return;
        }
        if (post && result && !saved) {
          feedback(
            "Save or discard the current draft revision before sending another request.",
          );
          return;
        }
        const snapshot = preview;
        const current = startWork(
          "budget",
          "Checking your meeting and monthly limits…",
        );
        try {
          busy = "generate";
          inProvider = true;
          feedback(
            "Waiting for OpenRouter after checking limits. Capture continues independently.",
          );
          const response = await request("ai:generate", {
            sessionId,
            cost,
            limit: limit.valueAsNumber,
            requestId: crypto.randomUUID(),
            text: snapshot.text,
            model: chosen.id,
            confirmed: true,
          });
          if (!current() || !visible()) return;
          const parsed = A.parseReply(response, snapshot);
          if (!parsed) {
            feedback(
              response?.truncated
                ? "The model reached its output limit. Try fewer turns. No revision was made."
                : "No supported, cited answer. Check the source turns. No revision was made.",
            );
            return;
          }
          result = {
            ...parsed,
            id: crypto.randomUUID(),
            createdAt: Date.now(),
            model: chosen.id,
            task: snapshot.task,
            sourceRevision: snapshot.revision,
          };
          saved = false;
          renderResult();
          feedback(
            (response?.budget?.warning
              ? "Close to your spending limit. "
              : "") + "Reply ready. Nothing applied.",
          );
          output.focus();
        } catch (error) {
          if (current())
            feedback(
              error.message ||
                "Request unconfirmed. Check usage before trying again.",
            );
        } finally {
          if (current()) finish();
        }
      }

      function renderResult() {
        output.replaceChildren();
        output.tabIndex = -1;
        if (!result) return;
        node(
          output,
          "h3",
          post
            ? saved
              ? "Saved revision"
              : "Draft revision"
            : "Model response",
        );
        node(
          output,
          "p",
          "OpenRouter · " +
            result.model +
            " · Meeting revision " +
            result.sourceRevision +
            ". Verify every claim at its source. Missing evidence is unknown.",
          "analysis-hint",
        );
        if (result.omitted)
          node(
            output,
            "p",
            "Some suggestions lacked valid supporting turns and were omitted.",
            "analysis-warning",
          );
        const turns = A.citedTurns(doc(), [
          ...result.items.flatMap((item) => item.refs),
          ...result.edits.map((edit) => edit.captionId),
        ]);
        items(output, result.items, turns);
        if (!post) return;
        if (!saved) {
          node(
            output,
            "p",
            "Save a separate encrypted revision before accepting corrections. Your transcript stays unchanged.",
          );
          const save = button(
            output,
            "Save revision",
            () => void saveRevision(),
            "save",
            true,
          );
          save.dataset.write = "true";
          const discard = button(
            output,
            "Discard unsaved revision",
            () => {
              if (!visible() || busy) return;
              result = null;
              historyPicker.value = "";
              renderResult();
              updateControls();
              feedback("Draft revision discarded.");
            },
            "discard",
          );
          discard.dataset.write = "true";
        }
        if (result.sourceRevision !== doc().revision)
          node(
            output,
            "p",
            "The meeting has changed. Check the current wording. Conflicting edits are blocked.",
            "analysis-warning",
          );
        for (const edit of result.edits) {
          const block = node(output, "section", "", "analysis-quote");
          reference(block, edit.captionId, turns.get(edit.captionId));
          node(block, "p", "Before · " + edit.original);
          node(block, "p", "Suggestion · " + edit.text);
          node(block, "p", edit.reason, "analysis-hint");
          node(
            block,
            "p",
            A.warning(edit.original, edit.text),
            "analysis-warning",
          );
          if (!saved) continue;
          const action = A.editAction(doc(), edit, result.id);
          if (!action) {
            node(
              block,
              "p",
              "Wording changed, the glossary conflicts or acceptance could not be verified. Review the turn manually.",
            );
            continue;
          }
          const control = button(
            block,
            action.undo ? "Restore previous wording" : "Accept correction",
            () => void apply(edit, action),
          );
          control.dataset.write = "true";
        }
      }
      async function apply(edit, expected) {
        if (!visible() || busy || !saved) return;
        const action = A.editAction(doc(), edit, result.id);
        if (!action || expected.undo !== action.undo) {
          feedback("The turn changed. Check the new wording.");
          renderResult();
          return;
        }
        const current = startWork("edit", "Saving the correction…");
        let applied = false;
        try {
          const { captionId, original, text } = action;
          const expectedRevision = doc().revision;
          const confirmed = await options.apply({
            captionId,
            original,
            text,
            expectedRevision,
          });
          if (!current()) return;
          applied = true;
          const proof = action.undo
            ? null
            : A.applicationProof(
                confirmed,
                sessionId,
                expectedRevision,
                edit,
                result.id,
              );
          if (!action.undo && !proof) throw new Error("Missing receipt");
          // Do not expose Undo until this exact, acknowledged change has
          // also been recorded against the selected revision in the vault.
          const next = {
            ...result,
            edits: result.edits.map((item) =>
              item === edit ? { ...item, applied: proof } : item,
            ),
          };
          const value = {
            ...history,
            id: crypto.randomUUID(),
            revisions: history.revisions.map((item) =>
              item.id === next.id ? next : item,
            ),
          };
          await request("analysis:save", {
            sessionId,
            previousId: history.id,
            value,
          });
          if (!current()) return;
          history = value;
          result = next;
          renderResult();
          feedback(
            action.undo
              ? "Previous wording restored."
              : "Correction saved. The original caption is preserved.",
          );
        } catch {
          if (current()) {
            renderResult();
            feedback(
              applied
                ? "The wording was saved, but revision history is unconfirmed. Check the current turn before editing again."
                : "Update unconfirmed. Check for newer edits before trying again.",
            );
          }
        } finally {
          if (current()) finish();
        }
      }
      function listRevisions() {
        copies.hidden = !history.revisions.length;
        historyPicker.replaceChildren();
        choice(historyPicker, "Choose a saved revision", "");
        for (const revision of history.revisions.slice().reverse()) {
          choice(
            historyPicker,
            new Date(revision.createdAt).toLocaleString() +
              " · " +
              (revision.task === "review" ? "Wording" : "Minutes"),
            revision.id,
          );
        }
        historyPicker.value = saved ? result.id : "";
      }
      async function loadHistory() {
        const current = startWork("load", "Reading local revision history…");
        try {
          const stored = await request("analysis:get", { sessionId });
          if (!current()) return;
          if (
            stored &&
            (stored.version !== 1 ||
              stored.sessionId !== sessionId ||
              stored.projectId !== projectId ||
              !Array.isArray(stored.revisions))
          ) {
            feedback(
              "The saved revisions belong to another project or version. They are preserved.",
            );
            return;
          }
          history = stored || {
            version: 1,
            sessionId,
            projectId,
            revisions: [],
            id: null,
          };
          listRevisions();
          feedback(
            history.revisions.length
              ? history.revisions.length + " saved revisions."
              : "",
          );
        } catch {
          if (current())
            feedback(
              "Could not read revision history. Turn review off and on to retry.",
            );
        } finally {
          if (current()) finish();
        }
      }
      async function saveRevision() {
        if (!visible() || busy || saved || !result) return;
        if (!history) {
          feedback(
            "The saved revision history is unavailable. Nothing was overwritten.",
          );
          return;
        }
        const value = {
          ...history,
          id: crypto.randomUUID(),
          revisions: [...history.revisions, result],
        };
        if (
          new TextEncoder().encode(JSON.stringify(value)).length >
          512 * 1024
        ) {
          feedback(
            "The encrypted revision history is full. Your draft remains here until you leave.",
          );
          return;
        }
        const current = startWork("save", "Saving a separate revision…");
        try {
          await request("analysis:save", {
            sessionId,
            previousId: history.id,
            value,
          });
          if (!current()) return;
          history = value;
          saved = true;
          listRevisions();
          renderResult();
          feedback("Revision saved. No transcript changes.");
        } catch (error) {
          if (current())
            feedback(
              error.message || "Save unconfirmed. Check for newer revisions.",
            );
        } finally {
          if (current()) finish();
        }
      }
      if (post) void loadHistory();
      else updateControls();
      return {
        close() {
          if (!visible()) deferDigest();
          suspend();
        },
        refresh(delta = null) {
          if (!valid()) return;
          if (!delta || delta.replace || delta.speakers?.length)
            speakerList = resolveSpeaker = null;
          // A project may keep its ID while the user changes its enabled
          // vocabulary. Only compare those lists on explicit refreshes.
          let termsChanged = false;
          if (!delta && projectId) {
            const current = project()?.terms || [];
            if (
              current.length !== projectTerms.length ||
              current.some((word, i) => word !== projectTerms[i])
            ) {
              projectTerms = current.slice();
              digest = newDigest();
              termsChanged = true;
            }
          }
          checkQuotes(delta, termsChanged);
          if (post && visible()) {
            refreshBatch();
            const warning = S.captionDeliveryWarning(doc());
            announce(warning || "");
            if (result && saved && !busy) {
              renderResult();
              updateControls();
            }
          }
          s.updateDigest(delta, termsChanged);
        },
        dispose() {
          active = false;
          clearTimeout(timer);
          watch?.clear();
          suspend();
          s.updateDigest = null;
          s.changeLanguage = null;
          if (s.languageField) s.languageField.disabled = false;
        },
      };
    }
    function refresh(delta) {
      if (!state) return;
      if (!matches(state)) {
        clear();
        if (dialog?.open) open();
      } else if (
        !delta ||
        delta.replace ||
        delta.turns?.length ||
        delta.speakers?.length ||
        delta.documentPatch?.corrections ||
        delta.documentPatch?.glossary ||
        state.post
      )
        state.refresh(delta);
    }
    dialog?.addEventListener("close", () => state?.close());
    root.addEventListener("pagehide", clear);
    root.chrome?.permissions?.onRemoved?.addListener(() => state?.close());
    return Object.freeze({ open, clear, refresh });
  }
  /** @type {any} */ (root).MinutesLiveAssistant = Object.freeze({
    mount,
    catchUpQuotes,
    summaryPage,
    summarySources,
    decisionChecks,
    searchEvidence,
    reviewStats,
    reviewTurns,
  });
})(/** @type {any} */ (globalThis));
