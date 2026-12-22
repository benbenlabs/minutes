/* Project tasks stay off the live rendering path. Only a change of meeting,
 * explicit navigation or a private invalidation requests project records. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity;
  const S = root.MinutesSession;
  const ui = (id) => /** @type {any} */ (document.getElementById(id));
  const localZone = () =>
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const dayFormat = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const timeFormat = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const date = (t) => dayFormat.format(t);
  const when = (time) => date(time) + " · " + timeFormat.format(time);
  const entryTitle = (item) =>
    item.title || (S.isManualNote(item) ? "Untitled note" : "Untitled meeting");
  const entryTime = (item) =>
    (S.isManualNote(item) ? "Written note · " : "") + when(item.startedAt);
  function primary(b) {
    b.classList.replace("button-quiet", "button-primary");
    return b;
  }
  function muted(parent, text) {
    return node(parent, "p", text, "pj-meta");
  }
  function group(parent, label) {
    const box = node(parent, "label", "", "pj-field");
    node(box, "span", label);
    return box;
  }
  function node(parent, tag, value = "", className = "") {
    const el = /** @type {any} */ (document.createElement(tag));
    if (className) el.className = className;
    el.textContent = value;
    parent.append(el);
    return el;
  }
  function option(parent, value, name) {
    const el = node(parent, "option", name);
    el.value = value;
    return el;
  }
  // Only annotate complete, unmixed remarks. Search can clip a turn to 350
  // characters, or join raw and corrected text with an arrow.
  function completeRemark({ link, value }) {
    return (
      link?.sessionId &&
      value.type === "remark" &&
      value.source?.turnId &&
      value.text.length < 350 &&
      !value.text.startsWith("…") &&
      !value.text.includes(" → ")
    );
  }
  // Quote date expressions verbatim, including qualifiers like "next".
  // Never resolve relative dates or treat a mention as a commitment.
  const month =
    "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
  const day = "(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?";
  const dateExpression = new RegExp(
    "\\b(?:" +
      "(?:" +
      month +
      "\\s+" +
      day +
      "|" +
      day +
      "\\s+" +
      month +
      ")(?:,?\\s+\\d{4})?" +
      "|\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])" +
      "|\\d{1,2}/\\d{1,2}/\\d{4}" +
      "|(?:(?:last|next|this)\\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day" +
      "|today|tomorrow|yesterday)\\b",
    "giu",
  );
  function mentionedDates(record) {
    return completeRemark(record)
      ? [...new Set(record.value.text.match(dateExpression) || [])]
      : [];
  }
  const quotedDates = (dates) => dates.map((d) => "“" + d + "”").join(", ");
  function wordSpans(text) {
    // Keep units like check-in, 148.2, and 2026-07-18 intact.
    const pattern = /[\p{L}\p{N}\p{M}]+(?:[’'.:,\-/][\p{L}\p{N}\p{M}]+)*/gu;
    return Array.from(text.matchAll(pattern), (m) => ({
      word: C.fold(m[0]),
      start: m.index,
      end: m.index + m[0].length,
    }));
  }
  function differences(a, b) {
    // Align words only in the two visible excerpts. Cap both dimensions
    // before allocating the longest-common-subsequence table.
    const n = a.length,
      m = b.length;
    if (!n || !m || n > 64 || m > 64) return null;
    const rows = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        rows[i][j] =
          a[i].word === b[j].word
            ? 1 + rows[i + 1][j + 1]
            : Math.max(rows[i + 1][j], rows[i][j + 1]);
    // A shared search term or boilerplate alone is too weak an anchor.
    const overlap = rows[0][0];
    if (overlap < 2 || overlap < 0.6 * Math.max(n, m)) return null;
    const shared = [],
      left = [],
      right = [];
    let i = 0,
      j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i].word === b[j].word) {
        shared.push(a[i++].word);
        j++;
      } else if (j === m || (i < n && rows[i + 1][j] >= rows[i][j + 1])) {
        left.push(a[i++]);
      } else right.push(b[j++]);
    }
    if (C.words(shared.join(" ")).size < (Math.max(n, m) - overlap > 1 ? 2 : 1))
      return null;
    return [left, right];
  }
  function quoteParts(text, query, changes) {
    // Partition at both sets of boundaries. A search hit can overlap a
    // changed word, but every source character appears exactly once.
    const cuts = new Set([0, text.length]);
    for (const { start, end } of changes) {
      cuts.add(start);
      cuts.add(end);
    }
    const matches = [];
    if (query) {
      const literal = query.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
      for (const m of text.matchAll(new RegExp(literal, "giu"))) {
        const end = m.index + m[0].length;
        cuts.add(m.index);
        cuts.add(end);
        matches.push({ start: m.index, end });
        // A one-character query must not create hundreds of marks per result.
        if (matches.length === 16) break;
      }
    }
    const indices = [...cuts].sort((a, b) => a - b);
    let hit = 0,
      edit = 0;
    return indices.slice(1).map((end, index) => {
      const start = indices[index];
      while (matches[hit]?.end <= start) hit++;
      while (changes[edit]?.end <= start) edit++;
      return {
        text: text.slice(start, end),
        match: matches[hit]?.start <= start,
        changed: changes[edit]?.start <= start,
      };
    });
  }
  function describePassages(records) {
    const [a, b] = records;
    const chronological =
      b &&
      a.link &&
      b.link &&
      a.link.sessionId !== b.link.sessionId &&
      Math.sign(b.link.startedAt - a.link.startedAt);
    const edits =
      chronological &&
      chronological === Math.sign(b.value.at - a.value.at) &&
      records.every(completeRemark)
        ? differences(wordSpans(a.value.text), wordSpans(b.value.text))
        : null;
    return records.map((record, index) => {
      const text = record.value.text;
      const earlier = chronological > 0 ? index === 0 : index === 1;
      const changes = edits?.[index] || [];
      return {
        meeting: chronological
          ? earlier
            ? "Earlier meeting"
            : "Later meeting"
          : "Meeting",
        tag: earlier ? "del" : "ins",
        changed: changes.map(({ start, end }) => text.slice(start, end)),
        dates: mentionedDates(record),
        parts: quoteParts(text, record.query, changes),
      };
    });
  }
  function create(o) {
    const { ask, doc, setView } = o;
    const host = ui("project-workspace"),
      body = ui("project-body"),
      pick = ui("project-choose"),
      projectNav = ui("project-members").closest("nav"),
      heading = ui("project-open");
    let epoch = 0,
      scan = 0,
      externalRevision = 0,
      lookup = 0,
      assignmentReady = Promise.resolve(),
      selected = "",
      current = null,
      bound = "",
      state = null,
      back = null,
      reviewProject = "",
      focus = null,
      reviewContext = null,
      returnToReview = "review-meeting",
      clearSearch = null,
      ownWrite = 0;
    const status = ui("project-message");
    const report = (message, bad = false) => {
      status.textContent = message;
      status.classList.toggle("pj-error", bad);
      if (bad && host.hidden) o.announce(message, true);
    };
    function safe(fn) {
      return (...args) => {
        const token = epoch;
        return Promise.resolve()
          .then(() => fn(...args))
          .catch((e) => {
            if (token === epoch)
              report(e?.message || "Open the project again and retry.", true);
          });
      };
    }
    function button(parent, text, fn, id = "") {
      const b = node(parent, "button", text, "button button-quiet");
      b.type = "button";
      if (id) b.id = id;
      b.addEventListener("click", safe(fn));
      return b;
    }
    const projectName = (id) =>
      state?.projects.find((p) => p.id === id)?.name || "No project";
    // Private replies and change notices travel independently. Recognize a
    // matching write even when its notice arrives late, but never suppress
    // another panel's change just because this panel also has a write pending.
    const notices = new Set();
    const notifiedWrites = new Set([
      "project:create",
      "project:rename",
      "project:assign",
      "project:archive",
      "project:review-save",
      "project:change",
      "project:agenda",
    ]);
    const send = async (type, m) => {
      if (type === "project:plan" && o.drafts())
        throw Object.assign(
          new Error(
            "Save or discard unfinished meeting and project edits before creating a complete backup.",
          ),
          { code: "project-busy" },
        );
      let receipt;
      if (notifiedWrites.has(type)) {
        receipt = crypto.randomUUID();
        notices.add(receipt);
        if (notices.size > 64) notices.delete(notices.values().next().value);
      }
      ownWrite++;
      try {
        const result = await ask(
          type,
          receipt ? { ...m, changeNotice: receipt } : m,
        );
        if (
          (type === "project:agenda" || type === "project:change") &&
          guideBinding?.projectId === m.projectId &&
          guideBinding
        ) {
          guideRequest = null;
          guide.hidden = true;
          guideLines.textContent =
            guideHint.textContent =
            guideTitle.textContent =
              "";
          void readGuide();
        }
        return result;
      } catch (error) {
        if (receipt) notices.delete(receipt);
        throw error;
      } finally {
        ownWrite--;
      }
    };
    const localProject = ui("project-local");
    const work = root.MinutesWorkList.mount({
      host: body,
      ask,
      send,
      limited: o.limited,
      openItem: async ({
        projectId,
        id,
        inspect,
        reschedule,
        revision,
        opId,
      }) => {
        if (host.hidden || !host.classList.contains("pj-all")) return;
        const expected = epoch + 1;
        if (!(await open(projectId)) || host.hidden || epoch !== expected)
          return;
        const project = state?.projects.find((p) => p.id === projectId);
        const item = state?.board?.actions.find((i) => i.id === id);
        if (
          !project ||
          project.archived ||
          selected !== projectId ||
          !item ||
          state.board.revision !== revision ||
          C.latest(item).opId !== opId
        ) {
          show("work");
          report(
            "That action changed. Check the refreshed list before opening it.",
            true,
          );
          return;
        }
        show("actions", { id, inspect, reschedule });
      },
    });
    const register = root.MinutesRegisterUI.create({
      host: ui("project-register"),
      ask: send,
      read: ask,
      state: () => state,
      reload: () => reload(selected),
      openSource,
      meetingNotes,
      agendaSettings,
      prepare: (seed) => show("prepare", seed),
      say: report,
      close: () => show("home"),
    });
    const file = root.MinutesProjectFileUI.mount({
      host: ui("project-file"),
      projectId: () => selected,
      limited: o.limited,
      ask: send,
      onVerified: ({ projectId }) => projectId === selected && reload(selected),
      onRestore: async (receipt) => {
        await o.refresh();
        await reload(receipt.projectId);
        show("home");
        report("Project opened. Check the restored membership and sources.");
      },
    });
    const review = root.MinutesMeetingReviewUI.create({
      mount: ui("meeting-review"),
      current: doc,
      limited: o.limited,
      load: async (d) => {
        const result = await ask("project:review-get", {
          sessionId: d.id,
          startedAt: d.startedAt,
        });
        await assignmentReady;
        if (doc()?.id === d.id && doc()?.startedAt === d.startedAt) {
          reviewProject = result.projectId;
          result.initialStyle = o.reviewStyle?.(reviewProject);
        }
        return result;
      },
      check: async (data) =>
        (await ask("project:review-check", data)).current === true,
      checkQuote: async (data) =>
        (await ask("project:review-check", { ...data, quoteOnly: true }))
          .quoteCurrent === true,
      tasks: async (data) => (await ask("project:review-tasks", data)).actions,
      save: (d, record, expectedRevision, taskRefs) =>
        send("project:review-save", {
          sessionId: d.id,
          startedAt: d.startedAt,
          record,
          expectedRevision,
          projectId: reviewProject,
          taskRefs,
        }),
      jump: (id) => leaveReview(() => o.jump(id)),
      correct: (id) => leaveReview(() => o.correct(id)),
      showSlide: (id) => leaveReview(() => o.slide(id)),
      assistant: () => leaveReview(() => o.assistant()),
      illustrate: (minutes, verify) =>
        leaveReview(() => o.illustrate(minutes, verify)),
      dictionary: async (
        { term, alias, turnId, original, wording, projectId },
        current,
      ) => {
        C.changed(projectId && projectId === reviewProject && current());
        const checked = await ask("project:source", {
          projectId,
          source: C.citation(doc(), turnId),
        });
        if (!current()) return;
        C.changed(
          !checked.stale &&
            projectId === reviewProject &&
            checked.original === original &&
            checked.quote === wording,
        );
        await leaveReview(() => o.dictionary(projectId, alias, term));
      },
      promote: (item) =>
        leaveReview(async () => {
          const d = doc();
          C.changed(item.sessionId === d.id && d.startedAt === item.startedAt);
          if (!(await open(reviewProject))) return;
          C.changed(state.meetingProject === selected && !!selected);
          show(item.kind === "decision" ? "decisions" : "actions", {
            source: C.citation(d, item.turnId),
            text: item.text,
            owner: item.owner,
            due: item.due,
          });
        }),
      close: () => {
        setView("transcript");
        ui(returnToReview).focus();
      },
    });
    function openReview(quick = false) {
      if (register.hasDrafts() || work.hasDrafts()) {
        report(
          "Finish the edits in the project workspace before starting review.",
          true,
        );
        return;
      }
      const d = doc();
      if (!d) return;
      if (review.hasDrafts()) {
        setView("review");
        review.resume();
        return;
      }
      if (reviewContext?.id !== d.id) review.clear();
      reviewContext = { id: d.id, startedAt: d.startedAt };
      setView("review");
      returnToReview = quick === true ? "review-recap" : "review-meeting";
      return review.open(quick === true);
    }
    async function leaveReview(fn) {
      back = { view: "review", ...reviewContext };
      review.close();
      ui("project-return").hidden = false;
      setView("transcript");
      await fn();
    }
    async function openSource(source, comparison = null) {
      const token = epoch,
        view = scan;
      const here = () => token === epoch && view === scan && !host.hidden;
      if (comparison && !(await comparison.verify())) return;
      const checked = await ask("project:source", {
        projectId: selected,
        source,
      });
      if (!here()) return;
      if (comparison && checked.stale) return comparison.expire();
      if (
        checked.stale &&
        !root.confirm(
          "The source has changed. Inspect the current evidence without accepting it?",
        )
      )
        return;
      await openMeeting(source, here, comparison);
    }
    async function openLinked(link, note, comparison = null, settings = null) {
      const token = epoch,
        view = scan,
        pid = selected,
        origin = doc(),
        trigger = document.activeElement;
      const here = () =>
        token === epoch &&
        view === scan &&
        pid === selected &&
        pick.value === pid &&
        trigger === document.activeElement &&
        (!settings ||
          (trigger === settings.trigger &&
            !settings.trigger.closest("[hidden], [inert]") &&
            !hasProjectEdits())) &&
        !host.closest("[hidden], [inert]") &&
        !document.querySelector("dialog[open]") &&
        document.visibilityState === "visible";
      if (!here() || (comparison && !(await comparison.verify()))) return;
      const saved = await ask("project:state", {
        projectId: pid,
        sessionId: link.sessionId,
        compact: !settings,
      });
      if (
        !here() ||
        origin?.id !== doc()?.id ||
        origin?.startedAt !== doc()?.startedAt
      )
        return;
      C.changed(
        saved.projectId === pid &&
          saved.meetingProject === pid &&
          saved.links.some(
            (l) =>
              l.projectId === pid &&
              l.sessionId === link.sessionId &&
              l.startedAt === link.startedAt,
          ),
      );
      if (settings)
        C.changed(
          saved.board?.revision === settings.revision &&
            saved.board.agenda === settings.agenda &&
            saved.revision === state.revision &&
            saved.registryRevision === state.registryRevision &&
            saved.projects.some((p) => p.id === pid && !p.archived),
        );
      if (
        note &&
        (origin?.id !== link.sessionId ||
          origin.startedAt !== link.startedAt) &&
        o.drafts()
      ) {
        report("Save or discard unfinished edits before switching.", true);
        return;
      }
      await openMeeting(link, here, comparison, settings);
    }
    function openNote() {
      setView("brief");
      ui("brief-overview").focus();
    }
    async function openMeeting(source, here, comparison, settings = null) {
      const anchor = {
        view: "projects",
        top: window.scrollY,
        selected,
        element: document.activeElement,
        comparison,
      };
      const loaded = () =>
        doc()?.startedAt === source.startedAt && doc()?.id === source.sessionId;
      // Opening settings on the current note must leave its editor alone.
      if (
        (!settings || !loaded()) &&
        !(await o.load(source.sessionId, {
          valid: here,
          startedAt: source.startedAt,
        }))
      )
        return;
      if (!loaded() || !here()) return;
      if (comparison && !comparison.accepts(doc())) return comparison.expire();
      if (settings) {
        await assignmentReady;
        if (!here()) return;
        if (
          !loaded() ||
          doc().title !== settings.title ||
          agendaBinding?.projectId !== selected ||
          agendaBinding.sessionId !== source.sessionId ||
          agendaBinding.startedAt !== source.startedAt ||
          agendaBinding.directoryRevision !== state.revision ||
          agendaBinding.registryRevision !== state.registryRevision ||
          !o.openAgendaSettings(agendaBinding)
        ) {
          refresh(true);
          report(
            "Could not confirm the note and project settings. Reopen the project and try again.",
            true,
          );
          return;
        }
      }
      back = anchor;
      ui("project-return").hidden = false;
      if (settings) return;
      if (source.slideId) await o.slide(source.slideId);
      else if (source.turnId) o.jump(source.turnId);
      else if (S.isManualNote(doc())) openNote();
      else {
        setView("transcript");
        ui("project-return").focus();
      }
    }
    async function restorePlace() {
      const place = back;
      if (!place) return;
      if (place.view === "review") {
        if (doc()?.id !== place.id && !(await o.load(place.id))) return;
        C.changed(doc()?.startedAt === place.startedAt);
        back = null;
        ui("project-return").hidden = true;
        await openReview();
      } else {
        back = null;
        ui("project-return").hidden = true;
        if (!state || place.selected !== selected) return open(place.selected);
        if (place.comparison) {
          const token = epoch;
          await place.comparison.verify();
          if (token !== epoch) return;
        }
        const token = epoch,
          view = scan;
        setView("projects");
        requestAnimationFrame(() => {
          if (token !== epoch || view !== scan || host.hidden) return;
          if (
            place.element?.id === "project-agenda-settings" &&
            (!place.element.isConnected || place.element.closest("[hidden]"))
          ) {
            ui("project-prepare").focus();
            return;
          }
          window.scrollTo(0, place.top);
          place.element?.focus({ preventScroll: true });
        });
      }
    }
    const addAgenda = ui("brief-agenda");
    const guide = ui("brief-agenda-guide"),
      guideTitle = ui("brief-agenda-title"),
      guideLines = ui("brief-agenda-lines"),
      guideHint = ui("brief-agenda-hint");
    let agendaBinding = null,
      guideBinding = null,
      guideRequest = null;
    function agendaGuide(binding) {
      if (binding === guideBinding) return;
      guideRequest = null;
      guideBinding = binding;
      guide.hidden = true;
      guide.open = false;
      guideLines.textContent =
        guideHint.textContent =
        guideTitle.textContent =
          "";
      if (binding) void readGuide();
    }
    async function readGuide() {
      // While a call is running, read only once when the user opens Notes.
      // A 10,000-turn transcript or a long task history never enters this view.
      const binding = guideBinding;
      if (
        !binding ||
        guideRequest ||
        binding !== agendaBinding ||
        doc()?.id !== binding.sessionId ||
        doc()?.startedAt !== binding.startedAt ||
        !o.canUseBrief?.() ||
        addAgenda.closest("[hidden], [inert]")
      )
        return;
      const pending = (guideRequest = {});
      let result;
      try {
        result = await ask("project:state", { ...binding, agendaOnly: true });
      } catch {
        result = { status: "unavailable" };
      }
      if (
        pending !== guideRequest ||
        binding !== guideBinding ||
        binding !== agendaBinding ||
        doc()?.id !== binding.sessionId ||
        doc()?.startedAt !== binding.startedAt ||
        current?.id !== binding.projectId ||
        !o.canUseBrief?.()
      )
        return;
      if (addAgenda.closest("[hidden], [inert]")) {
        guideRequest = null;
        return;
      }
      if (result?.status === "empty") return;
      const valid =
        result?.status === "current" &&
        typeof result.agenda === "string" &&
        !!result.agenda;
      const existing = o.briefOverview(binding.sessionId, binding.startedAt);
      guideTitle.textContent = valid
        ? "Agenda · " + current.name
        : result?.status === "review"
          ? "Check agenda changes"
          : "Agenda unavailable";
      guideLines.hidden = !valid;
      guideLines.textContent = valid ? result.agenda : "";
      guideHint.textContent = valid
        ? "For reference. Use Add agenda to edit a copy."
        : result?.status === "review"
          ? "Tasks, decisions or references need review. Choose Add agenda to check them first."
          : "Choose Add agenda to check the latest saved version.";
      // Never rewrite or mark the note dirty. If the agenda was already
      // inserted, keep the second copy tucked away. Typing never reopens it.
      guide.open =
        !valid ||
        !(typeof existing === "string" && existing.includes(result.agenda));
      guide.hidden = false;
    }
    // Use only summary fields that match this assignment’s compact links.
    // The current note is checked separately against its live title.
    function otherTitles(binding, links, summaries = o.meetings()) {
      if (
        binding !== agendaBinding ||
        current?.id !== binding.projectId ||
        doc()?.id !== binding.sessionId ||
        doc()?.startedAt !== binding.startedAt
      )
        return null;
      const starts = new Map();
      for (const link of links)
        if (
          link.projectId === binding.projectId &&
          link.sessionId !== binding.sessionId
        )
          starts.set(link.sessionId, link.startedAt);
      const titles = [];
      for (const m of summaries) {
        if (
          starts.has(m.id) &&
          starts.get(m.id) === m.startedAt &&
          !m.storageIssue &&
          typeof m.title === "string" &&
          m.title.trim()
        ) {
          titles.push(m.title);
          starts.delete(m.id);
        }
      }
      return { titles, missing: starts.size };
    }
    function paint(p, checking = false, membership = null) {
      current = p || null;
      agendaBinding = membership?.binding || null;
      if (guideBinding !== agendaBinding) agendaGuide(null);
      addAgenda.hidden = !membership;
      addAgenda.title = membership
        ? "Add the saved agenda from “" +
          p.name +
          "” to this draft. Review any changes or repeats first."
        : "";
      addAgenda.setAttribute("aria-description", addAgenda.title);
      const ready = o.assignmentChanged?.(membership);
      heading.textContent = p?.name || "Projects";
      heading.title = p
        ? "Open projects · Assigned to " + p.name
        : "Open projects";
      heading.setAttribute("aria-label", heading.title);
      // The header represents saved membership, independent of the picker.
      // A pending or unavailable lookup cannot confirm an unassigned meeting.
      if (checking) delete heading.dataset.assigned;
      else heading.dataset.assigned = String(!!p);
      return ready;
    }
    function refresh(force = false) {
      const d = doc(),
        key = d ? d.id + "@" + d.startedAt : "-";
      if (reviewContext && d?.id === reviewContext.id) review.refresh();
      if (!force && key === bound) return;
      if (bound && key !== bound && reviewContext?.id !== d?.id) {
        if (review.hasDrafts()) review.refresh();
        else {
          review.clear();
          reviewContext = null;
        }
      }
      if (bound !== key && state) {
        // A new call can arrive while Overview still shows the last one.
        // Remove any pending confirmation tied to the old meeting only.
        const slot = ui("project-current-meeting");
        if (slot) {
          slot.replaceChildren();
          meetingCard(slot);
        }
        host.querySelector(".pj-notes")?.remove();
      }
      const n = ++lookup;
      bound = key;
      updateExit();
      paint(null, !!d);
      if (!d) return;
      assignmentReady = ask("project:state", { sessionId: d.id, compact: true })
        .then((s) => {
          if (
            n !== lookup ||
            doc()?.id !== d.id ||
            doc()?.startedAt !== d.startedAt
          )
            return;
          const p = s.projects.find((x) => x.id === s.meetingProject);
          if (
            p &&
            s.links.some(
              (l) =>
                l.projectId === p.id &&
                l.sessionId === d.id &&
                l.startedAt === d.startedAt,
            )
          ) {
            const binding = {
              projectId: p.id,
              sessionId: d.id,
              startedAt: d.startedAt,
              directoryRevision: s.revision,
              registryRevision: s.registryRevision,
            };
            return paint(
              p,
              false,
              p.archived
                ? null
                : {
                    name: p.name,
                    binding,
                    otherTitles: otherTitles.bind(null, binding, s.links),
                  },
            );
          } else {
            heading.dataset.assigned = "false";
            heading.title = S.isManualNote(d)
              ? "Open projects · This note is unassigned"
              : "Open projects · This meeting is unassigned";
          }
        })
        .catch(() => {
          if (n !== lookup) return;
          heading.textContent = "Check project";
          heading.title = "Check project assignment";
          heading.setAttribute("aria-label", heading.title);
        });
    }
    function projectContents() {
      const notes = state.meetings.filter(S.isManualNote).length;
      const meetings = state.meetings.length - notes;
      const missing = state.links.length - state.meetings.length;
      return [
        (meetings || !state.links.length) &&
          meetings + (meetings === 1 ? " meeting" : " meetings"),
        notes && notes + (notes === 1 ? " note" : " notes"),
        missing > 0 && missing + " unavailable",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    async function reload(id) {
      const token = epoch;
      const s = await ask("project:state", {
        projectId: id,
        sessionId: doc()?.id,
      });
      if (token !== epoch) return false;
      selected = s.projectId;
      const memberships = new Map(
        s.links.map((l) => [l.sessionId, l.startedAt]),
      );
      state = {
        ...s,
        meetings: o
          .meetings()
          .filter(
            (m) =>
              memberships.has(m.id) && memberships.get(m.id) === m.startedAt,
          ),
      };
      host.classList.toggle("pj-unselected", !selected);
      pick.parentElement.hidden = !s.projects.length;
      projectNav.hidden = !s.projects.length && !s.assignments.length;
      pick.replaceChildren();
      option(pick, "", "Choose a project");
      for (const p of s.projects)
        option(pick, p.id, p.name + (p.archived ? " · archived" : ""));
      pick.value = selected;
      const count = s.board?.actions.filter((i) =>
        C.states.slice(0, 3).includes(C.latest(i).status),
      ).length;
      ui("project-summary").textContent = selected
        ? projectContents() +
          " · " +
          count +
          (count === 1 ? " open action" : " open actions")
        : "";
      for (const id of ["prepare", "actions", "decisions", "search"])
        ui("project-" + id).disabled = !selected;
      ui("project-backup-open").disabled = !selected;
      ui("project-backup-open").hidden = !selected;
      ui("project-files-heading").textContent = selected
        ? "Project backup and restore"
        : "Restore from a backup";
      ui("project-fresh").textContent = selected
        ? ""
        : "Use a .mnproject file and its backup passphrase.";
      if (selected)
        void ask("project:freshness", { projectId: selected })
          .then((v) => {
            if (state === null || state.board !== s.board) return;
            ui("project-fresh").textContent = v.lastVerified
              ? "Last verified " +
                date(v.lastVerified) +
                (v.stale ? " · changes need a new backup." : ".")
              : "No verified file for this project yet.";
          })
          .catch(() => {
            if (state?.board === s.board)
              ui("project-fresh").textContent =
                "Check membership and original evidence before backing up.";
          });
      return true;
    }
    function focusProjectEntry() {
      (pick.parentElement.hidden ? ui("project-name") : pick)?.focus();
    }
    // Treat only the selected words as a manual proposal. Project creation
    // and task confirmation are separate writes. Neither assigns a meeting.
    const trackDialog = ui("track-dialog"),
      trackPick = ui("track-project"),
      trackName = ui("track-name"),
      trackWarning = ui("track-warning"),
      trackGo = ui("track-go"),
      trackCancel = ui("track-cancel");
    let pendingTrack = null,
      returningFromNote = null;
    function fromBrief() {
      return (
        returningFromNote &&
        doc()?.id === returningFromNote.id &&
        doc()?.startedAt === returningFromNote.startedAt
      );
    }
    function updateExit() {
      ui("project-exit").textContent = fromBrief()
        ? "Back to notes"
        : S.isManualNote(doc())
          ? "Back to note"
          : doc()
            ? "Back to meeting"
            : "Back to home";
    }
    const hasProjectEdits = () =>
      register.hasDrafts() || work.hasDrafts() || review.hasDrafts();
    function endTrack() {
      pendingTrack = null;
      trackDialog.close();
      trackPick.replaceChildren();
      trackName.value = trackWarning.textContent = "";
    }
    function trackFields() {
      const createNew = trackPick.value === "new";
      ui("track-new").hidden = !createNew;
      trackName.required = createNew;
      trackName.disabled = !createNew;
      const count = C.noteLines(pendingTrack?.text).length;
      ui("track-title").textContent = count
        ? "Where should these actions go?"
        : "Where should this action go?";
      trackGo.textContent =
        (createNew ? "Create project & review" : "Review") +
        (count ? " " + count + " actions" : " action");
      trackWarning.textContent = "";
    }
    trackPick.addEventListener("change", trackFields);
    trackCancel.addEventListener("click", endTrack);
    trackDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!trackCancel.disabled) endTrack();
    });
    async function reviewSelection(intent, project, automatic = false) {
      const expected = epoch + 1;
      if (
        !intent.current() ||
        hasProjectEdits() ||
        !(await open(project.id, "actions")) ||
        epoch !== expected ||
        host.hidden
      )
        return;
      const target = state.projects.find((p) => p.id === project.id);
      if (
        !intent.current() ||
        !target ||
        target.archived ||
        target.name !== project.name ||
        selected !== project.id ||
        (automatic &&
          (state.meetingProject !== selected ||
            !state.links.some(
              (l) =>
                l.sessionId === intent.id && l.startedAt === intent.startedAt,
            )))
      ) {
        report(
          "Your note or project changed. Select the words again. No action was saved.",
          true,
        );
        return;
      }
      returningFromNote = { id: intent.id, startedAt: intent.startedAt };
      updateExit();
      show("actions", { text: intent.text, fromNote: true });
    }
    async function trackSelection(text, currentSelection) {
      if (!text || !currentSelection() || trackDialog.open) return;
      if (hasProjectEdits()) {
        o.announce(
          "Finish the open project or review draft before tracking an action.",
          true,
        );
        return;
      }
      const d = doc(),
        token = epoch,
        startView = ui("brief-overview").closest("[data-view-panel]");
      const s = await ask("project:state", { sessionId: d.id, compact: true });
      if (
        token !== epoch ||
        !currentSelection() ||
        startView?.hidden ||
        !host.hidden ||
        trackDialog.open
      )
        return;
      const intent = {
        id: d.id,
        startedAt: d.startedAt,
        text,
        current: currentSelection,
        s,
      };
      const active = s.projects.filter((p) => !p.archived);
      const assigned = active.find((p) => p.id === s.meetingProject);
      if (
        assigned &&
        s.links.some((l) => l.sessionId === d.id && l.startedAt === d.startedAt)
      )
        return reviewSelection(intent, assigned, true);
      pendingTrack = intent;
      trackPick.replaceChildren();
      if (active.length) option(trackPick, "", "Choose a project");
      for (const p of active) {
        const repeated = active.some(
          (other) => p.id !== other.id && p.name === other.name,
        );
        option(
          trackPick,
          p.id,
          p.name + (repeated ? " · " + p.id.slice(0, 8) : ""),
        );
      }
      option(trackPick, "new", "New project…");
      trackName.value = "";
      trackPick.disabled = trackGo.disabled = trackCancel.disabled = false;
      trackFields();
      trackDialog.showModal();
      (active.length ? trackPick : trackName).focus();
    }
    ui("track-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const intent = pendingTrack;
      if (!intent || trackGo.disabled || !trackDialog.open) return;
      if (!intent.current() || hasProjectEdits()) {
        trackWarning.textContent =
          "The note or open draft changed. Cancel and select the words again.";
        return;
      }
      let project = intent.s.projects.find(
        (p) => p.id === trackPick.value && !p.archived,
      );
      const name = trackName.value.trim();
      const createNew = trackPick.value === "new";
      if (
        createNew &&
        (!name ||
          intent.s.projects.some(
            (p) => p.name.toLowerCase() === name.toLowerCase(),
          ))
      ) {
        trackWarning.textContent = name
          ? "That name is taken. Choose the existing project or use another name."
          : "Give this project a name.";
        trackName.focus();
        return;
      }
      if (!createNew && !project) return;
      trackPick.disabled =
        trackName.disabled =
        trackGo.disabled =
        trackCancel.disabled =
          true;
      try {
        if (createNew) {
          const result = await send("project:create", {
            name,
            registryRevision: intent.s.registryRevision,
          });
          project = { id: result.projectId, name };
        }
        if (intent !== pendingTrack || !trackDialog.open) return;
        endTrack();
        if (!intent.current()) {
          o.announce("Select the words again before tracking an action.", true);
          return;
        }
        await reviewSelection(intent, project);
      } catch {
        if (intent === pendingTrack) {
          trackPick.disabled = trackGo.disabled = trackCancel.disabled = false;
          trackName.disabled = !createNew;
          trackWarning.textContent =
            "Could not confirm the project. Cancel and check Projects before trying again.";
        }
      }
    });
    async function open(id = undefined, initialTab = "home", origin = null) {
      if (
        id === undefined &&
        work.hasDrafts() &&
        (host.hidden || initialTab === "work")
      ) {
        setView("projects");
        work.resume();
        return;
      }
      if (!register.leave() || !work.leave()) {
        pick.value = selected;
        return;
      }
      if (review.hasDrafts()) {
        pick.value = selected;
        report(
          "Finish or discard the unsaved meeting review before changing projects.",
          true,
        );
        return;
      }
      const first = host.hidden;
      returningFromNote = null;
      updateExit();
      epoch++;
      scan++;
      const token = epoch;
      if (first) focus = document.activeElement;
      if (!state) pick.parentElement.hidden = projectNav.hidden = true;
      ui("project-identity").hidden = true;
      setView("projects");
      register.clear();
      work.close();
      localProject.disabled = true;
      clearSearch = null;
      body.replaceChildren();
      for (const button of host.querySelectorAll("[data-project-tab]"))
        button.disabled = true;
      ui("project-files").hidden = true;
      pick.disabled = true;
      report("Reading saved projects…");
      try {
        await o.refresh();
        if (
          token !== epoch ||
          !(await reload(
            typeof id === "string" ? id : current?.id || selected || undefined,
          ))
        )
          return;
      } catch {
        if (token !== epoch) return;
        report(
          "Could not open this project. Retry to read the latest saved records.",
          true,
        );
        button(body, "Retry project", () => open(id, initialTab)).focus();
        return;
      }
      pick.disabled = false;
      localProject.disabled = false;
      for (const button of host.querySelectorAll("[data-project-tab]"))
        button.disabled =
          !selected &&
          !["home", "members", "work"].includes(button.dataset.projectTab);
      if (origin) {
        if (host.hidden || token !== epoch) return;
        if (
          doc()?.id !== origin.id ||
          doc()?.startedAt !== origin.startedAt ||
          state.meetingProject !== id ||
          selected !== id ||
          !state.links.some(
            (link) =>
              link.projectId === id &&
              link.sessionId === origin.id &&
              link.startedAt === origin.startedAt,
          ) ||
          !state.projects.some((p) => p.id === id && !p.archived)
        ) {
          setView("brief");
          refresh(true);
          o.announce(
            "The project changed. Check your notes before opening an agenda.",
            true,
          );
          return;
        }
        returningFromNote = origin;
        updateExit();
      }
      show(initialTab, origin ? { fromBrief: true } : null);
      // The all-actions view focuses its own heading and hides the picker.
      if (initialTab === "home") focusProjectEntry();
      return true;
    }
    function show(tab, seed = null) {
      scan++;
      work.close();
      host.classList.toggle("pj-all", tab === "work");
      localProject.setAttribute("aria-pressed", String(tab !== "work"));
      clearSearch = null;
      report("");
      register.clear();
      body.replaceChildren();
      body.className = "";
      ui("project-files").hidden = tab !== "home";
      ui("project-identity").hidden = tab !== "home" || !selected;
      for (const b of host.querySelectorAll("[data-project-tab]"))
        b.setAttribute("aria-pressed", String(b.dataset.projectTab === tab));
      if (tab === "home") home();
      else if (tab === "work") void work.open();
      else if (tab === "search") search(seed);
      else if (tab === "members") membership();
      else register.open(tab, seed);
      if (
        (tab === "home" || tab === "members") &&
        document.activeElement === document.body
      )
        host.querySelector('[data-project-tab][aria-pressed="true"]')?.focus();
    }
    function meetingCard(slot) {
      const p = state.projects.find((v) => v.id === selected);
      const item = doc();
      const d = item && { id: item.id, startedAt: item.startedAt };
      const meetingProject =
        (d &&
          state.assignments.find(
            (l) => l.sessionId === d.id && l.startedAt === d.startedAt,
          )?.projectId) ||
        "";
      if (
        d &&
        (selected ||
          meetingProject ||
          (item.provenance && state.projects.length))
      ) {
        const area = node(slot, "section", "", "pj-card pj-current");
        const note = S.isManualNote(item);
        node(
          area,
          "p",
          (note ? "This note · " : "This meeting · ") + when(d.startedAt),
          "pj-meta",
        );
        node(area, "h3", entryTitle(item)).dir = "auto";
        if (item.provenance)
          node(
            area,
            "p",
            "Combined archive. Assign the original meetings in Membership.",
          );
        else if (!meetingProject) node(area, "p", "Unassigned");
        else
          node(
            area,
            "p",
            "Assigned to " + projectName(meetingProject),
            "pj-assignment",
          );
        if (
          !item.provenance &&
          selected !== meetingProject &&
          (selected || meetingProject) &&
          !p?.archived
        ) {
          primary(
            button(
              area,
              selected ? "Assign to " + p.name : "Preview detaching",
              () => preview(area, [item], selected, localZone()),
              "project-use",
            ),
          );
        }
        if (meetingProject && meetingProject === selected) {
          // A task entered from a note is manual and has no transcript citation.
          button(area, note ? "Project actions" : "Meeting actions", () =>
            show("actions", note ? {} : { sessionId: d.id }),
          );
          const notes = item.annotations.filter((n) =>
            ["bookmark", "action"].includes(n.kind),
          );
          if (notes.length && !p?.archived) {
            const group = node(area, "details");
            node(
              group,
              "summary",
              "Review " + notes.length + " action flags and bookmarks",
            );
            muted(
              group,
              "Choose a flag or bookmark to review a proposed action. Nothing is confirmed yet.",
            );
            for (const n of notes.slice(-50).reverse()) {
              const t = item.captions.find((t) => t.id === n.turnIds[0]);
              const source = t ? C.citation(item, t.id) : null;
              const text = t ? S.resolvedText(item, t) : n.text;
              button(group, n.text, () =>
                show("actions", {
                  source,
                  text,
                }),
              );
            }
          }
        }
      }
    }
    function agendaSettings(parent, meetings) {
      if (!o.openAgendaSettings) return;
      // Prepare supplies linked summaries in newest-first order. A current
      // Brief may also belong to a live meeting outside the Library index.
      const active = doc();
      const here =
        active &&
        o.canUseBrief() &&
        state.links.some(
          (link) =>
            link.projectId === selected &&
            link.sessionId === active.id &&
            link.startedAt === active.startedAt,
        );
      const available = (m) =>
        !m.storageIssue && m.id !== active?.id && m.captureStatus === "ended";
      const target = here
        ? active
        : meetings.find((m) => available(m) && S.isManualNote(m)) ||
          meetings.find(available);
      if (!target)
        return muted(
          parent,
          state.links.length
            ? "Open a linked note and choose Project style to show the agenda automatically."
            : "To show this agenda automatically, create a project note in Overview or link one in Membership.",
        );
      if (!root.MinutesRegisterUI.canAppendAgenda(state.board, ""))
        return muted(
          parent,
          "Check project changes, references and repeated topics before showing this agenda automatically.",
        );
      const { id: sessionId, startedAt, title } = target;
      const { agenda, revision } = state.board;
      const box = node(parent, "div", "", "rg-agenda-row");
      const trigger = button(
        box,
        "Automatic agenda settings",
        async () => {
          if (trigger.ariaBusy === "true" || !trigger.isConnected) return;
          if (
            here &&
            (doc()?.id !== sessionId ||
              doc()?.startedAt !== startedAt ||
              doc()?.title !== title)
          ) {
            report("The open note changed. Reopen Prepare to check it.", true);
            return;
          }
          trigger.ariaBusy = "true";
          try {
            await openLinked({ sessionId, startedAt }, true, null, {
              trigger,
              title,
              agenda,
              revision,
            });
          } finally {
            trigger.removeAttribute("aria-busy");
          }
        },
        "project-agenda-settings",
      );
      const hint = muted(
        box,
        "Show this agenda above all linked notes or filter by title." +
          (here
            ? ""
            : " Opens “" + entryTitle(target) + "” · " + when(startedAt)),
      );
      hint.id = "project-agenda-settings-hint";
      trigger.setAttribute("aria-describedby", hint.id);
      return box;
    }
    function meetingNotes(parent) {
      const target = doc();
      const { agenda, revision } = state.board;
      if (
        !agenda.trim() ||
        !o.appendToBrief ||
        !o.briefOverview ||
        !target ||
        !o.canUseBrief?.()
      )
        return;
      const { id, startedAt, title } = target;
      const projectId = selected;
      const assigned = (s) =>
        s.projectId === projectId &&
        s.links.some(
          (l) =>
            l.projectId === projectId &&
            l.sessionId === id &&
            l.startedAt === startedAt,
        ) &&
        s.projects.some((p) => p.id === projectId && !p.archived);
      if (!assigned(state)) return;
      const box = node(parent, "div", "", "pj-notes rg-notes");
      const destination = entryTitle(target) + " · " + when(startedAt);
      const help =
        "Preview the saved agenda at the end of your notes for " +
        destination +
        ".";
      const run = button(box, "Use in notes", () => reviewNotes());
      const hint = muted(box, help);
      hint.id = "project-notes-destination";
      hint.setAttribute("role", "status");
      run.setAttribute("aria-describedby", hint.id);
      let preview;
      function reset(message = help) {
        preview?.remove();
        preview = null;
        run.hidden = hint.hidden = false;
        hint.textContent = message;
      }
      function cancel(message = help) {
        reset(message);
        run.focus();
      }
      // Check the assignment before showing private notes and again before
      // editing. Only the exact draft shown in this preview may be extended.
      async function reviewNotes(before = null, text = "") {
        if (register.hasDrafts() || box.ariaBusy === "true") return;
        const view = scan;
        const active = preview;
        box.ariaBusy = "true";
        try {
          const saved = await ask("project:state", {
            projectId,
            sessionId: id,
          });
          if (
            view !== scan ||
            active !== preview ||
            host.hidden ||
            !box.isConnected ||
            register.hasDrafts()
          )
            return;
          if (
            !assigned(saved) ||
            saved.board?.revision !== revision ||
            saved.board.agenda !== agenda ||
            doc()?.id !== id ||
            doc().startedAt !== startedAt ||
            doc().title !== title ||
            !o.canUseBrief()
          ) {
            cancel(
              "The meeting or agenda changed. Reopen the project to check it.",
            );
            return;
          }
          const existing = o.briefOverview(id, startedAt);
          if (
            typeof existing !== "string" ||
            (before !== null && existing !== before)
          ) {
            cancel(
              "Your notes changed. Preview the agenda again before adding it.",
            );
            return;
          }
          if (before === null) {
            run.hidden = hint.hidden = true;
            preview = node(box, "div", "", "rg-notes-preview");
            root.MinutesRegisterUI.previewInsertion(preview, {
              existing,
              agenda,
              destination,
              button,
              append: (value) => reviewNotes(existing, value),
              cancel: () => cancel(),
            });
          } else if (o.appendToBrief(id, startedAt, text)) reset();
          else
            cancel(
              "Nothing added. Check your notes for an existing copy or a save in progress.",
            );
        } catch {
          if (
            view === scan &&
            active === preview &&
            box.isConnected &&
            !host.hidden
          )
            cancel(
              "Could not check the meeting and agenda. Reopen the project and try again.",
            );
        } finally {
          box.ariaBusy = "false";
        }
      }
      return {
        button: run,
        preview: reviewNotes,
        setDirty(dirty) {
          if (run.disabled === dirty) return;
          run.disabled = dirty;
          reset(
            dirty
              ? "Save or reset the agenda before adding it to your notes."
              : help,
          );
        },
      };
    }
    function overview(project) {
      const board = state.board;
      const section = node(body, "section", "", "pj-card pj-next");
      if (project.archived) {
        node(section, "h3", "Archived project");
        node(
          section,
          "p",
          "History and sources are available. Unarchive to edit entries or assign notes and meetings.",
        );
      } else {
        node(section, "h3", "Next meeting");
        if (board.agenda) {
          const summary = node(section, "details");
          const topics = board.agenda
            .split("\n")
            .filter((s) => s.trim()).length;
          node(
            summary,
            "summary",
            "Saved agenda · " + topics + (topics === 1 ? " line" : " lines"),
          );
          node(summary, "p", board.agenda, "pj-snapshot");
        } else if (!board.actions.length && !board.decisions.length)
          node(section, "p", "Start with a template or write your own agenda.");
      }
      const actions = board.actions
        .map(C.latest)
        .filter((e) => C.states.slice(0, 3).includes(e.status));
      const decisions = board.decisions.map(C.latest);
      const dates = new Map(),
        now = Date.now();
      let overdue = 0;
      for (const e of actions) {
        if (!e.due) continue;
        if (!dates.has(e.zone)) dates.set(e.zone, C.day(now, e.zone));
        if (e.due < dates.get(e.zone)) overdue++;
      }
      const queue = node(section, "div", "", "pj-queue");
      for (const [label, tab, scope, count] of [
        ["Overdue", "actions", "overdue", overdue],
        [
          "Blocked",
          "actions",
          "blocked",
          actions.filter((e) => e.status === "blocked").length,
        ],
        [
          "Unassigned",
          "actions",
          "unassigned",
          actions.filter((e) => !e.owner).length,
        ],
        [
          "Disputed",
          "decisions",
          "disputed",
          decisions.filter((e) => e.status === "disputed").length,
        ],
      ]) {
        if (count)
          button(queue, label + " " + count, () => show(tab, { scope }));
      }
      if (!project.archived) {
        const prepare = button(
          section,
          board.agenda ? "Open agenda" : "Prepare agenda",
          () => show("prepare"),
        );
        const source = state;
        const agendaAt = externalRevision;
        const newNote = button(
          section,
          "New project note",
          () => {
            if (
              host.hidden ||
              !newNote.isConnected ||
              state !== source ||
              selected !== project.id ||
              pick.value !== selected ||
              project.archived
            )
              return;
            o.newProjectNote(
              {
                projectId: project.id,
                name: project.name,
                revision: source.revision,
                registryRevision: source.registryRevision,
                zone: localZone(),
              },
              agendaAt === externalRevision &&
                root.MinutesRegisterUI.canAppendAgenda(source.board, "")
                ? source.board.agenda
                : "",
            );
          },
          "project-new-note",
        );
        newNote.dataset.icon = "square-pen";
        newNote.setAttribute("aria-haspopup", "dialog");
        const notes = meetingNotes(section);
        if (!ui("project-use")) primary(notes?.button || prepare);
      }
      const recent = [...state.meetings]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 3);
      if (!recent.length) {
        if (!project.archived)
          button(section, "Choose notes and meetings", () => show("members"));
        return;
      }
      const history = node(body, "section", "", "pj-card pj-recent");
      const noteCount = recent.filter(S.isManualNote).length;
      node(
        history,
        "h3",
        noteCount === recent.length
          ? "Recent notes"
          : noteCount
            ? "Recent notes and meetings"
            : "Recent meetings",
      );
      for (const m of recent) {
        const note = S.isManualNote(m);
        const row = button(history, "", () => {
          if (!row.isConnected || host.hidden || selected !== project.id)
            return;
          if (note)
            return openLinked(
              { sessionId: m.id, startedAt: m.startedAt },
              note,
            );
          show("search", { sessionId: m.id });
        });
        row.classList.add("pj-meeting");
        node(row, "strong", entryTitle(m)).dir = "auto";
        node(
          row,
          "span",
          when(m.startedAt) +
            (note ? " · Open note" : " · Search this meeting"),
        );
      }
      button(history, "Search all project evidence", () => show("search"));
    }
    function home() {
      const p = state.projects.find((v) => v.id === selected);
      body.className = "pj-overview";
      const slot = node(body, "div");
      slot.id = "project-current-meeting";
      meetingCard(slot);
      if (p) overview(p);
      const area = node(body, "section", "", "pj-card pj-manage");
      const title = node(
        area,
        "h3",
        p ? "Manage projects" : "Create a project",
      );
      if (!p) {
        title.dataset.icon = "plus";
        node(
          area,
          "p",
          "Track actions and decisions across notes and meetings. You choose what to add.",
        ).id = "project-intro";
      }
      const form = node(area, "form", "", "pj-form");
      const name = node(group(form, "Project name"), "input");
      name.placeholder = p ? "Project name" : "e.g. Team planning";
      if (!p) name.setAttribute("aria-describedby", "project-intro");
      name.setAttribute("aria-label", "Project name");
      name.maxLength = 64;
      name.required = true;
      name.id = "project-name";
      const save = async (rename) => {
        if (!form.reportValidity()) return;
        if (!name.value.trim()) {
          name.focus();
          return;
        }
        const token = epoch,
          place = scan;
        const result = await send(
          rename ? "project:rename" : "project:create",
          {
            name: name.value,
            projectId: selected,
            registryRevision: state.registryRevision,
          },
        );
        if (
          epoch !== token ||
          scan !== place ||
          !(await reload(result.projectId))
        )
          return;
        refresh(true);
        show("home");
        report(
          rename
            ? "Project renamed."
            : "Project saved. Add notes and meetings in Membership.",
        );
        (ui("project-use") || pick).focus();
      };
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        void safe(save)(false);
      });
      const add = node(
        form,
        "button",
        "New project",
        "button " +
          (p || ui("project-use") ? "button-quiet" : "button-primary"),
      );
      add.type = "submit";
      add.id = "project-create";
      if (!p) return;
      button(form, "Rename", () => save(true));
      const tools = node(area, "div", "", "pj-tools");
      button(tools, "Project vocabulary", () => o.vocabulary(p.id));
      button(tools, p.archived ? "Unarchive" : "Archive", async () => {
        if (
          !root.confirm(
            (p.archived ? "Unarchive " : "Archive ") +
              p.name +
              "? All notes, meetings and register history stay in this vault. " +
              projectContents() +
              ". Archived projects are read-only in the register.",
          )
        )
          return;
        await send("project:archive", {
          projectId: p.id,
          expectedRevision: state.revision,
          archived: !p.archived,
        });
        await open(p.id);
      });
    }
    function membership() {
      const box = node(body, "section", "", "pj-card");
      node(box, "h2", "Choose notes and meetings");
      node(
        box,
        "p",
        "Assign up to 50 at a time. Combined archives stay separate. Changing membership does not change the audio or vocabulary used during capture.",
      );
      const fields = node(box, "div", "", "pj-fields");
      const destination = node(group(fields, "Destination"), "select");
      destination.setAttribute("aria-label", "Destination");
      option(destination, "", "Detach from project");
      for (const p of state.projects)
        if (!p.archived) option(destination, p.id, p.name);
      if (selected && !state.projects.find((p) => p.id === selected)?.archived)
        destination.value = selected;
      else {
        const placeholder = option(
          destination,
          "choose",
          "Choose a destination",
        );
        placeholder.disabled = true;
        destination.prepend(placeholder);
        destination.value = "choose";
      }
      const zone = node(group(fields, "Time zone"), "input");
      zone.value = localZone();
      zone.maxLength = 80;
      const query = node(group(fields, "Filter by title"), "input");
      query.type = "search";
      query.placeholder = "Note or meeting title";
      query.setAttribute("aria-label", "Filter membership list");
      const scope = node(group(fields, "Show"), "select");
      option(scope, "", "All notes and meetings");
      if (selected) option(scope, "current", "In this project");
      option(scope, "unassigned", "Unassigned");
      option(scope, "chosen", "Selected only");
      const tools = node(box, "div", "", "pj-tools");
      const chosen = new Map();
      const count = muted(tools, "0 chosen");
      count.setAttribute("role", "status");
      const review = primary(
        button(tools, "Preview changes", () =>
          preview(
            box,
            [...chosen.values()],
            destination.value,
            zone.value.trim(),
          ),
        ),
      );
      const clear = button(tools, "Clear selection", () => {
        chosen.clear();
        if (scope.value === "chosen") scope.value = "";
        update();
        draw();
        query.focus();
      });
      const list = node(box, "div", "", "pj-list pj-members");
      const assignments = new Map(
        state.assignments.map((l) => [l.sessionId, l]),
      );
      function membershipOf(m) {
        const link = assignments.get(m.id);
        return link?.startedAt === m.startedAt ? link.projectId : "";
      }
      function update() {
        scan++;
        box.querySelector(".pj-confirm")?.remove();
        count.textContent = chosen.size + " of 50 chosen";
        review.disabled = !chosen.size || destination.value === "choose";
        clear.hidden = !chosen.size;
      }
      const draw = () => {
        list.replaceChildren();
        const matches = o
          .meetings()
          .filter(
            (m) =>
              !m.provenance &&
              m.startedAt != null &&
              (scope.value !== "current" || membershipOf(m) === selected) &&
              (scope.value !== "unassigned" || !membershipOf(m)) &&
              (scope.value !== "chosen" || chosen.has(m.id)) &&
              fold(m.title).includes(fold(query.value)),
          )
          .sort((a, b) => b.startedAt - a.startedAt);
        let start = 0;
        function more() {
          for (const m of matches.slice(start, start + 40)) {
            const row = node(list, "label", "", "pj-member");
            const cb = node(row, "input");
            cb.type = "checkbox";
            cb.checked = chosen.has(m.id);
            const description = node(row, "span");
            node(description, "strong", entryTitle(m)).dir = "auto";
            node(
              description,
              "span",
              entryTime(m) + " · " + projectName(membershipOf(m)),
              "pj-meta",
            );
            cb.addEventListener("change", () => {
              if (cb.checked && chosen.size >= 50) {
                cb.checked = false;
                count.textContent =
                  "50 selected. Preview this selection first.";
                return;
              }
              if (cb.checked) chosen.set(m.id, m);
              else chosen.delete(m.id);
              update();
              if (scope.value === "chosen") {
                const index = Array.from(list.children).indexOf(row);
                draw();
                (
                  list.children.item(index)?.querySelector("input") || scope
                ).focus();
              }
            });
          }
          start += 40;
          if (matches.length > start) {
            const b = button(list, "Show more", () => {
              b.remove();
              const next = list.childElementCount;
              more();
              list.children.item(next)?.querySelector("input")?.focus();
            });
          }
        }
        more();
        if (!matches.length) node(list, "p", "No notes or meetings match.");
      };
      const fold = C.fold;
      update();
      draw();
      query.addEventListener("input", draw);
      scope.addEventListener("change", draw);
      zone.addEventListener("input", update);
      destination.addEventListener("change", update);
    }
    async function preview(area, docs, pid, zone) {
      const ticket = ++scan;
      const trigger = document.activeElement;
      if (!C.validZone(zone)) {
        report("Enter a time zone such as " + localZone() + ".", true);
        return;
      }
      area.querySelector(".pj-confirm")?.remove();
      const data = {
        meetings: docs.map((d) => ({
          sessionId: d.id,
          startedAt: d.startedAt,
        })),
        projectId: pid,
        zone,
      };
      const { changes, detached, proof } = await ask("project:preview", data);
      if (!area.isConnected || ticket !== scan) return;
      report("");
      const note = node(area, "section", "", "pj-confirm");
      const heading = node(
        note,
        "h3",
        pid ? "Review assignment" : "Review removal",
      );
      heading.tabIndex = -1;
      if (pid) muted(note, "Time zone · " + zone);
      const notes = new Set(docs.filter(S.isManualNote).map((d) => d.id));
      for (const c of changes) {
        const entry = node(note, "div", "", "pj-change");
        const manual = notes.has(c.sessionId);
        node(
          entry,
          "strong",
          c.title || (manual ? "Untitled note" : "Untitled meeting"),
        ).dir = "auto";
        muted(
          entry,
          when(c.startedAt) +
            " · " +
            (manual && !c.slides
              ? "Written note"
              : c.slides + (c.slides === 1 ? " slide" : " slides")),
        );
        node(
          entry,
          "p",
          projectName(c.from) + " → " + projectName(c.to),
          "pj-assignment",
        );
        if (
          (c.priorGallery && c.priorGallery !== pid) ||
          (c.priorAnalysis && c.priorAnalysis !== pid)
        )
          node(
            note,
            "strong",
            "This also moves previously linked slides or assistant history. Check the original project before continuing.",
          );
      }
      node(
        note,
        "p",
        "Reviews, slides, revisions and drafts move with each selection. Check drafts for previous project details. Register notes stay in the original project.",
      );
      node(
        note,
        detached ? "strong" : "p",
        detached
          ? detached +
              (detached === 1
                ? " prior citation will be detached."
                : " prior citations will be detached.")
          : "No citations will be detached.",
        detached ? "pj-caution" : "pj-meta",
      );
      const controls = node(note, "div", "", "pj-tools");
      const confirm = primary(
        button(
          controls,
          "Confirm membership",
          async () => {
            if (ticket !== scan || !note.isConnected || confirm.disabled)
              return;
            confirm.disabled = true;
            try {
              await send("project:assign", { ...data, proof });
            } finally {
              confirm.disabled = false;
            }
            if (ticket !== scan || !note.isConnected) return;
            refresh(true);
            o.refreshSlides();
            if (await open(pid)) report("Membership saved.");
          },
          "project-confirm",
        ),
      );
      button(controls, "Cancel", () => {
        if (confirm.disabled) return;
        note.remove();
        if (trigger instanceof HTMLElement && trigger.isConnected)
          trigger.focus();
      });
      heading.focus();
    }

    function meetingChooser(menu, before, meetings, changed) {
      // Imported meeting IDs are not reserved words. Keep the extra option
      // distinct even when an original is literally named "choose".
      let key = "choose";
      while (meetings.has(key)) key += "-";
      option(menu, key, "Choose meetings");
      const active = () => menu.value === key;
      const chosen = new Set();
      const picker = node(
        document.createDocumentFragment(),
        "details",
        "",
        "pj-chooser",
      );
      const summary = node(picker, "summary");
      const filter = node(picker, "input");
      filter.type = "search";
      filter.placeholder = "Filter by meeting title";
      filter.setAttribute("aria-label", "Filter by meeting title");
      const tools = node(picker, "div", "", "pj-tools");
      const select = button(tools, "Select shown", () => {
        for (const m of shown) chosen.add(m.id);
        changed();
        draw(0);
      });
      const bulk = button(tools, "", () => {
        for (const m of matches) chosen.add(m.id);
        changed();
        draw(0);
      });
      function bulkState() {
        bulk.hidden =
          only ||
          matches.length <= size ||
          matches.every((m) => chosen.has(m.id));
        bulk.textContent =
          "Select all " +
          matches.length +
          (C.fold(filter.value) ? " matching" : " meetings");
      }
      const review = button(tools, "Selected only", () => {
        only = !only;
        filter.value = "";
        start = 0;
        draw();
      });
      const clear = button(tools, "Clear selection", () => {
        chosen.clear();
        filter.value = "";
        start = 0;
        only = false;
        changed();
        draw();
        filter.focus();
      });
      const rows = node(picker, "div", "", "pj-list pj-members");
      rows.setAttribute("role", "group");
      rows.setAttribute("aria-label", "Meetings to search");
      const pager = node(picker, "div", "", "pj-tools");
      const previous = button(pager, "Previous", () => {
        start -= size;
        draw(0);
      });
      const position = muted(pager, "");
      position.setAttribute("role", "status");
      const next = button(pager, "Next", () => {
        start += size;
        draw(0);
      });
      const size = 6;
      let matches = [],
        shown = [],
        start = 0,
        only = false;
      function update() {
        if (!active()) {
          picker.remove();
          return;
        }
        if (!picker.isConnected) {
          before.before(picker);
          picker.open = true;
          draw();
        }
        summary.textContent =
          chosen.size + " of " + meetings.size + " selected";
        if (chosen.size) {
          const titles = Array.from(chosen)
            .slice(0, 2)
            .map((id) => meetings.get(id).title || "Untitled meeting");
          if (chosen.size > 2) titles.push("+" + (chosen.size - 2) + " more");
          node(summary, "span", titles.join(" · "), "pj-meta");
        }
        review.hidden = clear.hidden = !chosen.size;
        bulkState();
        select.hidden =
          shown.length < 2 || shown.every((m) => chosen.has(m.id));
      }
      function draw(focusAt = -1) {
        const term = C.fold(filter.value);
        matches = [...meetings.values()].filter(
          (m) =>
            (!only || chosen.has(m.id)) &&
            (!term || C.fold(m.title).includes(term)),
        );
        if (start >= matches.length) start = Math.max(0, start - size);
        bulkState();
        shown = matches.slice(start, start + size);
        rows.replaceChildren();
        for (const [index, m] of shown.entries()) {
          const row = node(rows, "label", "", "pj-member");
          const cb = node(row, "input");
          cb.type = "checkbox";
          cb.checked = chosen.has(m.id);
          const label = node(row, "span");
          node(label, "strong", m.title || "Untitled meeting").dir = "auto";
          node(label, "span", when(m.startedAt), "pj-meta");
          cb.addEventListener("change", () => {
            if (cb.checked) chosen.add(m.id);
            else chosen.delete(m.id);
            const redraw = only;
            if (!chosen.size) only = false;
            changed();
            if (redraw) draw(index);
          });
        }
        if (!shown.length) muted(rows, "No meetings match this title filter.");
        review.setAttribute("aria-pressed", String(only));
        select.hidden =
          shown.length < 2 || shown.every((m) => chosen.has(m.id));
        pager.hidden = matches.length <= size;
        previous.hidden = !start;
        next.hidden = start + size >= matches.length;
        position.textContent = `${start + 1}–${start + shown.length} of ${matches.length}`;
        if (focusAt >= 0)
          (
            rows.children
              .item(Math.min(focusAt, shown.length - 1))
              ?.querySelector("input") || filter
          ).focus();
      }
      // Filtering titles does not change the set being searched. Only a
      // checkbox or an explicit bulk choice invalidates the scan.
      picker.addEventListener("input", (e) => e.stopPropagation());
      filter.addEventListener("input", () => {
        start = 0;
        draw();
      });
      filter.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        rows.querySelector("input")?.focus();
      });
      return {
        active,
        choose() {
          menu.value = key;
          changed();
          picker.open = true;
          filter.focus();
        },
        picker,
        update,
        chosen,
        includes: (link) =>
          chosen.has(link.sessionId) &&
          meetings.get(link.sessionId)?.startedAt === link.startedAt,
      };
    }

    function search(seed) {
      const workspace = node(body, "div", "", "pj-search");
      const box = node(workspace, "section", "", "pj-card");
      node(box, "h2", "Search project evidence");
      const archived = !!state.projects.find((p) => p.id === selected)
        ?.archived;
      const form = node(box, "form", "", "pj-search-form");
      const q = node(form, "input");
      q.type = "search";
      q.id = "project-query";
      q.placeholder = "Words, speaker, number or question";
      q.maxLength = 300;
      q.setAttribute("aria-label", "Search words or question");
      const fields = node(form, "div", "", "pj-fields");
      const type = node(group(fields, "Evidence type"), "select");
      type.setAttribute("aria-label", "Evidence type");
      const types = new Map([
        ["", "All evidence"],
        ["remark", "Transcript"],
        ["note", "Notes"],
        ["term", "Vocabulary"],
        ["review", "Approved findings"],
        ["slide", "Slides"],
        ["actions", "Actions"],
        ["decisions", "Decisions"],
      ]);
      for (const [key, label] of types) option(type, key, label);
      const meeting = node(group(fields, "Meeting"), "select");
      meeting.setAttribute("aria-label", "Search meeting");
      option(meeting, "", "All assigned meetings");
      const meetings = new Map();
      for (const m of [...state.meetings].sort(
        (a, b) => b.startedAt - a.startedAt,
      ))
        meetings.set(m.id, m);
      const options = node(form, "details");
      const subset = meetingChooser(meeting, options, meetings, () =>
        parametersChanged(true),
      );
      for (const m of meetings.values()) {
        option(meeting, m.id, when(m.startedAt) + " · " + m.title);
      }
      if (seed?.sessionId && meetings.has(seed.sessionId))
        meeting.value = seed.sessionId;
      node(options, "summary", "Dates and order");
      const range = node(options, "div", "", "pj-fields");
      const from = node(group(range, "Meetings from"), "input");
      const to = node(group(range, "Through"), "input");
      from.type = to.type = "date";
      const order = node(group(range, "Meeting order"), "select");
      option(order, "desc", "Newest first");
      option(order, "asc", "Oldest first");
      muted(
        options,
        "Dates use your local time. A meeting or date filter leaves out project-wide records.",
      );
      button(options, "Clear dates", () => {
        from.value = to.value = "";
        parametersChanged(subset.active());
        from.focus();
      });
      const scope = muted(form, "");
      scope.setAttribute("role", "status");
      function setScope(parts) {
        const text = parts.filter(Boolean).join(" · ");
        if (scope.textContent !== text) scope.textContent = text;
      }
      const actions = node(form, "div", "", "pj-tools");
      const find = node(
        actions,
        "button",
        "Search evidence",
        "button button-primary",
      );
      find.type = "submit";
      find.id = "project-find";
      const compareChosen = button(
        actions,
        "Compare meetings",
        () => start(true),
        "project-compare",
      );
      compareChosen.hidden = meetings.size < 2;
      let grid = null,
        pendingRead = null;
      const cancel = button(actions, "Cancel search", () => {
        scan++;
        cancel.disabled = true;
        if (grid) {
          const retry = grid.retry;
          clearSearch();
          report(
            "Comparison stopped. Run it again to check the selected meetings.",
          );
          retry();
          return;
        }
        coverage("Search stopped. Results are incomplete.");
        report("Search stopped. Results are incomplete.");
        find.focus();
      });
      cancel.disabled = true;
      const topicForm = node(form, "details", "", "pj-topic-form");
      node(topicForm, "summary", "Compare by topic");
      const topicWords = node(
        group(topicForm, "One keyword or phrase per line"),
        "textarea",
      );
      topicWords.id = "project-topics";
      topicWords.placeholder = "Onboarding\nPrice\nSupport";
      topicWords.rows = 3;
      topicWords.maxLength = 512;
      topicWords.spellcheck = false;
      topicWords.autocomplete = "off";
      const topicHelp = muted(
        topicForm,
        "Up to 4 topics, 80 characters each. Searches current transcript wording, including corrections. Uses the selected meetings and dates only.",
      );
      topicHelp.id = "project-topic-help";
      const topicError = muted(topicForm, "");
      topicError.id = "project-topic-error";
      topicError.setAttribute("role", "alert");
      topicError.classList.add("pj-caution");
      topicError.hidden = true;
      topicWords.setAttribute(
        "aria-describedby",
        topicHelp.id + " " + topicError.id,
      );
      topicWords.addEventListener("input", () => {
        topicError.hidden = true;
        topicError.textContent = "";
        topicWords.removeAttribute("aria-invalid");
      });
      const topicValues = () =>
        topicWords.value
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
      const validTopics = (topics) =>
        topics.length > 0 &&
        topics.length <= 4 &&
        topics.every((term) => C.text(term, 80, true) && C.fold(term)) &&
        new Set(topics.map(C.fold)).size === topics.length;
      const topicActions = node(topicForm, "div", "", "pj-tools");
      const compareTopics = button(topicActions, "Compare topics", () => {
        const topics = topicValues();
        if (!validTopics(topics)) {
          topicWords.setAttribute("aria-invalid", "true");
          topicError.hidden = false;
          topicError.textContent =
            "Enter 1–4 different topics of up to 80 characters each.";
          topicWords.focus();
          return;
        }
        return start(true, 0, topics);
      });
      const suggest = button(topicActions, "Suggest topics", suggestTopics);
      const suggestions = node(topicForm, "div", "", "pj-suggestions");
      suggestions.id = "project-suggestions";
      suggest.setAttribute("aria-controls", suggestions.id);
      suggestions.addEventListener("input", (e) => e.stopPropagation());
      function clearSuggestions() {
        suggestions.replaceChildren();
        suggestions.hidden = true;
        suggestions.removeAttribute("aria-busy");
        suggest.setAttribute("aria-expanded", "false");
        suggest.textContent = "Suggest topics";
      }
      const locations = node(box, "details", "", "pj-locations");
      const mentions = node(box, "section", "", "pj-mentions");
      mentions.id = "project-mentions";
      mentions.setAttribute("aria-labelledby", "project-mentions-title");
      const dated = [];
      let dateOrigin = null,
        dateSpeaker = null,
        dateSpan = false;
      const pairing = node(box, "div", "", "pj-tools pj-matches");
      button(
        pairing,
        "Compare first pair",
        () => showPair(0),
        "project-compare-meetings",
      );
      const pairHint = muted(pairing, "");
      const latest = node(workspace, "section", "", "pj-card pj-latest");
      const latestTitle = node(latest, "h3", "Latest transcript match");
      const latestBody = node(latest, "div", "", "pj-latest-body");
      const latestActions = node(latest, "div", "", "pj-tools");
      const compareRecent = button(latestActions, "Compare last mentions", () =>
        showPair(timeline.length - 2, { recent: true }),
      );
      const latestHint = muted(latest, "");
      let latestGroup = null;
      let limit = "";
      let comparisonLimit = "";
      function coverage(message, paged = false) {
        limit = message;
        // The latest hit spans pages. The comparison and dates only use
        // the current page plus one neighboring group, even after a full scan.
        comparisonLimit = limit || (paged ? "Loaded excerpts only." : "");
        latestTitle.textContent = limit
          ? "Latest loaded transcript match"
          : "Latest transcript match";
        latestHint.textContent = [
          limit,
          "Matches can include a speaker name or meeting date.",
        ]
          .filter(Boolean)
          .join(" ");
        renderMentions();
        updatePairs();
      }
      const compare = node(workspace, "section", "", "pj-card pj-compare");
      const results = node(workspace, "div", "", "pj-list");
      const selectedHits = new Map();
      const compareButtons = new Map();
      const timeline = [];
      let pairAt = -1;
      const nav = node(compare, "div", "", "pj-tools pj-matches");
      const earlier = button(nav, "Previous pair", () => showPair(pairAt - 1));
      const position = muted(nav, "");
      const later = button(nav, "Next pair", () => showPair(pairAt + 1));
      const keyOf = ({ value, link }) =>
        JSON.stringify([
          link?.sessionId,
          link?.startedAt,
          value.type,
          value.source?.turnId,
          value.source?.slideId,
          value.itemId,
          value.at,
          value.text,
        ]);
      function clearPage() {
        clearSuggestions();
        if (grid) selectedHits.clear();
        grid = null;
        cancel.textContent = "Cancel search";
        results.replaceChildren();
        locations.replaceChildren();
        locations.hidden = true;
        mentions.replaceChildren();
        mentions.hidden = true;
        dated.length = 0;
        dateOrigin = dateSpeaker = null;
        dateSpan = false;
        latestBody.replaceChildren();
        latestActions.replaceChildren();
        latestGroup = null;
        compareRecent.hidden = true;
        latest.hidden = true;
        compareButtons.clear();
        timeline.length = 0;
        if (pairAt !== -1) selectedHits.clear();
        pairAt = -1;
        pairing.hidden = true;
        if (!selectedHits.size) {
          compare.replaceChildren();
          compare.hidden = true;
        }
      }
      clearSearch = () => {
        selectedHits.clear();
        clearPage();
        cancel.disabled = true;
      };
      function matchingLinks() {
        const begin =
          from.value && new Date(from.value + "T00:00:00").getTime();
        const end = to.value && new Date(to.value + "T23:59:59.999").getTime();
        const chosen = subset.active();
        return state.links.filter(
          (l) =>
            (chosen
              ? subset.includes(l)
              : !meeting.value || l.sessionId === meeting.value) &&
            (!from.value || l.startedAt >= begin) &&
            (!to.value || l.startedAt <= end),
        );
      }
      function parametersChanged(scopeChanged = false) {
        scan++;
        // A manually pinned quote may survive a new query, but cannot cross
        // into or out of an explicitly chosen set of meetings.
        if (scopeChanged) selectedHits.clear();
        cancel.disabled = true;
        clearPage();
        report("");
        subset.update();
        topicForm.hidden = !subset.active() || meetings.size < 2;
        find.disabled = false;
        const dates = [
          from.value && "From " + from.value,
          to.value && "Through " + to.value,
        ].filter(Boolean);
        if (subset.active()) {
          const size = subset.chosen.size;
          const included = dates.length ? matchingLinks().length : size;
          find.disabled = !included;
          setScope([
            !size
              ? "Choose at least one meeting"
              : dates.length
                ? included + " of " + size + " selected in range"
                : size +
                  (size === 1 ? " meeting selected" : " meetings selected"),
            ...dates,
            order.value === "asc" ? "Oldest first" : "",
            "Project-wide records excluded",
          ]);
          return;
        }
        setScope([
          ...dates,
          order.value === "asc" ? "Oldest first" : "",
          meeting.value
            ? "Selected meeting only"
            : dates.length
              ? "Assigned meetings only"
              : "Assigned meetings and project records",
          "Local text search",
        ]);
      }
      form.addEventListener("input", ({ target }) => {
        const changingSet =
          target === meeting
            ? subset.active() || subset.picker.isConnected
            : subset.active() && (target === from || target === to);
        parametersChanged(changingSet || target === topicWords);
      });
      parametersChanged();
      function passage(card, record, view = describePassages([record])[0]) {
        const { value, link, title } = record;
        const source = node(card, "div", "", "pj-source");
        if (link) {
          const label = node(
            source,
            "p",
            (S.isManualNote(meetings.get(link.sessionId))
              ? "Written note"
              : view.meeting) + " · ",
            "pj-meeting-date",
          );
          node(label, "time", date(link.startedAt)).dateTime = new Date(
            link.startedAt,
          ).toISOString();
        }
        node(
          source,
          "strong",
          link ? title : "Project history",
          "pj-result-title",
        );
        const at = value.at;
        muted(
          source,
          [
            types.get(value.type),
            value.speaker,
            value.reviewed && "Reviewed wording",
            at == null
              ? ""
              : link && date(at) === date(link.startedAt)
                ? new Date(at).toLocaleTimeString()
                : when(at),
          ]
            .filter(Boolean)
            .join(" · "),
        );
        const copy = node(card, "div", "", "pj-copy");
        const quote = node(copy, "blockquote");
        quote.dir = "auto";
        for (const part of view.parts) {
          const target = part.changed ? node(quote, view.tag) : quote;
          if (part.match) node(target, "mark", part.text);
          else target.append(part.text);
        }
        if (view.dates.length) {
          const line = muted(
            copy,
            view.dates.length === 1
              ? "Date mentioned · "
              : "Dates mentioned · ",
          );
          node(line, "strong", quotedDates(view.dates));
        }
      }
      function evidenceButtons(parent, { value, link }) {
        const comparison = grid;
        if (value.source)
          button(parent, "Open evidence", () =>
            comparison
              ? comparison.open(value.source)
              : openSource(value.source),
          );
        else if (value.itemId)
          button(parent, "Open register entry", () =>
            show(value.type, { id: value.itemId, inspect: true }),
          );
        else if (link) {
          const note = S.isManualNote(meetings.get(link.sessionId));
          button(parent, note ? "Open note" : "Open meeting", () =>
            openLinked(link, note, comparison),
          );
        }
      }
      function updateCompareButton(b, key) {
        const included = selectedHits.has(key);
        b.setAttribute("aria-pressed", String(included));
        b.textContent = included ? "Selected" : "Compare";
        b.disabled = !included && selectedHits.size === 2;
      }
      function matchAt(group, index = group.cursor) {
        const { link, title, query, hits } = group;
        return { value: hits[index], link, title, query, group, index };
      }
      function lastRemark(group) {
        let index = -1;
        group.hits.forEach((hit, i) => {
          if (
            hit.type === "remark" &&
            hit.source?.turnId &&
            (index === -1 || hit.at > group.hits[index].at)
          )
            index = i;
        });
        return index;
      }
      function dateHistory(slot, rows) {
        slot.replaceChildren();
        const disclosure = node(slot, "details");
        const summary = node(disclosure, "summary", "Draft date history");
        const pid = selected,
          ticket = scan;
        function close() {
          disclosure.open = false;
          summary.focus();
        }
        disclosure.addEventListener("keydown", (event) => {
          if (event.key !== "Escape" || !disclosure.open) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        });
        disclosure.addEventListener("toggle", safe(openDraft));
        async function openDraft() {
          if (!disclosure.open || !disclosure.isConnected) return;
          const draft = node(disclosure, "div", "", "pj-date-draft");
          const current = () =>
            ticket === scan &&
            pid === selected &&
            disclosure.open &&
            draft.isConnected &&
            !draft.closest("[hidden], [inert]");
          // A source visit can leave search mounted behind the transcript.
          // Retire the controls and any pending copy even on a temporary exit.
          const watch = new MutationObserver(discardIfClosed);
          function discardIfClosed() {
            if (current()) return false;
            watch.disconnect();
            draft.remove();
            disclosure.open = false;
            return true;
          }
          if (discardIfClosed()) return;
          watch.observe(disclosure, { attributeFilter: ["open"] });
          watch.observe(slot, { childList: true });
          watch.observe(mentions, {
            childList: true,
            attributeFilter: ["hidden"],
          });
          watch.observe(body, { childList: true });
          watch.observe(host, { attributeFilter: ["hidden"] });
          watch.observe(ui("workspace"), {
            attributeFilter: ["hidden", "inert"],
          });

          // Keep both ends of the filtered window. A turn might name
          // several alternatives, each needing its own independent label.
          const ordered = rows
            .map(({ quote }) => quote)
            .sort((a, b) => a.record.value.at - b.record.value.at);
          const candidates =
            ordered.length <= 12
              ? ordered
              : ordered.slice(0, 6).concat(ordered.slice(-6));
          const refs = new Map();
          let remaining = 24;
          const entries = candidates.filter(({ record, dates }) => {
            const { value, title } = record;
            // Search can also stop at 349 to avoid splitting a surrogate.
            // Omit a whole quote if we cannot present it faithfully.
            if (
              value.text.length >= 349 ||
              !C.text(title, 240, true) ||
              !C.text(value.speaker, 160) ||
              /[\p{Cs}\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(
                title + value.speaker + value.text,
              ) ||
              dates.length > remaining
            )
              return false;
            remaining -= dates.length;
            return true;
          });
          const feedback = muted(draft, "");
          feedback.setAttribute("role", "status");
          if (!entries.length) {
            feedback.textContent =
              "No quotes fit this draft. Check the original wording and names in the results.";
            return;
          }
          async function verify() {
            if (!current()) return false;
            try {
              for (const { record } of entries) {
                const { link, value } = record;
                const { sessionId, startedAt } = link;
                const revision = meetings.get(sessionId)?.revision;
                C.changed(
                  C.sourceValid(value.source) &&
                    !value.source.slideId &&
                    value.source.sessionId === sessionId &&
                    value.source.startedAt === startedAt &&
                    value.source.sourceRevision === revision,
                );
                refs.set(sessionId, { sessionId, startedAt, revision });
              }
              const saved = await request(current, "project:search-check", {
                projectId: pid,
                kind: "remark",
                meetings: [...refs.values()],
              });
              if (!current()) return false;
              C.changed(saved.current === true);
              return true;
            } catch {
              if (current()) {
                scan++;
                clearSearch();
                report(
                  "Could not verify the saved quotes. Reopen the project and search again.",
                  true,
                );
                find.focus();
              }
              return false;
            }
          }
          feedback.textContent = "Checking saved quotes…";
          if (!(await verify()) || !current()) return;
          feedback.textContent = "";
          const heading = [
            "Draft date history · Oldest first · " + localZone(),
            "Recognized dates in loaded transcript matches only. Labels are the reviewer's interpretation.",
            dateSpeaker !== null &&
              "Filtered by speaker name. Names can be shared.",
            comparisonLimit,
            ordered.length > 12 &&
              "Only the first and last six quotes were considered.",
            entries.length < candidates.length &&
              "Some quotes were excluded for length, formatting or the 24-date limit.",
            entries.length < ordered.length &&
              entries.length + " of " + ordered.length + " quotes included.",
          ]
            .filter(Boolean)
            .join("\n");
          const editor = node(draft, "div", "", "pj-date-editor");
          node(editor, "p", heading, "pj-date-scope");
          muted(
            editor,
            "Label dates if you wish. Leaving this draft or changing the search clears your labels.",
          );
          const lines = entries.map(({ record, dates }, i) => {
            const { title, value } = record;
            const source = [
              i + 1 + ". " + title,
              date(value.at),
              new Date(value.at).toLocaleTimeString(),
            ].join(" · ");
            const quote =
              (value.speaker || "Unknown speaker") + " · “" + value.text + "”";
            const row = node(editor, "div", "", "pj-date-entry");
            const context = node(row, "div");
            context.id = "project-date-quote-" + i;
            muted(context, source);
            node(context, "p", quote).dir = "auto";
            const labels = dates.map((term) => {
              const field = node(row, "label", "", "pj-date-choice");
              const words = "“" + term + "”";
              node(field, "strong", words);
              const select = node(field, "select");
              select.setAttribute(
                "aria-label",
                "Status for " + words + " in quote " + (i + 1),
              );
              select.setAttribute("aria-describedby", context.id);
              for (const status of [
                "Unreviewed",
                "Suggested",
                "Agreed",
                "Declined",
                "Unclear",
              ])
                option(select, status, status);
              return { words, select };
            });
            return { at: value.at, source, quote, labels, context };
          });
          const actions = node(editor, "div", "", "pj-tools");
          button(actions, "Preview copy", () => {
            if (!current() || editor.hidden) return;
            // Build the exact text once. Each jump points to the label's own
            // node, even if the same words also occur in other quotes.
            const proof = document.createElement("pre");
            proof.append(heading);
            const agreed = new Map();
            lines.forEach(({ at, source, quote, labels, context }, i) => {
              proof.append("\n\n", source, "\n", quote);
              labels.forEach(({ words, select }, j) => {
                proof.append("\n");
                const line = words + " — " + select.value;
                if (select.value !== "Agreed") {
                  proof.append(line);
                  return;
                }
                const target = node(proof, "span", line);
                target.id = "project-date-mark-" + i + "-" + j;
                target.tabIndex = -1;
                target.setAttribute("role", "group");
                target.setAttribute(
                  "aria-label",
                  "Quote " + (i + 1) + " · " + line,
                );
                target.setAttribute("aria-describedby", context.id);
                if (!agreed.has(at)) agreed.set(at, []);
                agreed.get(at).push({ words, select, target, number: i + 1 });
              });
            });
            const text = proof.textContent;
            if (text.length > 16000) {
              feedback.textContent = "Draft too long. Narrow your search.";
              return;
            }
            editor.hidden = true;
            const review = node(draft, "div", "", "pj-date-review");
            let editTarget = editor.querySelector("select");
            if (agreed.size) {
              const jumps = node(review, "div", "", "pj-tools pj-date-agreed");
              jumps.id = "project-date-agreed";
              muted(
                jumps,
                "Your “Agreed” marks · Loaded quotes only, in spoken order.",
              );
              // Entries are oldest first. A tie has no earlier or later mark.
              const groups = [...agreed.values()].slice(-2);
              groups.forEach((marks, index) => {
                const rank =
                  index === groups.length - 1 ? "Latest" : "Previous";
                let links = jumps;
                if (marks.length > 1) {
                  const same = marks[0].number === marks.at(-1).number;
                  const list = node(jumps, "details");
                  node(
                    list,
                    "summary",
                    rank +
                      " · " +
                      marks.length +
                      " marks " +
                      (same
                        ? "in quote " + marks[0].number
                        : "at the same time"),
                  );
                  list.open = marks.length === 2;
                  links = node(list, "div", "", "pj-tools");
                }
                for (const { words, select, target, number } of marks) {
                  const label = words + " · quote " + number;
                  const jump = button(
                    links,
                    marks.length === 1 ? rank + " · " + label : label,
                    () => {
                      if (
                        !current() ||
                        !review.isConnected ||
                        proof.textContent !== text
                      )
                        return;
                      editTarget = select;
                      target.focus({ preventScroll: true });
                      target.scrollIntoView({ block: "center" });
                    },
                  );
                  jump.setAttribute("aria-controls", target.id);
                  jump.setAttribute(
                    "aria-label",
                    "Go to " + rank + " · " + label,
                  );
                }
              });
            }
            const warning = muted(
              review,
              "Copy places this exact text on your clipboard, unencrypted.",
            );
            warning.id = "project-date-warning";
            review.append(proof);
            proof.tabIndex = 0;
            proof.setAttribute(
              "aria-describedby",
              warning.id + (agreed.size ? " project-date-agreed" : ""),
            );
            const tools = node(review, "div", "", "pj-tools");
            const copy = button(tools, "Copy date history", async (event) => {
              if (
                !event.isTrusted ||
                !current() ||
                !copy.isConnected ||
                copy.hasAttribute("aria-disabled")
              )
                return;
              copy.setAttribute("aria-disabled", "true");
              feedback.textContent = "Checking saved quotes…";
              try {
                if (
                  !(await verify()) ||
                  !current() ||
                  !copy.isConnected ||
                  proof.textContent !== text
                )
                  return;
                await navigator.clipboard.writeText(text);
                if (current() && copy.isConnected)
                  feedback.textContent = "Date history copied.";
              } catch {
                if (current() && copy.isConnected)
                  feedback.textContent =
                    "Could not copy. Check clipboard access and try again.";
              } finally {
                copy.removeAttribute("aria-disabled");
              }
            });
            copy.setAttribute("aria-describedby", warning.id);
            button(tools, "Edit labels", () => {
              if (!current() || !review.isConnected) return;
              review.remove();
              feedback.textContent = "";
              editor.hidden = false;
              editTarget.focus();
            });
            button(tools, "Close", close);
            draft.append(feedback);
            proof.focus();
          });
          button(actions, "Close", close);
        }
      }
      function dateJumps(trend, times, showAll) {
        trend.replaceChildren();
        trend.hidden =
          !times.length || (times.length === 1 && times[0].length < 2);
        if (trend.hidden) return;
        const ticket = scan,
          pid = selected;
        const current = (control) =>
          ticket === scan &&
          pid === selected &&
          !selectedHits.size &&
          control.isConnected &&
          !control.closest("[hidden], [inert]");
        const links = node(trend, "div");
        links.id = "project-date-summary";
        links.setAttribute("role", "group");
        links.setAttribute(
          "aria-label",
          "Jump to dated quotes in spoken order",
        );
        function jump(rank, group) {
          const { dates, text } = group[0];
          const words =
            group.length > 1
              ? group.length + " quotes at the same time"
              : quotedDates(dates.slice(0, 2)) +
                (dates.length > 2 ? " +" + (dates.length - 2) : "");
          const go = button(links, "", () => {
            if (!current(go)) return;
            if (group.some(({ row }) => row.parentElement.hidden)) showAll();
            for (const { row } of group) row.open = true;
            text.focus({ preventScroll: true });
            text.scrollIntoView({ block: "center" });
          });
          node(go, "span", rank, "pj-meta");
          node(go, "strong", words);
          go.setAttribute("aria-label", "Go to " + rank + " · " + words);
          go.setAttribute(
            "aria-controls",
            group.map((item) => item.text.id).join(" "),
          );
          for (const { row } of group)
            row.addEventListener("keydown", (event) => {
              if (event.key !== "Escape" || !row.open || !current(go)) return;
              event.preventDefault();
              event.stopPropagation();
              row.open = false;
              go.focus();
            });
        }
        const first = times[0],
          latest = times.at(-1);
        if (times.length === 1) return jump("Latest", latest);
        if (times.length > 2) jump("First", first);
        jump("Previous", times.at(-2));
        jump("Latest", latest);

        // Never pick a winner among tied quotes or compare a meeting to itself.
        if (
          first.length !== 1 ||
          latest.length !== 1 ||
          first[0].record.group === latest[0].record.group
        )
          return;
        const link = button(trend, "Compare first & latest", () => {
          if (!current(link)) return;
          dateOrigin = link;
          dateSpan = true;
          pairAt = 0;
          for (const { record } of [first[0], latest[0]])
            selectedHits.set(keyOf(record), record);
          renderComparison(true);
        });
        link.setAttribute("aria-describedby", links.id);
      }
      function renderMentions() {
        // Reuse the comparison window, including its one neighboring meeting.
        // Never accumulate a second history as the user pages through results.
        if (!timeline.length) return;
        const all = [],
          voices = new Set();
        for (const group of timeline) {
          const quotes = [];
          for (let i = 0; i < group.hits.length; i++) {
            const record = matchAt(group, i);
            const dates = mentionedDates(record);
            if (dates.length) quotes.push({ record, dates });
          }
          if (!quotes.length) continue;
          quotes.sort((a, b) => a.record.value.at - b.record.value.at);
          for (const { record } of quotes)
            voices.add(record.value.speaker || "");
          all.push({ group, quotes });
        }
        if (!all.length || (all.length === 1 && all[0].quotes.length < 2))
          return;
        const header = node(mentions, "div", "", "pj-tools");
        node(header, "h3", "Dates mentioned").id = "project-mentions-title";
        const names = [...voices].sort((a, b) => a.localeCompare(b));
        if (names.length > 1) {
          const filter = node(mentions, "select");
          filter.id = "project-mentions-speaker";
          filter.setAttribute(
            "aria-label",
            "Filter date mentions by speaker name",
          );
          option(filter, "", "All speakers");
          names.forEach((name, i) =>
            option(filter, String(i), name || "Unknown speaker"),
          );
          filter.addEventListener("change", () => {
            dateSpeaker =
              filter.value === "" ? null : names[Number(filter.value)];
            paintDates();
          });
        }
        const count = muted(mentions, "");
        count.setAttribute("role", "status");
        if (comparisonLimit)
          muted(mentions, comparisonLimit).classList.add("pj-caution");
        const notice = muted(mentions, "");
        const trend = node(mentions, "div", "", "pj-date-jump");
        const history = node(mentions, "div", "", "pj-date-history");
        const list = node(mentions, "ol", "", "pj-mention-list");
        list.id = "project-mention-list";
        paintDates();
        function paintDates() {
          list.replaceChildren();
          header.querySelector("button")?.remove();
          dated.length = 0;
          for (const { group, quotes } of all) {
            const found =
              dateSpeaker === null
                ? quotes
                : quotes.filter(
                    ({ record }) =>
                      (record.value.speaker || "") === dateSpeaker,
                  );
            if (found.length)
              dated.push({ group, quotes: found, last: found.at(-1) });
          }
          notice.textContent =
            (dateSpeaker === null ? "" : "Names can be shared. ") +
            "Dates may be tentative or rejected. Gaps can hide later quotes.";
          const total = dated.reduce((n, entry) => n + entry.quotes.length, 0);
          const newestFirst = order.value === "desc";
          const preview = new Set(
            (newestFirst ? dated.slice(-4) : dated.slice(0, 4)).map(
              (e) => e.last,
            ),
          );
          const extra = [];
          const rows = dated.flatMap(({ quotes }, index) =>
            quotes.map((quote) => ({ index, quote })),
          );
          // Meeting starts can overlap. Rank the quotes by their own times.
          rows.sort(
            (a, b) => a.quote.record.value.at - b.quote.record.value.at,
          );
          dateHistory(history, rows);
          const times = new Map();
          if (newestFirst) rows.reverse();
          for (const { index, quote } of rows) {
            const { record, dates } = quote;
            const { value, title } = record;
            const item = node(list, "li");
            if (!preview.has(quote)) extra.push(item);
            const row = node(item, "details", "", "pj-mention");
            const summary = node(row, "summary");
            const time = node(summary, "time", date(value.at));
            time.dateTime = new Date(value.at).toISOString();
            node(time, "span", new Date(value.at).toLocaleTimeString());
            const words = node(summary, "span", "", "pj-mention-words");
            node(words, "bdi", value.speaker || "Unknown speaker");
            node(words, "span", " mentioned ", "sr-only");
            node(words, "strong", quotedDates(dates));
            const arrow = node(summary, "span");
            arrow.dataset.icon = "chevron-right";
            arrow.setAttribute("aria-hidden", "true");
            node(row, "p", title, "pj-meta").dir = "auto";
            const text = node(row, "blockquote", value.text);
            text.dir = "auto";
            text.tabIndex = -1;
            text.id = "project-date-text-" + list.childElementCount;
            summary.id = text.id + "-source";
            text.setAttribute("aria-describedby", summary.id);
            if (!times.has(value.at)) times.set(value.at, []);
            times.get(value.at).push({ record, dates, row, text });
            const actions = node(row, "div", "", "pj-tools");
            evidenceButtons(actions, record);
            if (dated.length < 2) continue;
            const adjacent = index ? index - 1 : 1;
            const other = dated[adjacent].last.record.value.at;
            const compareDate = button(
              actions,
              "Compare with " +
                (date(other) === date(value.at) ? when(other) : date(other)),
              () =>
                showPair(Math.min(index, adjacent), {
                  quote: record,
                  origin: compareDate,
                }),
            );
          }
          function display(all) {
            for (const item of extra) item.hidden = !all;
            count.textContent = [
              all
                ? total +
                  (total === 1 ? " quote in " : " quotes in ") +
                  dated.length +
                  (dated.length === 1 ? " meeting" : " meetings")
                : preview.size +
                  " of " +
                  total +
                  " quotes · Last dated match per meeting",
              newestFirst ? "Newest first" : "Oldest first",
            ].join(" · ");
            if (toggle) {
              toggle.textContent = all ? "Show fewer" : "Show all " + total;
              toggle.setAttribute("aria-expanded", String(all));
            }
          }
          const toggle =
            total > 4
              ? button(header, "", () =>
                  display(toggle.getAttribute("aria-expanded") !== "true"),
                )
              : null;
          if (toggle) toggle.setAttribute("aria-controls", list.id);
          display(!toggle);
          const ordered = [...times.values()];
          if (newestFirst) ordered.reverse();
          dateJumps(trend, ordered, () => display(true));
        }
      }
      function showPair(
        index,
        { recent = false, quote = null, origin = null } = {},
      ) {
        if (selectedHits.size && pairAt === -1) return;
        if (pairAt === -1) {
          dateOrigin = origin;
          dateSpan = false;
          if (quote) {
            for (const { group, last } of dated)
              group.cursor = last.record.index;
            quote.group.cursor = quote.index;
          } else for (const group of timeline) group.cursor = 0;
        }
        const groups = dateOrigin
          ? dated.slice(index, index + 2).map((entry) => entry.group)
          : timeline.slice(index, index + 2);
        if (index < 0 || groups.length < 2) return;
        if (recent) {
          const positions = groups.map(lastRemark);
          if (positions.includes(-1)) return;
          groups.forEach((group, i) => {
            group.cursor = positions[i];
          });
        }
        pairAt = index;
        selectedHits.clear();
        for (const group of groups) {
          const record = matchAt(group);
          selectedHits.set(keyOf(record), record);
        }
        renderComparison(true);
      }
      function updatePairs() {
        locations.hidden =
          selectedHits.size === 2 || !locations.childElementCount;
        mentions.hidden = !!selectedHits.size || !mentions.childElementCount;
        latest.hidden = !!selectedHits.size || !latestBody.childElementCount;
        pairing.hidden = !!selectedHits.size || timeline.length < 2;
        pairHint.textContent = `${timeline.length} meetings · Oldest first`;
        // The first-pair control keeps oldest-first navigation. Offer a
        // shortcut from the latest remark only when it leads somewhere else.
        const tail = timeline.slice(-2);
        const positions = tail.map(lastRemark);
        compareRecent.hidden =
          !!limit ||
          tail[1] !== latestGroup ||
          positions.includes(-1) ||
          (timeline.length === 2 && positions.every((i) => i === 0));
        if (pairAt === -1) return;
        if (dateSpan) {
          earlier.hidden = later.hidden = true;
          position.textContent =
            "First and latest date mentions in these meetings" +
            (dateSpeaker !== null
              ? " · " + (dateSpeaker || "Unknown speaker") + " (same name only)"
              : "") +
            (comparisonLimit ? " · " + comparisonLimit : "") +
            " · Check for questions and rejected dates.";
          return;
        }
        const length = dateOrigin ? dated.length : timeline.length;
        earlier.hidden = pairAt === 0;
        later.hidden = pairAt + 2 === length;
        position.textContent =
          `Meetings ${pairAt + 1} and ${pairAt + 2} of ${length}` +
          (dateOrigin ? " with date mentions" : "") +
          (dateOrigin && dateSpeaker !== null
            ? " · " + (dateSpeaker || "Unknown speaker") + " (same name only)"
            : "") +
          " · Oldest first" +
          (comparisonLimit ? " · " + comparisonLimit : "");
      }
      function matchControls(card, record, key) {
        const { group, index } = record;
        const { hits, offset, total } = group;
        const narrowed =
          pairAt !== -1 && dateOrigin && dateSpeaker !== null
            ? dated
                .find((entry) => entry.group === group)
                ?.quotes.map((q) => q.record.index)
            : null;
        const position = narrowed ? narrowed.indexOf(index) : index;
        const length = narrowed ? narrowed.length : hits.length;
        const end = offset + hits.length;
        const range =
          hits.length < total
            ? ` · Loaded ${offset + 1}–${end}` +
              (end < total ? " · More pending" : "")
            : "";
        const pos = muted(
          card,
          narrowed
            ? `Dated quote ${position + 1} of ${length} for this name`
            : `Match ${offset + index + 1} of ${total}${range}`,
        );
        pos.classList.add("pj-count");
        if (length < 2) return;
        const controls = node(card, "div", "", "pj-hit-nav");
        controls.setAttribute("role", "group");
        controls.setAttribute(
          "aria-label",
          "Loaded matches in " + record.title,
        );
        for (const [label, stepIndex] of [
          ["First", 0],
          ["Previous", position - 1],
          ["Next", position + 1],
          ["Last", length - 1],
        ]) {
          const i = narrowed ? narrowed[stepIndex] : stepIndex;
          const next = hits[i] && matchAt(group, i);
          const nextKey = next && keyOf(next);
          const step = button(controls, label, async () => {
            if (!selectedHits.has(key) || step.disabled) return;
            if (grid) return grid.move(group, i, true);
            if (pairAt !== -1) group.cursor = i;
            const chosen = [...selectedHits.values()];
            selectedHits.clear();
            for (const value of chosen) {
              const item = value === record ? next : value;
              selectedHits.set(keyOf(item), item);
            }
            renderComparison(false, nextKey);
          });
          step.disabled =
            !next ||
            i === index ||
            (nextKey !== key && selectedHits.has(nextKey));
        }
      }
      function renderComparison(move = false, focusKey = "") {
        updatePairs();
        grid?.sync();
        for (const [b, key] of compareButtons) updateCompareButton(b, key);
        compare.replaceChildren();
        compare.hidden = !selectedHits.size || (grid && selectedHits.size < 2);
        if (compare.hidden) return;
        const bar = node(compare, "div", "", "pj-tools");
        const title = node(
          bar,
          "h3",
          selectedHits.size === 2 ? "Compare evidence" : "1 of 2 selected",
        );
        title.tabIndex = -1;
        button(bar, "Clear comparison", () => {
          const origin = pairAt !== -1 && dateOrigin;
          pairAt = -1;
          selectedHits.clear();
          renderComparison();
          (origin || grid?.origin() || q).focus();
        });
        if (pairAt !== -1) compare.append(nav);
        const records = [...selectedHits.values()];
        const views = describePassages(records);
        const hint = node(compare, "div", "", "pj-meta pj-wording");
        hint.id = "project-wording";
        title.setAttribute("aria-describedby", hint.id);
        if (views.some((v) => v.changed.length)) {
          if (views.some((v) => v.parts.some((p) => p.match)))
            node(hint, "span", "Search match", "pj-query-key");
          for (const v of views) {
            if (!v.changed.length) continue;
            const label = v.tag === "del" ? "Earlier only" : "Later only";
            const key = node(hint, "span", label, "pj-" + v.tag);
            node(key, "span", " · " + v.changed.join(", "), "sr-only");
          }
        } else if (selectedHits.size === 1) {
          hint.textContent =
            "Choose a second result. You can run another search in this project.";
        } else if (records[0].value.text === records[1].value.text) {
          hint.textContent = "These excerpts match exactly.";
        } else {
          hint.textContent =
            "Choose similar transcript passages from two meetings to see word differences.";
        }
        const pair = node(compare, "div", "", "pj-pair");
        let index = 0;
        for (const [key, record] of selectedHits) {
          const card = node(pair, "section", "", "pj-excerpt");
          passage(card, record, views[index++]);
          if (record.link && !(pairAt !== -1 && dateSpan))
            matchControls(card, record, key);
          const controls = node(card, "div", "", "pj-tools");
          evidenceButtons(controls, record);
          button(controls, "Remove", () => {
            pairAt = -1;
            selectedHits.delete(key);
            renderComparison(true);
            if (grid) grid.origin().focus();
            else if (!selectedHits.size) q.focus();
          });
          if (key === focusKey) {
            const match = card.querySelector(".pj-count");
            const quote = card.querySelector("blockquote");
            quote.id = "project-current-quote";
            match.setAttribute("aria-describedby", quote.id + " " + hint.id);
            match.tabIndex = -1;
            match.focus();
          }
        }
        if (move) title.focus();
      }
      // A cancelled request may still be settling. Share one read slot
      // across suggestions, comparison pages and ordinary evidence searches.
      async function request(current, type, data) {
        while (pendingRead) await pendingRead;
        if (!current()) return;
        const reply = ask(type, data);
        pendingRead = reply.catch(() => {});
        try {
          return await reply;
        } finally {
          pendingRead = null;
        }
      }
      async function suggestTopics() {
        if (!suggestions.hidden) {
          scan++;
          clearSuggestions();
          return;
        }
        const search = beginSearch(true);
        if (!search) return;
        const { selectedLinks, pid, current } = search;
        clearSearch();
        report("");
        const limit = C.topicLimits;
        if (selectedLinks.length > limit.meetings) {
          report(
            "Choose up to " +
              limit.meetings +
              " meetings for suggestions or narrow the dates.",
          );
          subset.picker.open = true;
          subset.picker.querySelector("summary").focus();
          return;
        }
        const size = selectedLinks.length;
        const refs = [],
          samples = [];
        let turns = 0,
          available = 0,
          partial = 0,
          gaps = 0;
        suggestions.hidden = false;
        suggest.setAttribute("aria-expanded", "true");
        suggest.textContent = "Cancel suggestions";
        const status = muted(suggestions, "");
        status.setAttribute("role", "status");
        suggestions.setAttribute("aria-busy", "true");
        function fail(error) {
          if (!current()) return;
          scan++;
          clearSuggestions();
          report(
            error.code === "project-busy"
              ? "Finish capture and wait for saves before suggesting topics."
              : error.code === "project-changed"
                ? "A source changed. Reopen the project and suggest topics again."
                : "Could not verify the selected transcripts. Reopen the project and retry.",
            true,
          );
          suggest.focus();
        }
        async function verify() {
          if (!current()) return false;
          if (!refs.length) return true;
          const saved = await request(current, "project:search-check", {
            projectId: pid,
            meetings: refs,
            kind: "remark",
            suggestions: true,
          });
          if (current()) C.changed(saved.current === true);
          return current();
        }
        try {
          for (const [i, link] of selectedLinks.entries()) {
            if (!current()) return;
            if (o.limited())
              throw Object.assign(new Error(), { code: "project-busy" });
            status.textContent =
              "Checking meeting " + (i + 1) + " of " + size + " locally…";
            const ref = {
              sessionId: link.sessionId,
              startedAt: link.startedAt,
              revision: meetings.get(link.sessionId).revision,
            };
            let page;
            try {
              page = await request(current, "project:search-suggest", {
                projectId: pid,
                kind: "remark",
                ...ref,
              });
            } catch (error) {
              if (!current()) return;
              if (
                [
                  "project-unavailable",
                  "project-limit",
                  "storage-corrupt",
                ].includes(error.code)
              )
                continue;
              throw error;
            }
            if (!current()) return;
            C.changed(
              page.projectId === pid &&
                page.sessionId === ref.sessionId &&
                page.startedAt === ref.startedAt &&
                page.revision === ref.revision &&
                C.time(page.scanned) &&
                C.time(page.total) &&
                page.total === meetings.get(ref.sessionId).captionCount &&
                page.scanned <= Math.min(page.total, limit.turns) &&
                Array.isArray(page.phrases) &&
                page.phrases.length <= limit.phrases &&
                (page.scanned || !page.phrases.length) &&
                Array.isArray(page.hits) &&
                page.hits.length === page.phrases.length &&
                Array.isArray(page.sources) &&
                page.sources.length <= page.scanned &&
                page.sources.every(
                  (s) =>
                    C.text(s.turnId, 512, true) &&
                    C.time(s.position) &&
                    s.position < page.total &&
                    C.time(s.at) &&
                    typeof s.reviewed === "boolean" &&
                    C.text(s.text, limit.perTurn, true),
                ) &&
                new Set(page.sources.map((s) => s.turnId)).size ===
                  page.sources.length &&
                new Set(page.sources.map((s) => s.position)).size ===
                  page.sources.length &&
                page.sources.reduce((n, s) => n + s.text.length, 0) <=
                  limit.characters &&
                typeof page.gaps === "boolean",
            );
            refs.push(ref);
            if (!page.scanned) continue;
            samples.push(page);
            turns += page.scanned;
            available += page.total;
            if (page.scanned < page.total) partial++;
            if (page.gaps) gaps++;
          }
          // Retain just one short excerpt per matched meeting and visible
          // choice. Expanding a choice never rereads the transcript.
          const choices = C.sharedTopics(samples.map((p) => p.phrases)).map(
            ({ phrase, count }) => {
              const examples = [];
              for (const page of samples) {
                const excerpt = C.topicExcerpt(page, phrase);
                if (!excerpt) continue;
                examples.push({
                  ...excerpt,
                  title:
                    meetings.get(page.sessionId).title || "Untitled meeting",
                  startedAt: page.startedAt,
                  scanned: page.scanned,
                  total: page.total,
                });
              }
              C.changed(examples.length === count);
              return { phrase, count, examples };
            },
          );
          const used = samples.length;
          samples.length = 0;
          if (!(await verify())) return;
          suggestions.setAttribute("aria-busy", "false");
          suggest.textContent = "Hide suggestions";
          status.textContent = [
            (available > turns ? turns + " of " + available : turns) +
              (available === 1 ? " turn in " : " turns in ") +
              used +
              " of " +
              size +
              " meetings",
            size > used && size - used + " unavailable or empty",
            partial && partial + " sampled in part",
            gaps && gaps + " with gaps or unconfirmed captions",
          ]
            .filter(Boolean)
            .join(" · ");
          muted(
            suggestions,
            "Shared wording only. Local samples draw up to " +
              limit.turns +
              " turns from the start, middle and end of each meeting. Limits and gaps can hide matches.",
          );
          if (!choices.length) {
            muted(
              suggestions,
              "No shared terms found in these samples. Enter your own topics above.",
            );
            return;
          }
          const list = node(suggestions, "div", "", "pj-suggestion-list");
          list.setAttribute("role", "group");
          list.setAttribute("aria-label", "Choose topics to add");
          const entered = new Set(topicValues().map(C.fold));
          let closeSources = null;
          const checks = choices.map(({ phrase, count, examples }, i) => {
            const item = node(list, "div", "", "pj-suggestion-item");
            const row = node(item, "label", "", "pj-member");
            const check = node(row, "input");
            check.type = "checkbox";
            check.checked = check.disabled = entered.has(C.fold(phrase));
            const label = node(row, "span");
            node(label, "bdi", phrase);
            node(
              label,
              "span",
              count +
                " of " +
                used +
                " sampled" +
                (check.disabled ? " · Already entered" : ""),
              "pj-meta",
            );
            const toggle = button(item, "Sources", async () => {
              if (!current() || !item.isConnected || list.inert) return;
              const opened = !sources.hidden;
              closeSources?.();
              if (opened) return;
              const close = () => {
                sources.hidden = true;
                sources.replaceChildren();
                toggle.setAttribute("aria-expanded", "false");
                closeSources = null;
              };
              closeSources = close;
              sources.hidden = false;
              toggle.setAttribute("aria-expanded", "true");
              muted(sources, "Checking sources…");
              try {
                if (!(await verify()) || closeSources !== close || list.inert)
                  return;
                sources.replaceChildren();
                muted(sources, "First sampled match in each meeting");
                for (const example of examples) {
                  const {
                    title,
                    startedAt,
                    at,
                    position,
                    reviewed,
                    before,
                    match,
                    after,
                  } = example;
                  const entry = node(
                    sources,
                    "div",
                    "",
                    "pj-suggestion-source",
                  );
                  node(entry, "strong", title).dir = "auto";
                  const info = muted(entry, "");
                  node(info, "time", when(startedAt)).dateTime = new Date(
                    startedAt,
                  ).toISOString();
                  const line = muted(entry, "Turn " + (position + 1) + " · ");
                  const instant = new Date(at);
                  node(
                    line,
                    "time",
                    (date(at) === date(startedAt) ? "" : date(at) + " ") +
                      instant.toLocaleTimeString(),
                  ).dateTime = instant.toISOString();
                  if (reviewed) line.append(" · Reviewed wording");
                  const quote = node(entry, "blockquote");
                  quote.dir = "auto";
                  quote.append(before);
                  node(quote, "mark", match);
                  quote.append(after);
                  if (example.scanned < example.total)
                    muted(
                      entry,
                      example.scanned +
                        " of " +
                        example.total +
                        " turns sampled",
                    );
                }
              } catch (error) {
                fail(error);
              }
            });
            const sources = node(item, "div", "", "pj-suggestion-sources");
            sources.id = "project-topic-sources-" + i;
            sources.hidden = true;
            sources.setAttribute("role", "group");
            sources.setAttribute("aria-label", "Sample matches for " + phrase);
            toggle.setAttribute("aria-controls", sources.id);
            toggle.setAttribute("aria-label", "Sources for " + phrase);
            toggle.setAttribute("aria-expanded", "false");
            return { check, phrase };
          });
          const warning = muted(suggestions, "");
          warning.classList.add("pj-caution");
          warning.setAttribute("role", "alert");
          warning.hidden = true;
          const add = button(suggestions, "Add selected topics", async () => {
            if (!current() || !add.isConnected || list.inert) return;
            const chosen = checks
              .filter(({ check }) => check.checked && !check.disabled)
              .map(({ phrase }) => phrase);
            const before = topicWords.value;
            const next =
              before +
              (before && !before.endsWith("\n") ? "\n" : "") +
              chosen.join("\n");
            if (
              !chosen.length ||
              !validTopics([...topicValues(), ...chosen]) ||
              next.length > topicWords.maxLength
            ) {
              warning.hidden = false;
              warning.textContent = !chosen.length
                ? "Select a new topic to add."
                : "Keep up to 4 different topics, including those already entered.";
              return;
            }
            list.inert = true;
            add.textContent = "Checking sources…";
            suggest.textContent = "Cancel suggestions";
            try {
              if (!(await verify())) return;
              C.changed(topicWords.value === before);
              topicWords.value = next;
              topicWords.dispatchEvent(new Event("input", { bubbles: true }));
              topicWords.focus();
              topicWords.setSelectionRange(next.length, next.length);
              report(
                "Topics added. Review the wording, then choose Compare topics.",
              );
            } catch (error) {
              fail(error);
            }
          });
        } catch (error) {
          fail(error);
        }
      }
      // Share the same budget across topics. Each meeting has a page of up
      // to 25 excerpts per topic, at most 12 reads and 300 excerpts in all.
      async function comparePage(
        links,
        first,
        { pid, kind, query, current, topics, topicIndex },
      ) {
        clearSearch();
        report("");
        cancel.textContent = "Cancel comparison";
        function retry() {
          if (topics) topicForm.open = true;
          (topics ? compareTopics : compareChosen).focus();
        }
        const terms = topics || [query];
        const size = Math.floor(12 / terms.length);
        const visible = links.slice(first, first + size);
        const groups = terms.map((term) =>
          visible.map((link) => {
            const meeting = meetings.get(link.sessionId);
            return {
              link,
              query: term,
              title: meeting.title || "Untitled meeting",
              revision: meeting.revision,
              cursor: 0,
              offset: 0,
              hits: [],
              total: 0,
              warnings: [],
              state: "pending",
              versions: null,
              element: null,
              toggle: null,
            };
          }),
        );
        const allRows = groups.flat();
        let rows = groups[topicIndex];
        const sheet = node(results, "section", "", "pj-card pj-evidence-grid");
        sheet.setAttribute("aria-labelledby", "project-grid-title");
        const title = node(
          sheet,
          "h3",
          (topics ? "Topics across " : "Compare ") + links.length + " meetings",
        );
        title.id = "project-grid-title";
        title.tabIndex = -1;
        const menu = topics && node(sheet, "div", "", "pj-topic-menu");
        if (menu) {
          menu.setAttribute("role", "group");
          menu.setAttribute("aria-label", "Meetings with matches by topic");
          menu.hidden = true;
        }
        const summary = node(sheet, "p", "", "pj-grid-summary");
        summary.setAttribute("role", "status");
        const options = [
          !topics && query && "“" + query + "”",
          topics ? "Local transcript search" : types.get(kind),
          order.value === "asc" ? "Oldest first" : "Newest first",
        ];
        muted(sheet, options.filter(Boolean).join(" · "));
        muted(
          sheet,
          topics
            ? "Choose a topic to see its quotes on this page. Capture gaps can hide a match."
            : "Local matches can include speakers and dates. Gaps in saved evidence can hide a match.",
        );
        const paging = node(sheet, "div", "", "pj-tools");
        paging.hidden = links.length <= size;
        if (!paging.hidden) {
          if (first)
            button(paging, "Previous meetings", () =>
              start(true, first - size, topics, topicIndex),
            );
          muted(
            paging,
            "Checking only " +
              (first + 1) +
              "–" +
              (first + rows.length) +
              " of " +
              links.length,
          );
          if (first + size < links.length)
            button(paging, "Next meetings", () =>
              start(true, first + size, topics, topicIndex),
            );
        }
        const hint = muted(sheet, "");
        hint.setAttribute("role", "status");
        const list = node(sheet, "ol", "", "pj-grid-rows");
        list.id = "project-grid-rows";
        list.start = first + 1;
        let origin = null,
          loading = false;
        grid = {
          retry,
          verify,
          accepts,
          expire,
          sync,
          move,
          async open(source) {
            if (loading || !current()) return;
            loading = true;
            try {
              await openSource(source, this);
            } catch (error) {
              // Membership may change after the page check but before
              // the worker can resolve this specific source.
              fail(error);
            } finally {
              loading = false;
            }
          },
          origin: () => origin?.toggle || title,
        };
        function drawRows() {
          list.replaceChildren();
          for (const row of rows) {
            row.element = node(list, "li", "", "pj-grid-row");
            renderRow(row);
          }
        }
        drawRows();
        function accepts(d) {
          return (
            current() &&
            rows.some(
              ({ link, revision }) =>
                link.sessionId === d.id &&
                link.startedAt === d.startedAt &&
                revision === d.revision,
            )
          );
        }
        function expire(
          message = "A source changed. Reopen the project and compare again.",
        ) {
          if (!current()) return;
          scan++;
          clearSearch();
          report(message, true);
          if (!host.hidden) retry();
        }
        function fail(error) {
          if (error.code === "project-changed") expire();
          else
            expire(
              error.code === "project-busy"
                ? "Capture has priority. Compare again when it catches up."
                : "Could not verify the saved evidence. Reopen the project and retry.",
            );
        }
        async function checkRows() {
          const refs = new Map();
          for (const { link, revision, versions } of allRows) {
            if (!versions) continue;
            refs.set(link.sessionId, {
              sessionId: link.sessionId,
              startedAt: link.startedAt,
              revision,
              ...versions,
            });
          }
          if (!refs.size) return;
          const saved = await request(current, "project:search-check", {
            projectId: pid,
            kind,
            meetings: [...refs.values()],
          });
          if (current()) C.changed(saved.current === true);
        }
        async function verify() {
          if (!current()) return false;
          try {
            await checkRows();
            return current();
          } catch (error) {
            fail(error);
            return false;
          }
        }
        async function read(row, offset) {
          const { link, revision } = row;
          const page = await request(current, "project:search", {
            comparison: true,
            ...(topics ? { transcriptPhrase: true } : {}),
            projectId: pid,
            sessionId: link.sessionId,
            startedAt: link.startedAt,
            revision,
            kind,
            query: row.query,
            offset,
          });
          if (!current()) return;
          const { boardRevision, reviewRevision, slideVersion } = page;
          const versions = { boardRevision, reviewRevision, slideVersion };
          C.changed(
            page.projectId === pid &&
              page.sessionId === link.sessionId &&
              page.startedAt === link.startedAt &&
              page.revision === revision &&
              C.time(page.total) &&
              (!row.versions ||
                (row.total === page.total &&
                  row.versions.boardRevision === boardRevision &&
                  row.versions.reviewRevision === reviewRevision &&
                  row.versions.slideVersion === slideVersion)) &&
              Array.isArray(page.warnings) &&
              Array.isArray(page.hits) &&
              page.hits.length === Math.min(page.total - offset, 25) &&
              page.hits.every(
                ({ source, type, text, at, speaker }) =>
                  (!kind || kind === type) &&
                  type &&
                  types.has(type) &&
                  C.time(at) &&
                  C.text(text, 351) &&
                  (!topics ||
                    (source?.turnId &&
                      !source.slideId &&
                      typeof speaker === "string")) &&
                  (!source
                    ? type === "note" || type === "term"
                    : C.sourceValid(source) &&
                      source.sessionId === link.sessionId &&
                      source.startedAt === link.startedAt &&
                      source.sourceRevision === revision),
              ),
          );
          return {
            hits: page.hits,
            total: page.total,
            warnings: page.warnings,
            offset,
            versions,
            state: page.total
              ? "matched"
              : kind === "remark" && !page.scanned
                ? "missing"
                : "none",
          };
        }
        function sync() {
          const n = selectedHits.size;
          hint.hidden = rows.filter((r) => r.total).length < 2;
          hint.textContent =
            n === 2
              ? "Two passages selected."
              : n
                ? "Choose Compare in one more meeting to see the two passages together."
                : "Choose Compare in two meetings to check wording.";
          for (const row of rows) {
            if (!row.toggle) continue;
            updateCompareButton(row.toggle, keyOf(matchAt(row)));
            row.element.classList.toggle(
              "pj-picked",
              row.toggle.getAttribute("aria-pressed") === "true",
            );
          }
        }
        async function move(row, index, fromPair = false, trigger = "") {
          if (
            !current() ||
            loading ||
            row.offset + index < 0 ||
            row.offset + index >= row.total
          )
            return;
          loading = true;
          try {
            // Crossing a page replaces this meeting's excerpts, leaving
            // every other meeting and its current selection in place.
            const absolute = row.offset + index;
            const offset = Math.floor(absolute / 25) * 25;
            const page = offset !== row.offset ? await read(row, offset) : null;
            if (!(await verify())) return;
            if (page) Object.assign(row, page);
            row.cursor = absolute - offset;
            renderRow(row);
            const record = matchAt(row);
            const selected = [...selectedHits.values()];
            selectedHits.clear();
            for (const before of selected) {
              const after = before.group === row ? record : before;
              selectedHits.set(keyOf(after), after);
            }
            renderComparison(false, fromPair ? keyOf(record) : "");
            if (!fromPair) {
              const step = row.element.querySelector(
                '[aria-label="' + trigger + '"]',
              );
              (step && !step.disabled
                ? step
                : row.element.querySelector(".pj-grid-position")
              ).focus();
            }
          } catch (error) {
            fail(error);
          } finally {
            loading = false;
          }
        }
        function renderRow(row) {
          const {
            element,
            link,
            title,
            cursor,
            offset,
            total,
            state,
            warnings,
          } = row;
          element.replaceChildren();
          element.dataset.state = state;
          const source = node(element, "div", "", "pj-grid-source");
          node(source, "strong", title).dir = "auto";
          node(source, "time", when(link.startedAt), "pj-meta").dateTime =
            new Date(link.startedAt).toISOString();
          if (warnings.length)
            muted(source, warnings.join(" · ")).classList.add("pj-caution");
          const content = node(element, "div", "", "pj-grid-content");
          content.setAttribute("aria-live", "polite");
          if (!total) {
            const labels = {
              pending: "Not yet checked",
              none: "No match in saved evidence",
              missing: "Transcript search unavailable",
              unavailable: "Unavailable · live or unsaved",
              unreadable: "Could not read saved evidence",
            };
            const label = muted(content, labels[state]);
            if (state !== "pending" && state !== "none")
              label.classList.add("pj-caution");
            return;
          }
          const record = matchAt(row);
          const { value } = record;
          const meta = muted(content, "");
          if (value.speaker || topics) {
            node(meta, "bdi", value.speaker || "Unknown speaker");
            meta.append(" · ");
          }
          if (value.type !== "remark")
            meta.append(types.get(value.type) + " · ");
          const time = new Date(value.at);
          node(
            meta,
            "time",
            date(value.at) === date(link.startedAt)
              ? time.toLocaleTimeString()
              : when(value.at),
          ).dateTime = time.toISOString();
          if (value.reviewed) meta.append(" · Reviewed wording");
          if (value.clipped) meta.append(" · Excerpt");
          const quote = node(content, "blockquote");
          quote.dir = "auto";
          for (const part of quoteParts(value.text, row.query, [])) {
            if (part.match) node(quote, "mark", part.text);
            else quote.append(part.text);
          }
          if (total > 1) {
            const nav = node(content, "div", "", "pj-tools pj-grid-nav");
            nav.setAttribute("role", "group");
            nav.setAttribute("aria-label", "Matches in " + title);
            const step = (name, i, icon = "") => {
              const b = button(nav, icon ? "" : name, () =>
                move(row, i, false, name),
              );
              b.setAttribute("aria-label", name);
              if (icon) {
                b.dataset.icon = icon;
                b.title = name;
              }
              b.disabled =
                i === cursor || i + offset < 0 || i + offset >= total;
            };
            if (total > 2) step("First", -offset);
            step("Previous match", cursor - 1, "chevron-left");
            const position = node(
              nav,
              "span",
              offset + cursor + 1 + " of " + total,
              "pj-grid-position",
            );
            position.tabIndex = -1;
            step("Next match", cursor + 1, "chevron-right");
            if (total > 2) step("Last", total - 1 - offset);
            if (row.hits.length < total)
              muted(
                content,
                "Loaded matches " +
                  (offset + 1) +
                  "–" +
                  (offset + row.hits.length) +
                  " of " +
                  total,
              );
          }
          const tools = node(element, "div", "", "pj-tools pj-grid-actions");
          evidenceButtons(tools, record);
          if (rows.filter((r) => r.total).length < 2) return;
          row.toggle = button(tools, "Compare", async () => {
            if (!current() || loading || !tools.isConnected) return;
            origin = row;
            const key = keyOf(record);
            if (selectedHits.has(key)) selectedHits.delete(key);
            else {
              if (selectedHits.size === 2) return;
              loading = true;
              try {
                if (!(await verify()) || !tools.isConnected) return;
              } finally {
                loading = false;
              }
              selectedHits.set(key, record);
            }
            renderComparison(selectedHits.size === 2);
          });
        }
        function counts(group) {
          const matched = group.filter((row) => row.state === "matched").length;
          const none = group.filter((row) => row.state === "none").length;
          const unavailable = group.length - matched - none;
          return { matched, none, unavailable };
        }
        function showTopic() {
          const { matched, none, unavailable } = counts(rows);
          summary.textContent = [
            topics && "“" + topics[topicIndex] + "”",
            matched + " of " + rows.length + " with matches",
            none && none + " with no match",
            unavailable && unavailable + " unavailable",
          ]
            .filter(Boolean)
            .join(" · ");
          if (menu) {
            for (const [i, b] of [...menu.children].entries())
              b.setAttribute("aria-pressed", String(i === topicIndex));
            list.setAttribute("aria-labelledby", menu.children[topicIndex].id);
          }
          drawRows();
          sync();
        }
        function topicMenu() {
          if (!menu) return;
          for (const [i, topic] of topics.entries()) {
            const { matched, unavailable } = counts(groups[i]);
            const choice = button(menu, "", async () => {
              if (!current() || loading || i === topicIndex) return;
              loading = true;
              try {
                // A hidden topic can go stale while reading another one.
                if (!(await verify())) return;
                selectedHits.clear();
                origin = null;
                for (const row of rows) row.element = row.toggle = null;
                topicIndex = i;
                rows = groups[i];
                showTopic();
                renderComparison();
              } finally {
                loading = false;
              }
            });
            choice.id = "project-topic-" + i;
            choice.setAttribute("aria-controls", list.id);
            node(choice, "bdi", topic);
            node(
              choice,
              "span",
              matched + " of " + groups[i].length + " matched",
              "pj-meta",
            );
            if (unavailable)
              node(choice, "span", unavailable + " unavailable", "pj-caution");
          }
          menu.hidden = false;
        }
        async function run() {
          if (!current()) return;
          cancel.disabled = false;
          sheet.setAttribute("aria-busy", "true");
          title.focus({ preventScroll: true });
          sheet.scrollIntoView({ block: "start" });
          try {
            for (const [index, row] of allRows.entries()) {
              if (row.state !== "pending") continue;
              if (o.limited())
                throw Object.assign(new Error(), { code: "project-busy" });
              summary.textContent =
                (topics
                  ? "“" + row.query + "” · Meeting "
                  : "Checking meeting ") +
                ((index % rows.length) + 1) +
                " of " +
                rows.length +
                "…";
              try {
                const result = await read(row, 0);
                if (!current()) return;
                Object.assign(row, result);
              } catch (error) {
                if (!current()) return;
                if (
                  error.code === "project-busy" ||
                  error.code === "project-changed"
                )
                  throw error;
                row.state =
                  error.code === "project-unavailable"
                    ? "unavailable"
                    : "unreadable";
              }
            }
            await checkRows();
            if (!current()) return;
            topicMenu();
            showTopic();
            report("");
          } catch (error) {
            if (!current()) return;
            if (error.code !== "project-busy") return fail(error);
            summary.textContent =
              "Capture has priority. Comparison paused before verification.";
            const resume = button(sheet, "Continue comparison", () => {
              resume.remove();
              return run();
            });
            list.before(resume);
          } finally {
            if (current()) {
              cancel.disabled = true;
              sheet.setAttribute("aria-busy", "false");
            }
          }
        }
        await run();
      }
      function beginSearch(compareMode) {
        if (compareMode && !subset.active()) {
          subset.choose();
          report(
            "Choose two or more meetings, then compare their saved evidence.",
          );
          return;
        }
        if (from.value && to.value && from.value > to.value) {
          options.open = true;
          report("Choose a start date on or before the end date.", true);
          from.focus();
          return;
        }
        const chosen = subset.active();
        const selectedLinks = matchingLinks().sort((a, b) =>
          order.value === "asc"
            ? a.startedAt - b.startedAt
            : b.startedAt - a.startedAt,
        );
        if (chosen && selectedLinks.length < (compareMode ? 2 : 1)) {
          if (compareMode)
            report("Choose at least two meetings within the date range.");
          if (subset.chosen.size >= (compareMode ? 2 : 1)) {
            options.open = true;
            from.focus();
          } else {
            subset.picker.open = true;
            subset.picker.querySelector("input")?.focus();
          }
          return;
        }
        if (chosen) subset.picker.open = false;
        const ticket = ++scan,
          pid = selected;
        return {
          chosen,
          selectedLinks,
          pid,
          current: () => ticket === scan && pid === selected,
        };
      }
      const start = async (
        compareMode = false,
        pageStart = 0,
        topics = null,
        topicIndex = 0,
      ) => {
        const search = beginSearch(compareMode);
        if (!search) return;
        const { chosen, selectedLinks, pid, current } = search;
        const kind = topics ? "remark" : type.value,
          query = q.value.trim(),
          topical = !!(query || from.value || to.value);
        const groups =
          selectedLinks.length +
          (chosen || meeting.value || from.value || to.value ? 0 : 1);
        if (compareMode)
          return comparePage(selectedLinks, pageStart, {
            pid,
            kind,
            query,
            current,
            topics,
            topicIndex,
          });
        const firstOnPage = [];
        let hitCount = 0,
          matchingMeetings = 0,
          skipped = 0,
          inspected = 0,
          index = 0,
          offset = 0,
          neighbor,
          previous,
          newest,
          revision;
        function hit(record) {
          const { value } = record;
          const card = node(results, "article", "", "project-hit");
          passage(card, record);
          const controls = node(card, "div", "", "pj-tools");
          evidenceButtons(controls, record);
          const key = keyOf(record);
          const toggle = button(controls, "Compare", () => {
            pairAt = -1;
            if (selectedHits.has(key)) selectedHits.delete(key);
            else if (selectedHits.size < 2) selectedHits.set(key, record);
            renderComparison(selectedHits.size === 2);
          });
          compareButtons.set(toggle, key);
          updateCompareButton(toggle, key);
          if (value.source && !archived) {
            const source = value.source;
            const propose = (tab) => show(tab, { source, text: value.text });
            button(controls, "Propose action", () => propose("actions"));
            button(controls, "Propose decision", () => propose("decisions"));
          }
          if (chosen && !record.index) {
            if (!record.group.offset) matchingMeetings++;
            firstOnPage.push({ record, card });
          }
        }
        function showLocations() {
          if (!chosen || !firstOnPage.length) return;
          const heading =
            (limit ? "Matches so far in " : "Matches in ") +
            matchingMeetings +
            " of " +
            selectedLinks.length +
            (selectedLinks.length === 1 ? " meeting" : " meetings");
          node(locations, "summary", heading);
          if (comparisonLimit)
            muted(locations, comparisonLimit).classList.add("pj-caution");
          muted(
            locations,
            "Jump to the first match in each meeting on this page.",
          );
          const list = node(locations, "div", "", "pj-location-list");
          for (const [index, { record, card }] of firstOnPage.entries()) {
            const { value, title, link } = record;
            const source = card.querySelector(".pj-source");
            const quote = card.querySelector("blockquote");
            source.id = "project-result-source-" + index;
            quote.id = "project-result-quote-" + index;
            card.setAttribute("aria-labelledby", source.id);
            card.setAttribute("aria-describedby", quote.id);
            const jump = button(list, "", () => {
              if (!card.isConnected) return;
              card.tabIndex = -1;
              card.focus({ preventScroll: true });
              card.scrollIntoView({ block: "start" });
            });
            const label = node(jump, "span");
            node(label, "strong", title).dir = "auto";
            node(
              label,
              "span",
              [
                date(link.startedAt),
                (value.type === "remark" && value.speaker) ||
                  types.get(value.type),
              ].join(" · "),
              "pj-meta",
            );
            const arrow = node(jump, "span");
            arrow.dataset.icon = "chevron-right";
            arrow.setAttribute("aria-hidden", "true");
          }
          locations.open =
            !mentions.childElementCount && firstOnPage.length <= 6;
          locations.hidden = selectedHits.size === 2;
        }
        function showLatest() {
          latestBody.replaceChildren();
          latestActions.replaceChildren();
          latestGroup = newest.group;
          passage(latestBody, newest);
          evidenceButtons(latestActions, newest);
          latestActions.append(compareRecent);
          latest.hidden = !!selectedHits.size;
        }
        function matches(page, link, title) {
          const { hits, total } = page;
          const group = { hits, total, offset, link, title, query, cursor: 0 };
          const before = newest;
          for (let i = 0; i < hits.length; i++) {
            const record = matchAt(group, i);
            hit(record);
            const { value } = record;
            if (
              topical &&
              link &&
              value.type === "remark" &&
              value.source?.turnId &&
              (!newest || value.at > newest.value.at)
            )
              newest = record;
          }
          if (before !== newest) showLatest();
          if (!topical || !link || !hits.length) return;
          // Keep one neighboring page for comparisons, never a project index.
          if (previous?.link.sessionId !== link.sessionId) neighbor = previous;
          if (!timeline.length && neighbor) timeline.push(neighbor);
          previous = group;
          if (order.value === "asc") timeline.push(group);
          else {
            timeline.unshift(group);
            if (pairAt !== -1) pairAt++;
          }
          updatePairs();
        }
        const more = async () => {
          const paged = hitCount > 0;
          firstOnPage.length = 0;
          cancel.disabled = false;
          clearPage();
          coverage("Search in progress. More matches may follow.");
          if (newest) showLatest();
          let shown = 0,
            paused = false;
          while (index < groups && current() && shown < 25) {
            if (o.limited()) {
              paused = true;
              break;
            }
            const link = selectedLinks[index],
              m = meetings.get(link?.sessionId);
            report(
              !link
                ? "Checking project notes and aliases…"
                : "Searching meeting " +
                    (index + 1) +
                    " of " +
                    selectedLinks.length +
                    "…",
            );
            let page;
            try {
              page = await request(
                current,
                link ? "project:search" : "project:search-notes",
                {
                  projectId: pid,
                  sessionId: link?.sessionId,
                  startedAt: link?.startedAt,
                  query,
                  kind,
                  offset,
                  revision,
                },
              );
            } catch (e) {
              if (!current()) return;
              if (e.code === "project-busy") {
                paused = true;
                break;
              }
              if (e.code === "project-changed") {
                clearSearch();
                report("Records changed. Start a fresh search.", true);
                return;
              }
              skipped++;
              index++;
              offset = 0;
              revision = undefined;
              continue;
            }
            if (!current()) return;
            matches(page, link, m?.title || "Saved meeting");
            shown += page.hits.length;
            hitCount += page.hits.length;
            if (page.next === null) {
              index++;
              offset = 0;
              revision = undefined;
              if (link) inspected++;
            } else {
              offset = page.next;
              revision = page.revision;
            }
          }
          if (!current()) return;
          cancel.disabled = true;
          coverage(
            [
              paused ? "Search paused." : "",
              index < groups
                ? "More results pending. Choose Continue search."
                : "",
              skipped ? "Some sources were unavailable." : "",
            ]
              .filter(Boolean)
              .join(" "),
            paged,
          );
          showLocations();
          report(
            (paused ? "Capture has priority. Search paused. " : "") +
              (hitCount
                ? hitCount + " matching passages"
                : "No matches so far") +
              " · " +
              inspected +
              "/" +
              selectedLinks.length +
              " meetings searched · " +
              skipped +
              " unavailable." +
              (skipped ? " Live and unsaved meetings are excluded." : "") +
              (shown > 0 ? " Compare results or open a source." : ""),
          );
          if (!shown && !paused && index >= groups)
            node(
              results,
              "p",
              groups
                ? "Try fewer words or clear a filter. Missing or unsaved passages cannot be searched."
                : "No assigned meetings in this range. Check the dates or Membership.",
              "pj-card",
            );
          if (index < groups) {
            const next = button(results, "Continue search", async () => {
              next.remove();
              find.focus();
              await more();
              if (current() && document.activeElement === find)
                results.querySelector("button")?.focus();
            });
          }
        };
        await more();
      };
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        void safe(start)();
      });
      q.focus();
    }
    localProject.addEventListener(
      "click",
      safe(() => {
        if (host.classList.contains("pj-all")) return open(selected);
        focusProjectEntry();
      }),
    );
    pick.addEventListener(
      "change",
      safe(() => open(pick.value)),
    );
    for (const b of host.querySelectorAll("[data-project-tab]"))
      b.addEventListener(
        "click",
        safe(() => {
          if (b.dataset.projectTab === "work" && work.hasDrafts()) {
            work.resume();
            return;
          }
          if (register.leave() && work.leave()) show(b.dataset.projectTab);
        }),
      );
    heading.addEventListener(
      "click",
      safe(() => {
        if (host.hidden && state && register.hasDrafts()) {
          setView("projects");
          ui("project-register").querySelector("h2")?.focus();
          return;
        }
        return open();
      }),
    );
    // Act on the user's explicit request, never during assignment or a
    // refresh. A saved plain agenda with no repeats needs no separate page.
    // Any uncertainty uses the full preview and never changes the draft.
    addAgenda.addEventListener(
      "click",
      safe(async () => {
        const target = doc();
        const binding = agendaBinding;
        if (
          !target ||
          !binding ||
          !o.canUseBrief?.() ||
          addAgenda.ariaBusy === "true" ||
          addAgenda.disabled ||
          addAgenda.closest("[hidden], [inert]")
        )
          return;
        if (hasProjectEdits()) {
          o.announce(
            "Finish your open project or review draft before using this agenda.",
            true,
          );
          return;
        }
        const {
          projectId,
          sessionId,
          startedAt,
          registryRevision,
          directoryRevision,
        } = binding;
        if (
          target.id !== sessionId ||
          target.startedAt !== startedAt ||
          current?.id !== projectId
        )
          return;
        const previous = o.briefOverview(sessionId, startedAt);
        const token = epoch;
        const here = () =>
          token === epoch &&
          binding === agendaBinding &&
          doc()?.id === sessionId &&
          doc().startedAt === startedAt &&
          !addAgenda.closest("[hidden], [inert]") &&
          !document.querySelector("dialog[open]") &&
          document.visibilityState === "visible";
        addAgenda.ariaBusy = "true";
        try {
          const saved = await ask("project:state", { projectId, sessionId });
          if (!here()) return;
          if (
            saved.projectId !== projectId ||
            saved.meetingProject !== projectId ||
            saved.registryRevision !== registryRevision ||
            saved.revision !== directoryRevision ||
            !saved.projects.some((p) => p.id === projectId && !p.archived) ||
            !saved.links.some(
              (link) =>
                link.projectId === projectId &&
                link.sessionId === sessionId &&
                link.startedAt === startedAt,
            )
          ) {
            refresh(true);
            o.announce(
              "Project assignment changed. Check the project and try again.",
              true,
            );
            return;
          }
          if (
            addAgenda.disabled ||
            hasProjectEdits() ||
            document.activeElement !== addAgenda ||
            typeof previous !== "string" ||
            previous !== o.briefOverview(sessionId, startedAt)
          ) {
            o.announce(
              "Nothing added. Check your current draft and try again.",
              true,
            );
            return;
          }
          if (root.MinutesRegisterUI.canAppendAgenda(saved.board, previous)) {
            if (!o.appendToBrief(sessionId, startedAt, saved.board.agenda))
              o.announce(
                "Could not add the agenda. Check your draft and try again.",
                true,
              );
            else if (guideBinding === binding) guide.open = false;
            return;
          }
          return open(projectId, "prepare", { id: sessionId, startedAt });
        } catch {
          if (here())
            o.announce(
              "Could not read the saved agenda. Your notes are unchanged.",
              true,
            );
        } finally {
          addAgenda.removeAttribute("aria-busy");
        }
      }),
    );
    for (const action of ["library-project-files", "library-project-restore"])
      ui(action).addEventListener(
        "click",
        safe(async () => {
          if (register.hasDrafts() || review.hasDrafts() || work.hasDrafts()) {
            // Use the standard path to resume an unfinished editor.
            heading.click();
            return;
          }
          if (!(await open()) || host.hidden || ui("project-files").hidden)
            return;
          const section = ui("project-files-heading");
          section.tabIndex = -1;
          section.focus({ preventScroll: true });
          section.scrollIntoView({ block: "center" });
          if (action === "library-project-restore") file.open("restore");
        }),
      );
    ui("project-exit").addEventListener("click", () => {
      if (!work.leave()) return;
      scan++;
      work.close();
      if (fromBrief() || S.isManualNote(doc())) return openNote();
      setView("transcript");
      const canReturn =
        focus?.isConnected &&
        focus !== document.body &&
        !focus.closest("[hidden]");
      (canReturn ? focus : heading).focus();
    });
    ui("project-wide").addEventListener(
      "click",
      safe(() =>
        chrome.tabs.create({
          url: chrome.runtime.getURL("panel.html?view=projects"),
        }),
      ),
    );
    ui("project-return").addEventListener("click", safe(restorePlace));
    ui("review-meeting").addEventListener(
      "click",
      safe(() => openReview()),
    );
    ui("review-recap").addEventListener(
      "click",
      safe(() => openReview(true)),
    );
    function clear() {
      epoch++;
      scan++;
      lookup++;
      selected = "";
      clearSearch = null;
      state = back = reviewContext = current = focus = null;
      bound = "";
      reviewProject = "";
      returningFromNote = null;
      if (!trackDialog.open) endTrack();
      review.clear();
      work.clear();
      host.classList.remove("pj-all", "pj-unselected");
      register.clear();
      file.clear();
      ui("project-return").hidden = true;
      paint(null);
      pick.replaceChildren();
      body.replaceChildren();
      report("");
      ui("project-fresh").textContent = ui("project-summary").textContent = "";
    }
    let checkingSources = 0;
    // Library notices carry no identifiers. Only an open evidence search
    // needs an immediate, coalesced summary read. Preserve results across
    // unrelated edits and avoid reading any transcript or freezing a draft.
    async function recheckSearch() {
      if (host.hidden || !state || !clearSearch) return;
      const snapshot = state,
        clearResults = clearSearch;
      const ticket = ++checkingSources;
      let fresh = false;
      try {
        if (await o.refresh()) {
          const current = new Map(o.meetings().map((m) => [m.id, m]));
          fresh = snapshot.meetings.every((m) => {
            const saved = current.get(m.id);
            return (
              saved &&
              !saved.storageIssue &&
              saved.startedAt === m.startedAt &&
              saved.revision === m.revision
            );
          });
        }
      } catch {
        // A read failure cannot establish that visible quotes still match.
      }
      if (
        fresh ||
        host.hidden ||
        snapshot !== state ||
        clearSearch !== clearResults ||
        ticket !== checkingSources
      )
        return;
      scan++;
      clearResults();
      report(
        "Saved sources may have changed. Reopen the project to check the latest wording.",
        true,
      );
    }
    function external(changeNotice) {
      if (changeNotice ? notices.delete(changeNotice) : ownWrite) return;
      externalRevision++;
      review.recheck();
      register.invalidate?.();
      work.invalidate();
      refresh(true);
      if (host.classList.contains("pj-all")) return;
      if (state) {
        scan++;
        if (clearSearch) clearSearch();
        else ui("project-body").querySelector(".pj-list")?.replaceChildren();
        ui("project-body").querySelector(".pj-confirm")?.remove();
        report(
          "Project records changed in another window. Reopen the project to see the latest version.",
        );
      }
    }
    root.addEventListener("pagehide", clear);
    return {
      refresh,
      clear,
      external,
      recheckSearch,
      agendaGuide,
      readGuide,
      trackSelection,
      wide: safe(() => open()),
      openWork: safe(() => open(undefined, "work")),
      hasDrafts: () =>
        register.hasDrafts() || review.hasDrafts() || work.hasDrafts(),
      reviewDirty: review.hasDrafts,
      stopPreview: review.stopStylePreview,
      beforeLock: () => {
        agendaGuide(null);
        if (trackDialog.open) {
          pendingTrack = null;
          trackGo.disabled = true;
          trackCancel.disabled = false;
          trackPick.disabled = true;
          trackWarning.textContent =
            "Selection expired. Cancel and select the words again. Check Projects for any new project.";
        }
        register.invalidate?.();
        work.beforeLock();
        review.stopStylePreview();
        file.clear();
        if (!register.hasDrafts() && !review.hasDrafts() && !work.hasDrafts())
          clear();
      },
      assigned: () => current,
    };
  }
  root.MinutesProjectPanel = Object.freeze({ create, describePassages });
})(/** @type {any} */ (globalThis));
