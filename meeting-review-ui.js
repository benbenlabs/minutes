/* A meeting-scoped review inside the project workspace. Every control uses
   textContent and native inputs. No HTML, prompts or requests from findings. */
(function (root) {
  "use strict";
  const M = root.MinutesMeetingReview,
    S = root.MinutesSession;
  function node(parent, tag, text = "", cls = "") {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function line(parent) {
    return node(parent, "div", "", "mr-line");
  }
  function minor(parent, text) {
    return node(parent, "p", text, "mr-minor");
  }
  function button(parent, text, run, primary = false) {
    const el = node(
      parent,
      "button",
      text,
      "button " + (primary ? "button-primary" : "button-quiet"),
    );
    el.type = "button";
    el.addEventListener("click", run);
    return el;
  }
  function field(parent, caption, tag) {
    const label = node(parent, "label", "", "mr-field");
    node(label, "span", caption);
    return node(label, tag);
  }
  function choice(parent, caption, options, value) {
    const select = field(parent, caption, "select");
    for (const [k, v] of Object.entries(options)) {
      const option = node(select, "option", v);
      option.value = k;
    }
    select.value = value;
    return select;
  }
  function details(parent, summary) {
    const d = node(parent, "details");
    node(d, "summary", summary);
    return d;
  }
  function check(parent, text, value) {
    const label = node(parent, "label", "", "mr-check");
    const box = node(label, "input");
    box.type = "checkbox";
    box.checked = value;
    node(label, "span", text);
    return box;
  }
  function quiet(parent, text, run) {
    const b = button(parent, text, run);
    b.classList.add("mr-link");
    return b;
  }
  function quotation(parent, text) {
    const quote = node(parent, "blockquote");
    quote.dir = "auto";
    let offset = 0;
    for (const cue of M.highlights(text)) {
      quote.append(text.slice(offset, cue.start));
      node(quote, "mark", cue.text);
      offset = cue.start + cue.text.length;
    }
    quote.append(text.slice(offset));
    return quote;
  }
  const stateLabels = {
    pending: "Unverified",
    approved: "Approved",
    deferred: "Deferred",
    rejected: "Rejected",
    changed: "Evidence changed",
  };
  function fmt(ms) {
    return S.formatClock(Math.max(0, ms));
  }
  function ranges(list) {
    return list.length
      ? list
          .map(([from, to]) => (from === to ? String(from) : from + "–" + to))
          .join(", ")
      : "None";
  }
  // Show a small cross-section of the existing shortlist in draft order.
  // Prefer a bookmarked remark within each topic. Keep the full quote and
  // leave every other suggestion available for individual selection.
  function recapHighlights(shortlist) {
    const topics = new Map();
    for (const row of shortlist) {
      const prior = topics.get(row.kind);
      if (
        !prior ||
        (row.mask & M.flags.marked && !(prior.mask & M.flags.marked))
      )
        topics.set(row.kind, row);
    }
    const points = new Set();
    for (const row of [...topics.values(), ...shortlist]) {
      points.add(row);
      if (points.size === 3) break;
    }
    return points;
  }
  // A compact preview may hide only an empty editor. Even whitespace in
  // the other editor is part of the exact saved approval.
  function singleOutput(draft) {
    if (!draft || draft.stale) return "";
    if (!draft.email && draft.minutes.trim()) return "minutes";
    if (!draft.minutes && draft.email.trim()) return "email";
    return "";
  }
  // A rewritten line may not occur verbatim. Rank at most three turns by
  // shared distinct terms, without deriving a citation or changing approval.
  // Compare original and corrected wording separately. Never join terms from
  // two contradictory versions of the same remark to manufacture a match.
  function similarWords(query) {
    if (!query || query.length > 240 || /^#\d+$/.test(query)) return null;
    const words = (value) =>
      value
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || [];
    const filler = new Set(
      "the this that then them these those from and are were was into our her his with their they for have had has but can will would should could you your how who why what where when which did about agreed said we not now".split(
        " ",
      ),
    );
    const terms = new Set(
      words(query).filter(
        (word) =>
          !filler.has(word) &&
          (word.length >= 3 ||
            /[\p{N}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
              word,
            )),
      ),
    );
    if (terms.size < 2) return null;
    const minimum = Math.max(2, Math.ceil(terms.size / 3));
    const top = [];
    function compare(value) {
      const repeated = new Set();
      for (const word of words(value)) if (terms.has(word)) repeated.add(word);
      return repeated;
    }
    return {
      top,
      add(i, e) {
        let common = compare(e.original);
        if (e.wording !== e.original) {
          const revised = compare(e.wording);
          if (revised.size > common.size) common = revised;
        }
        if (
          common.size < minimum ||
          (top.length === 3 && common.size <= top[2].common.length)
        )
          return;
        top.push({ i, e, common: Array.from(common) });
        top.sort((a, b) => b.common.length - a.common.length || a.i - b.i);
        if (top.length > 3) top.pop();
      },
    };
  }
  // Offer exact, short spellings from the remark. A single corrected span
  // can be staged with its source variant. This is not an automatic edit.
  function termChoices(e) {
    const valid = root.MinutesLiveProjects.validWord;
    const words = (s) =>
      s.match(
        /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.'’\-&][\p{L}\p{N}\p{M}]+)*/gu,
      ) || [];
    const before = words(e.original);
    const after = words(e.wording);
    const choices = new Map();
    function add(term, alias = "") {
      if (!valid(term) || (alias && !valid(alias))) return;
      const key = term.toLowerCase();
      if (!choices.has(key) && choices.size < 5)
        choices.set(key, { term, alias });
    }
    if (e.original !== e.wording) {
      let start = 0,
        a = before.length,
        b = after.length;
      while (start < a && start < b && before[start] === after[start]) start++;
      while (start < a && start < b && before[a - 1] === after[b - 1]) {
        a--;
        b--;
      }
      if (a - start <= 4 && b - start <= 4 && a > start && b > start) {
        const alias = before.slice(start, a).join(" ");
        const term = after.slice(start, b).join(" ");
        if (e.original.includes(alias) && e.wording.includes(term))
          add(term, alias);
      }
    }
    for (let i = 0; i < after.length && choices.size < 5; i++) {
      const word = after[i];
      if (word.length < 2 || !/\p{L}/u.test(word)) continue;
      if (
        /(?:\p{Lu}.*\p{Lu}|[\p{L}]\d|\d\p{L})/u.test(word) ||
        (i > 0 && /^\p{Lu}/u.test(word))
      )
        add(word);
    }
    return [...choices.values()];
  }
  // The slide exporter outlives the review screen. Retain a small immutable
  // approval proof only, never the review context, document or editor nodes.
  function verifier(check, proof) {
    return async () => {
      try {
        return !!proof && (await check(proof)) === true;
      } catch {
        return false;
      }
    };
  }
  // Style only headings already present in the approved text. Build the
  // preview and the printable sheet separately from the same plain string.
  function paper(parent, text) {
    const sheet = node(parent, "div", "", "mr-paper");
    sheet.dir = "auto";
    const title = text.match(/^([^\n]{1,160})\n\n/)?.[1] || "";
    if (title) node(sheet, "strong", title, "mr-paper-title");
    let offset = title.length;
    for (const match of text.matchAll(/\n\n([^\n]{1,120})(?=\n- )/g)) {
      sheet.append(text.slice(offset, match.index + 2));
      node(sheet, "strong", match[1]);
      offset = match.index + match[0].length;
    }
    sheet.append(text.slice(offset));
    return sheet;
  }
  function create(opts) {
    const host = opts.mount;
    const resetChecks = new Map();
    function clearChecks() {
      for (const reset of resetChecks.values()) reset();
    }
    let epoch = 0,
      meeting = null,
      record = null,
      ctx = null,
      supplement = null,
      derived = null,
      held = false,
      checkOpenApproval = null,
      dismissPeek = null,
      peekBlocked = false,
      stylePreview = null;
    let limited = false,
      scanning = false,
      stop = false,
      saving = false,
      dirty = false;
    let filter = "attention",
      focusId = "",
      resumeKey = "",
      section = "findings",
      statusBox,
      progressText;
    let selectedTasks = new Set(),
      previewOpen = false,
      query = "",
      style = "recap",
      chosenStyleId = "recap",
      output = "both",
      wording = {},
      nextPreview = "",
      resumePick = null,
      selectionChanged = false,
      compactDraft = false,
      quickDraft = false;
    const report = (text, err = false) => {
      if (!statusBox) return;
      statusBox.textContent = text;
      statusBox.classList.toggle("mr-error", err);
    };
    function stopStylePreview() {
      dismissPeek?.();
      stylePreview?.abort();
      stylePreview = null;
    }
    function beginStylePreview() {
      stopStylePreview();
      stylePreview = new AbortController();
      return stylePreview.signal;
    }
    function previewOptions() {
      const signal = beginStylePreview(),
        token = epoch;
      return {
        signal,
        previewMeeting: (options) => {
          if (
            signal.aborted ||
            host.hidden ||
            !fresh(token) ||
            saving ||
            scanning ||
            !derived?.accepted.some((x) => x.included)
          )
            return null;
          return M.compose(record, ctx.doc, [], options.base, {
            ...options,
            zone: supplement.zone,
          });
        },
      };
    }
    function close() {
      stopStylePreview();
      resetChecks.clear();
      epoch++;
      stop = true;
      scanning = false;
      saving = false;
      dirty = false;
      host.replaceChildren();
      host.hidden = true;
      statusBox = progressText = null;
      meeting = null;
      record = null;
      ctx = null;
      supplement = null;
      derived = checkOpenApproval = null;
      peekBlocked = false;
      held = false;
      selectedTasks.clear();
      previewOpen = false;
      output = "both";
      wording = {};
      nextPreview = "";
      compactDraft = false;
      quickDraft = false;
      resumePick = null;
      query = "";
      selectionChanged = false;
    }
    function clear() {
      close();
      focusId = resumeKey = "";
      chosenStyleId = style = "recap";
      filter = "attention";
      section = "findings";
    }
    function fresh(token) {
      const doc = opts.current();
      return (
        token === epoch &&
        !held &&
        doc &&
        meeting &&
        doc.id === meeting.id &&
        doc.startedAt === meeting.startedAt &&
        doc.revision === meeting.revision &&
        doc.captureStatus === "ended" &&
        doc.saveStatus === "saved"
      );
    }
    function blocked(note) {
      clear();
      host.hidden = false;
      const box = node(host, "section", "", "mr-shell");
      node(box, "p", note, "mr-error").setAttribute("role", "alert");
      button(box, "Reopen review", open);
      button(box, "Done", () => {
        clear();
        opts.close();
      });
    }
    function editedText() {
      const typed = host.querySelector("textarea[data-mr-typed]");
      if (typed) return typed;
      for (const el of host.querySelectorAll("textarea"))
        if (el.value) return el;
      return host.querySelector("textarea");
    }
    function holdEdits() {
      if (held) return;
      held = true;
      stopStylePreview();
      clearChecks();
      dirty = true;
      epoch++;
      stop = true;
      saving = scanning = previewOpen = false;
      checkOpenApproval = derived = null;
      host.querySelectorAll("dialog[open]").forEach((modal) => modal.close());
      for (const control of host.querySelectorAll(
        "button,select,input,textarea",
      )) {
        if (control.tagName === "TEXTAREA" || control.type === "text") {
          control.disabled = false;
          control.readOnly = true;
        } else control.disabled = true;
      }
      const box = node(host, "section", "", "mr-held");
      box.setAttribute("role", "alert");
      node(box, "h3", "Your unsaved edits are here").tabIndex = -1;
      minor(
        box,
        "The source changed. Your text is read-only so you can keep a copy while comparing versions. Nothing here has been approved or applied to the newer meeting.",
      );
      const actions = line(box);
      button(actions, "Select edited text", () => {
        const target = editedText();
        target?.focus();
        target?.select();
      });
      button(actions, "Reload saved review", open);
      button(actions, "Discard and close", () => {
        if (leave()) {
          clear();
          opts.close();
        }
      });
      host.prepend(box);
      const header = host.querySelector(".mr-heading");
      if (header) header.hidden = true;
      const preview = host.querySelector(".mr-preview");
      if (preview) preview.replaceChildren();
      const editors = host.querySelector(".mr-recap-editors");
      if (editors) editors.open = true;
      report("Review paused. The saved source changed.", true);
    }
    function refresh() {
      if (!meeting || held) return;
      if (!fresh(epoch) && (dirty || saving)) {
        holdEdits();
        return;
      }
      if (!fresh(epoch))
        blocked(
          "The source changed. Reopen to compare the latest saved evidence.",
        );
    }
    function resume() {
      refresh();
      const target =
        host.querySelector(".mr-held h3") ||
        host.querySelector(".mr-short-preview h3") ||
        editedText() ||
        statusBox;
      if (target) {
        const editors = target.closest(".mr-recap-editors");
        if (editors) editors.open = true;
        target.focus();
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
    }
    function heading(title) {
      stopStylePreview();
      resetChecks.clear();
      checkOpenApproval = null;
      host.replaceChildren();
      host.hidden = false;
      const box = node(host, "section", "", "mr-shell");
      const top = line(box);
      top.classList.add("mr-heading");
      node(top, "h2", title);
      const done = button(top, "Done", () => {
        if (leave()) {
          clear();
          opts.close();
        }
      });
      done.disabled = scanning || saving;
      statusBox = node(box, "p", "", "mr-status");
      statusBox.setAttribute("role", "status");
      return box;
    }
    function leave() {
      if (scanning || saving) return false;
      if (dirty && !window.confirm("Discard the unsaved edits in this view?"))
        return false;
      dirty = false;
      return true;
    }
    async function open(quick = false) {
      if (!leave()) return;
      close();
      const doc = opts.current();
      if (!doc || doc.captureStatus !== "ended" || doc.saveStatus !== "saved") {
        blocked("Open an ended, saved meeting to review it.");
        return;
      }
      const key = JSON.stringify([doc.id, doc.startedAt]);
      const starting = key !== resumeKey;
      if (starting) {
        section = "findings";
        filter = "attention";
        focusId = "";
        const saved = root.MinutesExperience?.meetingStyle?.();
        style = Object.hasOwn(M.styles, saved) ? saved : "recap";
        chosenStyleId = root.MinutesExperience?.styleId?.() || style;
      }
      resumeKey = key;
      const token = epoch;
      meeting = {
        id: doc.id,
        startedAt: doc.startedAt,
        revision: doc.revision,
      };
      heading("Review meeting");
      report("Opening encrypted review…");
      try {
        const loaded = await opts.load(doc);
        if (!fresh(token)) {
          if (epoch === token) refresh();
          return;
        }
        if (loaded.record && !M.validate(loaded.record, doc))
          throw new Error("record");
        if (
          starting &&
          loaded.initialStyle &&
          Object.hasOwn(M.styles, loaded.initialStyle.base)
        ) {
          style = loaded.initialStyle.base;
          chosenStyleId = loaded.initialStyle.id;
        }
        ctx = M.context(doc);
        supplement = loaded;
        const changed = loaded.record && !M.current(loaded.record, doc);
        record = M.prepare(loaded.record, doc);
        if (changed) section = "findings";
        if (quick === true) {
          section = record.draft && !record.draft.stale ? "drafts" : "recap";
          if (section === "recap" && record.cursor < record.total) return run();
          const single = singleOutput(record.draft);
          if (section === "drafts" && single) {
            output = nextPreview = single;
            compactDraft = true;
          }
        }
        paint(
          changed
            ? "Meeting changed. Rescan to check previous findings against new wording."
            : loaded.record
              ? "Saved review reopened."
              : "",
        );
      } catch {
        if (epoch === token)
          blocked(
            "Could not open the saved review. Check the vault and meeting, then retry.",
          );
      }
    }
    async function external(callback, ...args) {
      if (!callback || !leave()) return;
      const token = epoch;
      if (!fresh(token)) {
        refresh();
        return;
      }
      try {
        await callback(...args);
      } catch {
        if (fresh(token))
          report(
            "Could not open that source. Recheck this meeting and try again.",
            true,
          );
      }
    }
    function failure(error) {
      const message = String(error?.message || "");
      if (
        /too large|too many|within the displayed|Choose fewer|Choose at least|Check the finding/.test(
          message,
        ) &&
        message.length <= 180
      )
        return message;
      return "Review could not be saved. Check available space or changes in another panel. Your last confirmed review remains in the vault.";
    }
    function lockControls() {
      dismissPeek?.();
      for (const el of host.querySelectorAll("button,input,select,textarea"))
        if (!el.disabled) {
          el.dataset.mrEnabled = "";
          el.disabled = true;
        }
    }
    function unlockControls() {
      saving = false;
      for (const el of host.querySelectorAll("[data-mr-enabled]")) {
        el.disabled = false;
        delete el.dataset.mrEnabled;
      }
    }
    async function commit(
      make,
      after = () => {},
      note = "Review saved in your vault.",
      onPaint = () => {},
      onFailure = null,
      taskRefs = undefined,
    ) {
      const token = epoch;
      if (saving || scanning || !fresh(token)) {
        refresh();
        return;
      }
      const prior = record.revision;
      try {
        const proposal = make();
        saving = true;
        lockControls();
        await opts.save(ctx.doc, proposal, prior, taskRefs);
        if (!fresh(token)) {
          if (epoch === token) refresh();
          return;
        }
        record = proposal;
        saving = false;
        dirty = false;
        previewOpen = false;
        after();
        paint(note);
        statusBox.tabIndex = -1;
        statusBox.focus({ preventScroll: true });
        onPaint();
      } catch (error) {
        if (epoch !== token) return;
        if (saving) unlockControls();
        report(failure(error), true);
        button(statusBox, "Reload saved review", open);
        onFailure?.(error);
        statusBox.tabIndex = -1;
        statusBox.focus();
      }
    }
    async function run() {
      if (!leave() || !fresh(epoch)) {
        refresh();
        return;
      }
      const token = epoch;
      stop = false;
      limited = false;
      scanning = true;
      paint();
      try {
        const final = await M.scan(record, ctx.doc, {
          stopped: () =>
            stop || !fresh(token) || (limited = !!opts.limited?.()),
          progress: (done, total) => {
            if (fresh(token))
              progressText.textContent =
                done.toLocaleString() +
                " of " +
                total.toLocaleString() +
                (total === 1 ? " turn scanned" : " turns scanned");
          },
          save: async (proposal, prior) => {
            if (!fresh(token)) throw new Error("Changed");
            await opts.save(ctx.doc, proposal, prior);
            if (fresh(token)) record = proposal;
          },
        });
        if (!fresh(token)) {
          if (epoch === token) refresh();
          return;
        }
        record = final;
        scanning = false;
        paint(
          limited
            ? "Review paused to protect capture. Resume when the meeting is stable."
            : record.cursor === record.total
              ? section === "recap"
                ? "Scan saved locally."
                : "Scan saved. Check the flagged remarks."
              : "Paused at the last saved turn. Resume whenever ready.",
        );
        host.querySelector(".mr-heading")?.scrollIntoView({ block: "start" });
      } catch (error) {
        if (epoch !== token) return;
        scanning = false;
        if (!fresh(token)) {
          refresh();
          return;
        }
        paint();
        report(failure(error), true);
        button(statusBox, "Reload saved review", open);
      }
    }
    function paint(note = "", firstDraft = null) {
      dirty = false;
      const doc = ctx.doc;
      const box = heading("Review meeting");
      report(note);
      if (scanning) {
        progressText = node(box, "p", "Checking the saved transcript…");
        progressText.setAttribute("role", "status");
        button(box, "Pause scan", (e) => {
          stop = true;
          e.currentTarget.disabled = true;
          report("Saving the checkpoint…");
        }).focus();
        return;
      }
      // A saved edit or new scan yields a different immutable record. Only
      // reuse derived rows while paging through that exact same evidence.
      if (derived?.record !== record || derived?.ctx !== ctx) {
        const rows = M.reviewRows(record, ctx);
        derived = {
          record,
          ctx,
          rows,
          coverage: M.coverage(record, doc),
          accepted: M.approved(record, doc),
          deferred: rows.filter((r) => r.status === "deferred").length,
          attention: rows.filter(
            (r) => r.check && ["pending", "changed"].includes(r.status),
          ),
        };
      }
      const { coverage, accepted, rows, deferred } = derived;
      renderCoverage(box, coverage, accepted.length, deferred);
      const nav = node(box, "div", "", "mr-nav");
      nav.setAttribute("role", "group");
      nav.setAttribute("aria-label", "Review sections");
      for (const [key, text] of [
        ["recap", "Recap"],
        ["findings", "Findings"],
        ["drafts", "Minutes & email"],
      ]) {
        const b = button(nav, text, () => {
          if (section === key || !leave()) return;
          section = key;
          previewOpen = false;
          paint();
          host.querySelector('.mr-nav [aria-pressed="true"]').focus();
        });
        b.setAttribute("aria-pressed", String(section === key));
      }
      if (section === "drafts")
        renderDraft(box, accepted, coverage, firstDraft);
      else if (section === "recap") renderRecap(box);
      else renderCards(box, rows, accepted);
      if (opts.assistant) {
        const tools = line(box);
        tools.classList.add("mr-tools");
        quiet(tools, "Compare sources & AI", () => external(opts.assistant));
        minor(tools, "External analysis needs separate approval.");
      }
    }
    function renderCoverage(box, coverage, count, deferred) {
      const doc = ctx.doc;
      const front = node(box, "div", "", "mr-overview");
      const firstScan = !record.cursor && record.total;
      if (firstScan) {
        front.classList.add("mr-start");
        node(front, "h3", "Check the saved conversation");
        node(
          front,
          "p",
          "Find decisions, commitments and questions. Compare the wording and choose what goes into your minutes.",
        );
      }
      const meter = node(front, "progress");
      meter.max = Math.max(1, record.total);
      meter.value = record.cursor;
      meter.setAttribute("aria-label", "Local review progress");
      if (record.cursor < record.total) {
        button(
          front,
          firstScan ? "Scan full meeting" : "Resume local scan",
          run,
          true,
        );
        minor(front, "Runs locally in this vault. You can pause and resume.");
      }
      if (!record.total) {
        node(
          front,
          "p",
          "No saved remarks to scan. Check coverage and any saved exhibits.",
        );
      }
      const issues =
        coverage.gaps.length +
        coverage.skipped.length +
        Number(!!coverage.unconfirmed) +
        Number(!!coverage.removed);
      const scanned =
        record.cursor.toLocaleString() +
        " / " +
        record.total.toLocaleString() +
        (record.total === 1 ? " turn scanned" : " turns scanned");
      const d = details(front, scanned);
      const summary = d.querySelector("summary");
      if (issues) {
        node(
          summary,
          "span",
          issues + (issues === 1 ? " coverage alert" : " coverage alerts"),
          "mr-alerts",
        );
      } else {
        node(summary, "span", "Coverage and changes", "mr-detail-label");
      }
      node(
        d,
        "p",
        doc.title + " · " + new Date(doc.startedAt).toLocaleString(),
        "mr-context",
      ).dir = "auto";
      if (issues) node(d, "strong", "Coverage and changes");
      minor(
        d,
        "These turn ranges show what the local rules checked. Rules can miss context. A gap has no recoverable wording.",
      );
      for (const [title, list] of [
        ["Locally checked", coverage.reviewed],
        ["Awaiting scan", coverage.pending],
        ["Skipped", coverage.skipped],
        ["Changed", coverage.changed],
      ]) {
        const p = node(d, "p");
        node(p, "strong", title + " · ");
        node(p, "span", ranges(list));
      }
      if (record.total > 40000)
        minor(
          d,
          "For meetings over 40,000 turns, review all previously scanned rows after a source edit. The changed range is conservative.",
        );
      if (coverage.removed)
        minor(d, coverage.removed + " earlier rows missing.");
      if (coverage.unconfirmed)
        minor(
          d,
          coverage.unconfirmed + " observations without save confirmation.",
        );
      for (const gap of coverage.gaps) {
        const start = fmt(gap.from - doc.startedAt),
          end = gap.to == null ? "end unknown" : fmt(gap.to - doc.startedAt);
        minor(
          d,
          start + "–" + end + " · " + gap.state + " · check source coverage",
        );
      }
      if (
        record.cursor &&
        section !== "drafts" &&
        (section === "findings" || record.history.length)
      ) {
        const tally = line(front);
        tally.classList.add("mr-tally");
        node(tally, "span", count + " approved · " + deferred + " deferred");
        if (record.history.length) {
          quiet(tally, "Undo last finding", () => {
            if (!leave()) return;
            const id = record.history.at(-1).turnId;
            commit(
              () => M.undo(record, doc),
              () => {
                focusId = id;
                filter = "all";
                section = "findings";
                query = "";
              },
              "Previous review decision restored.",
              focusCard,
            );
          });
        }
      }
    }
    function exhibits(parent) {
      if (!supplement.slides?.length) return;
      const selected = supplement.slides.filter((s) => s.brief || s.inBrief);
      const figs = details(
        parent,
        "Brief exhibits · " + selected.length + " selected",
      );
      minor(
        figs,
        "Text drafts exclude images and slide notes. To illustrate approved minutes, add exhibits to the Brief in Slides and approve their export copies.",
      );
      paged(figs, supplement.slides, (page, s) => {
        const row = line(page);
        quiet(row, s.title || "View exhibit", () =>
          external(opts.showSlide, s.id),
        );
        minor(row, selected.includes(s) ? "In Brief" : "Outside Brief");
      });
    }

    // Native Tab navigation may leave a control partly offscreen or behind
    // the action bar. Measure after the browser scrolls, including any wrap.
    function revealControl({ target }) {
      if (!target.matches(":focus-visible") || target.tabIndex < 0) return;
      window.requestAnimationFrame(() => {
        if (!target.isConnected || target !== document.activeElement) return;
        const cited = target.closest(".mr-cited-preview");
        const row =
          (cited && cited.offsetHeight < window.innerHeight - 12 && cited) ||
          target.closest(".mr-recap-format, .mr-recap-select, .mr-recap-bar") ||
          target;
        const bounds = row.getBoundingClientRect();
        const bar = target.closest(".mr-recap")?.querySelector(".mr-recap-bar");
        const edge =
          bar && !bar.contains(target) && bar.getBoundingClientRect();
        if (
          bounds.top < 6 ||
          bounds.bottom > window.innerHeight - 6 ||
          (edge && bounds.bottom > edge.top && bounds.top < edge.bottom)
        )
          row.scrollIntoView({ block: "center", behavior: "instant" });
      });
    }
    function renderRecap(box) {
      // A first draft uses the visible quotes only. Checking a box switches
      // to the existing selection flow without adding anything to that choice.
      const doc = ctx.doc;
      const { coverage, rows, accepted } = derived;
      const token = epoch;
      if (record.cursor !== record.total || !record.total) return;
      const library = root.MinutesPersonalStyleUI;
      if (
        !library?.get(chosenStyleId) &&
        !Object.hasOwn(M.styles, chosenStyleId)
      )
        chosenStyleId = style;
      const included = accepted.filter((item) => item.included);
      const options = library?.get(chosenStyleId) || style;
      const shortlist = M.shortlist(rows, ctx, options);
      // A saved draft or included findings already have their own content.
      // Don't present a second suggested recap alongside that selection.
      const highlights =
        record.draft || included.length
          ? new Set()
          : recapHighlights(shortlist);
      const panel = node(box, "section", "", "mr-recap");
      panel.addEventListener("focusin", revealControl);
      const chooseHeading = node(
        panel,
        "h3",
        highlights.size
          ? "Suggested recap"
          : shortlist.length
            ? "Choose what matters"
            : included.length
              ? "Your selections are ready"
              : "Check the conversation",
      );
      chooseHeading.tabIndex = -1;
      if (highlights.size) {
        chooseHeading.id = "recap-highlights-title";
        chooseHeading.className = "mr-recap-title";
        node(chooseHeading, "span", "Unverified", "mr-state mr-state-changed");
      }
      if (
        coverage.skipped.length ||
        coverage.gaps.length ||
        coverage.removed ||
        coverage.unconfirmed
      )
        node(
          panel,
          "p",
          "Some content may be missing. Check the coverage alerts above.",
          "mr-caution",
        );
      if (!highlights.size)
        node(
          panel,
          "p",
          shortlist.length
            ? "These suggestions are unverified. Check the source and nearby remarks before choosing a point."
            : included.length
              ? "No new suggestions. Review the included findings or start writing."
              : "No new suggestions here. Browse the transcript in Findings or write in Minutes & email.",
          "mr-recap-intro",
        );
      const formatBar = node(panel, "div", "", "mr-recap-format");
      const format = choice(formatBar, "Draft format", M.styles, style);
      library?.choices(format, M.styles, chosenStyleId);
      const chooseStyle = (id) => {
        if (!fresh(token) || !panel.isConnected) return;
        chosenStyleId = id;
        style = library?.role(id) || id;
        library?.choices(format, M.styles, id);
        format.value = id;
        // The shortlist remains stable while changing format. A re-ranked
        // set here would replace even the rows someone has already checked.
      };
      format.onchange = () => chooseStyle(format.value);
      if (root.MinutesExperience?.newStyle) {
        const editStyle = quiet(formatBar, "My styles", async () => {
          if (!fresh(token) || saving) return;
          const shown = await root.MinutesExperience.newStyle({
            id: chosenStyleId,
            ...previewOptions(),
            then(id) {
              chooseStyle(id);
              if (format.isConnected) format.focus();
            },
          });
          if (!shown && fresh(token) && panel.isConnected)
            report("Couldn’t open My styles. Try again from Settings.", true);
        });
        editStyle.setAttribute("aria-haspopup", "dialog");
        editStyle.dataset.icon = "layout-template";
      }
      const detailsFor = (row = null) => {
        if (!fresh(token) || !leave()) return;
        focusId = row ? doc.captions[row.i].id : "";
        section = "findings";
        query = "";
        filter = row ? "all" : "attention";
        paint();
        focusCard();
      };
      if (included.length) {
        const earlier = details(
          panel,
          included.length + " already approved for the draft",
        );
        paged(earlier, included, (p, item) => {
          const row = node(p, "div", "", "mr-recap-existing");
          node(row, "p", item.text).dir = "auto";
          quiet(row, item.speaker + " · " + fmt(item.at - doc.startedAt), () =>
            detailsFor({ i: item.index }),
          );
        });
      }
      if (record.draft)
        node(
          panel,
          "p",
          "Approving new findings keeps your saved text but withdraws its previous approval. Check both editors before sharing.",
          "mr-caution",
        );
      const picked = new Map();
      const choices = node(panel, "div", "", "mr-recap-list");
      const digest = highlights.size
        ? node(choices, "section", "", "mr-recap-highlights")
        : null;
      const highlighted = new Map();
      const suggestions = [];
      const allChecked = () =>
        [...highlighted.keys()].every((i) => picked.has(i));
      let together, editFirst, checkHint;
      if (digest) {
        digest.id = "recap-highlights";
        digest.setAttribute("aria-labelledby", chooseHeading.id);
        const actions = line(choices);
        actions.classList.add("mr-recap-select");
        editFirst = button(
          actions,
          "Edit first draft",
          () => {
            if (
              !fresh(token) ||
              saving ||
              !panel.isConnected ||
              picked.size ||
              included.length ||
              record.draft
            )
              return;
            // Validate the exact quotes shown above. The proposal is an input
            // to the local formatter only, never the saved review or style sample.
            let proposal, minutes;
            try {
              proposal = M.acceptSelection(record, doc, suggestions);
              minutes = M.compose(proposal, doc, [], style, {
                ...library?.get(chosenStyleId),
                output: "minutes",
                zone: supplement.zone,
              }).minutes;
            } catch (error) {
              report(failure(error), true);
              statusBox.tabIndex = -1;
              statusBox.focus();
              return;
            }
            section = "drafts";
            paint("", { proposal, suggestions, minutes });
          },
          true,
        );
        editFirst.id = "recap-edit-first";
        editFirst.setAttribute("aria-describedby", chooseHeading.id);
        checkHint = minor(actions, "Check sources before approving.");
        if (highlights.size > 1) {
          together = button(actions, "", () => {
            if (!fresh(token) || saving || !panel.isConnected) return;
            const value = !allChecked();
            for (const select of highlighted.values()) select(value);
            update();
          });
          together.setAttribute("aria-controls", digest.id);
        }
        choices.append(formatBar);
      }
      let group, previous;
      // Constrain the sticky bar to the remaining suggestions. Even at the
      // start of a long list it cannot rise over the format or first draft.
      const remainder = node(choices, "div", "", "mr-recap-rest");
      const commitBar = node(remainder, "div", "", "mr-recap-bar");
      const counter = minor(commitBar, "");
      counter.setAttribute("role", "status");
      function showEditors(target) {
        section = "drafts";
        quickDraft = !record.draft;
        output = quickDraft ? target : "both";
        compactDraft = output !== "both";
        selectedTasks.clear();
        selectionChanged = !!record.draft && picked.size > 0;
        previewOpen = false;
        nextPreview = "";
        resumePick = null;
      }
      const focusNext = () => {
        const target =
          host.querySelector(".mr-preview h3") ||
          host.querySelector(".mr-draft-heading h3");
        if (target) {
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "start", behavior: "instant" });
        }
      };
      function startDraft(target) {
        if (!fresh(token) || saving || !panel.isConnected) return;
        if (target !== "both" && record.draft) return;
        if (!picked.size) {
          if (!included.length && !record.draft) return;
          showEditors(target);
          paint();
          focusNext();
          return;
        }
        const picks = [...picked.values()];
        commit(
          () => {
            const proposed = M.acceptSelection(record, doc, picks);
            // Reject an oversized selection before it can change the review.
            if (!record.draft)
              M.compose(proposed, doc, [], style, {
                ...library?.get(chosenStyleId),
                output: target,
                zone: supplement.zone,
              });
            return proposed;
          },
          () => showEditors(target),
          picks.length +
            (picks.length === 1
              ? " finding approved."
              : " findings approved.") +
            (record.draft
              ? " Saved text kept."
              : " Check your new draft before saving."),
          focusNext,
        );
      }
      // Approve only the checked findings. The resulting text has its own
      // approval. Never rebuild over either editor of an existing draft.
      const short = record.draft
        ? null
        : button(commitBar, "Short recap", () => startDraft("minutes"), true);
      const email = record.draft
        ? null
        : button(commitBar, "Email only", () => startDraft("email"));
      const start = button(
        commitBar,
        "Minutes + email",
        () => startDraft("both"),
        !!record.draft,
      );
      start.id = "recap-accept";
      if (short) {
        commitBar.classList.add("mr-recap-outputs");
        short.id = "recap-short";
        email.id = "recap-email";
        counter.id = "recap-count";
        for (const action of [short, email, start])
          action.setAttribute("aria-labelledby", counter.id + " " + action.id);
      }
      const update = () => {
        const n = picked.size;
        dirty = !!n;
        if (editFirst) {
          editFirst.hidden = !!n;
          checkHint.hidden = !n;
        }
        if (together)
          together.textContent =
            (allChecked() ? "Clear these " : "Select these ") +
            highlighted.size;
        if (short) {
          if (!n)
            counter.textContent = included.length
              ? "Draft from approved points"
              : "Select points to approve";
          else if (included.length)
            counter.textContent =
              "Approve " +
              n +
              " more and draft all " +
              (included.length + n) +
              " points";
          else
            counter.textContent =
              "Approve " +
              n +
              (n === 1 ? " selected point" : " selected points") +
              " and draft";
          short.disabled =
            email.disabled =
            start.disabled =
              !n && !included.length;
        } else {
          counter.textContent = n + " of " + shortlist.length + " selected";
          counter.hidden = !shortlist.length;
          start.textContent = n ? "Approve selected" : "Open saved text";
        }
        commitBar.hidden =
          !shortlist.length && !included.length && !record.draft;
      };
      for (const row of shortlist) {
        const { kind, i } = row;
        const featured = highlights.has(row);
        if (!featured && kind !== previous) {
          group = node(remainder, "section", "", "mr-recap-group");
          previous = kind;
          const title = node(
            group,
            "h4",
            {
              action: "Possible commitments",
              decision: "Possible decisions",
              discussion: "Points discussed",
              completed: "Reported progress",
              question: "Questions",
              proposal: "Suggestions",
            }[kind] || M.labels[kind],
          );
          title.dataset.icon =
            {
              action: "list-checks",
              decision: "circle-check",
              question: "message-circle-question",
              completed: "check-check",
            }[kind] || "message-square-text";
        }
        const e = M.evidence(ctx, i);
        const card = node(
          featured ? digest : group,
          "article",
          "",
          "mr-suggestion",
        );
        const label = node(card, "label");
        const box = node(label, "input");
        box.type = "checkbox";
        box.setAttribute(
          "aria-label",
          "Include " +
            M.labels[kind].toLocaleLowerCase() +
            " from turn " +
            (i + 1),
        );
        const copy = featured ? node(label, "span") : label;
        if (featured) node(copy, "span", M.labels[kind], "mr-recap-topic");
        const phrase = node(copy, "span", e.wording);
        phrase.id = "recap-quote-" + i;
        phrase.dir = "auto";
        const pick = { i, turnId: e.turnId, kind, text: e.wording };
        if (featured) suggestions.push(pick);
        const select = (value) => {
          box.checked = value;
          if (value) picked.set(i, pick);
          else picked.delete(i);
        };
        if (featured) highlighted.set(i, select);
        box.onchange = () => {
          if (!fresh(token) || saving) return;
          select(box.checked);
          update();
        };
        const reasons = M.reasons(row.mask);
        const description = [phrase.id];
        if (reasons.length) {
          const why = node(card, "p", reasons.join(" · "), "mr-reasons");
          why.id = "recap-reasons-" + i;
          description.push(why.id);
        }
        box.setAttribute("aria-describedby", description.join(" "));
        const source = details(card, "Check source · ");
        source.className = "mr-recap-source";
        const citation = source.querySelector("summary");
        node(citation, "bdi", e.speaker);
        citation.append(" · " + fmt(e.at - doc.startedAt));
        source.addEventListener("toggle", () => {
          if (!source.open || source.children.length > 1 || !fresh(token))
            return;
          const wording = node(source, "div", "", "mr-recap-evidence");
          renderSource(wording, i, e, "draft");
          quiet(wording, "Edit or review this finding", () => detailsFor(row));
        });
      }
      remainder.append(commitBar);
      if (shortlist.length)
        minor(
          panel,
          "Local rules use English cues and can miss context. Only approve wording and categories you’ve checked. No message is sent.",
        );
      quiet(panel, "Review all findings", () => detailsFor());
      update();
    }
    function renderCards(box, rows, accepted) {
      if (!rows.length) {
        exhibits(box);
        return;
      }
      const doc = ctx.doc;
      const { attention } = derived;
      const filters = {
        attention: "Needs attention (" + attention.length + ")",
        approved: "Approved (" + accepted.length + ")",
        deferred: "Deferred",
        rejected: "Rejected",
        all: "Every scanned turn",
        conflict: "Compare evidence",
        measurement: "Values and dates",
        marked: "Marked in meeting",
        changed: "Changed evidence",
        terms: "Terminology",
        uncertain: "Uncertain speaker",
        ...M.labels,
      };
      const layout = node(box, "div", "", "mr-review-layout");
      const rail = node(layout, "div", "", "mr-rail");
      const tools = node(rail, "div", "", "mr-locate");
      const select = choice(tools, "Show", filters, filter);
      select.parentElement.firstElementChild.className = "sr-only";
      const change = (key, id = "", phrase = "") => {
        if (!leave()) {
          select.value = filter;
          return;
        }
        filter = key;
        query = phrase;
        focusId = id;
        paint();
        focusCard();
      };
      select.onchange = () => change(select.value);
      const turnId = (row) => doc.captions[row.i].id;
      if (derived.filter !== filter || derived.query !== query) {
        const subset =
          filter === "attention"
            ? attention
            : rows.filter(
                (row) =>
                  filter === "all" ||
                  row.status === filter ||
                  row.kind === filter ||
                  !!(row.mask & M.flags[filter]),
              );
        if (filter === "all") subset.sort((a, b) => a.i - b.i);
        derived.matches = M.searchRows(subset, ctx, query);
        derived.filter = filter;
        derived.query = query;
      }
      const matches = derived.matches;
      const position = Math.max(
        0,
        matches.findIndex((row) => turnId(row) === focusId),
      );
      const locate = details(rail, "Find a scanned turn by number or text");
      locate.classList.add("mr-find");
      const search = line(locate);
      const words = field(search, "Search scanned turns", "input");
      words.type = "search";
      words.autocomplete = "off";
      words.placeholder = "Words, numbers or speaker";
      words.value = query;
      const submit = () => change("all", "", words.value.trim());
      button(search, "Search", submit);
      const jump = line(locate);
      const finder = field(jump, "Turn number", "input");
      finder.type = "number";
      finder.min = "1";
      finder.max = String(record.cursor);
      finder.value = String(1 + (matches[position]?.i ?? 0));
      const showTurn = () => {
        const number = finder.valueAsNumber;
        if (!Number.isInteger(number) || number < 1 || number > record.cursor) {
          finder.setCustomValidity(
            "Enter a turn from 1 to " + record.cursor + ".",
          );
          finder.reportValidity();
          return;
        }
        change("all", doc.captions[number - 1].id);
      };
      finder.oninput = () => finder.setCustomValidity("");
      button(jump, "Show turn", showTurn);
      for (const [input, run] of [
        [finder, showTurn],
        [words, submit],
      ]) {
        input.onkeydown = (event) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          run();
        };
      }
      if (query) {
        const results = line(rail);
        results.classList.add("mr-query");
        node(results, "span", "Matching “" + query + "”");
        quiet(results, "Clear search", () => change("all", focusId));
      }
      if (!matches.length) {
        const empty = node(layout, "div", "", "mr-empty");
        node(
          empty,
          "h3",
          filter === "attention"
            ? "No flagged remarks left"
            : "No matching remarks",
        ).tabIndex = -1;
        node(
          empty,
          "p",
          filter === "attention"
            ? "Check deferred items or look through the full scan for anything the rules missed."
            : "Try another phrase or check the full scan.",
        );
        if (accepted.some((a) => a.included)) {
          button(
            empty,
            "Prepare minutes",
            () => {
              section = "drafts";
              paint();
              host.querySelector('.mr-nav [aria-pressed="true"]').focus();
            },
            true,
          );
        }
        button(empty, "Inspect every scanned turn", () => change("all"));
        exhibits(box);
        return;
      }
      const row = matches[position],
        i = row.i;
      const e = M.evidence(ctx, i);
      focusId = e.turnId;
      const step = (index) => change(filter, turnId(matches[index]), query);
      const pager = line(tools);
      pager.classList.add("mr-pager");
      button(pager, "Previous", () => step(position - 1)).disabled = !position;
      const count =
        (position + 1).toLocaleString() +
        " / " +
        matches.length.toLocaleString();
      const browse = quiet(pager, count + " · List", () => {
        const visible = rail.classList.toggle("mr-list-open");
        browse.setAttribute("aria-expanded", String(visible));
      });
      browse.classList.add("mr-browse");
      browse.setAttribute("aria-expanded", "false");
      browse.setAttribute("aria-controls", "mr-results");
      node(pager, "span", count, "mr-position");
      button(pager, "Next", () => step(position + 1)).disabled =
        position === matches.length - 1;

      const list = node(rail, "div", "", "mr-results");
      list.id = "mr-results";
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", "Matching remarks");
      // Render just the current page, even for the unfiltered full transcript.
      const pageSize = 6;
      const showPage = (offset) => {
        list.replaceChildren();
        const page = matches.slice(offset, offset + pageSize);
        for (const [local, item] of page.entries()) {
          const at = offset + local;
          const source = M.evidence(ctx, item.i);
          const pick = button(list, "", () => step(at));
          pick.classList.add("mr-pick");
          if (at === position) pick.setAttribute("aria-current", "true");
          node(
            pick,
            "span",
            "Turn " +
              (item.i + 1) +
              " · " +
              fmt(source.at - doc.startedAt) +
              " · " +
              M.labels[item.kind],
            "mr-pick-meta",
          );
          node(
            pick,
            "span",
            source.speaker + " · " + source.wording,
            "mr-pick-copy",
          ).dir = "auto";
          if (item.status !== "pending")
            node(pick, "span", stateLabels[item.status], "mr-pick-state");
        }
        if (matches.length <= pageSize) return;
        const controls = line(list);
        const go = (at) => {
          showPage(at);
          list.querySelector(".mr-pick").focus();
        };
        if (offset)
          quiet(controls, "Earlier remarks", () => go(offset - pageSize));
        if (offset + pageSize < matches.length)
          quiet(controls, "More remarks", () => go(offset + pageSize));
      };
      showPage(Math.floor(position / pageSize) * pageSize);
      renderFinding(
        layout,
        row,
        e,
        accepted,
        matches[position + 1] ? turnId(matches[position + 1]) : "",
      );
      exhibits(box);
    }
    function renderFinding(box, row, e, accepted, nextId) {
      const doc = ctx.doc,
        i = row.i;
      const card = node(box, "article", "", "mr-finding");
      card.classList.add("mr-review-card");
      const title = node(card, "h3", M.labels[row.kind], "mr-decision-title");
      node(
        title,
        "span",
        stateLabels[row.status],
        "mr-state mr-state-" + row.status,
      );
      title.tabIndex = -1;
      const spread = node(card, "div", "", "mr-spread");
      const original = node(spread, "div", "", "mr-original");
      const reasons = M.reasons(row.mask);
      renderSource(original, i, e, "finding");
      if (reasons.length)
        node(original, "p", reasons.join(" · "), "mr-reasons");
      if (row.stale) {
        const old = node(original, "div", "", "mr-earlier");
        node(
          old,
          "p",
          "Previously reviewed · " +
            row.mark.speaker +
            " · " +
            fmt(row.mark.at - doc.startedAt),
          "mr-caution",
        );
        quotation(old, row.mark.original);
        if (row.mark.wording !== row.mark.original)
          quotation(old, row.mark.wording);
        minor(old, "Check the finding again against the current source.");
      }
      if (
        opts.dictionary &&
        supplement.projectId &&
        !(row.mask & M.flags.skipped)
      ) {
        const projectId = supplement.projectId;
        const add = details(original, "Project vocabulary");
        add.className = "mr-word-draft";
        const token = epoch;
        let checking = false;
        add.addEventListener("toggle", () => {
          if (!add.open || add.children.length > 1 || !fresh(token)) return;
          minor(
            add,
            "Choose a phrase to review in the project dictionary. Nothing changes until you save the term.",
          );
          const picks = line(add);
          const valid = root.MinutesLiveProjects.validWord;
          for (const pick of termChoices(e)) {
            const choice = button(picks, "", () => stage(pick));
            if (pick.alias) {
              node(choice, "bdi", pick.alias);
              choice.append(" → ");
            }
            node(choice, "bdi", pick.term);
          }
          picks.hidden = !picks.children.length;
          const phrase = field(add, "Other words from this remark", "input");
          phrase.autocomplete = "off";
          phrase.spellcheck = false;
          phrase.dir = "auto";
          const use = button(add, "Review term", () => {
            const raw = phrase.value.trim();
            if (
              !valid(raw) ||
              !(e.original.includes(raw) || e.wording.includes(raw))
            ) {
              help.textContent =
                "Use 1–64 characters exactly as shown in this remark.";
              phrase.focus();
              return;
            }
            void stage({ term: raw, alias: "" });
          });
          const help = minor(add, "");
          help.setAttribute("role", "status");
          phrase.onkeydown = (event) => {
            if (event.key !== "Enter" || event.isComposing) return;
            event.preventDefault();
            use.click();
          };
          async function stage({ term, alias }) {
            if (
              checking ||
              !fresh(token) ||
              !card.isConnected ||
              saving ||
              scanning
            )
              return;
            if (dirty) {
              help.textContent =
                "Finish reviewing your edits before opening the dictionary.";
              return;
            }
            const current = () =>
              fresh(token) &&
              card.isConnected &&
              add.open &&
              !dirty &&
              !saving &&
              !scanning;
            checking = true;
            help.textContent = "Checking the source…";
            try {
              await opts.dictionary(
                {
                  term,
                  alias,
                  projectId,
                  turnId: e.turnId,
                  original: e.original,
                  wording: e.wording,
                },
                current,
              );
            } catch {
              if (card.isConnected)
                help.textContent =
                  "The source could not be verified. Reopen this meeting and check its project.";
            } finally {
              checking = false;
              if (
                card.isConnected &&
                help.textContent === "Checking the source…"
              )
                help.textContent =
                  "The review changed. Check your edits and try again.";
            }
          }
        });
      }
      const editing = node(spread, "div", "", "mr-edit");
      if (row.mask & M.flags.skipped) {
        node(
          editing,
          "p",
          "This turn has no source text to approve. Check the surrounding remarks.",
          "mr-caution",
        );
        return;
      }
      const kind = choice(editing, "Finding type", M.labels, row.kind);
      const content = field(editing, "Wording for minutes", "textarea");
      content.value = row.mark?.text || e.wording;
      content.dir = "auto";
      content.rows = 3;
      const discrepancy = node(editing, "p");
      const include = check(
        editing,
        "Include if approved",
        row.mark?.status === "approved" ? row.mark.included : true,
      );
      const actions = line(editing);
      actions.classList.add("mr-actions");
      const choose = (status) => {
        commit(
          () =>
            M.decide(record, doc, i, {
              kind: kind.value,
              status,
              text: content.value,
              included: status === "approved" && include.checked,
            }),
          () => {
            if (filter === "attention") focusId = nextId;
          },
          status === "approved"
            ? "Finding approved. " +
                (include.checked
                  ? "Selected for the next draft."
                  : "Excluded from the draft.")
            : "Finding " + status + ". Saved locally.",
          focusCard,
        );
      };
      button(actions, "Approve", () => choose("approved"), true);
      button(actions, "Defer", () => choose("deferred"));
      button(actions, "Reject", () => choose("rejected"));
      const warn = () => {
        const edited = content.value !== e.wording || kind.value !== row.kind;
        const invalid =
          !content.value.trim() || content.value.length > M.limits.text;
        discrepancy.className = invalid || edited ? "mr-caution" : "mr-minor";
        discrepancy.textContent = invalid
          ? "Enter 1 to " +
            M.limits.text.toLocaleString() +
            " characters to save a finding."
          : edited
            ? "Check the edit against the source, especially names, dates, values and exceptions."
            : "Approve the wording only. Confirm tasks separately.";
        for (const control of actions.querySelectorAll("button"))
          control.disabled = invalid;
        content.setAttribute("aria-invalid", String(invalid));
      };
      content.oninput =
        kind.onchange =
        include.onchange =
          () => {
            dirty = true;
            warn();
          };
      warn();
      const sourceItem = accepted.find((item) => item.turnId === e.turnId);
      if (sourceItem && opts.promote && supplement.projectId) {
        button(
          editing,
          sourceItem.kind === "action"
            ? "Review in action register"
            : sourceItem.kind === "decision"
              ? "Review in decision history"
              : "Propose linked action",
          () => external(opts.promote, sourceItem),
        );
      }
    }
    function renderQuote(parent, i, e, finding = false) {
      const doc = ctx.doc;
      const source = doc.captions[i];
      node(
        parent,
        "p",
        "Turn " +
          (i + 1) +
          " · " +
          fmt(e.at - doc.startedAt) +
          " · " +
          e.speaker,
        finding ? "mr-source" : "mr-citation",
      );
      let label = S.isImportedTurn?.(source)
        ? "Imported transcript"
        : source.sourceTurnId?.startsWith("live:")
          ? "Speech service"
          : "Teams captions";
      if (source.rawSpeakerLabel && source.rawSpeakerLabel !== e.speaker)
        label += " · Original label " + source.rawSpeakerLabel;
      minor(parent, label);
      quotation(parent, e.original);
      if (e.wording !== e.original) {
        node(parent, "strong", "Reviewed wording");
        quotation(parent, e.wording).classList.add("mr-reviewed");
      }
    }
    // The source stays first. Reveal at most two additional turns on each
    // side, in transcript order, without re-running search or rebuilding the
    // editor. A later remark is context, never a link or an inferred reply.
    let nearbyId = 0;
    function renderNearby(parent, i) {
      const token = epoch,
        origin = record,
        doc = ctx.doc,
        coverage = derived.coverage;
      // A long or unordered capture timeline is not a transcript index.
      // Bound the interval checks too, and defer to Coverage for the full list.
      const gaps = coverage.gaps.length <= 32 ? coverage.gaps : null;
      if (!gaps || coverage.unconfirmed)
        node(
          parent,
          "p",
          "Check meeting coverage. Some remarks may be missing.",
          "mr-caution",
        );
      function remark(container, j, before) {
        const e = M.evidence(ctx, j);
        const at = doc.captions[before ? j + 1 : j - 1].at;
        const alerts = gaps?.filter(
          (g) =>
            g.from < Math.max(at, e.at) &&
            (g.to == null || g.to > Math.min(at, e.at)),
        );
        const near = node(container, "div", "", "mr-nearby");
        renderQuote(near, j, e);
        if (alerts?.length) {
          const gap = alerts[0];
          const start = fmt(gap.from - doc.startedAt),
            end = gap.to == null ? "end unknown" : fmt(gap.to - doc.startedAt);
          const note = node(
            near,
            "p",
            alerts.length === 1
              ? "Possible caption gap · " + start + "–" + end
              : alerts.length + " possible caption gaps. Check coverage.",
            "mr-caution",
          );
          if (!before) near.prepend(note);
        }
      }
      for (const before of [true, false]) {
        const count = Math.min(3, before ? i : doc.captions.length - 1 - i);
        if (!count) continue;
        const section = node(parent, "div", "", "mr-neighbors");
        const head = line(section);
        const label = (before ? "Before" : "After") + " turn " + (i + 1);
        node(head, "strong", label);
        remark(section, before ? i - 1 : i + 1, before);
        if (count === 1) continue;
        const more = node(section, "div", "", "mr-neighbor-more");
        if (before) head.after(more);
        more.id = "mr-neighbor-" + ++nearbyId;
        const toggle = quiet(head, "", () => {
          if (
            !section.isConnected ||
            section.closest("dialog:not([open]), details:not([open])") ||
            host.hidden ||
            saving ||
            scanning ||
            record !== origin ||
            token !== epoch
          )
            return;
          if (!fresh(token)) {
            refresh();
            return;
          }
          if (!more.hidden) {
            more.replaceChildren();
            show(false);
            return;
          }
          const first = before ? i - count : i + 2;
          for (let j = first; j < first + count - 1; j++)
            remark(more, j, before);
          show(true);
          section.scrollIntoView({ block: "start", behavior: "instant" });
        });
        toggle.setAttribute("aria-controls", more.id);
        function show(expanded) {
          more.hidden = !expanded;
          toggle.textContent = expanded
            ? "Show fewer"
            : "Show " + (count - 1) + " more";
          toggle.setAttribute(
            "aria-label",
            toggle.textContent + " " + label.toLowerCase(),
          );
          toggle.setAttribute("aria-expanded", String(expanded));
        }
        show(false);
      }
    }
    function renderSource(parent, i, e, mode = "selection") {
      const doc = ctx.doc;
      renderQuote(parent, i, e, mode === "finding");
      for (const a of supplement.alternates || []) {
        if (a.turnId !== e.turnId || !a.text) continue;
        node(parent, "strong", "Alternate source");
        quotation(parent, a.text);
      }
      // Checking a draft must never leave the review or discard an edit.
      if (mode === "draft" || mode === "comparison") {
        if (doc.captions.length < 2) return;
        renderNearby(
          mode === "comparison" ? details(parent, "Nearby wording") : parent,
          i,
        );
        return;
      }
      const actions = line(parent);
      actions.classList.add("mr-source-actions");
      quiet(actions, "Jump to remark", () => external(opts.jump, e.turnId));
      if (opts.correct && mode === "finding")
        quiet(actions, "Correct wording", () =>
          external(opts.correct, e.turnId),
        );
      for (const slide of supplement.slides || []) {
        if (slide.turnId === e.turnId)
          quiet(
            actions,
            "View slide · " + (slide.title || "Linked still"),
            () => external(opts.showSlide, slide.id),
          );
      }
      if (doc.captions.length < 2) return;
      const adjacent = details(parent, "Nearby wording");
      for (const j of [i - 1, i + 1]) {
        if (!doc.captions[j]) continue;
        const near = M.evidence(ctx, j);
        quiet(
          adjacent,
          "Turn " +
            (j + 1) +
            " · " +
            fmt(near.at - doc.startedAt) +
            " · " +
            near.speaker,
          () => external(opts.jump, near.turnId),
        );
        quotation(adjacent, near.wording);
      }
    }
    function focusCard() {
      const heading = host.querySelector(".mr-finding h3, .mr-empty h3");
      if (heading) {
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "nearest" });
      } else {
        statusBox.tabIndex = -1;
        statusBox.focus();
      }
    }
    function paged(parent, items, render, activeIndex = 0) {
      const host = node(parent, "div");
      const pageSize = 12;
      function show(offset) {
        host.replaceChildren();
        for (const item of items.slice(offset, offset + pageSize))
          render(host, item);
        if (items.length <= pageSize) return;
        const controls = line(host);
        const position = node(
          controls,
          "strong",
          offset +
            1 +
            "–" +
            Math.min(items.length, offset + pageSize) +
            " of " +
            items.length,
        );
        position.className = "mr-page-position";
        position.tabIndex = -1;
        const jump = (index) => {
          show(index);
          host.querySelector(".mr-page-position").focus();
        };
        if (offset)
          button(controls, "Earlier items", () => jump(offset - pageSize));
        if (offset + pageSize < items.length)
          button(controls, "More items", () => jump(offset + pageSize));
      }
      show(Math.floor(Math.max(0, activeIndex) / pageSize) * pageSize);
    }
    // Search in transcript order, retaining only a page and the source
    // offsets needed to step back. Closing or typing cancels the next chunk.
    function findQuote(box, options) {
      const { picks, text, add, after, lookup, restore } = options;
      let repair = options.repair,
        claim;
      const token = epoch,
        origin = record,
        doc = ctx.doc;
      // Comparing words needs only the saved transcript. New findings still
      // require a scan and a tag for each candidate. Never resume it here.
      const limit = lookup ? doc.captions.length : origin.cursor;
      const linked = lookup?.passage;
      const taken = new Set(),
        seen = new Set();
      if (add)
        for (const item of [...record.marks, ...picks]) {
          taken.add(item.turnId);
          seen.add(M.wordingKey(item.text));
          if (item.wording) seen.add(M.wordingKey(item.wording));
        }
      const dialog = node(box, "dialog", "", "editor-dialog mr-quote-picker");
      dialog.setAttribute("aria-labelledby", "mr-quote-title");
      const head = line(dialog);
      node(
        head,
        "h3",
        linked ? "Other mentions" : lookup ? "Check line" : "Find a quote",
      ).id = "mr-quote-title";
      quiet(
        head,
        linked ? "Back to source" : lookup ? "Back to draft" : "Cancel",
        () => dialog.close(),
      );
      const search = field(dialog, "Search this meeting", "input");
      search.type = "search";
      search.autocomplete = "off";
      search.spellcheck = false;
      search.placeholder = "Words, speaker or #12";
      search.autofocus = true;
      const help = linked
        ? "Compare other turns without changing the link."
        : lookup
          ? "No exact source link. Compare the wording before sharing."
          : "Add a cited line at the end of your recap. Review it before approving.";
      const info = minor(dialog, "");
      const guide = node(info, "span", help);
      info.id = "mr-quote-help";
      search.setAttribute("aria-describedby", info.id);
      if (lookup) {
        dialog.classList.add("mr-line-search");
        if (!linked) info.classList.add("mr-caution");
        if (origin.cursor < limit)
          info.append(" Search includes unscanned turns.");
        search.value = lookup.query;
        if (lookup.claim) {
          claim = node(info, "span", "", "mr-line-claim");
          node(
            claim,
            "strong",
            linked ? "Draft · Turn " + (linked.index + 1) + " · " : "Draft · ",
          );
          node(claim, "bdi", lookup.claim);
        }
        // Escape normally clears a native search field before closing.
        search.onkeydown = (event) => {
          if (event.key !== "Escape" || event.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          dialog.close();
        };
      }
      const results = node(dialog, "div", "", "mr-quote-results");
      results.setAttribute("role", "region");
      results.setAttribute(
        "aria-label",
        lookup ? "Transcript matches" : "Available quotes",
      );
      results.tabIndex = 0;
      const nav = line(dialog);
      const back = button(nav, "Previous", () => {
        pages.pop();
        show(true);
      });
      const count = minor(nav, "");
      count.setAttribute("role", "status");
      const more = button(nav, "Next", () => {
        pages.push(next);
        show(true);
      });
      const pages = [0],
        size = 4;
      let next, timer, exact;
      const current = () => {
        if (
          !dialog.open ||
          !dialog.isConnected ||
          host.hidden ||
          origin !== record ||
          saving ||
          scanning
        )
          return false;
        if (fresh(token)) return true;
        refresh();
        return false;
      };
      function offerRestore(card, i, e) {
        const plan = repair;
        if (
          !plan ||
          !claim ||
          i !== plan.index ||
          e.turnId !== plan.turnId ||
          e.wording !== plan.wording ||
          search.value !== lookup.query
        )
          return;
        // The search hint is clamped. Move the complete edit into the
        // scrollable comparison, above the unabridged source and the action.
        card.prepend(claim);
        // A nearby turn can have its own reviewed text. Only the direct
        // quotation belongs to this citation.
        const raw = card.querySelector(":scope > blockquote");
        const quote =
          card.querySelector(":scope > blockquote.mr-reviewed") || raw;
        claim.id = "mr-restore-before";
        quote.id = "mr-restore-after";
        const group = node(card, "div", "", "mr-restore");
        const effect = minor(
          group,
          "Replace this bullet in " +
            plan.destination +
            " with " +
            (quote === raw ? "this quote" : "the reviewed wording") +
            ". Its citation will link again." +
            (plan.pending
              ? " The quote will still need approval."
              : " Nothing is saved."),
        );
        effect.id = "mr-restore-effect";
        const notice = minor(group, "");
        notice.setAttribute("role", "status");
        const active = () =>
          current() &&
          repair === plan &&
          !document.hidden &&
          results.contains(card) &&
          !trigger.closest("[hidden], [inert]") &&
          [claim, raw, quote, effect, trigger].every(
            (part) => card.contains(part) && part.getClientRects().length,
          ) &&
          search.value === lookup.query &&
          claim.querySelector("bdi")?.innerText === plan.claim &&
          raw.textContent === e.original &&
          quote.textContent === plan.wording;
        const trigger = button(group, "Restore quote", async (event) => {
          if (!event.isTrusted || trigger.disabled || !active()) return;
          trigger.disabled = true;
          notice.textContent = "Checking the source…";
          if (await plan.apply(active)) {
            dialog.close();
            plan.focus();
          } else if (dialog.open && trigger.isConnected) {
            notice.textContent =
              "The source or draft could not be confirmed. Your text is unchanged.";
          }
        });
        trigger.setAttribute(
          "aria-describedby",
          claim.id + " " + quote.id + " " + effect.id,
        );
      }
      function render({ i, e, kind, mask, common = null }) {
        const card = node(results, "article", "", "mr-quote-result");
        if (lookup) {
          if (common) {
            const shared = node(card, "p", "", "mr-related-words");
            node(shared, "strong", "In common");
            for (const term of common.slice(0, 4)) node(shared, "bdi", term);
          }
          renderSource(card, i, e, "comparison");
          if (!common && !linked) offerRestore(card, i, e);
          return;
        }
        const caption = node(card, "p", "", "mr-source");
        node(caption, "bdi", e.speaker);
        caption.append(
          " · " + fmt(e.at - doc.startedAt) + " · Turn " + (i + 1),
        );
        const quote = quotation(card, e.wording);
        quote.id = "mr-quote-" + i;
        minor(card, [M.labels[kind], ...M.reasons(mask)].join(" · "));
        const source = details(card, "Check source");
        source.addEventListener("toggle", () => {
          if (!source.open || source.children.length > 1 || !current()) return;
          renderSource(
            node(source, "div", "", "mr-recap-evidence"),
            i,
            e,
            "draft",
          );
        });
        const insert = button(card, "Add quote", () => {
          if (!current() || !results.contains(card)) return;
          const error = add({ i, kind, turnId: e.turnId, text: e.wording }, e);
          if (error) {
            info.textContent = error;
            info.classList.add("mr-caution");
            info.setAttribute("role", "alert");
          } else {
            dialog.close();
            after();
          }
        });
        insert.setAttribute("aria-label", "Add quote from turn " + (i + 1));
        insert.setAttribute("aria-describedby", quote.id);
      }
      function show(focus = false, delay = 0) {
        clearTimeout(timer);
        results.replaceChildren();
        back.disabled = more.disabled = true;
        back.hidden = more.hidden = !focus;
        if (lookup) {
          guide.textContent = help;
          guide.classList.remove("mr-related-info");
        }
        count.textContent = "Searching…";
        const phrase = search.value.trim();
        if (lookup && !phrase) {
          count.textContent = "";
          minor(
            results,
            "Enter words from one line, a speaker or a turn number like #12.",
          );
          return;
        }
        const number = /^#([1-9]\d*)$/.exec(phrase);
        let begin = number ? Number(number[1]) - 1 : pages.at(-1);
        const end = number ? Math.min(limit, begin + 1) : limit;
        const page = [];
        function scanPage() {
          if (!current() || search.value.trim() !== phrase) return;
          const batch = [];
          const stopAt = Math.min(end, begin + M.limits.chunk * 3);
          let characters = 0;
          while (begin < stopAt && characters < 64000) {
            const i = begin++;
            if (i === linked?.index) continue;
            const turn = doc.captions[i];
            characters +=
              turn.text.length +
              (ctx.corrections.get(turn.id)?.text.length || 0);
            batch.push({ i });
          }
          for (const { i } of M.searchRows(batch, ctx, number ? "" : phrase)) {
            if (taken.has(doc.captions[i].id)) continue;
            const e = M.evidence(ctx, i);
            // Comparison includes selected turns and disputed wording. Only
            // the separate Add quote action may propose a new finding.
            if (add) {
              const { kind, mask } = M.tag(origin, i);
              const key = M.suggestionKey(kind, mask, e.wording);
              if (
                !key ||
                seen.has(key) ||
                text.includes(M.citation(doc, { ...e, index: i }))
              )
                continue;
              page.push({ i, kind, mask, e });
            } else page.push({ i, e });
            if (page.length > size) break;
          }
          if (page.length <= size && begin < end) {
            timer = setTimeout(scanPage, 0);
            return;
          }
          // Only the original phrase can speak for the editor selection.
          // An interrupted search, a turn lookup or later keywords cannot.
          if (
            !linked &&
            !number &&
            pages.length === 1 &&
            phrase === lookup?.query.trim()
          )
            exact = page.length > 0;
          // Try a second, paced pass only when a comparison found no
          // exact matches. Never attach a suggested source.
          if (lookup && !page.length && !number && pages.length === 1) {
            const related = similarWords(phrase);
            if (related) {
              count.textContent = "Comparing words…";
              let at = 0;
              function compare() {
                if (!current() || search.value.trim() !== phrase) return;
                const stop = Math.min(end, at + M.limits.chunk * 2);
                let characters = 0;
                for (; at < stop && characters < 64000; at++) {
                  if (at === linked?.index) continue;
                  const e = M.evidence(ctx, at);
                  characters += e.original.length + e.wording.length;
                  related.add(at, e);
                }
                if (at < end) {
                  timer = setTimeout(compare, 0);
                  return;
                }
                if (related.top.length) {
                  count.textContent = related.top.length + " to compare";
                  guide.textContent =
                    (linked ? "No other exact match." : "No exact match.") +
                    " These remarks share words and may disagree.";
                  guide.classList.add("mr-related-info");
                  for (const row of related.top) render(row);
                } else {
                  count.textContent = "No matches";
                  minor(
                    results,
                    "Try fewer words, a speaker or a turn number like #12.",
                  );
                }
                results.scrollTop = 0;
                if (focus) results.focus();
              }
              timer = setTimeout(compare, 0);
              return;
            }
          }
          next = page.length > size ? page.pop().i : null;
          back.hidden = more.hidden = pages.length === 1 && next === null;
          back.disabled = pages.length === 1;
          more.disabled = next === null;
          const first = (pages.length - 1) * size + 1;
          count.textContent = !page.length
            ? "No matches"
            : page.length === 1
              ? (lookup ? "Match " : "Quote ") + first
              : first + "–" + (first + page.length - 1);
          if (!page.length)
            minor(
              results,
              linked && number && Number(number[1]) === linked.index + 1
                ? "That’s the linked turn. Choose another turn or go back to the source."
                : lookup
                  ? "Try fewer words, a speaker or a turn number like #12."
                  : "No new quotes to add. Try another phrase. Already selected quotes and remarks that need a closer look are in Findings.",
            );
          for (const row of page) render(row);
          results.scrollTop = 0;
          if (focus) results.focus();
        }
        timer = setTimeout(scanPage, delay);
      }
      search.oninput = () => {
        // Even retyping the original number is a new, read-only lookup.
        if (repair && claim) info.append(claim);
        repair = null;
        pages.length = 1;
        show(false, 90);
      };
      dialog.onclose = () => {
        clearTimeout(timer);
        dialog.remove();
        restore?.(exact);
      };
      dialog.showModal();
      if (lookup) search.select();
      show();
    }
    function renderDraft(box, accepted, coverage, firstDraft) {
      const doc = ctx.doc,
        drafts = record.draft;
      const included = accepted.filter((x) => x.included);
      let tasks = supplement.actions || [];
      const resume = resumePick;
      resumePick = null;
      // Only unsaved generated text depends on the register. Preserve its
      // versions across selection repaints, never in a saved snapshot.
      const generated = resume?.generated || new Map();
      let approved = !!drafts?.approved && !drafts.stale;
      let checking = 0;
      // Bind both editors and the saved review revision, even when only one
      // editor is visible. Membership, edits and approval can change in a peer.
      const proof = approved
        ? Object.freeze({
            sessionId: doc.id,
            startedAt: doc.startedAt,
            sourceRevision: doc.revision,
            expectedRevision: record.revision,
            projectId: supplement.projectId || "",
            minutes: drafts.minutes,
            email: drafts.email,
          })
        : null;
      const verify = verifier(opts.check, proof);
      const rebuilt = new Set();
      const locations = new Map();
      let lastEditor = "minutes";
      // Single-output drafts use the same editors and approval proof.
      // Tuck the extra controls below the preview until they are needed.
      const extra =
        !firstDraft && compactDraft
          ? details(
              box,
              output === "email"
                ? "Draft settings and minutes"
                : "Draft settings and email",
            )
          : null;
      if (extra) extra.className = "mr-recap-editors";
      const header = node(extra || box, "div", "", "mr-draft-heading");
      const state = node(
        header,
        "h3",
        approved ? "Approved text" : drafts ? "Saved draft" : "Prepare a draft",
      );
      state.tabIndex = -1;
      const previewActions = line(header);
      previewActions.classList.add("mr-preview-actions");
      const preview = node(box, "section", "", "mr-preview");
      preview.addEventListener("focusin", revealControl);
      if (extra) extra.before(preview);
      const layout = node(extra || box, "div", "", "mr-draft-layout");
      const focusEditor = (control) => {
        if (extra) extra.open = true;
        control.focus();
      };
      const editors = node(layout, "section", "", "mr-editors");
      if (
        record.cursor !== record.total ||
        coverage.skipped.length ||
        coverage.unconfirmed ||
        coverage.gaps.length ||
        coverage.removed
      )
        node(
          editors,
          "p",
          "The scan is incomplete or there may be gaps. Check coverage before sharing.",
          "mr-caution",
        );
      const stale = node(editors, "p", "", "mr-caution");
      const fields = node(editors, "div", "", "mr-draft-fields");
      fields.addEventListener("focusin", revealControl);
      const minutes = field(
        node(fields, "div"),
        firstDraft ? "Unverified recap" : "Minutes",
        "textarea",
      );
      const email = firstDraft
        ? null
        : field(node(fields, "div"), "Follow-up email draft", "textarea");
      const controls = { minutes, email };
      // Proposed quotes live only in this editor. Even after an addition,
      // resolve the exact lines again before the one guarded review write.
      const suggestions = new Map();
      for (const pick of firstDraft?.suggestions || [])
        suggestions.set(pick.turnId, pick);
      let proposed = firstDraft?.proposal || record;
      // Only a saved or explicitly generated line can be restored. Typing
      // into either editor never updates these in-memory references.
      const originals = {
        minutes: firstDraft?.minutes ?? drafts?.minutes ?? "",
        email: drafts?.email ?? "",
      };
      let quoteVersion = 0,
        undoNotice,
        undoRange;
      function clearRestore() {
        quoteVersion++;
        undoNotice?.remove();
        undoNotice = undoRange = null;
      }
      let shownPicks = [],
        shownText = "";
      const linkedPicks = () =>
        suggestions.size
          ? passages("minutes", true)
              .map((link) => suggestions.get(link.turnId))
              .filter(Boolean)
          : [];
      const quoteCount = (n) => n + (n === 1 ? " quote" : " quotes");
      function quoteRepair(which, tools, lookup, resume) {
        if (
          !lookup.claim ||
          !dirty ||
          selectionChanged ||
          drafts?.stale ||
          (proof && !approved) ||
          (suggestions.size && (email?.value || shownText !== minutes.value))
        )
          return null;
        const token = epoch,
          saved = record,
          proposal = proposed,
          reference = originals[which],
          control = controls[which],
          start = control.selectionStart,
          end = control.selectionEnd,
          values = { minutes: minutes.value, email: email?.value ?? "" };
        function snapshot() {
          const version = quoteVersion,
            left = control.selectionStart,
            right = control.selectionEnd,
            direction = control.selectionDirection,
            a = minutes.value,
            b = email?.value;
          return () =>
            version === quoteVersion &&
            !document.hidden &&
            !saving &&
            !scanning &&
            !selectionChanged &&
            (!proof || approved) &&
            saved === record &&
            proposal === proposed &&
            reference === originals[which] &&
            fresh(token) &&
            host.closest('#workspace[data-current-view="review"]') &&
            host.contains(control) &&
            !control.closest("[hidden], [inert], details:not([open])") &&
            !control.readOnly &&
            !control.disabled &&
            !tools.hidden &&
            control.selectionStart === left &&
            control.selectionEnd === right &&
            control.selectionDirection === direction &&
            minutes.value === a &&
            email?.value === b;
        }
        function propose() {
          try {
            const live = opts.current();
            const source = M.context(live);
            const plan = M.quoteRestore(
              which === "minutes" ? proposal : saved,
              source,
              reference,
              values[which],
              start,
              end,
            );
            if (
              !plan ||
              plan.claim !== lookup.claim ||
              lookup.query !== "#" + (plan.index + 1) ||
              supplement.alternates?.some((a) => a.turnId === plan.turnId)
            )
              return null;
            const pending = suggestions.has(plan.turnId);
            const picks = plan.links
              .map((p) => suggestions.get(p.turnId))
              .filter(Boolean);
            // Dry run the existing selection, capacity and exact-link
            // checks. No review, proposal or register state is assigned.
            const candidate = M.saveDraft(
              picks.length ? M.acceptSelection(saved, live, picks) : saved,
              live,
              { ...values, [which]: plan.value },
            );
            const links = M.draftPassages(candidate, source, plan.value);
            if (
              !M.validate(candidate, live) ||
              links.length !== plan.links.length ||
              links.some((link, i) => {
                const p = plan.links[i];
                return (
                  link.turnId !== p.turnId ||
                  link.index !== p.index ||
                  link.start !== p.start ||
                  link.citationStart !== p.citationStart ||
                  link.end !== p.end
                );
              })
            )
              return null;
            return { ...plan, pending };
          } catch {
            return null;
          }
        }
        const before = snapshot();
        const plan = before() && propose();
        if (!plan) return null;
        const { index, turnId, pending, from, to, wording, claim } = plan;
        const check = proof
          ? verify
          : verifier(opts.checkQuote, {
              sessionId: doc.id,
              startedAt: doc.startedAt,
              sourceRevision: doc.revision,
              expectedRevision: saved.revision,
              projectId: supplement.projectId || "",
              index,
              turnId,
              pending,
            });
        async function confirmed(current) {
          if (!current() || !(await check()) || !current()) return false;
          const next = propose();
          return (
            next?.turnId === turnId &&
            next.pending === pending &&
            next.value === plan.value
          );
        }
        const replace = (wording, until) => {
          control.setRangeText(wording, from, until, "select");
          control.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const after = from + wording.length;
        return {
          index,
          turnId,
          pending,
          claim,
          wording,
          destination:
            which === "email"
              ? "your email"
              : firstDraft
                ? "the recap"
                : "your minutes",
          async apply(active) {
            const current = () => active() && before();
            if (!(await confirmed(current)) || !current()) return false;
            replace(wording, to);
            return true;
          },
          focus() {
            if (
              !fresh(token) ||
              !control.isConnected ||
              control.value !== plan.value
            )
              return;
            focusEditor(control);
            control.setSelectionRange(from, after, "forward");
            const restored = snapshot();
            const notice = line(tools.parentElement);
            tools.after(notice);
            undoNotice = notice;
            undoRange = () =>
              control.selectionStart === from &&
              control.selectionEnd === after &&
              control.selectionDirection === "forward";
            const status = minor(notice, "");
            status.setAttribute("role", "status");
            status.textContent =
              "Quote restored. Undo before editing or saving.";
            const active = () =>
              notice === undoNotice &&
              undo.isConnected &&
              !undo.closest("[hidden], [inert]") &&
              !document.querySelector("dialog[open]") &&
              restored();
            const undo = button(notice, "Undo restore", async (event) => {
              if (!event.isTrusted || undo.disabled) return;
              undo.disabled = true;
              if (!(await confirmed(active)) || !active()) {
                status.textContent =
                  "The source or draft changed. Nothing was undone.";
                return;
              }
              replace(claim, after);
              resume();
              report("Your edited line is back. Nothing was saved.");
            });
            notice.scrollIntoView({ block: "nearest" });
          },
        };
      }
      function lineChecks(which, label, selectionLabel) {
        const control = controls[which];
        if (!record.total || !control) return null;
        const token = epoch;
        const tools = node(
          control.parentElement.parentElement,
          "div",
          "",
          "mr-line-tools",
        );
        const hint = node(tools, "span", "Check source ", "mr-line-hint");
        hint.id = which === "minutes" ? "mr-line-hint" : "mr-email-line-hint";
        node(hint, "kbd", "Alt+Enter");
        node(
          hint,
          "span",
          " for selected words or the current line in the full transcript.",
          "sr-only",
        );
        const advice = node(
          tools.parentElement,
          "div",
          "",
          "mr-line-advice mr-caution",
        );
        advice.hidden = true;
        const message = node(advice, "p");
        message.id = "mr-" + which + "-advice";
        message.setAttribute("role", "status");
        control.setAttribute("aria-describedby", hint.id + " " + message.id);
        let warned = null,
          version = 0;
        function reset() {
          clearRestore();
          version++;
          if (!warned) return;
          warned = null;
          advice.hidden = true;
          message.textContent = "";
        }
        resetChecks.set(which, reset);
        control.addEventListener("input", reset);
        const actions = line(advice);
        button(actions, "Show selection", () => warned?.resume());
        quiet(actions, "Dismiss", () => {
          reset();
          focusEditor(control);
        });
        const check = quiet(tools, label, () => {
          if (
            !fresh(token) ||
            saving ||
            scanning ||
            !control.isConnected ||
            control.closest("[hidden], [inert]") ||
            control.readOnly ||
            tools.hidden
          )
            return;
          const text = control.value,
            start = control.selectionStart,
            end = control.selectionEnd,
            request = ++version;
          const lookup = M.checkLine(
            ctx,
            text,
            start,
            end,
            passages(which, true),
          );
          const resume = bookmark(control);
          const restore = (exact) => {
            if (
              control.value !== text ||
              !control.isConnected ||
              !fresh(token) ||
              host.hidden ||
              saving
            )
              return;
            if (request === version && start !== end) {
              if (exact === false) {
                warned = { start, end, resume };
                advice.hidden = false;
                message.textContent =
                  "No exact match in the transcript. Remarks can share words and still disagree. Check the meaning before approving.";
              } else if (exact && warned?.start === start && warned.end === end)
                reset();
            }
            resume();
          };
          if (lookup.passage) inspect(which, lookup.passage, restore);
          else
            findQuote(box, {
              lookup,
              restore,
              repair: quoteRepair(which, tools, lookup, resume),
            });
        });
        check.classList.add("mr-line-check");
        check.dataset.icon = "text-select";
        check.setAttribute("aria-haspopup", "dialog");
        check.setAttribute("aria-keyshortcuts", "Alt+Enter");
        check.title =
          "Check selected words or the current line against the full saved transcript. Linked lines open their source first.";
        // Only read the range here. Resolve passages and search on demand.
        const describeRange = () => {
          if (undoRange && !undoRange()) clearRestore();
          const next =
            control.selectionStart === control.selectionEnd
              ? label
              : selectionLabel;
          if (check.textContent !== next) check.textContent = next;
        };
        // Older Chrome versions only fire selectionchange on the document.
        for (const type of [
          "selectionchange",
          "select",
          "click",
          "keyup",
          "input",
        ])
          control.addEventListener(type, describeRange);
        control.addEventListener("keydown", (event) => {
          if (
            event.key !== "Enter" ||
            !event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.defaultPrevented ||
            event.isComposing ||
            event.keyCode === 229 ||
            check.disabled ||
            tools.hidden
          )
            return;
          event.preventDefault();
          if (!event.repeat) check.click();
        });
        return tools;
      }
      const lineTools = lineChecks("minutes", "Check line", "Check selection");
      const emailTools = lineChecks(
        "email",
        "Check email line",
        "Check email selection",
      );
      const picker =
        lineTools &&
        (firstDraft || (extra && output === "minutes")) &&
        record.cursor === record.total &&
        !drafts?.stale
          ? quiet(lineTools, "Find a quote", openQuotes)
          : null;
      if (picker) {
        picker.classList.add("mr-find-quote");
        picker.dataset.icon = "search";
        picker.setAttribute("aria-haspopup", "dialog");
      }
      function describeQuotes() {
        shownPicks = linkedPicks();
        shownText = minutes.value;
        if (picker) {
          picker.hidden = selectionChanged || !!email?.value;
          picker.disabled =
            shownPicks.length >= M.limits.shortlist ||
            shownText.length >= M.limits.draft;
        }
        if (shownPicks.length >= M.limits.shortlist)
          return "Up to " + M.limits.shortlist + " new quotes per approval.";
        if (suggestions.size > shownPicks.length)
          return "Edited or removed quotes won’t be approved.";
        return "";
      }
      function showQuotes(parent, links) {
        parent.replaceChildren();
        for (const passage of links) {
          const item = suggestions.get(passage.turnId);
          if (!item) continue;
          const source = M.evidence(ctx, passage.index);
          sourceLink(
            parent,
            M.labels[item.kind] +
              " · " +
              source.speaker +
              " · " +
              fmt(source.at - doc.startedAt),
            "minutes",
            passage,
          );
        }
        parent.hidden = !parent.childElementCount;
      }
      function bookmark(control = minutes) {
        const token = epoch,
          start = control.selectionStart,
          end = control.selectionEnd,
          direction = control.selectionDirection,
          scroll = control.scrollTop;
        return () => {
          if (!control.isConnected || !fresh(token) || saving) return;
          focusEditor(control);
          control.setSelectionRange(start, end, direction);
          control.scrollTop = scroll;
        };
      }
      function openQuotes() {
        const token = epoch;
        if (
          !fresh(token) ||
          saving ||
          !minutes.isConnected ||
          picker.disabled ||
          picker.hidden ||
          selectionChanged ||
          drafts?.stale ||
          email?.value
        )
          return;
        const text = minutes.value;
        const restore = bookmark();
        const picks = linkedPicks();
        const add = (pick, source) => {
          if (
            text !== minutes.value ||
            email?.value ||
            selectionChanged ||
            drafts?.stale ||
            !minutes.isConnected
          )
            return "The draft changed. Close this window and check the text again.";
          const last = passages("minutes", true).at(-1);
          const group =
            last?.end === text.length && text.includes("Additional quotes\n")
              ? "\n"
              : (text ? "\n\n" : "") + "Additional quotes\n";
          const line =
            "- " +
            pick.text.trim() +
            " " +
            M.citation(doc, { ...source, index: pick.i });
          const value = text + group + line;
          if (value.length > M.limits.draft)
            return "Shorten the draft before adding this quote. No text was changed.";
          const choices = [...picks, pick];
          try {
            // Dry run the same limits, eligibility and exact citation checks
            // as approval. Never mark an existing saved draft as rebuilt.
            const candidate = M.saveDraft(
              M.acceptSelection(record, doc, choices),
              doc,
              { minutes: value, email: "" },
            );
            const links = M.draftPassages(candidate, ctx, value);
            if (
              line.includes("\r") ||
              choices.some(
                (item) => !links.some((link) => link.turnId === item.turnId),
              )
            )
              return "This quote can’t be linked exactly. Check its wording in Findings.";
            proposed = candidate;
            // Only the appended line is new trusted text. Do not adopt a
            // typed citation elsewhere as part of this reference.
            const prior = originals.minutes.split("\n");
            prior.length = text ? text.split("\n").length : 0;
            originals.minutes = prior.join("\n") + group + line;
          } catch {
            return "Couldn’t add this quote. Check the source and draft size. Your text is unchanged.";
          }
          suggestions.clear();
          for (const choice of choices) suggestions.set(choice.turnId, choice);
          minutes.setRangeText(
            group + line,
            text.length,
            text.length,
            "preserve",
          );
          minutes.dispatchEvent(new Event("input", { bubbles: true }));
        };
        findQuote(box, {
          picks,
          text,
          add,
          after() {
            if (!minutes.isConnected || !fresh(token)) return;
            restore();
            report(
              "Quote added at the end of your recap. Nothing approved yet.",
            );
          },
        });
      }
      // Keep the explanation beside the existing approval control, outside
      // the selectable text. Only announce a change when the advice changes.
      const approvalHint = minor(editors, "");
      approvalHint.classList.add("mr-approval-help");
      approvalHint.id = firstDraft ? "recap-approval-hint" : "mr-approval-help";
      node(approvalHint, "strong", "Nothing is sent. ");
      const guidance = node(approvalHint, "span");
      // A citation can still appear as text after its source link is lost.
      const hasCitation = (text) => /\[\d+ · /.test(text);
      function explainApproval(canSave, ...notes) {
        const both = minutes.value.trim() && email?.value.trim();
        const text = [
          ...notes,
          canSave && shownPicks.length
            ? "Check new quotes. Both choices approve them as findings."
            : "",
          canSave ? "Save a draft for later." : "",
          both
            ? "Approval saves both in your vault so you can copy each separately."
            : "Approval saves to your vault and enables copying.",
          hasCitation(minutes.value) || (email && hasCitation(email.value))
            ? "Recipients see citations as plain text."
            : "",
        ]
          .filter(Boolean)
          .join(" ");
        if (guidance.textContent !== text) guidance.textContent = text;
      }
      if (firstDraft) {
        // Keep this one editor outside the saved selection controls. The only
        // path to the vault is explicit approval of the current text and the
        // remaining exact, uniquely linked quotes.
        const token = epoch;
        header.classList.add("mr-first-heading");
        layout.classList.add("mr-first-draft");
        state.textContent = "First draft";
        quiet(previewActions, "Back to suggestions", () => {
          if (!fresh(token) || !minutes.isConnected || !leave()) return;
          section = "recap";
          paint();
          host.querySelector("#recap-edit-first")?.focus();
        });
        minutes.rows = 12;
        minutes.dir = "auto";
        minutes.value = firstDraft.minutes;
        minutes.setSelectionRange(0, 0);
        const initial = minutes.value;
        editors.append(stale);
        stale.id = "recap-citation-warning";
        minutes.setAttribute(
          "aria-describedby",
          [stale.id, minutes.getAttribute("aria-describedby")]
            .filter(Boolean)
            .join(" "),
        );
        const sources = node(editors, "div", "", "mr-first-sources");
        sources.setAttribute("role", "group");
        sources.setAttribute("aria-label", "Check sources");
        editors.append(approvalHint);
        approvalHint.setAttribute("role", "status");
        const actions = line(editors);
        const confirm = button(
          actions,
          "",
          () => {
            if (!fresh(token) || !minutes.isConnected || saving) return;
            const links = passages("minutes", true);
            if (
              shown !== minutes.value ||
              links.length !== sources.childElementCount
            ) {
              updateFirst();
              return;
            }
            write(true);
          },
          true,
        );
        confirm.setAttribute("aria-describedby", approvalHint.id);
        let shown;
        const updateFirst = () => {
          shown = minutes.value;
          dirty = shown !== initial;
          const over = shown.length > M.limits.draft;
          const links = passages("minutes", true);
          const count = links.length;
          showQuotes(sources, links);
          stale.textContent = over
            ? "Shorten the draft to " +
              M.limits.draft.toLocaleString() +
              " characters."
            : (shown.match(/\[\d+ · /g)?.length || 0) > count
              ? "Some citations no longer match. Check or remove them before you approve."
              : "";
          stale.hidden = !stale.textContent;
          explainApproval(
            false,
            describeQuotes(),
            count
              ? "Check each source. Linked quotes become approved findings."
              : "No quotes are linked.",
          );
          confirm.textContent = count
            ? "Approve recap & " + quoteCount(count)
            : "Approve recap";
          confirm.disabled = over || !shown.trim();
        };
        minutes.oninput = updateFirst;
        updateFirst();
        minutes.focus({ preventScroll: true });
        header.scrollIntoView({ block: "start", behavior: "instant" });
        return;
      }
      const top = node(layout, "section", "", "mr-options");
      layout.prepend(top);
      node(top, "h3", "What to include");
      const list = details(
        top,
        included.length +
          " selected of " +
          accepted.length +
          " approved findings",
      );
      list.classList.add("mr-selections");
      list.open = !!resume;
      if (!accepted.length) {
        minor(
          list,
          "Approve a finding to use its wording here. You can also write your own draft.",
        );
        button(list, "Review findings", () => {
          if (!leave()) return;
          section = "findings";
          paint();
          focusCard();
        });
      }
      // A selection change is a separate, durable review decision. Preserve
      // what is in the editors through the repaint, even on a later page.
      paged(
        list,
        accepted,
        (page, a) => {
          const row = node(page, "div", "", "mr-selection-item");
          const item = check(
            row,
            M.labels[a.kind] + " · turn " + (a.index + 1),
            a.included,
          );
          if (resume?.turnId === a.turnId) item.classList.add("mr-return");
          item.onchange = () => {
            const edits = dirty
              ? { minutes: minutes.value, email: email.value }
              : null;
            commit(
              () =>
                M.decide(record, doc, a.index, {
                  status: "approved",
                  kind: a.kind,
                  text: a.text,
                  included: item.checked,
                }),
              () => {
                resumePick = { turnId: a.turnId, edits, generated };
                selectionChanged = !!(minutes.value || email.value);
              },
              "Selection saved. Existing text is unchanged.",
              () => host.querySelector(".mr-return")?.focus(),
              () => {
                item.checked = a.included;
              },
            );
          };
          node(row, "p", a.text, "mr-snippet").dir = "auto";
          const detailsBox = details(row, "Check source");
          detailsBox.addEventListener("toggle", () => {
            if (!detailsBox.open || !host.contains(detailsBox)) return;
            const old = detailsBox.querySelector(".mr-citation-body");
            if (old) old.remove();
            const body = node(detailsBox, "div", "", "mr-citation-body");
            renderSource(body, a.index, M.evidence(ctx, a.index));
            for (const [name, control] of Object.entries(controls)) {
              const locate = () =>
                passages(name).find((p) => p.turnId === a.turnId);
              if (!locate()) continue;
              quiet(body, "Locate citation in " + name, () => {
                const found = locate();
                if (!found) {
                  report(
                    "This citation has changed. Check it against the remark.",
                    true,
                  );
                  return;
                }
                control.focus();
                control.setSelectionRange(found.citationStart, found.end);
              });
            }
          });
        },
        accepted.findIndex((a) => a.turnId === resume?.turnId),
      );
      const options = tasks.length
        ? details(top, "Choose project register entries")
        : null;
      function showTasks() {
        options.replaceChildren();
        const summary = node(options, "summary");
        const total = () => {
          summary.textContent =
            "Choose project register entries · " + selectedTasks.size;
        };
        total();
        minor(
          options,
          tasks.length
            ? "Choose entries for the next draft. Saved text can include older dates or assignments."
            : "No project register entries remain.",
        );
        paged(options, tasks, (page, task) => {
          const item = check(
            page,
            [
              task.text || task.description,
              task.owner,
              task.due,
              task.due ? task.zone : "",
              task.status,
            ]
              .filter(Boolean)
              .join(" · "),
            selectedTasks.has(task.id),
          );
          item.onchange = () => {
            if (item.checked) selectedTasks.add(task.id);
            else selectedTasks.delete(task.id);
            clearRestore();
            undoFormat = null;
            rebuilt.clear();
            if (minutes.value || email.value) selectionChanged = true;
            total();
            update();
          };
        });
      }
      if (options) showTasks();
      const library = root.MinutesPersonalStyleUI;
      if (
        !library?.get(chosenStyleId) &&
        !Object.hasOwn(M.styles, chosenStyleId)
      )
        chosenStyleId = style;
      // Keep the destination and the single build action together with
      // the format, even when the current preview is several screens long.
      let tryingFormat = false,
        undoFormat = null;
      const next = node(header, "div", "", "mr-next-style");
      next.addEventListener("focusin", revealControl);
      const formatGroup = node(next, "div", "", "mr-format-group");
      const formatRow = line(formatGroup);
      const format = choice(formatRow, "Format", M.styles, style);
      format.title = "Choose the next format. This won’t edit saved text.";
      const hint = minor(formatGroup, "");
      hint.id = "mr-format-order";
      format.setAttribute("aria-describedby", hint.id);
      function refreshChoices() {
        library?.choices(format, M.styles, chosenStyleId);
        style = library?.role(chosenStyleId) || chosenStyleId;
      }
      refreshChoices();
      const outputGroup = node(next, "div", "", "mr-format-group");
      const buildRow = line(outputGroup);
      buildRow.classList.add("mr-format-build");
      const target = choice(
        buildRow,
        "Draft",
        {
          both: "Minutes and email",
          minutes: "Minutes only",
          email: "Email only",
        },
        output,
      );
      const personal = details(top, "Personalize email");
      minor(
        personal,
        "For this review only. Leave a field blank to use the selected style.",
      );
      const phrases = {};
      for (const key of ["greeting", "opening", "closing"]) {
        const input = field(
          personal,
          key[0].toUpperCase() + key.slice(1),
          "input",
        );
        input.value = wording[key] || "";
        input.autocomplete = "off";
        input.oninput = () => {
          wording[key] = input.value;
        };
        phrases[key] = input;
      }
      function buildWording() {
        const item = library?.get(chosenStyleId);
        const text = {
          lead: item?.lead || "",
          subject: item?.subject || "",
          layout: item?.layout,
        };
        for (const key of Object.keys(phrases))
          text[key] = wording[key]?.trim() || item?.[key] || "";
        return text;
      }
      if (root.MinutesExperience?.newStyle) {
        const saveStyle = quiet(formatRow, "Customize", async () => {
          if (!fresh(epoch) || saving) return;
          const token = epoch;
          const shown = await root.MinutesExperience.newStyle({
            ...previewOptions(),
            from: { ...buildWording(), base: style, id: chosenStyleId },
            then(id) {
              if (!fresh(token) || !format.isConnected) return;
              chosenStyleId = id;
              for (const key of Object.keys(phrases)) phrases[key].value = "";
              wording = {};
              refreshChoices();
              tryingFormat = true;
              describe();
              describeBuild();
              report("Style ready. Preview changes to try it on your draft.");
              format.focus();
            },
          });
          if (!shown && fresh(token) && format.isConnected)
            report(
              "Couldn’t open My styles. Check the wording length or retry from Settings.",
              true,
            );
        });
        saveStyle.setAttribute("aria-haspopup", "dialog");
        saveStyle.title =
          "Make a reusable style from this format and email wording.";
        saveStyle.dataset.icon = "layout-template";
        minor(
          personal,
          "Choose Customize by Format to reuse this wording. Findings and drafts stay private.",
        );
      }
      const describe = () => {
        const item = library?.get(chosenStyleId);
        const defaults = M.emailDefaults(style);
        for (const key of Object.keys(phrases))
          if (item?.[key]) defaults[key] = item[key];
        format.title =
          (item?.name || M.styles[style]) +
          " · You can preview changes before replacing text.";
        for (const key of Object.keys(phrases))
          phrases[key].placeholder = defaults[key];
        personal.hidden = output === "minutes";
        hint.textContent = {
          recap: "Decisions first, followed by commitments and questions.",
          team: "Lead with next steps, selected tasks and progress.",
          client:
            "Lead with decisions and exceptions. Check internal details before sharing.",
          interview:
            "Organize questions and topics for a follow-up conversation.",
          study: "Start with key points and questions to revisit.",
          "one-on-one": "Start with progress, then discussion and next steps.",
        }[style];
        if (item?.lead)
          hint.textContent =
            root.MinutesPersonalStyle.first[item.lead] +
            " first when selected. Based on " +
            M.styles[style] +
            ".";
        if (item?.layout)
          hint.textContent =
            "Your sections · " +
            M.sectionLabels(item)
              .slice(0, 2)
              .map((s) => s.heading)
              .join(" → ") +
            ". Only selected points appear.";
        if (item?.subject && output !== "minutes")
          hint.textContent += " Subject begins with “" + item.subject + "”.";
      };
      format.onchange = () => {
        chosenStyleId = format.value;
        style = library?.role(chosenStyleId) || chosenStyleId;
        tryingFormat = true;
        describe();
        describeBuild();
      };
      target.onchange = () => {
        output = target.value;
        describe();
        describeBuild();
      };
      describe();
      function taskConflict(error) {
        if (error?.code !== "project-tasks-changed") return;
        report(
          "A selected register entry changed. Your text is unchanged. Refresh entries, check your selection and rebuild each affected editor.",
          true,
        );
        button(statusBox, "Refresh entries", async () => {
          const current = await readTasks();
          if (!current) return;
          tasks = supplement.actions = current;
          const ids = new Set(tasks.map((task) => task.id));
          for (const id of selectedTasks)
            if (!ids.has(id)) selectedTasks.delete(id);
          showTasks();
          options.open = true;
          if (extra) extra.open = true;
          describeBuild();
          report(
            "Entries refreshed. Check your selection and rebuild any affected text before saving. Both editors are unchanged.",
          );
          options.querySelector("summary").focus();
        });
      }
      async function readTasks(taskRefs = undefined) {
        const token = epoch;
        if (saving || !fresh(token) || !state.isConnected) return null;
        saving = true;
        lockControls();
        try {
          const current = await opts.tasks({
            sessionId: doc.id,
            startedAt: doc.startedAt,
            sourceRevision: doc.revision,
            expectedRevision: record.revision,
            projectId: supplement.projectId,
            taskRefs,
          });
          if (fresh(token) && state.isConnected) return current;
        } catch (error) {
          if (!fresh(token) || !state.isConnected) return null;
          if (error?.code === "project-tasks-changed") taskConflict(error);
          else {
            report(
              "Couldn’t check register entries. Your text is unchanged. Retry or keep a copy of your edits before reloading the saved review.",
              true,
            );
            button(statusBox, "Reload saved review", open);
          }
          statusBox.tabIndex = -1;
          statusBox.focus();
        } finally {
          if (epoch === token) {
            unlockControls();
            refresh();
          }
        }
        return null;
      }
      function previewChanges(chosen, text, signal) {
        // This is plain, unapproved text. Do not reuse the approved preview,
        // its source links, or any copy, print or save controls.
        return new Promise((resolve) => {
          const dialog = node(
            box,
            "dialog",
            "",
            "editor-dialog mr-format-dialog",
          );
          const title = node(dialog, "h3", "Preview changes");
          title.id = "mr-format-title";
          dialog.setAttribute("aria-labelledby", title.id);
          const view = node(dialog, "div", "", "mr-format-text");
          view.tabIndex = 0;
          view.autofocus = true;
          view.setAttribute("role", "region");
          view.setAttribute(
            "aria-label",
            format.selectedOptions[0].textContent,
          );
          for (const key of chosen) {
            node(view, "h4", key === "minutes" ? "Minutes" : "Follow-up email");
            node(view, "pre", text[key]).dir = "auto";
          }
          const replacing = chosen.some((key) => controls[key].value);
          const destination = output === "both" ? "both drafts" : output;
          const note = minor(
            dialog,
            (replacing
              ? "Replaces " +
                destination +
                (dirty ? ", including unsaved edits. " : ". ") +
                "Undo before editing or saving. "
              : "Fills " + destination + ". ") + "Nothing is saved or sent.",
          );
          note.id = "mr-format-effect";
          dialog.setAttribute("aria-describedby", note.id);
          const actions = line(dialog);
          function finish(confirmed) {
            signal.removeEventListener("abort", cancel);
            document.removeEventListener("visibilitychange", cancel);
            dialog.onclose = null;
            dialog.close();
            dialog.replaceChildren();
            dialog.remove();
            if (!confirmed && !signal.aborted && build.isConnected)
              build.focus();
            resolve(confirmed);
          }
          const cancel = () => finish(false);
          button(actions, "Cancel", cancel);
          button(
            actions,
            "Apply to " + destination,
            () => {
              if (dialog.open && dialog.isConnected && !signal.aborted)
                finish(true);
            },
            true,
          ).setAttribute("aria-describedby", note.id);
          dialog.onclose = cancel;
          signal.addEventListener("abort", cancel, { once: true });
          document.addEventListener("visibilitychange", cancel);
          dialog.showModal();
        });
      }
      function rememberFormat(chosen) {
        const prior = chosen.map((key) => ({
          key,
          value: controls[key].value,
          refs: generated.get(key),
          built: rebuilt.has(key),
          original: originals[key],
        }));
        const token = epoch,
          wasDirty = dirty,
          changed = selectionChanged;
        return function restoreFormat(event) {
          if (
            undoFormat !== restoreFormat ||
            !fresh(token) ||
            saving ||
            !state.isConnected ||
            !preview.contains(event.currentTarget)
          )
            return;
          for (const { key, value, refs, built, original } of prior) {
            resetChecks.get(key)?.();
            originals[key] = original;
            controls[key].value = value;
            if (refs) generated.set(key, refs);
            else generated.delete(key);
            if (!built) rebuilt.delete(key);
          }
          dirty = wasDirty;
          selectionChanged = changed;
          undoFormat = null;
          tryingFormat = true;
          update();
          report(
            dirty
              ? "Format undone. Your unsaved edits are back."
              : "Format undone. Your previous text is back.",
          );
          const which = prior.find(
            (item) => item.value.trim() && item.value.length <= M.limits.draft,
          )?.key;
          if (which) showPreview(which);
          else focusEditor(controls[chosen[0]]);
        };
      }
      function replacesDraft() {
        return (
          (output !== "email" && !!minutes.value) ||
          (output !== "minutes" && !!email.value)
        );
      }
      const build = button(buildRow, "", async () => {
        const token = epoch;
        if (!fresh(token) || saving || !build.isConnected) return;
        const chosen = output === "both" ? Object.keys(controls) : [output];
        try {
          const signal =
            tryingFormat || replacesDraft() ? beginStylePreview() : null;
          const refs = tasks
            .filter((a) => selectedTasks.has(a.id))
            .map(({ id, opId }) => ({ id, opId }));
          const actions = refs.length ? await readTasks(refs) : [];
          if (!actions || signal?.aborted) return;
          const text = M.compose(record, doc, actions, style, {
            ...buildWording(),
            output,
            zone: supplement.zone,
          });
          if (signal) {
            const current = () =>
              fresh(token) &&
              !signal.aborted &&
              !document.hidden &&
              !saving &&
              build.isConnected &&
              !build.closest("[hidden], [inert]");
            if (!current() || !(await previewChanges(chosen, text, signal)))
              return;
            // Entries can change in another panel while the dialog is up.
            // Validate the same versions again before replacing any text.
            if (!current() || (refs.length && !(await readTasks(refs)))) return;
            if (!current()) return;
          }
          undoFormat =
            signal && chosen.some((key) => controls[key].value)
              ? rememberFormat(chosen)
              : null;
          tryingFormat = false;
          for (const key of chosen) {
            resetChecks.get(key)?.();
            controls[key].value = text[key];
            originals[key] = text[key];
            generated.set(key, refs);
            rebuilt.add(key);
          }
          if (
            Object.keys(controls).every(
              (key) => !controls[key].value || rebuilt.has(key),
            )
          )
            selectionChanged = false;
          edited();
          showPreview(chosen[0]);
        } catch (e) {
          report(failure(e), true);
          statusBox.tabIndex = -1;
          statusBox.focus();
        }
      });
      const buildHint = minor(outputGroup, "");
      buildHint.id = "mr-format-help";
      buildHint.setAttribute("role", "status");
      target.setAttribute("aria-describedby", buildHint.id);
      build.setAttribute("aria-describedby", buildHint.id);
      exhibits(top);
      const newSources = picker
        ? node(
            minutes.parentElement.parentElement,
            "div",
            "",
            "mr-first-sources",
          )
        : null;
      if (newSources) {
        newSources.setAttribute("role", "group");
        newSources.setAttribute("aria-label", "Check new quotes");
      }
      const quoteHint = picker ? minor(editors, "") : null;
      if (quoteHint) quoteHint.setAttribute("role", "status");
      const counts = node(editors, "p", "", "mr-minor");
      editors.append(approvalHint);
      const buttons = line(editors);
      function write(approve) {
        const quotes = linkedPicks();
        if (
          suggestions.size &&
          (shownText !== minutes.value ||
            shownPicks.length !== quotes.length ||
            quotes.some((pick, i) => pick !== shownPicks[i]))
        ) {
          minutes.dispatchEvent(new Event("input", { bubbles: true }));
          report(
            "The linked quotes changed. Check the current text before approving.",
            true,
          );
          return;
        }
        if (
          (drafts?.stale || selectionChanged) &&
          !window.confirm(
            "Have you checked both editors against the current sources and selection? They may still include details you removed.",
          )
        )
          return;
        const refs = [...generated].flatMap(([key, entries]) =>
          controls[key].value.trim() ? entries : [],
        );
        commit(
          () => {
            const candidate = M.saveDraft(
              quotes.length ? M.acceptSelection(record, doc, quotes) : record,
              doc,
              { minutes: minutes.value, email: email?.value ?? "" },
              approve,
            );
            if (quotes.length) {
              const links = M.draftPassages(candidate, ctx, minutes.value);
              if (
                quotes.some(
                  (pick) => !links.some((link) => link.turnId === pick.turnId),
                )
              )
                throw new Error(
                  "Check the finding against its current source.",
                );
            }
            return candidate;
          },
          () => {
            if (firstDraft) {
              output = "minutes";
              compactDraft = true;
            }
            selectionChanged = false;
            nextPreview = controls[lastEditor].value.trim()
              ? lastEditor
              : minutes.value.trim()
                ? "minutes"
                : "email";
          },
          approve
            ? "Approved text saved. Preview before sharing."
            : "Draft saved. Nothing was sent.",
          () =>
            (
              host.querySelector(".mr-preview h3") ||
              host.querySelector(".mr-draft-heading h3")
            )?.focus(),
          taskConflict,
          refs.length ? refs : undefined,
        );
      }
      const save = button(buttons, "Save draft", () => write(false));
      const approve = button(buttons, "Approve both editors", () =>
        write(true),
      );
      save.setAttribute("aria-describedby", approvalHint.id);
      approve.setAttribute("aria-describedby", approvalHint.id);
      if (record.priorDraft)
        quiet(buttons, "Restore previous text", () => {
          if (leave())
            commit(
              () => M.undoDraft(record, doc),
              () => {
                selectionChanged = false;
              },
              "Previous text restored.",
              () => host.querySelector(".mr-draft-heading h3")?.focus(),
            );
        });
      const privacy = minor(
        editors,
        "Check turn numbers, times and names after editing.",
      );
      privacy.classList.add("mr-privacy");

      // Recheck the retained source on activation, and discard offsets on
      // editor or selection input.
      function passages(which, verify = false) {
        if (!firstDraft && selectionChanged && !rebuilt.has(which)) return [];
        const text = controls[which].value;
        const cached = locations.get(which);
        if (!verify && cached?.text === text) return cached.links;
        const links = M.draftPassages(
          which === "minutes" ? proposed : record,
          ctx,
          text,
          rebuilt.has(which),
        );
        locations.set(which, { text, links });
        return links;
      }
      function resolvePassage(which, passage) {
        return passages(which, true).find(
          (p) =>
            p.turnId === passage.turnId &&
            p.index === passage.index &&
            p.start === passage.start &&
            p.citationStart === passage.citationStart &&
            p.end === passage.end,
        );
      }
      function inspect(which, passage, restore = null) {
        dismissPeek?.();
        if (saving || !fresh(epoch) || !box.isConnected) return;
        const control = controls[which];
        const current = resolvePassage(which, passage);
        if (!current) {
          report("This passage changed. Check the current draft again.", true);
          return;
        }
        const { index, start, citationStart } = current;
        const shown = control.value;
        const evidence = M.evidence(ctx, index);
        const dialog = node(box, "dialog", "", "editor-dialog mr-inspector");
        dialog.setAttribute("aria-labelledby", "mr-source-title");
        const head = line(dialog);
        node(head, "h3", "Source for turn " + (index + 1)).id =
          "mr-source-title";
        button(head, "Back to draft", () => dialog.close());
        const body = node(dialog, "div", "", "mr-citation-body");
        body.tabIndex = 0;
        body.setAttribute("role", "region");
        body.setAttribute("aria-label", "Source and nearby remarks");
        const claim = shown.slice(start + 2, citationStart - 1);
        if (claim !== evidence.wording) {
          node(body, "strong", "Draft wording differs from the transcript");
          node(body, "p", claim, "mr-draft-claim").dir = "auto";
        }
        renderSource(body, index, evidence, "draft");
        const actions = line(dialog);
        actions.classList.add("mr-inspector-actions");
        button(actions, "Edit this passage", () => {
          restore = null;
          dialog.close();
          if (!control.isConnected || !fresh(epoch) || shown !== control.value)
            return;
          focusEditor(control);
          control.setSelectionRange(start + 2, citationStart - 1);
          control.scrollIntoView({ block: "nearest" });
        });
        if (doc.captions.length > 1) {
          const token = epoch,
            origin = record;
          // Preserve the open source, its expanded context and the draft
          // bookmark. Escape returns to the source before leaving the draft.
          const other = quiet(actions, "Find other mentions", () => {
            if (
              !dialog.isConnected ||
              !dialog.open ||
              host.hidden ||
              saving ||
              scanning ||
              origin !== record ||
              shown !== control.value ||
              !fresh(token)
            )
              return;
            const selected = restore
              ? shown
                  .slice(
                    Math.max(start + 2, control.selectionStart),
                    Math.min(citationStart - 1, control.selectionEnd),
                  )
                  .trim()
              : "";
            const words = selected || claim;
            const query =
              words.length <= 240 && !words.includes("\n") ? words : "";
            findQuote(box, { lookup: { passage: current, query, claim } });
          });
          other.dataset.icon = "search";
          other.setAttribute("aria-haspopup", "dialog");
        }
        dialog.onclose = () => {
          dialog.remove();
          restore?.();
        };
        dialog.showModal();
      }
      function sourceLink(parent, label, which, passage) {
        const link = button(parent, label, () => inspect(which, passage));
        link.className = "mr-source-link";
        link.dataset.mrTurn = String(passage.index + 1);
        link.setAttribute("aria-haspopup", "dialog");
        link.setAttribute(
          "aria-label",
          "Check source for turn " + (passage.index + 1) + " " + label,
        );
        return link;
      }
      // Only links created by renderPassages can reveal a source. Keep one
      // temporary excerpt outside the text used for selection, copy and print.
      function sourcePeek(frame, pre, which, text, citations) {
        const token = epoch,
          origin = record;
        const area = node(frame, "div", "", "mr-source-peek");
        const status = node(area, "div", "", "mr-peek-status");
        status.setAttribute("role", "status");
        status.setAttribute("aria-atomic", "true");
        const hint = node(area, "div", "", "mr-peek-hint");
        node(hint, "strong", "Original wording");
        minor(
          hint,
          "Focus or hover over a citation. Open it for nearby remarks. Unlinked text is uncited.",
        );
        const excerpt = (value, limit) =>
          value.length > limit
            ? value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + "…"
            : value;
        let active = null,
          pressed = null;
        function show(link) {
          const passage = citations.get(link);
          if (!passage || active === link) return;
          dismissPeek?.();
          if (
            peekBlocked ||
            saving ||
            scanning ||
            document.hidden ||
            host.hidden ||
            !fresh(token) ||
            record !== origin ||
            !link.isConnected ||
            !pre.contains(link) ||
            link.closest("[hidden], [inert]") ||
            window.getSelection()?.isCollapsed === false ||
            controls[which].value !== text ||
            pre.textContent !== text
          )
            return;
          const current = resolvePassage(which, passage);
          if (!current) return;
          const e = M.evidence(ctx, current.index);
          const claim = text.slice(
            current.start + 2,
            current.citationStart - 1,
          );
          const mask = M.tag(record, current.index).mask;
          const warning =
            claim !== e.wording
              ? "Draft wording differs"
              : e.wording !== e.original
                ? "Reviewed wording differs"
                : mask & M.flags.uncertain
                  ? "Speaker uncertain"
                  : mask & M.flags.conflict
                    ? "Check nearby remarks"
                    : mask & M.flags.measurement
                      ? "Check value, unit or date"
                      : "";
          active = link;
          link.classList.add("mr-peeking");
          const head = node(
            status,
            "strong",
            "Original · " + fmt(e.at - doc.startedAt) + " · ",
          );
          node(head, "bdi", excerpt(e.speaker, 64));
          if (warning) node(status, "span", warning, "mr-peek-warning");
          node(status, "div", excerpt(e.original, 220), "mr-peek-quote").dir =
            "auto";

          const { top } = link.getBoundingClientRect();
          area.style.setProperty(
            "--mr-peek-top",
            Math.max(
              8,
              Math.min(top - 18, window.innerHeight - area.offsetHeight - 8),
            ) + "px",
          );
          const events = new AbortController();
          const options = { signal: events.signal, capture: true };
          const clearPeek = () => {
            events.abort();
            status.replaceChildren();
            area.style.removeProperty("--mr-peek-top");
            link.classList.remove("mr-peeking");
            active = dismissPeek = null;
          };
          dismissPeek = clearPeek;
          window.addEventListener("blur", clearPeek, { signal: events.signal });
          document.addEventListener("visibilitychange", clearPeek, options);
          document.addEventListener("pointerdown", clearPeek, options);
          document.addEventListener(
            "selectionchange",
            () => {
              if (window.getSelection()?.isCollapsed === false) clearPeek();
            },
            options,
          );
          document.addEventListener(
            "keydown",
            (event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              clearPeek();
            },
            options,
          );
        }
        // A tap opens the full inspector directly, even on hybrid devices
        // where the browser can also report a hover-capable mouse.
        pre.addEventListener("pointerdown", ({ target }) => {
          pressed = target;
        });
        pre.addEventListener("pointercancel", () => {
          pressed = null;
        });
        pre.addEventListener("click", () => {
          pressed = null;
        });
        pre.addEventListener("focusin", (event) => {
          if (
            event.target !== pressed &&
            event.target.matches(":focus-visible") &&
            !event.relatedTarget?.closest?.("dialog")
          )
            show(event.target);
        });
        pre.addEventListener("focusout", () => {
          if (active) dismissPeek();
        });
        pre.addEventListener("pointerover", (event) => {
          if (
            event.pointerType !== "mouse" ||
            event.buttons ||
            !window.matchMedia("(any-hover: hover)").matches
          )
            return;
          if (active && event.target.closest(".mr-unmatched")) dismissPeek();
          show(event.target);
        });
        // The reader can move from the citation onto the excerpt without
        // a timeout, an extra Tab stop or a floating layer over the draft.
        frame.addEventListener("pointerleave", () => {
          if (active && active !== document.activeElement) dismissPeek();
        });
      }
      function renderPassages(which, text) {
        const links = passages(which);
        const hint = minor(preview, "");
        const frame = links.length
          ? node(preview, "div", "", "mr-cited-preview")
          : preview;
        const citations = new Map();
        // Preserve the exact plaintext even for manual selection. Dialog
        // contents, controls and explanations stay outside this element.
        const pre = node(frame, "pre");
        pre.dir = "auto";
        let offset = 0,
          unlinkedCitation = false,
          unmatched = 0;
        const plain = (end) => {
          if (end <= offset) return;
          const part = text.slice(offset, end);
          if (/\[\d+ · /.test(part)) unlinkedCitation = true;
          const span = node(pre, "span", "", "mr-uncited");
          span.title = "Uncited text";
          // Keep plain prose and template headings quiet. Flag altered
          // bullets and citation-shaped text even when other links are valid.
          let from = 0;
          for (const match of part.matchAll(/^(?:- |.*\[\d+ · ).*$/gm)) {
            if (unmatched >= 128) break;
            span.append(part.slice(from, match.index));
            node(span, "span", match[0], "mr-unmatched");
            from = match.index + match[0].length;
            unmatched++;
          }
          span.append(part.slice(from));
        };
        for (const passage of links) {
          const { start, citationStart, end } = passage;
          plain(start);
          const row = node(
            pre,
            "span",
            text.slice(start, citationStart),
            "mr-passage",
          );
          const label = text.slice(citationStart, end);
          citations.set(sourceLink(row, label, which, passage), passage);
          offset = end;
        }
        plain(text.length);
        hint.textContent = links.length
          ? "Open a citation to see the source and nearby remarks. " +
            (unmatched
              ? "Dotted lines mark uncited edits or register entries."
              : "Unlinked text is uncited.")
          : "Uncited text. No passages match the current selection.";
        if (unlinkedCitation) {
          hint.classList.add("mr-caution");
          hint.textContent +=
            " Check or remove unlinked citations. They will still appear in copied text.";
        }
        if (links.length) {
          if (!unlinkedCitation && !unmatched) hint.textContent = "";
          sourcePeek(frame, pre, which, text, citations);
        }
        return pre;
      }
      function readyToCopy() {
        return (
          approved &&
          !dirty &&
          !selectionChanged &&
          minutes.value === drafts.minutes &&
          email.value === drafts.email
        );
      }
      async function checkApproval() {
        if (!approved || !fresh(epoch) || saving || !state.isConnected)
          return false;
        const token = epoch,
          instance = ++checking;
        const ok = await verify();
        if (
          instance !== checking ||
          !fresh(token) ||
          saving ||
          !state.isConnected
        )
          return false;
        if (!ok) {
          approved = false;
          update();
          report(
            "Approval has changed or couldn’t be verified. Reload the saved review to compare it before copying or exporting.",
            true,
          );
          button(statusBox, "Reload saved review", open);
          statusBox.tabIndex = -1;
          if (!dirty && host.offsetParent) statusBox.focus();
          return false;
        }
        peekBlocked = false;
        return true;
      }
      if (approved) checkOpenApproval = checkApproval;
      function printOption(actions, notice, pre, which, text, recap) {
        const token = epoch;
        const current = () =>
          previewOpen &&
          fresh(token) &&
          !saving &&
          !scanning &&
          !document.hidden &&
          trigger.isConnected &&
          host.contains(trigger) &&
          host.closest('#workspace[data-current-view="review"]') &&
          !trigger.closest("[hidden],[inert]") &&
          readyToCopy() &&
          proof[which] === text &&
          preview.contains(pre) &&
          pre.textContent === text;
        const trigger = button(actions, "Print / save PDF", async (event) => {
          if (!event.isTrusted || trigger.disabled || !current()) return;
          trigger.disabled = true;
          notice.textContent = "Checking saved approval…";
          const verified = await checkApproval();
          trigger.disabled = false;
          if (
            !verified ||
            !current() ||
            document.querySelector("dialog[open]")
          ) {
            notice.textContent = "Check the saved preview and try again.";
            return;
          }
          notice.textContent = "";
          const dialog = node(
            preview,
            "dialog",
            "",
            "editor-dialog mr-print-dialog",
          );
          dialog.setAttribute("aria-labelledby", "mr-print-title");
          dialog.setAttribute("aria-describedby", "mr-print-help");
          const head = line(dialog);
          node(head, "h3", "Print preview").id = "mr-print-title";
          const kind = recap
            ? "Recap"
            : which === "minutes"
              ? "Minutes"
              : "Email";
          minor(head, kind + " · Text only");
          const view = node(dialog, "div", "", "mr-paper-view");
          view.tabIndex = 0;
          view.setAttribute("role", "region");
          view.setAttribute("aria-label", "Approved " + kind.toLowerCase());
          const page = paper(view, text);
          const help = node(dialog, "p", "In Chrome, choose ");
          help.id = "mr-print-help";
          node(help, "strong", "Save as PDF");
          help.append(" or a printer. Under More settings, turn off ");
          node(help, "strong", "Headers and footers");
          help.append(" to hide the page address. Copies leave the vault.");
          const footer = node(dialog, "div");
          const status = minor(footer, "");
          status.setAttribute("role", "status");
          const buttons = line(footer);
          button(buttons, "Back", () => dialog.close());
          const visible = () =>
            dialog.open &&
            dialog.isConnected &&
            preview.contains(dialog) &&
            dialog.contains(page) &&
            page.textContent === text &&
            current();
          const print = button(
            buttons,
            "Open print dialog",
            async (click) => {
              if (!click.isTrusted || print.disabled) return;
              print.disabled = true;
              status.textContent = "Checking saved approval…";
              try {
                if (!visible() || !(await checkApproval()) || !visible()) {
                  status.textContent = "Check the saved preview and try again.";
                  return;
                }
                // Only this synchronous handoff makes a sheet printable. Never
                // print the review DOM, its citation controls or the other editor.
                window.getSelection()?.removeAllRanges();
                const sheet = paper(document.body, text);
                sheet.id = "mr-print-sheet";
                try {
                  status.textContent = "";
                  window.print();
                } finally {
                  sheet.remove();
                }
              } catch {
                status.textContent =
                  "Couldn’t open Chrome’s print dialog. Try again.";
              } finally {
                print.disabled = false;
              }
            },
            true,
          );
          dialog.addEventListener(
            "close",
            () => {
              dialog.remove();
              if (current()) trigger.focus({ preventScroll: true });
            },
            { once: true },
          );
          dialog.showModal();
        });
        trigger.setAttribute("aria-haspopup", "dialog");
      }
      function compactPreview() {
        return (
          extra &&
          !selectionChanged &&
          !drafts?.stale &&
          singleOutput({ minutes: minutes.value, email: email.value }) ===
            output
        );
      }
      function showPreview(which, focus = true) {
        if (saving || !fresh(epoch)) return;
        dismissPeek?.();
        const control = controls[which];
        const text = control.value;
        if (!text.trim() || text.length > M.limits.draft) return;
        if (picker && preview.contains(picker)) lineTools.append(picker);
        preview.replaceChildren();
        lastEditor = which;
        previewOpen = readyToCopy();
        const compact = !!compactPreview();
        const recap = compact && which === "minutes";
        preview.classList.toggle("mr-short-preview", compact);
        if (extra) extra.open = !compact;
        const heading = line(preview);
        const title = node(
          heading,
          "h3",
          recap
            ? previewOpen
              ? "Approved recap"
              : "Short recap draft"
            : (which === "minutes" ? "Minutes" : "Email") +
                (previewOpen ? " preview" : " draft"),
        );
        title.tabIndex = -1;
        const edit = quiet(
          heading,
          recap ? "Edit recap" : "Edit " + which,
          () => {
            if (picker && preview.contains(picker)) lineTools.append(picker);
            focusEditor(control);
          },
        );
        if (recap && picker && !previewOpen) {
          const actions = line(heading);
          actions.append(picker, edit);
        }
        if (undoFormat) quiet(heading, "Undo format", undoFormat);
        for (const b of previewActions.querySelectorAll("button")) {
          b.setAttribute("aria-pressed", String(b.dataset.mrEditor === which));
          primary(b, false);
        }
        const pre = renderPassages(which, text);
        if (focus) title.focus();
        if (!previewOpen) {
          // A single populated editor can be approved where it was read.
          // Keep the same button and save checks, including stale selection.
          if (minutes.value.trim() && email.value.trim())
            minor(preview, "Check both editors before approving and copying.");
          else {
            explainApproval(!compact || dirty);
            preview.append(approvalHint);
            const actions = line(preview);
            if (compact && dirty) actions.append(save);
            actions.append(approve);
          }
          return;
        }
        const copyHint = node(
          preview,
          "p",
          "Check names, assignments and private details. " +
            "Copy puts this exact text" +
            (hasCitation(text) ? ", including plain-text citations," : "") +
            " on the clipboard outside your vault. Nothing is sent. " +
            (which === "email"
              ? "Paste it into your email app."
              : "Paste it into your document."),
          "mr-caution",
        );
        copyHint.id = "mr-copy-help";
        const actions = line(preview);
        const copy = button(
          actions,
          "Copy this text",
          async (event) => {
            const token = epoch;
            const current = () =>
              previewOpen &&
              copy.isConnected &&
              !copy.closest("[hidden], [inert]") &&
              pre.isConnected &&
              pre.textContent === text &&
              readyToCopy() &&
              !saving &&
              fresh(token);
            if (!event.isTrusted || copy.disabled || !current()) return;
            copy.disabled = true;
            notice.textContent = "Checking saved approval…";
            if (!(await checkApproval()) || !current()) {
              if (copy.isConnected) {
                copy.disabled = false;
                notice.textContent = "Check the saved preview and try again.";
              }
              return;
            }
            try {
              await navigator.clipboard.writeText(text);
              if (fresh(token) && copy.isConnected) {
                report("Copied to the clipboard. Nothing sent.");
                notice.textContent = "Copied. Nothing sent.";
              }
            } catch {
              if (fresh(token) && copy.isConnected) {
                notice.textContent =
                  "Clipboard unavailable. Select the preview text to copy manually.";
                notice.classList.add("mr-error");
              }
            } finally {
              if (copy.isConnected && fresh(token)) copy.disabled = false;
            }
          },
          true,
        );
        copy.setAttribute("aria-describedby", copyHint.id);
        if (tryingFormat && !build.disabled) primary(copy, false);
        const notice = minor(preview, "");
        notice.setAttribute("role", "status");
        printOption(actions, notice, pre, which, text, recap);
        if (
          which === "minutes" &&
          opts.illustrate &&
          supplement.slides?.length
        ) {
          const selected = supplement.slides.filter(
            (s) => s.brief || s.inBrief,
          );
          const figures = node(preview, "div", "", "mr-figures");
          node(figures, "strong", "Illustrated minutes");
          if (selected.length) {
            minor(
              figures,
              "Check the " +
                (selected.length === 1
                  ? "selected exhibit"
                  : selected.length + " selected exhibits") +
                " and supporting remarks in the separate export preview. Approve each export copy in Slides first.",
            );
            button(figures, "Prepare illustrated report", async () => {
              if (
                !previewOpen ||
                !readyToCopy() ||
                saving ||
                !(await checkApproval()) ||
                !previewOpen ||
                !figures.isConnected ||
                !readyToCopy()
              )
                return;
              external(opts.illustrate, text, verify);
            });
          } else {
            minor(
              figures,
              "Add exhibits to the Brief and approve their export copies in Slides first.",
            );
            quiet(figures, "Review saved exhibits", () =>
              external(opts.showSlide, supplement.slides[0].id),
            );
          }
        }
      }
      function primary(b, yes) {
        b.classList.toggle("button-primary", yes);
        b.classList.toggle("button-quiet", !yes);
      }
      for (const which of Object.keys(controls)) {
        const trigger = button(previewActions, "", () => showPreview(which));
        trigger.dataset.mrEditor = which;
      }
      function describeBuild() {
        const disabled = !included.length && !selectedTasks.size;
        if (build.disabled !== disabled) build.disabled = disabled;
        const replacing = replacesDraft();
        const showDialog = tryingFormat || replacing;
        const label = showDialog ? "Preview changes" : "Create draft";
        if (build.textContent !== label) build.textContent = label;
        if (showDialog !== build.hasAttribute("aria-haspopup")) {
          if (showDialog) build.setAttribute("aria-haspopup", "dialog");
          else build.removeAttribute("aria-haspopup");
        }
        const help = build.disabled
          ? "Select an approved finding" +
            (tasks.length ? " or register entry" : "") +
            ", or type your own text."
          : replacing
            ? dirty
              ? "Apply replaces unsaved text. Undo before editing or saving."
              : output === "both"
                ? "Preview both drafts before replacing them. You can undo."
                : (output === "email"
                    ? "Minutes stay unchanged."
                    : "Email stays unchanged.") + " You can undo."
            : tryingFormat
              ? "Preview your selection before adding it to the draft."
              : output === "both"
                ? "Only selected items go into the two drafts."
                : "Uses selected items. The other draft stays unchanged.";
        if (buildHint.textContent !== help) buildHint.textContent = help;
        if (tryingFormat && !build.disabled) {
          primary(build, true);
          primary(approve, false);
          for (const group of [previewActions, preview])
            for (const action of group.querySelectorAll(".button-primary"))
              primary(action, false);
        }
      }
      function update() {
        dismissPeek?.();
        locations.clear();
        if (extra) extra.open = true;
        if (lineTools && !picker) lineTools.hidden = !minutes.value.trim();
        if (emailTools) emailTools.hidden = !email.value.trim();
        const hasText = !!(minutes.value.trim() || email.value.trim());
        const over =
          minutes.value.length > M.limits.draft ||
          email.value.length > M.limits.draft;
        const ready = readyToCopy();
        state.textContent = dirty
          ? "Unsaved edits"
          : ready
            ? "Approved text"
            : drafts?.stale || selectionChanged
              ? "Check the draft"
              : drafts
                ? "Saved draft"
                : "Prepare a draft";
        stale.textContent =
          selectionChanged || drafts?.stale
            ? "The source or selection changed. Rebuild the draft or check both editors before saving."
            : "";
        stale.hidden = !stale.textContent;
        const limit = M.limits.draft.toLocaleString();
        counts.textContent =
          "Minutes " +
          minutes.value.length.toLocaleString() +
          " · Email " +
          email.value.length.toLocaleString() +
          " · " +
          limit +
          " characters per editor";
        counts.classList.toggle("mr-error", over);
        save.disabled = approve.disabled = !hasText || over || ready;
        approve.textContent =
          !hasText || (minutes.value.trim() && email.value.trim())
            ? "Approve both editors"
            : output === "minutes" && compactPreview()
              ? "Approve recap"
              : minutes.value.trim()
                ? "Approve minutes"
                : "Approve email";
        if (picker) {
          if (preview.contains(picker)) lineTools.append(picker);
          const notice = describeQuotes();
          showQuotes(newSources, shownPicks.length ? passages("minutes") : []);
          const n = shownPicks.length;
          if (quoteHint.textContent !== notice) quoteHint.textContent = notice;
          save.textContent = n
            ? "Approve " + quoteCount(n) + " & save draft"
            : "Save draft";
          if (n) approve.textContent += " & " + quoteCount(n);
        }
        previewActions.hidden = !hasText;
        if (preview.contains(approve)) {
          buttons.before(approvalHint);
          buttons.prepend(save, approve);
        }
        approvalHint.hidden = !hasText || ready;
        if (!approvalHint.hidden) explainApproval(true);
        preview.replaceChildren();
        previewOpen = false;
        let first = true;
        for (const b of previewActions.querySelectorAll("button")) {
          const which = b.dataset.mrEditor;
          const value = controls[which].value;
          b.hidden = !value.trim();
          b.disabled = value.length > M.limits.draft;
          b.textContent = (ready ? "Preview " : "Check ") + which;
          b.setAttribute("aria-pressed", "false");
          primary(b, ready && first && !b.hidden);
          if (!b.hidden) first = false;
        }
        primary(approve, hasText && !over && !ready);
        describeBuild();
        if (!tryingFormat) primary(build, !hasText && !build.disabled);
      }
      function edited() {
        if (!dirty)
          report("Unsaved edits. Save or approve the text before leaving.");
        dirty = true;
        update();
      }
      for (const [which, control] of Object.entries(controls)) {
        control.rows = 7;
        control.dir = "auto";
        control.oninput = () => {
          undoFormat = null;
          lastEditor = which;
          edited();
        };
        control.onfocus = () => {
          lastEditor = which;
        };
      }
      minutes.value = resume?.edits?.minutes ?? drafts?.minutes ?? "";
      email.value = resume?.edits?.email ?? drafts?.email ?? "";
      dirty = !!resume?.edits;
      update();
      if (quickDraft) {
        quickDraft = false;
        // Fill a new editor only. A prior draft (including approved text)
        // remains visible until the reviewer explicitly opts to replace it.
        if (!drafts && !minutes.value && !email.value) build.click();
      }
      if (nextPreview) {
        showPreview(nextPreview, false);
        nextPreview = "";
      }
    }
    host.addEventListener("input", (event) => {
      if (event.target?.tagName === "TEXTAREA")
        event.target.dataset.mrTyped = "true";
    });
    return Object.freeze({
      open,
      resume,
      stopStylePreview,
      recheck: () => {
        stopStylePreview();
        clearChecks();
        // The meeting may still have the same revision after a peer edited
        // its review or moved it. Wait for approval verification or reopen.
        if (meeting) peekBlocked = true;
        void checkOpenApproval?.();
      },
      close,
      clear,
      refresh,
      leave,
      hasDrafts: () => dirty || saving,
    });
  }
  root.MinutesMeetingReviewUI = Object.freeze({
    create,
    similarWords,
    singleOutput,
    termChoices,
  });
})(/** @type {any} */ (globalThis));
