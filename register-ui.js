/* Project-scoped, offline register. Only the worker can confirm an event.
 * Evidence stays behind an explicit lookup and source identity check. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity;
  const localZone = () =>
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const dated = (at) => new Date(at).toLocaleString();
  const short = (text) => (text.length > 72 ? text.slice(0, 71) + "…" : text);
  const {
    first,
    entry,
    active,
    agendaTaskReview,
    carryForward,
    canReuseAgenda,
    agendaInsertion,
    stateText,
    agendaLine,
    agendaLinks,
    canAppendAgenda,
  } = root.MinutesAgendaRules;
  /** @type {Array<[string, string, string[]]>} */
  const starters = [
    [
      "recap",
      "General meeting",
      [
        "What do we need to leave with?",
        "Updates since last time",
        "Decisions and open questions",
        "Next steps, owners and dates",
      ],
    ],
    [
      "team",
      "Team check-in",
      [
        "What moved forward?",
        "What is blocked and who can help?",
        "Priorities before we meet again",
      ],
    ],
    [
      "client",
      "Client review",
      [
        "Client priorities",
        "Progress and feedback",
        "Changes to scope or timing",
        "Approvals and next steps",
      ],
    ],
    [
      "interview",
      "Interview",
      [
        "Introductions and context",
        "Questions and examples",
        "Time for their questions",
        "Follow-up and timing",
      ],
    ],
    [
      "study",
      "Class or study group",
      [
        "Learning goal",
        "Concepts to revisit",
        "Examples and practice",
        "Questions and work for next time",
      ],
    ],
    [
      "one-on-one",
      "One-on-one",
      [
        "How are things going?",
        "Priorities and challenges",
        "Feedback in both directions",
        "Support and commitments",
      ],
    ],
    [
      "sales",
      "Discovery call",
      [
        "What prompted the conversation?",
        "Current approach and constraints",
        "Success criteria and timing",
        "Next conversation",
      ],
    ],
    [
      "technical",
      "Technical review",
      [
        "Problem and constraints",
        "Options, risks and trade-offs",
        "Decision and rationale",
        "Validation and rollout",
      ],
    ],
    [
      "solo",
      "Personal planning",
      [
        "What did I learn?",
        "What needs my attention?",
        "What can wait?",
        "My next step",
      ],
    ],
  ];
  // Construct only text the user can inspect and copy. Never put a task in
  // an href or navigate the browser. A pasted address can appear in history.
  function draftAddress(task, { owners = false, dates = true } = {}) {
    const line = (value) => value.replace(/[\s\p{Cc}]+/gu, " ").trim();
    const title = line(task.text);
    const description = [
      owners && task.owner && line(task.owner) && "Owner: " + line(task.owner),
      dates && task.due && "Due: " + task.due,
    ]
      .filter(Boolean)
      .join("\n");
    const plain = [title, description].filter(Boolean).join("\n");
    // Do not let a bidirectional override or an invisible line separator
    // make the displayed fields differ from the copied draft.
    if (!title || /[\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(plain))
      return { title, description, plain: "", address: "" };
    const params = new URLSearchParams({ title });
    if (description) params.set("description", description);
    const address = "https://linear.app/new?" + params.toString();
    return {
      title,
      description,
      plain,
      address: address.length <= 2000 ? address : "",
    };
  }

  // One handoff only. A copy identifies a task version and the fields used
  // for its last copy. Never hold the clipboard text, address or task here.
  function draftCopies() {
    const records = new Map();
    function get({ id, opId }) {
      const copy = records.get(id);
      return copy && copy.opId === opId ? copy : null;
    }
    function record(entry, format, { owners, dates }) {
      const previous = get(entry);
      records.set(entry.id, {
        opId: entry.opId,
        task: format === "task" || !!previous?.task,
        link: format === "link" || !!previous?.link,
        owners,
        dates,
      });
    }
    return {
      get,
      record,
      forget: (id) => records.delete(id),
      clear: () => records.clear(),
    };
  }

  // Evaluate relative dates once per zone for a large register, never against
  // the machine's calendar when a commitment has its own time zone.
  function deadlineCheck() {
    const now = Date.now(),
      days = new Map();
    return (e) => {
      if (!active(e) || !e.due) return "";
      if (!days.has(e.zone)) days.set(e.zone, C.day(now, e.zone));
      const day = days.get(e.zone);
      return e.due < day ? "overdue" : e.due === day ? "today" : "future";
    };
  }
  function node(parent, tag, text = "", cls = "") {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function minor(parent, text) {
    return node(parent, "p", text, "rg-minor");
  }
  function line(parent) {
    return node(parent, "div", "", "rg-line");
  }
  function details(parent, title) {
    const box = node(parent, "details");
    node(box, "summary", title);
    return box;
  }
  function field(parent, label, value = "", type = "text", max = 2000) {
    const box = node(parent, "label", "", "rg-field");
    node(box, "span", label);
    const el = node(
      box,
      type === "textarea" ? "textarea" : type === "select" ? "select" : "input",
    );
    if (type !== "select" && type !== "textarea") el.type = type;
    if (type !== "select") {
      el.value = value;
      el.maxLength = max;
    }
    return el;
  }
  function choice(parent, label, options, value) {
    const sel = field(parent, label, "", "select");
    for (const [key, title] of options) {
      node(sel, "option", title).value = key;
    }
    sel.value = value;
    return sel;
  }
  function check(parent, label, value) {
    const box = node(parent, "label", "", "rg-check");
    const input = node(box, "input");
    input.type = "checkbox";
    input.checked = value;
    node(box, "span", label);
    return input;
  }
  function focus(el) {
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }
  function previewInsertion(
    parent,
    { existing, agenda, destination, button, append, cancel },
  ) {
    const plan = agendaInsertion(existing, agenda);
    const heading = node(parent, "h3", "Preview in notes");
    node(parent, "p", destination, "pj-meta");
    const sample = node(parent, "div", "", "rg-insertion");
    if (existing) {
      node(sample, "span", plan.before, "rg-current-notes");
    }
    const added = node(sample, "span", "", "rg-new-notes");
    added.setAttribute("role", "group");
    added.setAttribute(
      "aria-label",
      existing ? "Agenda starts here" : "Start of your notes",
    );
    added.tabIndex = 0;
    const repeats = plan.inBrief + plan.inAgenda;
    const status = node(parent, "p", "", "pj-meta");
    status.setAttribute("role", "status");
    const skip =
      repeats && plan.withoutRepeats.trim()
        ? check(parent, "Skip repeated topics", false)
        : null;
    const actions = line(parent);
    let next = agenda;
    const confirm = button(actions, "Add to draft", async () => {
      if (confirm.disabled || !parent.isConnected) return;
      confirm.disabled = true;
      if (skip) skip.disabled = true;
      try {
        await append(next);
      } finally {
        confirm.disabled = false;
        if (skip) skip.disabled = false;
      }
    });
    confirm.classList.replace("button-quiet", "button-primary");
    button(actions, "Cancel", cancel);
    const save = node(
      parent,
      "p",
      "Review and save your notes to keep the agenda.",
      "pj-meta",
    );
    function draw() {
      const skipping = skip?.checked;
      next = skipping ? plan.withoutRepeats : agenda;
      added.replaceChildren();
      let from = 0;
      for (const { start, end } of skipping ? [] : plan.highlights) {
        added.append(next.slice(from, start));
        node(added, "mark", next.slice(start, end));
        from = end;
      }
      added.append(next.slice(from));
      added.scrollTop = 0;
      const duplicate = existing.includes(next);
      const over = existing.length + (existing ? 2 : 0) + next.length - 1000000;
      confirm.disabled = duplicate || over > 0;
      save.hidden = confirm.disabled;
      status.classList.toggle(
        "rg-attention",
        confirm.disabled || (repeats > 0 && !skipping),
      );
      const matches = [];
      if (plan.inBrief)
        matches.push(
          plan.inBrief +
            (plan.inBrief === 1
              ? " topic already in your notes"
              : " topics already in your notes"),
        );
      if (plan.inAgenda)
        matches.push(
          plan.inAgenda +
            (plan.inAgenda === 1
              ? " repeat in the agenda"
              : " repeats in the agenda"),
        );
      if (repeats > plan.highlights.length)
        matches.push("First " + plan.highlights.length + " highlighted");
      status.textContent = duplicate
        ? "This text is already in your notes. Nothing added."
        : over > 0
          ? "Shorten your notes or agenda by " +
            over.toLocaleString() +
            (over === 1 ? " character." : " characters.")
          : skipping
            ? repeats +
              (repeats === 1
                ? " repeated topic skipped"
                : " repeated topics skipped")
            : matches.join(" · ");
    }
    skip?.addEventListener("change", draw);
    parent.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    });
    draw();
    focus(heading);
    // Keep the decision and its context together when the button was near
    // the bottom of the panel. On short screens leave the heading in view.
    if (parent.offsetHeight < window.innerHeight)
      parent.scrollIntoView({ block: "nearest" });
  }
  function create(opts) {
    const host = opts.host;
    const pageSize = 6;
    let page = 0,
      kind = "actions",
      filters = {},
      scope = "",
      order = "latest",
      archived = false,
      epoch = 0,
      projectId = "",
      status,
      view,
      dirty = false,
      busy = false;
    let board, links, meetings;
    let invalidateExport = null;
    function clear() {
      epoch++;
      invalidateExport = null;
      busy = false;
      dirty = false;
      projectId = "";
      filters = {};
      scope = "";
      order = "latest";
      archived = false;
      page = 0;
      view = status = board = links = meetings = null;
      host.replaceChildren();
      host.hidden = true;
    }
    function current(token) {
      return (
        projectId && epoch === token && opts.state()?.projectId === projectId
      );
    }
    function same(token) {
      return current(token) && opts.state().board?.revision === board.revision;
    }
    function say(text, bad = false) {
      if (!status) return;
      status.classList.toggle("rg-error", bad);
      status.textContent = text;
      if (bad) focus(status);
    }
    function button(parent, label, run, primary = false) {
      const token = epoch;
      const el = node(
        parent,
        "button",
        label,
        "button " + (primary ? "button-primary" : "button-quiet"),
      );
      el.type = "button";
      el.addEventListener("click", async () => {
        if (busy || !current(token)) return;
        if (!same(token)) {
          say("This project changed. Reopen it before continuing.", true);
          return;
        }
        try {
          await run();
        } catch {
          if (current(token))
            say(
              "Could not complete this step. Check the project or reopen it.",
              true,
            );
        }
      });
      return el;
    }
    function leave() {
      return !dirty || window.confirm("Discard the edits in this view?");
    }
    function frame(title, backToList = false) {
      epoch++;
      invalidateExport = null;
      dirty = false;
      busy = false;
      host.replaceChildren();
      host.hidden = false;
      const shell = node(host, "div", "", "rg-shell");
      const row = line(shell);
      row.classList.add("rg-title");
      const heading = node(row, "h2", title);
      button(row, backToList ? "Return to register" : "Back to project", () => {
        if (!leave()) return;
        if (backToList) return list();
        clear();
        opts.close();
      }).classList.add("rg-back");
      status = node(shell, "p", "", "rg-status");
      status.setAttribute("role", "status");
      if (archived)
        node(
          shell,
          "p",
          "Archived project. Unarchive it in Overview to make changes.",
          "rg-alert",
        );
      view = node(shell, "div", "", "rg-stack");
      focus(heading);
    }
    function refresh() {
      const state = opts.state();
      if (!state?.board || state.projectId !== state.board.projectId)
        return false;
      ({ projectId, board, links } = state);
      archived = !!state.projects.find((p) => p.id === projectId)?.archived;
      const scoped = new Map(
        links
          .filter((l) => l.projectId === projectId)
          .map((l) => [l.sessionId, l]),
      );
      meetings = state.meetings
        .filter((m) => scoped.get(m.id)?.startedAt === m.startedAt)
        .sort((a, b) => b.startedAt - a.startedAt);
      return true;
    }
    function open(tab, seed = null) {
      clear();
      if (!refresh()) return;
      kind = tab;
      if (tab === "prepare") {
        prepare("", seed);
        return;
      }
      if (!["decisions", "actions"].includes(tab)) return;
      if (seed?.inspect && seed.id) {
        list("", "", seed.id);
        return;
      }
      if (seed && (seed.id || seed.source || seed.text) && !archived) {
        const item = seed.id && board[kind].find((i) => i.id === seed.id);
        if (seed.id && !item) {
          list("The selected entry is unavailable.");
          return;
        }
        const lines =
          tab === "actions" &&
          !item &&
          seed.fromNote &&
          !seed.source &&
          C.noteLines(seed.text);
        if (lines?.length) return editLines(seed, lines);
        edit(
          item,
          seed.source || seed.text ? seed : null,
          !!(item && tab === "actions" && seed.reschedule),
        );
      } else {
        if (seed?.sessionId) filters = { sessionId: seed.sessionId };
        if (seed?.scope) scope = seed.scope;
        list();
      }
    }
    async function commit(type, payload, resume = null) {
      if (busy) return;
      const token = epoch;
      busy = true;
      view.inert = true;
      say("Saving in this vault…");
      try {
        await opts.ask(type, { projectId, ...payload });
        if (!current(token)) return;
        await opts.reload();
        if (!current(token) || !refresh()) return;
        if (resume) resume();
        else if (kind === "prepare") prepare("Agenda saved in this project.");
        else list("Saved. Previous versions remain in History.");
      } catch (error) {
        if (!current(token)) return;
        const message =
          error?.code === "project-limit"
            ? "The register is full. Back up this project before continuing."
            : "Save unconfirmed. Check the source, free space or a change in another panel. Retry or reopen to see the latest copy.";
        say(message, true);
        button(status, "Reload latest", async () => {
          if (!leave()) return;
          await opts.reload();
          if (current(token) && refresh()) open(kind);
        });
      } finally {
        if (current(token)) {
          busy = false;
          view.inert = false;
        }
      }
    }
    function meeting(source) {
      return meetings.find(
        (m) => m.id === source.sessionId && m.startedAt === source.startedAt,
      );
    }
    function meetingName(m) {
      return (m.title || "Untitled meeting") + " · " + dated(m.startedAt);
    }
    function citation(parent, source, expanded = false, onValid = null) {
      if (!source) {
        minor(parent, "Manual entry");
        return;
      }
      const m = meeting(source);
      if (!m) {
        minor(parent, "Evidence unavailable in this project.");
        return;
      }
      const token = epoch;
      const box = details(
        parent,
        (m.revision !== source.sourceRevision
          ? "Check changed source · "
          : "Source · ") + meetingName(m),
      );
      const content = node(box, "div", "", "rg-evidence");
      let requested = false;
      box.addEventListener("toggle", async () => {
        if (!box.open || requested || !same(token)) return;
        requested = true;
        content.textContent = "Checking evidence…";
        try {
          const result = await opts.ask("project:source", {
            projectId,
            source,
          });
          if (!same(token) || !content.isConnected) return;
          content.replaceChildren();
          if (result.stale)
            node(
              content,
              "strong",
              "Source changed. Check the current evidence before relying on the earlier entry.",
              "rg-alert",
            );
          if (source.turnId) {
            minor(
              content,
              (result.speaker || "Speaker unknown") + " · " + dated(result.at),
            );
            node(
              content,
              "blockquote",
              result.quote || "No wording available.",
            );
            if (result.original && result.original !== result.quote)
              node(content, "p", "Original · " + result.original);
          }
          if (source.slideId) {
            node(
              content,
              "strong",
              "Slide · " + (result.slideTitle || "Untitled"),
            );
            if (result.slideNotes) node(content, "p", result.slideNotes);
          }
          button(content, "Open evidence", () => opts.openSource(source));
          if (!result.stale) onValid?.();
        } catch {
          if (same(token)) {
            requested = false;
            content.textContent =
              "Source unavailable. Close and reopen this section to retry.";
          }
        }
      });
      box.open = expanded;
    }
    function describe(parent, event, category, current = true) {
      node(parent, "p", event.text, "rg-text");
      const due = current && category === "actions" && deadlineCheck()(event);
      const warning =
        due === "overdue" || ["blocked", "disputed"].includes(event.status);
      node(
        parent,
        "p",
        stateText(event, category, current) +
          (due === "today" ? " · Today" : ""),
        warning ? "rg-state rg-attention" : "rg-state",
      );
      if (category === "actions" && (event.rawDue || event.due))
        minor(
          parent,
          (event.rawDue ? "“" + event.rawDue + "” · " : "") +
            event.zone +
            (event.rawDue && !event.due ? " · Date unresolved" : ""),
        );
      if (event.note) node(parent, "p", event.note, "rg-note");
      minor(
        parent,
        first(event.operation) +
          " · " +
          dated(event.at) +
          (!event.source && !event.operation.endsWith("source removed")
            ? " · Manual entry"
            : ""),
      );
      if (event.source) citation(parent, event.source);
    }
    function changes(parent, before, after) {
      const updates = [];
      for (const [key, title] of [
        ["status", "Status"],
        ["owner", "Owner"],
        ["due", "Due date"],
        ["rawDue", "Original deadline"],
        ["zone", "Time zone"],
      ]) {
        if (before[key] !== after[key])
          updates.push(
            title +
              " · " +
              (before[key] || "None") +
              " → " +
              (after[key] || "None"),
          );
      }
      if (before.text !== after.text) updates.push("Wording changed");
      if (before.related !== after.related)
        updates.push(
          after.related ? "Linked to another entry" : "Link removed",
        );
      if (
        after.source &&
        (before.source?.sessionId !== after.source.sessionId ||
          before.source?.turnId !== after.source.turnId ||
          before.source?.slideId !== after.source.slideId)
      )
        updates.push("New meeting evidence");
      if (before.note !== after.note && !updates.length)
        updates.push("Note changed");
      if (updates.length) node(parent, "p", updates.join("\n"), "rg-delta");
    }
    function relation(parent, event, category, go) {
      if (!event.related) return;
      const related = board[category].find((i) => i.id === event.related);
      if (related)
        button(
          parent,
          (category === "actions" ? "Merged into · " : "Superseded by · ") +
            short(C.latest(related).text),
          () => go(related),
        );
    }
    function history(parent, item, category, canUndo) {
      let position = 0;
      const trail = [item];
      function show(selected) {
        parent.replaceChildren();
        const heading = node(
          parent,
          "h3",
          "History · " +
            selected.events.length +
            (selected.events.length === 1 ? " version" : " versions"),
        );
        if (trail.length > 1)
          button(parent, "Previous item", () => {
            trail.pop();
            position = 0;
            show(trail.at(-1));
          });
        const follow = (other) => {
          const index = trail.indexOf(other);
          if (index >= 0) trail.length = index + 1;
          else trail.push(other);
          position = 0;
          show(other);
        };
        const incoming = board[category].filter(
          (i) => C.latest(i).related === selected.id,
        );
        if (incoming.length) {
          const linksBox = details(
            parent,
            (category === "actions" ? "Earlier actions" : "Earlier decisions") +
              " (" +
              incoming.length +
              ")",
          );
          const target = choice(
            linksBox,
            "Linked history",
            incoming.map((i) => [i.id, short(C.latest(i).text)]),
            incoming[0].id,
          );
          button(linksBox, "Follow earlier item", () =>
            follow(incoming.find((i) => i.id === target.value)),
          );
        }
        const events = selected.events.slice().reverse();
        for (const event of events.slice(position, position + pageSize)) {
          const index = selected.events.indexOf(event);
          const card = node(parent, "div", "", "rg-card rg-version");
          node(
            card,
            "strong",
            "Version " +
              (index + 1) +
              (event === events[0] ? " · Current" : ""),
            "rg-meta",
          );
          if (index) changes(card, selected.events[index - 1], event);
          describe(card, event, category, event === events[0]);
          relation(card, event, category, follow);
        }
        const controls = line(parent);
        if (position)
          button(controls, "Newer versions", () => {
            position -= pageSize;
            show(selected);
          });
        if (events.length > position + pageSize)
          button(controls, "Older versions", () => {
            position += pageSize;
            show(selected);
          });
        if (canUndo && events.length > 1) {
          const opId = crypto.randomUUID();
          button(controls, "Undo last change", () => {
            if (
              window.confirm(
                "Restore the previous version as a new event? Both versions will remain in History.",
              )
            )
              return commit("project:change", {
                input: {
                  kind: category,
                  id: selected.id,
                  opId,
                  expectedRevision: board.revision,
                  undo: true,
                },
              });
          });
        }
        focus(heading);
      }
      show(item);
    }
    function historyButton(
      parent,
      controls,
      item,
      category,
      canUndo,
      expand = false,
    ) {
      const box = node(parent, "div", "", "rg-stack rg-history");
      const toggle = button(controls, "History", () => {
        if (box.hidden) history(box, item, category, canUndo);
        else box.replaceChildren();
        box.hidden = !box.hidden;
        toggle.setAttribute("aria-expanded", String(!box.hidden));
        if (!box.hidden) focus(box.querySelector("h3"));
      });
      box.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      if (expand) {
        box.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        history(box, item, category, canUndo);
      }
    }
    function filterForm(parent) {
      const d = details(
        parent,
        "Filters" + (Object.values(filters).some(Boolean) ? " applied" : ""),
      );
      const box = node(d, "div", "", "rg-grid");
      const query = field(box, "Find text", filters.query);
      const status = choice(
        box,
        "Status filter",
        [["", "Every status"], ...states().map((s) => [s, first(s)])],
        filters.status || "",
      );
      const session = choice(
        box,
        "Meeting",
        [
          ["", "All project meetings"],
          ...meetings.map((m) => [m.id, meetingName(m)]),
        ],
        filters.sessionId || "",
      );
      const owner =
        kind === "actions" ? field(box, "Owner filter", filters.owner) : null;
      const from = owner && field(box, "Due from", filters.from, "date");
      const to = owner && field(box, "Due through", filters.to, "date");
      const overdue = owner && check(box, "Only overdue", !!filters.overdue);
      const controls = line(d);
      const apply = () => {
        if (from?.value && to?.value && from.value > to.value) {
          say("Choose a start date on or before the end date.", true);
          return;
        }
        filters = {
          query: query.value,
          status: status.value,
          sessionId: session.value,
          owner: owner?.value || "",
          from: from?.value || "",
          to: to?.value || "",
          overdue: overdue?.checked || false,
        };
        page = 0;
        list();
      };
      button(controls, "Apply filters", apply, true);
      box.addEventListener("keydown", (e) => {
        if (
          e.key === "Enter" &&
          !e.isComposing &&
          [query, owner].includes(e.target)
        ) {
          e.preventDefault();
          apply();
        }
      });
      button(controls, "Reset", () => {
        filters = {};
        scope = "";
        page = 0;
        list();
      });
    }
    function states() {
      return kind === "actions" ? C.states : C.decisionStates;
    }
    function list(note = "", restore = "", inspect = "", resume = null) {
      frame(kind === "actions" ? "Action register" : "Decision history");
      const tools = node(view, "div", "", "rg-tools");
      const controls = line(tools);
      if (!archived)
        button(controls, "Add " + entry(kind), () => edit(null, null), true);
      const tasks = kind === "actions";
      const deadline = deadlineCheck();
      const choices = tasks
        ? [
            ["active", "Active", active],
            ["overdue", "Overdue", (e) => deadline(e) === "overdue"],
            ["today", "Due today", (e) => deadline(e) === "today"],
            ["blocked", "Blocked", (e) => e.status === "blocked"],
            ["unassigned", "Unassigned", (e) => active(e) && !e.owner],
            ["undated", "No date", (e) => active(e) && !e.due],
          ]
        : C.decisionStates.map((s) => [s, first(s), (e) => e.status === s]);
      const filtered = filters.overdue
        ? C.filter(board[kind], { ...filters, overdue: false }).filter(
            (i) => deadline(C.latest(i)) === "overdue",
          )
        : C.filter(board[kind], filters);
      const groups = [
        ["", "All", filtered],
        ...choices.map(([key, label, test]) => [
          key,
          label,
          filtered.filter((i) => test(C.latest(i))),
        ]),
      ];
      const matches = (groups.find(([key]) => key === scope) || groups[0])[2];
      const quick = node(tools, "div", "", "rg-quick");
      quick.setAttribute("role", "group");
      quick.setAttribute(
        "aria-label",
        tasks ? "Action views" : "Decision views",
      );
      for (const [key, label, items] of groups) {
        if (!items.length && key && key !== scope) continue;
        const el = button(quick, label + " " + items.length, () => {
          scope = key;
          page = 0;
          list("", "scope");
        });
        el.setAttribute("aria-pressed", String(scope === key));
        if (restore === "scope" && scope === key)
          el.focus({ preventScroll: true });
      }
      const ordering = [
        ["latest", "Latest changes"],
        ["first", "Oldest entries"],
        ...(tasks
          ? [
              ["due", "Due date"],
              ["owner", "Owner"],
            ]
          : []),
      ];
      const sort = choice(controls, "Sort by", ordering, order);
      sort.parentElement.classList.add("rg-sort");
      sort.addEventListener("change", () => {
        order = sort.value;
        page = 0;
        list("", "sort");
      });
      if (restore === "sort") sort.focus({ preventScroll: true });
      matches.sort((a, b) => {
        if (order === "first") return a.events[0].at - b.events[0].at;
        const x = C.latest(a),
          y = C.latest(b);
        if (["owner", "due"].includes(order)) {
          const left = x[order],
            right = y[order];
          if (Boolean(left) !== Boolean(right)) return left ? -1 : 1;
          if (left !== right) return left.localeCompare(right);
        }
        return y.at - x.at;
      });
      if (inspect) {
        const position = matches.findIndex((item) => item.id === inspect);
        if (position >= 0) page = Math.floor(position / pageSize);
        else say("The selected entry is unavailable.", true);
      }
      page = Math.max(
        0,
        Math.min(page, Math.ceil(matches.length / pageSize) - 1),
      );
      if (tasks && matches.length) {
        const groups = C.taskGroups(matches, meetings, filters.sessionId);
        if (
          resume &&
          groups.some((g) =>
            g.items.some(
              (i) => i.id === resume.id && C.latest(i).opId === resume.opId,
            ),
          )
        ) {
          exportView(matches, groups, resume);
          return;
        }
        if (groups.length)
          controls.insertBefore(
            button(controls, "Hand off tasks", () =>
              exportView(matches, groups),
            ),
            sort.parentElement,
          );
        controls.insertBefore(
          button(controls, "Prepare export", () => exportView(matches)),
          sort.parentElement,
        ).title = "Full action details, including notes and source IDs";
      }
      filterForm(tools);
      const applied = [
        filters.query && "Text · “" + filters.query + "”",
        filters.status && first(filters.status),
        filters.sessionId &&
          "Meeting · " +
            (meetings.find((m) => m.id === filters.sessionId)?.title ||
              "Unavailable"),
        filters.owner && "Owner · " + filters.owner,
        filters.from && "Due from " + filters.from,
        filters.to && "Due through " + filters.to,
        filters.overdue && "Overdue",
      ].filter(Boolean);
      if (applied.length || scope) {
        const row = line(tools);
        if (applied.length) minor(row, applied.join(" · "));
        button(row, "Clear filters", () => {
          filters = {};
          scope = "";
          page = 0;
          list();
        }).classList.add("rg-link");
      }
      if (note) say(note);
      if (matches.length)
        minor(
          view,
          "Showing " +
            (page * pageSize + 1) +
            "–" +
            Math.min((page + 1) * pageSize, matches.length) +
            " of " +
            matches.length +
            " " +
            (matches.length === 1 ? entry(kind) : kind),
        );
      if (!matches.length)
        node(
          view,
          "p",
          board[kind].length
            ? "No entries match these filters."
            : "No confirmed " +
                kind +
                " yet. Use Search to find a source or add a manual entry.",
        );
      for (const item of matches.slice(
        page * pageSize,
        (page + 1) * pageSize,
      )) {
        const card = node(view, "article", "", "rg-card");
        const event = C.latest(item);
        describe(card, event, kind);
        if (tasks && C.actionNote(item) !== event.note)
          minor(card, "Issue key · " + C.issueReference(item).key);
        const row = line(card);
        if (!archived) button(row, "Edit", () => edit(item, null));
        if (!archived && tasks && active(event) && !event.related) {
          row.classList.add("rg-actions");
          button(row, event.due ? "Reschedule" : "Set due date", () =>
            edit(item, null, true),
          );
        }
        historyButton(card, row, item, kind, !archived, inspect === item.id);
        if (!archived && opts.prepare)
          button(row, "Add to agenda", () =>
            opts.prepare({ id: item.id, category: kind }),
          );
        if (event.related) minor(card, "See History to follow the link.");
        else if (!event.source) {
          const prior = item.events.findLast((e) => e.source);
          if (prior) {
            minor(card, "Earlier evidence");
            citation(card, prior.source);
          }
        }
      }
      pager(view, page, matches.length, (next) => {
        page = next;
        list();
      });
    }
    function pager(parent, currentPage, count, change) {
      if (count <= pageSize) return;
      const row = line(parent);
      if (currentPage) button(row, "Previous", () => change(currentPage - 1));
      minor(
        row,
        "Page " + (currentPage + 1) + " of " + Math.ceil(count / pageSize),
      );
      if (count > (currentPage + 1) * pageSize)
        button(row, "Next", () => change(currentPage + 1));
    }
    // An explicit selection may span multiple commitments. Keep this list
    // transient until the user approves the exact set and project together.
    function editLines(seed, lines) {
      frame("Review actions");
      view.classList.add("rg-note-review", "rg-manual-batch");
      const project = opts
        .state()
        .projects.find((p) => p.id === projectId).name;
      const zone = localZone();
      const existing = new Set(
        board.actions.map((item) => C.fold(C.latest(item).text)),
      );
      const instructions = minor(
        view,
        "One action per line in " +
          project +
          ". Uncheck anything private. Your note stays as written.",
      );
      instructions.id = "batch-privacy";
      const bar = line(view);
      if (seed.text.length <= 2000) {
        button(bar, "Keep as one action", () => {
          if (leave()) edit(null, seed);
        }).classList.add("rg-link");
      }
      const count = node(bar, "span", "", "rg-minor");
      count.setAttribute("role", "status");
      const listBox = node(view, "div", "", "rg-stack");
      const entries = lines.map((label, index) => {
        const card = node(listBox, "div", "", "rg-card");
        const select = check(card, "Action " + (index + 1), true);
        const desc = field(card, "Description", label, "textarea");
        desc.rows = label.length > 65 ? 3 : 2;
        const warning = minor(card, "");
        warning.id = "action-warning-" + index;
        desc.setAttribute("aria-describedby", warning.id);
        const detailsBox = node(card, "div", "", "rg-grid");
        const owner = field(detailsBox, "Owner", "", "text", 180);
        owner.placeholder = "Unassigned";
        const due = field(detailsBox, "Due date", "", "date");
        return {
          card,
          desc,
          select,
          owner,
          due,
          warning,
          detailsBox,
          duplicate: false,
          duplicateKey: "",
          opId: crypto.randomUUID(),
        };
      });
      minor(view, "Open · Manual entries · " + zone);
      const controls = line(view);
      const save = button(
        controls,
        "Confirm actions",
        () => {
          update();
          const chosen = entries.filter((row) => row.select.checked);
          if (!chosen.length) return;
          for (const row of chosen) {
            if (!row.desc.value.trim()) {
              say("Enter a description or uncheck this line.", true);
              row.desc.focus();
              return;
            }
            if (
              row.due.validity.badInput ||
              (row.due.value && !C.dateOnly(row.due.value))
            ) {
              say("Use a full calendar date or leave it blank.", true);
              row.due.focus();
              return;
            }
          }
          return commit("project:change", {
            expectedProjectName: project,
            input: {
              manualActions: chosen.map((row) => ({
                text: row.desc.value,
                owner: row.owner.value,
                due: row.due.value,
                opId: row.opId,
                distinct: row.duplicate,
              })),
              zone,
              expectedRevision: board.revision,
              confirmed: true,
            },
          });
        },
        true,
      );
      save.id = "actions-confirm-lines";
      save.setAttribute("aria-describedby", instructions.id);
      button(controls, "Cancel", () => {
        if (leave()) list();
      });
      function update() {
        const seen = new Set();
        let selected = 0;
        for (const row of entries) {
          const key = C.fold(row.desc.value);
          const duplicate = !!key && (existing.has(key) || seen.has(key));
          if (duplicate && key !== row.duplicateKey) row.select.checked = false;
          row.duplicateKey = duplicate ? key : "";
          row.duplicate = duplicate;
          row.warning.hidden = !duplicate;
          if (duplicate)
            row.warning.textContent =
              (existing.has(key)
                ? "Already in this project. "
                : "Repeated in this list. ") +
              (row.select.checked
                ? "Saving as a separate action."
                : "Check to keep a separate action.");
          else row.warning.textContent = "";
          row.card.classList.toggle("rg-duplicate", duplicate);
          row.detailsBox.hidden = !row.select.checked;
          if (row.select.checked) {
            selected++;
            if (key) seen.add(key);
          }
        }
        count.textContent = selected + " of " + entries.length + " selected";
        save.textContent =
          selected === 1
            ? "Confirm 1 action"
            : "Confirm " + selected + " actions";
        save.disabled = !selected;
      }
      listBox.addEventListener("input", (event) => {
        dirty = true;
        const row = entries.find((row) =>
          [row.select, row.desc, row.owner, row.due].includes(event.target),
        );
        if (row) row.opId = crypto.randomUUID();
        if (row?.select === event.target || row?.desc === event.target)
          update();
      });
      update();
    }
    function edit(item, seed, reschedule = false) {
      const title = entry(kind),
        isTask = kind === "actions";
      frame(
        reschedule
          ? "Change due date"
          : (item ? "Update " : "Confirm ") + title,
      );
      const old = item && C.latest(item);
      const source = seed?.source || null;
      const name = first(title);
      let verified = !source;
      const quickEntry = isTask && !item && seed?.fromNote && !source;
      // Capture the name the user actually reviewed, even if a peer
      // renames this project while the form is open.
      const quickProject =
        quickEntry &&
        opts.state().projects.find((p) => p.id === projectId).name;
      if (quickEntry) {
        view.classList.add("rg-note-review");
        minor(
          view,
          "New action in " +
            quickProject +
            ". Your original note stays as written.",
        );
      }
      if (source) {
        const proposal = node(view, "section", "", "rg-card");
        node(proposal, "h3", "Proposed from a meeting");
        if (seed.text) node(proposal, "p", seed.text);
        minor(
          proposal,
          "Check the exact words, speaker and conditions. A mention is not a commitment.",
        );
        citation(proposal, source, true, () => {
          verified = true;
        });
      }
      if (item) {
        const before = details(view, "Current " + title);
        describe(before, old, kind);
        if (!old.source) {
          const prior = item.events.findLast((e) => e.source);
          if (prior) citation(before, prior.source, true);
        }
        before.open = !!source;
        if (source && old.source && before.querySelector("details"))
          before.querySelector("details").open = true;
      }
      const editor = node(view, "div", "", "rg-card");
      if (reschedule) {
        node(editor, "p", old.text, "rg-text");
        minor(editor, stateText(old, kind) + " · " + old.zone);
      }
      const fields = reschedule
        ? details(editor, "Other action details")
        : editor;
      const description = field(
        fields,
        "Description",
        old?.text || seed?.text || "",
        "textarea",
      );
      description.rows = quickEntry && seed.text.length < 66 ? 2 : 3;
      if (old && seed?.text && seed.text !== old.text)
        button(editor, "Use proposed wording", () => {
          description.value = seed.text;
          description.focus();
          dirty = true;
          matches();
        });
      const candidates = node(fields, "div", "", "rg-stack");
      const formGrid = node(fields, "div", "", "rg-grid");
      const more = quickEntry
        ? details(fields, "Status, time zone & notes")
        : null;
      const advanced = more ? node(more, "div", "", "rg-grid") : formGrid;
      const state = choice(
        advanced,
        "Status",
        states().map((s) => [s, first(s)]),
        old?.status || states()[0],
      );
      const owner =
        isTask &&
        field(formGrid, "Owner", old?.owner ?? seed?.owner ?? "", "text", 180);
      const raw =
        isTask &&
        field(
          advanced,
          "Original deadline",
          old?.rawDue ?? seed?.rawDue ?? seed?.due ?? "",
          "text",
          200,
        );
      const due =
        isTask &&
        field(
          reschedule ? editor : formGrid,
          "Due date",
          old?.due ?? seed?.due ?? "",
          "date",
        );
      const evidenceDate = source?.startedAt;
      const zone = source
        ? links.find(
            (l) =>
              l.sessionId === source.sessionId &&
              l.startedAt === source.startedAt,
          )?.zone
        : old?.zone;
      const zoneInput =
        isTask && field(advanced, "Time zone", zone || localZone(), "text", 80);
      if (isTask) {
        owner.placeholder = "Unassigned";
        raw.placeholder = "As spoken, e.g. next Friday";
        const dateHelp = minor(
          more || fields,
          source
            ? (old
                ? "Changing the date leaves the description as written. Check both. "
                : "") +
                "Resolve dates from " +
                C.day(evidenceDate, zone || localZone()) +
                " in the meeting time zone. Leave unclear dates blank or confirm a specific date."
            : "Manual change. Use a calendar date or leave it unknown. Relative expressions need new meeting evidence.",
        );
        dateHelp.id = "rg-date-guidance";
        if (!more && !reschedule) {
          raw.setAttribute("aria-describedby", dateHelp.id);
          due.setAttribute("aria-describedby", dateHelp.id);
        }
        raw.addEventListener("input", () => {
          due.value = "";
        });
        button(advanced, "Resolve date", () => {
          const resolved = C.suggestDate(
            raw.value,
            evidenceDate,
            zoneInput.value.trim(),
          );
          if (!resolved) {
            say(
              "Ambiguous deadline. Confirm a specific date or leave it unknown.",
              true,
            );
            return;
          }
          dirty = true;
          due.value = resolved;
          say("Suggested " + resolved + ". Check before confirming.");
        });
        if (reschedule) {
          const shortcuts = line(editor);
          shortcuts.classList.add("rg-shortcuts");
          for (const label of ["Today", "Tomorrow", "In 7 days"])
            button(shortcuts, label, () => {
              const zone = zoneInput.value.trim();
              const date = C.suggestDate(label, Date.now(), zone);
              if (!date) {
                fields.open = true;
                say("Check the time zone in Other action details.", true);
                return;
              }
              if (due.value !== date) {
                due.value = date;
                dirty = true;
              }
              say("Due " + date + " in " + zone + ". Confirm to save.");
            });
        }
      }
      const note = field(more || editor, "Note", "", "textarea", 1500);
      note.rows = 2;
      note.placeholder = isTask
        ? "Blocker, dependency or resolution"
        : "Reason, disagreement or amendment";
      if (reschedule)
        note.placeholder =
          old.status === "blocked"
            ? "Explain the blocker (required)"
            : "Reason for the change (optional)";
      const attribution = minor(
        editor,
        source
          ? "This change will cite the evidence above."
          : quickEntry
            ? "Manual entry · " + first(state.value) + " · " + zoneInput.value
            : "This update will be labeled as a manual entry.",
      );
      if (quickEntry) {
        const describeEntry = () => {
          attribution.textContent =
            "Manual entry · " +
            first(state.value) +
            " · " +
            (zoneInput.value.trim() || localZone());
        };
        state.addEventListener("change", describeEntry);
        zoneInput.addEventListener("input", describeEntry);
      }
      const options = board[kind].filter((i) => i !== item);
      const related =
        item && options.length
          ? choice(
              fields,
              isTask ? "Merge into" : "Superseded by",
              [
                ["", "No link"],
                ...options.map((i) => [i.id, short(C.latest(i).text)]),
              ],
              old.related,
            )
          : null;
      const target = node(fields, "div", "", "rg-stack");
      if (reschedule) editor.append(fields);
      function compare() {
        target.replaceChildren();
        const link = options.find((i) => i.id === related?.value);
        if (!link) return;
        state.value = isTask ? "canceled" : "superseded";
        minor(
          target,
          isTask
            ? "This entry will be canceled and linked to the surviving action. Both histories remain available."
            : "The later decision will supersede this one. Both statements remain available.",
        );
        describe(target, C.latest(link), kind);
      }
      related?.addEventListener("change", compare);
      if (old?.related) compare();
      editor.addEventListener("input", () => {
        dirty = true;
      });
      let distinct = null;
      function matches() {
        if (item) return;
        candidates.replaceChildren();
        distinct = null;
        const duplicates = C.similar(board[kind], description.value);
        for (const option of duplicates) {
          const box = node(candidates, "div", "", "rg-card");
          node(box, "h3", "Possible match");
          describe(box, C.latest(option), kind);
          button(box, "Update this " + title, () => {
            if (leave()) edit(option, seed);
          });
        }
        if (duplicates.length)
          distinct = check(candidates, "Keep as a distinct " + title, false);
        if (options.length) {
          const d = details(candidates, "Link to an existing " + title);
          const select = choice(
            d,
            "Existing " + title,
            options.map((i) => [i.id, short(C.latest(i).text)]),
            options[0].id,
          );
          button(d, "Compare before updating", () => {
            if (leave())
              edit(
                options.find((i) => i.id === select.value),
                seed,
              );
          });
        }
      }
      matches();
      description.addEventListener("change", matches);
      const controls = line(view);
      let opId = "",
        fingerprint = "";
      button(
        controls,
        "Confirm " + title,
        () => {
          const value = {
            text: description.value,
            owner: owner?.value || "",
            status: state.value,
            rawDue: raw?.value || "",
            due: due?.value || "",
            zone: zoneInput?.value?.trim() || zone || localZone(),
            note: note.value,
            source,
            related: related?.value || "",
            confirmed: true,
          };
          if (!verified) {
            say(
              "Check the meeting source before you confirm. Reopen the latest proposal if it changed.",
              true,
            );
            return;
          }
          if (reschedule && !dirty) {
            say(
              "Choose a new date or edit the action before confirming.",
              true,
            );
            return;
          }
          if (
            isTask &&
            (due.validity.badInput || (value.due && !C.dateOnly(value.due)))
          ) {
            say("Enter a complete due date or clear the field.", true);
            return;
          }
          if (!value.text.trim() || value.text.length > 2000) {
            say("Use a description of 1–2,000 characters.", true);
            return;
          }
          if (!C.validZone(value.zone)) {
            if (more) more.open = true;
            say("Enter a valid time zone such as " + localZone() + ".", true);
            return;
          }
          if (distinct && !distinct.checked) {
            say(
              "Compare the possible match. Update it or confirm a distinct " +
                title +
                ".",
              true,
            );
            return;
          }
          if (
            !source &&
            !value.note.trim() &&
            ["blocked", "completed"].includes(value.status)
          ) {
            if (more) more.open = true;
            say("Add a note about the blocker or resolution.", true);
            return;
          }
          if (
            value.related &&
            value.status !== (isTask ? "canceled" : "superseded")
          ) {
            say("Remove the link before changing the status.", true);
            return;
          }
          if (
            value.related &&
            !window.confirm(
              isTask
                ? "Merge this action into the selected action? Both histories will be kept."
                : "Confirm the later decision supersedes this one? Both statements will be kept.",
            )
          )
            return;
          if (
            value.due &&
            value.rawDue &&
            (old?.due !== value.due ||
              old?.rawDue !== value.rawDue ||
              old?.zone !== value.zone) &&
            C.suggestDate(value.rawDue, evidenceDate, value.zone) !==
              value.due &&
            !window.confirm(
              "Confirm " +
                value.due +
                " in " +
                value.zone +
                " for the original expression “" +
                value.rawDue +
                "”?",
            )
          )
            return;
          const key = JSON.stringify(value);
          if (fingerprint !== key) {
            opId = crypto.randomUUID();
            fingerprint = key;
          }
          return commit("project:change", {
            ...(quickEntry ? { expectedProjectName: quickProject } : {}),
            input: {
              kind,
              id: item?.id || "",
              value,
              expectedRevision: board.revision,
              opId,
            },
          });
        },
        true,
      );
      button(
        controls,
        seed && !seed.fromNote ? "Reject proposal" : "Cancel",
        () => {
          if (leave())
            list(
              seed && !seed.fromNote
                ? name + " proposal dismissed. The register is unchanged."
                : "",
            );
        },
      );
    }
    function fullText(items) {
      return items
        .map((item) => {
          const e = C.latest(item);
          return [
            e.text,
            stateText(e, "actions"),
            e.zone + " · " + (e.rawDue || "No original deadline"),
            "Updated " + new Date(e.at).toISOString(),
            C.actionNote(item),
            e.source
              ? [e.source.sessionId, e.source.turnId, e.source.slideId]
                  .filter(Boolean)
                  .join(" · ")
              : "Manual entry",
          ].join("\n");
        })
        .join("\n\n");
    }
    // Match whole titles only. Count keys across the entire paste, even when
    // one of their titles has no corresponding task in this selection.
    function compareIssues(raw, selected) {
      const normalize = (s) => s.trim().replace(/\s+/gu, " ").toLowerCase();
      const tasks = new Map();
      for (const item of selected) {
        if (C.issueReference(item).key) continue;
        const title = normalize(C.latest(item).text);
        tasks.set(title, tasks.has(title) ? null : item);
      }
      const candidates = new Map(),
        keys = new Set(),
        repeated = new Set();
      let invalid = 0;
      for (const row of raw.split("\n")) {
        if (!row.trim()) continue;
        const parts = /^([a-z0-9-]+)(?:[ \t]+(.+))?$/i.exec(row.trim());
        const key = parts && C.issueKey(parts[1]);
        if (key) {
          if (keys.has(key)) repeated.add(key);
          keys.add(key);
        }
        if (!key || !parts[2] || /[\p{Cc}\p{Cf}]/u.test(parts[2])) {
          invalid++;
          continue;
        }
        const item = tasks.get(normalize(parts[2]));
        if (item === undefined) continue;
        candidates.set(
          item,
          candidates.has(item) ? null : { key, title: parts[2] },
        );
      }
      const matches = [],
        warnings = [];
      let ambiguous = false,
        problem = "";
      for (const [item, issue] of candidates) {
        if (!item || !issue || repeated.has(issue.key)) {
          ambiguous = true;
          continue;
        }
        const reason = C.issueProblem(board.actions, item, issue.key);
        if (reason) problem ||= reason;
        else matches.push({ ...issue, id: item.id, opId: C.latest(item).opId });
      }
      if (ambiguous)
        warnings.push("Skipped repeated keys or titles. Check these manually.");
      if (invalid)
        warnings.push(
          "Skipped " +
            invalid +
            (invalid === 1 ? " invalid line." : " invalid lines."),
        );
      if (problem) warnings.push(problem);
      return { matches, total: matches.length, warning: warnings.join(" ") };
    }
    function exportView(items, groups = null, resume = null) {
      frame(groups ? "Hand off tasks" : "Full action export", true);
      const token = epoch;
      const { revision, registryRevision } = opts.state();
      const selected = new Set(groups ? [] : items);
      const copies = resume?.copies || draftCopies();
      view.classList.add("rg-export");
      const box = node(view, "div", "", "rg-card");
      const output = node(view, "div", "", "rg-stack rg-preview");
      const visible = (el) =>
        same(token) &&
        el.isConnected &&
        !el.closest("[hidden], [inert], details:not([open])");
      async function verify(el, item = null) {
        if (!visible(el)) return false;
        const fresh = await opts.read("project:state", { projectId });
        if (!visible(el)) return false;
        if (
          fresh.projectId !== projectId ||
          fresh.revision !== revision ||
          fresh.registryRevision !== registryRevision ||
          fresh.board?.revision !== board.revision ||
          (item &&
            !fresh.board.actions.some(
              (row) =>
                row.id === item.id &&
                C.latest(row).opId === C.latest(item).opId,
            ))
        ) {
          invalidateExport?.();
          return false;
        }
        return true;
      }
      invalidateExport = () => {
        invalidateExport = null;
        selected.clear();
        copies.clear();
        view.replaceChildren();
        say("Reopen the latest actions before sharing.");
        button(view, "Reload actions", async () => {
          await opts.reload();
          if (current(token) && refresh()) list();
        });
      };
      if (groups) {
        const zones = new Map(links.map((l) => [l.sessionId, l.zone]));
        const options = groups.map(({ meeting }, index) => [
          String(index),
          meeting
            ? C.day(meeting.startedAt, zones.get(meeting.id)) +
              " · " +
              (meeting.title || "Untitled meeting")
            : "No linked meeting",
        ]);
        const group = resume
          ? groups.findIndex((g) =>
              g.items.some((item) => item.id === resume.id),
            )
          : 0;
        const source = choice(
          box,
          "Latest meeting cited",
          options,
          String(group),
        );
        source.addEventListener("change", () => {
          issues?.reset(true);
          selected.clear();
          copies.clear();
          items = groups[Number(source.value)].items;
          render(0);
        });
        items = groups[group].items;
        minor(
          box,
          "Choose active tasks. Notes, issue keys and meeting details stay out of the handoff.",
        );
      } else {
        node(
          box,
          "p",
          "Includes private notes, issue keys, original deadlines and source IDs. For a short checklist or task CSV, use Hand off tasks.",
          "rg-alert",
        );
      }
      const pick = line(box);
      const heading = node(pick, "h3");
      heading.setAttribute("aria-live", "polite");
      let index = 0;
      const unlinked =
        groups &&
        button(pick, "Select unlinked", () => {
          selected.clear();
          for (const item of items)
            if (!C.issueReference(item).key) selected.add(item);
          render(index);
        });
      if (!groups)
        button(pick, "Select filtered", () => {
          for (const item of items) selected.add(item);
          render(index);
        });
      const clearAll = button(pick, "Clear all", () => {
        selected.clear();
        render(index);
        focus(heading);
      });
      clearAll.classList.add("rg-link");
      const rows = node(box, "div", "", "rg-choices");
      const copyLabels = new Map();
      const version = (item) => ({ id: item.id, opId: C.latest(item).opId });
      const fields = line(box);
      const owners =
        groups && check(fields, "Include owners", resume?.owners ?? false);
      const dates =
        groups && check(fields, "Include due dates", resume?.dates ?? true);
      fields.addEventListener("change", () => output.replaceChildren());
      const controls = line(box);
      const plain = button(
        controls,
        groups ? "Preview checklist" : "Preview text",
        () => prepareExport(false),
        !!groups,
      );
      const table = button(
        controls,
        groups ? "Preview task CSV" : "Preview CSV",
        () => prepareExport(true),
      );
      const issues = groups && !archived ? pasteIssues() : null;
      const drafts =
        groups && !archived
          ? button(controls, "Task drafts", () => startDrafts(false))
          : null;
      if (drafts) drafts.classList.add("rg-link");
      const copyBar = drafts && line(box);
      const count = copyBar && node(copyBar, "span", "", "rg-minor");
      const reviewCopies =
        copyBar && button(copyBar, "Review copies", () => startDrafts(true));
      if (copyBar) {
        copyBar.classList.add("rg-copies");
        count.setAttribute("role", "status");
      }
      let pending = [];
      function copyLabel(copy) {
        if (!copy) return "";
        if (copy.task && copy.link) return "Task and link copied · No key";
        return copy.task
          ? "Task copied · No key"
          : "Draft link copied · No key";
      }
      function updateCopies() {
        const n = pending.filter(copies.get).length;
        copyBar.hidden = !n;
        count.textContent = n
          ? n +
            (n === 1
              ? " selected copy without a key"
              : " selected copies without keys")
          : "";
        for (const [entry, label] of copyLabels)
          label.textContent = copyLabel(copies.get(entry));
      }
      function tally() {
        issues?.reset();
        output.replaceChildren();
        heading.textContent =
          selected.size + " of " + items.length + " selected";
        clearAll.disabled = plain.disabled = table.disabled = !selected.size;
        if (drafts) {
          pending = items
            .filter((i) => selected.has(i) && !C.issueReference(i).key)
            .map(version);
          drafts.disabled = !pending.length;
          updateCopies();
        }
      }
      function render(next) {
        index = next;
        rows.replaceChildren();
        copyLabels.clear();
        if (unlinked)
          unlinked.hidden =
            !items.some((item) => C.issueReference(item).key) ||
            items.every((item) => C.issueReference(item).key);
        for (const item of items.slice(
          index * pageSize,
          (index + 1) * pageSize,
        )) {
          const e = C.latest(item);
          const row = groups ? node(rows, "div", "", "rg-task") : rows;
          const key = groups && C.issueReference(item).key;
          const input = check(row, e.text, selected.has(item));
          const summary = stateText(e, "actions");
          const meta = node(
            input.nextElementSibling,
            "small",
            summary,
            "rg-meta",
          );
          // Keep the whole date together even when the owner wraps.
          if (groups && e.due) {
            const confirmed = "Due " + e.due;
            meta.textContent = summary.slice(0, -confirmed.length);
            node(meta, "span", confirmed, "rg-due");
          }
          if (key)
            node(
              input.nextElementSibling,
              "small",
              "Linked · " + key,
              "rg-issue-key",
            );
          else if (drafts)
            copyLabels.set(
              version(item),
              node(input.nextElementSibling, "small", "", "rg-copy-label"),
            );
          if (groups && !archived) {
            const action = button(row, key ? "Unlink" : "Link issue", () =>
              editIssue(item, key, action),
            );
            action.classList.add("rg-link");
            action.setAttribute(
              "aria-label",
              (key ? "Unlink " + key : "Link issue") + " · " + short(e.text),
            );
          }
          input.addEventListener("change", () => {
            if (input.checked) selected.add(item);
            else selected.delete(item);
            tally();
          });
        }
        pager(rows, index, items.length, (next) => {
          render(next);
          focus(heading);
        });
        tally();
      }
      function pasteIssues() {
        const panel = details(box, "Paste issue list");
        panel.className = "rg-issue-list";
        const form = node(panel, "div", "", "rg-stack");
        minor(
          form,
          "Check selected tasks without links. Paste one Linear key and title per line, separated by a space or tab.",
        );
        // One extra character ensures a long paste fails instead of matching
        // a truncated title or silently dropping a duplicate.
        const input = field(
          form,
          "Issue keys and titles",
          "",
          "textarea",
          64001,
        );
        input.placeholder = "WEB-42 Send welcome email";
        input.autocomplete = "off";
        input.spellcheck = false;
        minor(
          form,
          "Titles must match apart from case and spacing. Checked here without connecting to Linear.",
        );
        const feedback = minor(form, "");
        feedback.setAttribute("role", "status");
        let pasteBlocked = false;
        const pasteLimit =
          "Paste up to 64,000 characters at a time. Edit the list to try again.";
        input.addEventListener("minutes:paste-rejected", () => {
          pasteBlocked = true;
          feedback.textContent = pasteLimit;
        });
        const review = node(panel, "div", "", "rg-stack rg-match");
        function reset(close = false) {
          review.replaceChildren();
          form.hidden = false;
          feedback.textContent = "";
          if (close) {
            panel.open = false;
            pasteBlocked = false;
            input.value = "";
          }
        }
        function stop() {
          reset(true);
          panel.querySelector("summary").focus();
        }
        function show({ matches, total, warning }, receipt = "") {
          if (!matches.length) {
            stop();
            say([receipt, "Review complete."].filter(Boolean).join(" "));
            focus(status);
            return;
          }
          const [match, ...rest] = matches;
          const item = items.find((i) => i.id === match.id);
          if (
            !selected.has(item) ||
            C.latest(item).opId !== match.opId ||
            C.issueReference(item).key ||
            C.issueProblem(board.actions, item, match.key)
          ) {
            stop();
            say("Tasks changed. Check the selection and paste again.", true);
            return;
          }
          panel.open = true;
          form.hidden = true;
          input.value = "";
          review.replaceChildren();
          const title = node(
            review,
            "h3",
            "Review match " + (total - rest.length) + " of " + total,
          );
          if (receipt) node(review, "p", receipt, "rg-status");
          if (warning) node(review, "p", warning, "rg-alert");
          minor(review, "Selected task");
          node(review, "p", C.latest(item).text, "rg-text");
          minor(review, "Linear issue · " + match.key);
          node(review, "p", match.title, "rg-text");
          minor(
            review,
            "Only the key goes into the task note and full exports. Linking removes this task from the handoff selection.",
          );
          const actions = line(review);
          const next = { matches: rest, total, warning };
          const confirm = button(
            actions,
            "Link " + match.key,
            () => saveIssue(confirm, item, match.key, null, next),
            true,
          );
          button(actions, "Skip", () => show(next));
          button(actions, "Stop review", stop).classList.add("rg-link");
          focus(title);
          if (review.offsetHeight < window.innerHeight)
            review.scrollIntoView({ block: "nearest" });
        }
        button(line(form), "Find matches", () => {
          output.replaceChildren();
          if (![...selected].some((item) => !C.issueReference(item).key))
            feedback.textContent = "Select a task without an issue link first.";
          else if (pasteBlocked || input.value.length > 64000)
            feedback.textContent = pasteLimit;
          else if (!input.value.trim())
            feedback.textContent = "Enter an issue key and title first.";
          else {
            const plan = compareIssues(input.value, selected);
            if (plan.total) return show(plan);
            feedback.textContent =
              plan.warning ||
              "No titles matched. Use Link issue to link a task manually.";
          }
          focus(feedback);
        });
        input.addEventListener("input", () => {
          pasteBlocked = false;
          feedback.textContent = "";
        });
        // The native toggle event arrives on a later task. Clear the former
        // transfer preview before a mouse or keyboard activation can expose
        // the paste controls. Keep the toggle path for programmatic changes.
        panel.querySelector("summary").addEventListener("click", () => {
          if (!panel.open) output.replaceChildren();
        });
        panel.addEventListener("toggle", () => {
          if (!panel.open) reset(true);
          else output.replaceChildren();
        });
        panel.addEventListener("keydown", (event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          stop();
        });
        return { reset, show };
      }
      async function saveIssue(confirm, item, issueKey, input, next = null) {
        const linked = C.issueReference(item).key;
        if (
          confirm.disabled ||
          (next && !selected.has(item)) ||
          (!linked && C.issueProblem(board.actions, item, issueKey))
        )
          return;
        confirm.disabled = true;
        if (input) input.disabled = true;
        try {
          if (!(await verify(confirm, item))) return;
          const opId = crypto.randomUUID();
          const expectedRevision = board.revision;
          await commit(
            "project:change",
            {
              input: {
                kind: "actions",
                id: item.id,
                opId,
                expectedRevision,
                issueKey,
                confirmed: true,
              },
            },
            () => {
              // list also requires this exact operation on the refreshed task.
              // Never carry a selection across a concurrent project change.
              const state = opts.state();
              const sameHandoff =
                !!invalidateExport &&
                !archived &&
                board.revision === expectedRevision + 1 &&
                state.revision === revision &&
                state.registryRevision === registryRevision;
              const resumeReview = sameHandoff && next;
              copies.forget(item.id);
              list("", "", "", {
                id: item.id,
                opId,
                owners: owners.checked,
                dates: dates.checked,
                message: linked
                  ? "Unlinked " + linked + "."
                  : "Linked " + issueKey + ".",
                copies: sameHandoff && copies,
                review: resumeReview,
                selected:
                  resumeReview && new Set([...selected].map((i) => i.id)),
              });
            },
          );
        } finally {
          if (input) input.disabled = false;
          confirm.disabled = false;
        }
      }
      function editIssue(item, linked, opener) {
        issues?.reset(true);
        output.replaceChildren();
        const title = node(
          output,
          "h3",
          linked ? "Unlink " + linked + "?" : "Link an issue",
        );
        node(output, "p", C.latest(item).text, "rg-text");
        const input =
          !linked && field(output, "Issue key or Linear URL", "", "text", 4096);
        minor(
          output,
          linked
            ? "The key stays in History. The issue itself won’t change."
            : "Only the key is saved in this action’s note and full exports. No connection to Linear.",
        );
        const message = minor(output, "");
        message.setAttribute("role", "status");
        const controls = line(output);
        const confirm = button(
          controls,
          linked ? "Confirm unlink" : "Confirm link",
          () =>
            saveIssue(
              confirm,
              item,
              linked ? "" : C.issueKey(input.value),
              input,
            ),
          true,
        );
        const cancel = () => {
          output.replaceChildren();
          opener.focus();
        };
        button(controls, "Cancel", cancel);
        if (input) {
          input.autocomplete = "off";
          input.spellcheck = false;
          input.placeholder = "WEB-42";
          confirm.disabled = true;
          wireKey(input, message, confirm, item, cancel);
          input.focus();
        } else focus(title);
        output.scrollIntoView({ block: "nearest" });
      }
      function startDrafts(copiedOnly) {
        const drafts = copiedOnly ? pending.filter(copies.get) : pending;
        if (!drafts.length) return;
        issues?.reset(true);
        reviewDraft({ drafts, total: drafts.length, copiedOnly });
      }
      function reviewDraft(queue, receipt = "") {
        const [entry, ...rest] = queue.drafts;
        const { copiedOnly } = queue;
        output.replaceChildren();
        if (!entry) {
          const done = copiedOnly
            ? "Finished reviewing copies."
            : "Finished reviewing drafts.";
          say(
            [
              receipt,
              done,
              pending.length && "Tasks without a key stay selected.",
            ]
              .filter(Boolean)
              .join(" "),
          );
          if (!copyBar.hidden) reviewCopies.focus();
          else focus(status);
          return;
        }
        const item = items.find((i) => i.id === entry.id);
        if (
          !item ||
          !selected.has(item) ||
          C.latest(item).opId !== entry.opId ||
          (copiedOnly && !copies.get(entry)) ||
          C.issueReference(item).key
        ) {
          invalidateExport?.();
          return;
        }
        const task = C.latest(item);
        const included = {
          owners: owners.checked && !!task.owner,
          dates: dates.checked && !!task.due,
        };
        const preview = draftAddress(task, included);
        const card = node(output, "section", "", "rg-card rg-draft");
        const head = line(card);
        const title = node(
          head,
          "h3",
          (copiedOnly ? "Copy " : "Task ") +
            (queue.total - rest.length) +
            " of " +
            queue.total,
        );
        const exit = () => {
          output.replaceChildren();
          if (copiedOnly && !copyBar.hidden) reviewCopies.focus();
          else if (drafts && !drafts.disabled) drafts.focus();
          else focus(heading);
        };
        button(
          head,
          copiedOnly ? "Back to tasks" : "Close drafts",
          exit,
        ).classList.add("rg-link");
        card.addEventListener("keydown", (event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          exit();
        });
        if (receipt) node(card, "p", receipt, "rg-status");
        const state = node(card, "p", "", "rg-copy-label");
        function showCopy() {
          const last = copies.get(entry);
          state.textContent = copyLabel(last);
          if (
            last &&
            (last.owners !== included.owners || last.dates !== included.dates)
          )
            state.textContent += " · Last copy used different fields";
        }
        showCopy();
        const proof = node(card, "pre", preview.plain || preview.title);
        proof.dir = "auto";
        proof.tabIndex = 0;
        const transfer = line(card);
        const copy = (parent, format, label, value, message) => {
          const trigger = button(parent, label, async () => {
            if (
              trigger.getAttribute("aria-disabled") === "true" ||
              !visible(trigger)
            )
              return;
            trigger.setAttribute("aria-disabled", "true");
            try {
              if (!(await verify(trigger, item))) return;
              await navigator.clipboard.writeText(value);
              if (visible(card) && selected.has(item)) {
                copies.record(entry, format, included);
                updateCopies();
                showCopy();
                feedback.textContent = message;
                trigger.textContent = label + " again";
              }
            } catch {
              if (visible(trigger))
                feedback.textContent =
                  "Could not verify or copy this task. Reopen the project and try again.";
            } finally {
              trigger.removeAttribute("aria-disabled");
            }
          });
          if (copies.get(entry)?.[format])
            trigger.textContent = label + " again";
          trigger.dataset.icon = "copy";
          return trigger;
        };
        if (preview.plain)
          copy(
            transfer,
            "task",
            "Copy task",
            preview.plain,
            "Copied the task. Paste it in your task app.",
          );
        else
          minor(
            card,
            "Remove unsupported directional characters in this task before copying.",
          );
        const next = { ...queue, drafts: rest };
        button(transfer, rest.length ? "Skip" : "Finish", () =>
          reviewDraft(next),
        ).classList.add("rg-link");
        const feedback = minor(card, "");
        feedback.setAttribute("role", "status");
        if (copies.get(entry))
          feedback.textContent =
            "Check your task app first. Copies are tracked only during this handoff.";
        const linear = details(card, "Draft for Linear");
        if (preview.address) {
          minor(
            linear,
            "Copy a link to fill in the title and description. Pasting it in your browser shares the text above with Linear and may save it in history. Choose the team and confirm there.",
          );
          const exact = details(linear, "See exact link");
          const address = node(exact, "pre", preview.address);
          address.dir = "ltr";
          address.tabIndex = 0;
          copy(
            linear,
            "link",
            "Copy draft link",
            preview.address,
            "Link copied. Check Linear before creating another issue.",
          );
        } else
          minor(
            linear,
            "A draft link is unavailable for this text. Enter the issue in Linear and paste the key below.",
          );
        const returned = details(card, "Link a returned issue");
        if (copiedOnly) returned.open = true;
        const input = field(
          returned,
          "Issue key or Linear URL",
          "",
          "text",
          4096,
        );
        input.placeholder = "WEB-42";
        input.autocomplete = "off";
        input.spellcheck = false;
        const help = minor(
          returned,
          "Save a returned key to avoid a duplicate. It stays in the task note and history. Status won’t sync.",
        );
        help.setAttribute("role", "status");
        const controls = line(returned);
        const confirm = button(
          controls,
          rest.length ? "Link & next" : "Link & finish",
          () => {
            if (input.value && !confirm.disabled)
              return saveIssue(
                confirm,
                item,
                C.issueKey(input.value),
                input,
                next,
              );
          },
          true,
        );
        confirm.disabled = true;
        wireKey(input, help, confirm, item, exit);
        focus(title);
        card.scrollIntoView({ block: "start" });
      }

      function wireKey(input, message, confirm, item, cancel) {
        function update() {
          const key = C.issueKey(input.value);
          if (key) input.value = key;
          const problem = C.issueProblem(board.actions, item, key);
          confirm.disabled = !!problem;
          message.textContent = problem || "Link " + key + " to this task?";
          message.classList.toggle("rg-error", !!problem);
        }
        input.addEventListener("input", update);
        input.addEventListener("paste", (event) => {
          event.preventDefault();
          input.value = C.issueKey(event.clipboardData?.getData("text/plain"));
          update();
        });
        input.addEventListener("keydown", (event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          cancel();
        });
      }

      function prepareExport(csv) {
        const subset = items.filter((i) => selected.has(i));
        if (!subset.length) return;
        issues?.reset(true);
        const text = groups
          ? C.handoff(subset, {
              owners: owners.checked,
              dates: dates.checked,
              csv,
            })
          : csv
            ? C.csv(subset)
            : fullText(subset);
        const label = groups
          ? csv
            ? "task CSV"
            : "checklist"
          : csv
            ? "CSV"
            : "text";
        output.replaceChildren();
        const title = node(output, "h3", first(label) + " preview");
        minor(
          output,
          groups
            ? "Check this exact text for sensitive details before " +
                (csv ? "copying or saving an unencrypted file." : "copying.")
            : "This includes private notes, issue keys and source IDs. Check the exact text before sharing.",
        );
        const pre = node(output, "pre", text);
        pre.tabIndex = 0;
        const actions = line(output);
        const result = minor(output, "");
        result.setAttribute("role", "status");
        let checking = false;
        async function transfer(save) {
          if (checking || !visible(pre)) return;
          checking = true;
          try {
            // Another panel may have edited an action or moved a meeting.
            // Recheck even if the change notification hasn't arrived yet.
            if (!(await verify(pre))) return;
            if (save) {
              const link = document.createElement("a");
              const url = URL.createObjectURL(
                new Blob([text], { type: "text/csv;charset=utf-8" }),
              );
              link.href = url;
              link.download = groups
                ? "minutes-tasks.csv"
                : "minutes-actions.csv";
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              result.textContent = "CSV download requested.";
            } else {
              await navigator.clipboard.writeText(text);
              if (visible(pre))
                result.textContent = "Copied to your clipboard.";
            }
          } catch {
            if (visible(pre))
              result.textContent =
                "Could not verify or " +
                (save ? "save" : "copy") +
                " this preview. Reopen the project and try again.";
          } finally {
            checking = false;
          }
        }
        button(actions, "Copy " + label, () => transfer(false), true);
        if (csv) button(actions, "Save " + label, () => transfer(true));
        focus(title);
        output.scrollIntoView({ block: "nearest" });
      }
      if (resume?.review)
        for (const item of items)
          if (resume.selected.has(item.id) && item.id !== resume.id)
            selected.add(item);
      render(
        resume
          ? Math.floor(items.findIndex((i) => i.id === resume.id) / pageSize)
          : 0,
      );
      if (resume?.review?.drafts) reviewDraft(resume.review, resume.message);
      else if (resume?.review) issues.show(resume.review, resume.message);
      else if (resume) say(resume.message + " Selection cleared.");
    }
    function prepare(note = "", seed = null) {
      frame("Prepare for next meeting");
      if (note) say(note);
      const last = meetings[0];
      const deadline = deadlineCheck();
      const actions = board.actions.map(C.latest);
      const eligible = (event) => active(event) && !event.related;
      const open = actions.filter(eligible);
      const decisions = board.decisions.map(C.latest);
      const columns = node(view, "div", "", "rg-prepare");
      const agenda = node(columns, "section", "", "rg-card rg-agenda");
      const suggestions = node(
        columns,
        "section",
        "",
        "rg-stack rg-suggestions",
      );
      const warning = node(agenda, "p", "", "rg-alert");
      const output = node(agenda, "div", "", "rg-stack rg-agenda-view");
      const notes = !archived && opts.meetingNotes?.(agenda);
      const automatic =
        !archived &&
        board.agenda.trim() &&
        opts.agendaSettings?.(agenda, meetings);
      const project =
        opts.state().projects.find((p) => p.id === projectId)?.name ||
        "Selected project";
      let starter, personalBox;
      if (!archived) {
        const experience = root.MinutesExperience;
        const styles = root.MinutesPersonalStyleUI;
        personalBox = node(agenda, "div", "", "rg-personal");
        let styleId = experience?.projectStyleId?.(projectId);
        function showOutline(personal) {
          const outline = personal?.outline?.replace(/\r\n?/g, "\n");
          personalBox.replaceChildren();
          personalBox.hidden = !outline?.trim();
          if (personalBox.hidden) return;
          const source = details(
            personalBox,
            "Personal outline · " + personal.name,
          );
          node(source, "p", outline, "rg-note").tabIndex = 0;
          button(personalBox, "Append personal outline", () => {
            if (personal.id && styles?.get) {
              const fresh = styles.get(personal.id);
              if (
                fresh?.name !== personal.name ||
                fresh?.outline !== personal.outline
              ) {
                showOutline(fresh);
                agendaState();
                say(
                  "The style changed. Check the outline before adding it.",
                  true,
                );
                return;
              }
            }
            if (!append(outline)) return;
            source.open = false;
            say(
              `Added the outline from “${personal.name}”. Save to keep it in this project.`,
            );
            text.focus();
            text.setSelectionRange(text.value.length, text.value.length);
          });
        }
        showOutline(styles?.get(styleId));
        const start = details(agenda, "Agenda templates");
        const defaultStyle = styles?.role(styleId);
        const preferred =
          starters.find(([key]) => key === defaultStyle) || starters[0];
        const style = choice(
          start,
          "Meeting type",
          starters.map(([key, label]) => [key, label]),
          preferred[0],
        );
        const topics = node(start, "ol", "", "rg-topics");
        const prompts = () => starters.find(([key]) => style.value === key)[2];
        function renderPrompts() {
          topics.replaceChildren();
          for (const prompt of prompts()) node(topics, "li", prompt);
          if (starter)
            starter.textContent = "Start with " + style.selectedOptions[0].text;
        }
        style.addEventListener("change", renderPrompts);
        function insertTopics(items) {
          if (append(items.map((s, i) => i + 1 + ". " + s).join("\n"))) {
            start.open = false;
            text.focus();
            text.setSelectionRange(text.value.length, text.value.length);
          }
        }
        button(start, "Append template", () => insertTopics(prompts()));
        if (experience?.newStyle)
          button(start, "My styles", async () => {
            const token = epoch;
            const shown = await experience.newStyle({
              id: styleId,
              then(id) {
                if (!same(token) || !personalBox.isConnected) return;
                styleId = id;
                showOutline(styles?.get(id));
                agendaState();
                say(
                  personalBox.hidden
                    ? "Style saved without an outline."
                    : "Style saved. Review the outline before adding it.",
                );
              },
            });
            if (!shown && same(token))
              say("Could not open My styles. Try again.", true);
          }).classList.add("rg-link");
        minor(
          start,
          "Add these topics after your existing agenda and edit them before saving.",
        );
        if (!board.agenda)
          starter = button(agenda, "", () => insertTopics(prompts()));
        renderPrompts();
        minor(
          agenda,
          `Save agenda sets the default for “${project}”. For one meeting, preview and copy a draft. Meeting notes are saved separately in its Brief.`,
        );
      }
      const text = field(agenda, "Agenda", board.agenda, "textarea", 16000);
      text.readOnly = archived;
      text.placeholder = archived
        ? "No saved agenda."
        : "What should we cover? Start here or add a topic from a template.";
      text.rows = 7;
      const meta = node(agenda, "p", "", "rg-minor");
      const controls = line(agenda);
      let reset, updatePrior, clearCarry, showCarry, invalidateCarry;
      const references = details(agenda, "Check agenda references");
      if (board.agenda.trim()) output.after(references);
      const additions = new Map();
      const snapshot = (item, category, index, position = undefined) =>
        agendaLine(board, item, category, index, position);
      const taskLine = (item, version, index) =>
        snapshot(item, "actions", version, index);
      const saved = text.value;
      const review =
        !archived && saved.trim()
          ? agendaTaskReview(saved, board.actions, taskLine)
          : null;
      const { revision, registryRevision } = opts.state();
      let stale = false;
      invalidateExport = () => {
        stale = true;
        if (automatic) automatic.hidden = true;
        invalidateCarry?.();
        const copy = output.querySelector(".rg-agenda-copy");
        if (copy) {
          copy.hidden = true;
          output.querySelector(".rg-copy-feedback").textContent =
            "Reopen the project to check the latest agenda before copying.";
        }
      };
      // Share one check for both the saved sheet and the explicit draft
      // preview. A reply can outlive its project, the preview or a vault lock.
      function copyControls(proof, quick) {
        const token = epoch;
        const value = text.value;
        const feedback = minor(
          output,
          "Check names and private details. Copying takes this text out of the vault.",
        );
        feedback.classList.add("rg-copy-feedback");
        feedback.setAttribute("role", "status");
        const bar = line(output);
        bar.classList.add("rg-agenda-tools");
        const trigger = button(
          bar,
          quick ? "Copy saved agenda" : "Copy agenda",
          transfer,
          true,
        );
        trigger.classList.add("rg-agenda-copy");
        trigger.dataset.icon = "copy";
        const ready = () =>
          !busy &&
          same(token) &&
          document.visibilityState === "visible" &&
          trigger.isConnected &&
          !trigger.closest("[hidden],[inert]") &&
          trigger.getClientRects().length &&
          proof.getClientRects().length &&
          proof.textContent === value &&
          text.value === value &&
          (!quick || (!stale && !dirty && value === board.agenda));
        async function transfer() {
          if (trigger.getAttribute("aria-disabled") === "true" || !ready())
            return;
          trigger.setAttribute("aria-disabled", "true");
          let verified = false;
          try {
            const fresh = await opts.read("project:state", { projectId });
            if (!ready()) return;
            if (
              fresh.projectId !== projectId ||
              fresh.registryRevision !== registryRevision ||
              fresh.revision !== revision ||
              fresh.board?.projectId !== projectId ||
              fresh.board.revision !== board.revision ||
              fresh.board.agenda !== board.agenda ||
              !fresh.projects.some(
                (p) => p.id === projectId && p.archived === archived,
              )
            ) {
              invalidateExport?.();
              return;
            }
            verified = true;
            await navigator.clipboard.writeText(value);
            if (ready())
              feedback.textContent = "Agenda copied to your clipboard.";
          } catch {
            if (ready())
              feedback.textContent = verified
                ? "Clipboard unavailable. Select the text above and copy it manually."
                : "Couldn’t verify the agenda. Reopen the project and try again.";
          } finally {
            trigger.removeAttribute("aria-disabled");
          }
        }
        return bar;
      }
      const linkedRows = () => agendaLinks(board, text.value);
      function readAgenda(title, isSaved = false) {
        const bar = line(output);
        const heading = node(bar, "h3", title);
        if (!archived)
          button(bar, "Edit agenda", () => {
            output.replaceChildren();
            text.focus();
            text.scrollIntoView({ block: "center" });
          }).classList.add("rg-link");
        const rows = linkedRows();
        if (isSaved && !archived && board.agenda.trim()) {
          const adapt = () => pickTopics(board.agenda);
          if (
            !dirty &&
            !stale &&
            text.value === board.agenda &&
            canReuseAgenda(board, review, rows)
          ) {
            // The formatted cards omit version tags. Show the exact words
            // and spacing the user will paste, including those tags.
            const sheet = node(output, "div", "", "rg-sheet");
            const proof = node(sheet, "p", board.agenda, "rg-prose");
            proof.dir = "auto";
            button(copyControls(proof, true), "Adapt for next meeting", adapt);
            return heading;
          }
          if (!exceptions && warning.hidden)
            minor(
              output,
              "Use Preview agenda to check the text before copying.",
            );
          button(output, "Adapt for next meeting", adapt);
        }
        const sheet = node(output, "div", "", "rg-sheet");
        const lines = text.value.split("\n");
        let start = 0;
        function plain(end) {
          const words = lines.slice(start, end).join("\n");
          if (words.trim()) node(sheet, "p", words, "rg-prose");
        }
        // Only exact versioned lines get register metadata. Keep the author's
        // order and wording, including edits to previously linked lines.
        for (const { item, category, index, lineIndex } of rows) {
          plain(lineIndex);
          start = lineIndex + 1;
          const event = item.events[index];
          const row = node(sheet, "div", "", "rg-agenda-row");
          const head = line(row);
          node(head, "strong", first(entry(category)), "rg-meta");
          const state = node(head, "span", first(event.status), "rg-badge");
          if (["disputed", "blocked"].includes(event.status))
            state.classList.add("rg-caution");
          node(row, "p", event.text.replace(/\s+/g, " "), "rg-text");
          if (category === "actions")
            node(
              row,
              "p",
              (event.owner || "Unassigned") +
                " · " +
                (event.due ? "Due " + event.due : "Date unknown"),
              "rg-owner",
            );
          if (index + 1 < item.events.length)
            node(row, "strong", "Newer version available", "rg-attention");
        }
        plain(lines.length);
        return heading;
      }
      function pickTopics(source, add = false) {
        output.replaceChildren();
        const title = node(
          output,
          "h3",
          add ? "Topics from a previous agenda" : "Next meeting draft",
        );
        minor(
          output,
          add
            ? "Append the lines you want. Your current draft stays in place."
            : "Keep the lines you want to discuss again. Your saved agenda stays unchanged until you choose Save agenda.",
        );
        const topics = source.split("\n").filter((s) => s.trim());
        const keep = new Set(add ? [] : topics.keys());
        const choices = node(output, "div", "", "rg-choices");
        const tools = line(output);
        const count = minor(tools, "");
        const use = button(
          tools,
          add ? "Append selected topics" : "Use selected topics",
          () => {
            if (!keep.size) return;
            const value =
              keep.size === topics.length
                ? source
                : topics.filter((_, i) => keep.has(i)).join("\n");
            if (add ? !append(value) : !setDraft(value)) return;
            say("Draft ready to edit. The project default is unchanged.");
            text.focus();
            text.setSelectionRange(
              add ? text.value.length : 0,
              add ? text.value.length : 0,
            );
          },
          true,
        );
        button(tools, "Cancel", () => {
          output.replaceChildren();
          if (!dirty && board.agenda.trim())
            focus(readAgenda("Saved agenda", true));
          else text.focus();
        });
        function tally() {
          count.textContent = keep.size + " of " + topics.length + " selected";
          use.disabled = !keep.size;
        }
        function draw(page) {
          choices.replaceChildren();
          for (
            let i = page * pageSize;
            i < Math.min((page + 1) * pageSize, topics.length);
            i++
          ) {
            const input = check(choices, topics[i], keep.has(i));
            input.addEventListener("change", () => {
              if (input.checked) keep.add(i);
              else keep.delete(i);
              tally();
            });
          }
          pager(choices, page, topics.length, draw);
          focus(title);
        }
        tally();
        draw(0);
      }
      function agendaState() {
        if (starter) starter.hidden = !!text.value || !personalBox.hidden;
        if (notes) notes.setDirty(dirty);
        if (automatic) automatic.hidden = dirty || stale;
        if (reset) reset.hidden = !dirty;
        updatePrior?.();
        const rows = linkedRows();
        showCarry?.(rows);
        const changed = rows.filter(
          ({ item, index, category }) =>
            index < item.events.length - 1 &&
            (!review || dirty || category !== "actions"),
        ).length;
        meta.textContent =
          (dirty
            ? "Unsaved"
            : board.agenda
              ? "Saved in this project"
              : "Private draft") +
          " · " +
          text.value.length.toLocaleString() +
          " / " +
          (16000).toLocaleString() +
          " characters";
        warning.hidden = !changed;
        warning.textContent = changed
          ? changed +
            (changed === 1 ? " item has" : " items have") +
            " a newer version. Check agenda references before sharing."
          : "";
        const lines = new Set(text.value.split("\n"));
        for (const [b, value] of additions) {
          if (!b.isConnected) {
            additions.delete(b);
            continue;
          }
          const included = lines.has(value);
          b.textContent = included ? "In agenda" : "Add to agenda";
          b.setAttribute("aria-disabled", String(included));
        }
      }
      function addButton(row, value) {
        if (archived) return;
        const b = button(row, "Add to agenda", () => append(value));
        additions.set(b, value);
      }
      function refs() {
        references
          .querySelectorAll(":scope > div")
          .forEach((el) => el.remove());
        const body = node(references, "div", "", "rg-stack");
        const rows = linkedRows();
        function draw(offset) {
          body.replaceChildren();
          minor(
            body,
            rows.length +
              " exact register links. Edited lines and questions are plain text. Saved versions stay unchanged unless you replace them.",
          );
          for (const { line, lineIndex, item, category, index } of rows.slice(
            offset * pageSize,
            (offset + 1) * pageSize,
          )) {
            const card = node(body, "div", "", "rg-card");
            node(card, "p", line);
            if (index + 1 < item.events.length) {
              node(card, "strong", "Newer version available.", "rg-alert");
              const replacement = snapshot(
                item,
                category,
                item.events.length - 1,
              );
              node(card, "p", replacement);
              changes(card, item.events[index], C.latest(item));
              if (!archived)
                button(card, "Use latest version", () => {
                  const lines = text.value.split("\n");
                  if (lines[lineIndex] !== line) return;
                  lines[lineIndex] = replacement;
                  if (!setDraft(lines.join("\n"))) return;
                  say("Replaced this draft line. Save to keep it.");
                  text.focus();
                  const start =
                    lines.slice(0, lineIndex).join("\n").length +
                    (lineIndex ? 1 : 0);
                  text.setSelectionRange(start, start + replacement.length);
                });
            }
            citation(card, item.events[index].source);
            historyButton(card, card, item, category, false);
          }
          pager(body, offset, rows.length, draw);
        }
        draw(0);
      }
      references.addEventListener("toggle", () => {
        if (references.open) refs();
      });
      function edited() {
        dirty = text.value !== board.agenda;
        clearCarry?.();
        output.replaceChildren();
        references.open = false;
        agendaState();
        say(
          dirty
            ? "Unsaved agenda. Save before leaving."
            : "No unsaved changes.",
        );
      }
      text.addEventListener("input", edited);
      function setDraft(next) {
        if (archived) return false;
        if (next.length > 16000) {
          say("Shorten the agenda first. It holds 16,000 characters.", true);
          return false;
        }
        text.value = next;
        edited();
        return true;
      }
      function append(value) {
        if (("\n" + text.value + "\n").includes("\n" + value + "\n")) {
          say("Already included.");
          return false;
        }
        if (!setDraft([text.value, value].filter(Boolean).join("\n")))
          return false;
        say("Added to the draft agenda. Save to keep it.");
        return true;
      }
      let carryUndo = null;
      const carry = node(agenda, "div", "", "rg-carry");
      output.before(carry);
      const exceptions =
        review &&
        review.updates.length + review.additions.length + review.manual.length;
      if (!archived && (open.length || exceptions)) {
        let attempt = 0,
          needsCheck = false,
          receipt = "";
        const summary = node(carry, "div", "", "rg-task-summary");
        if (exceptions) {
          const { updates, additions, manual } = review;
          const owner = updates.filter((row) => row.ownerChanged).length;
          const due = updates.filter((row) => row.dueChanged).length;
          const closed = updates.filter((row) => row.newlyClosed).length;
          if (updates.length) {
            node(
              summary,
              "strong",
              updates.length +
                (updates.length === 1
                  ? " linked task changed"
                  : " linked tasks changed"),
            );
            const fields = [
              owner && owner + (owner === 1 ? " owner" : " owners"),
              due && due + (due === 1 ? " due date" : " due dates"),
              closed && closed + " now closed",
            ].filter(Boolean);
            if (fields.length) minor(summary, fields.join(" · "));
          }
          const other = [
            additions.length &&
              additions.length +
                (additions.length === 1
                  ? " open task new to agenda"
                  : " open tasks new to agenda"),
            manual.length && manual.length + " to check manually",
          ].filter(Boolean);
          if (other.length) node(summary, "p", other.join(" · "));
        }
        const bar = line(carry);
        const inspect = button(bar, "Review changes", () => {
          if (!exceptions || dirty || text.value !== saved) return;
          attempt++;
          reviewTasks();
        });
        const current = node(
          bar,
          "span",
          open.length +
            (open.length === 1 ? " open task" : " open tasks") +
            " up to date",
          "rg-task-current",
        );
        current.dataset.icon = "circle-check";
        current.setAttribute("role", "status");
        const apply = button(bar, "", () => {
          // A recheck never authorizes a draft edit.
          if (!current.hidden || needsCheck)
            return applyTasks(apply, text.value);
          const plan =
            review && text.value === saved
              ? review.apply()
              : carryForward(text.value, board.actions, taskLine);
          return applyTasks(apply, text.value, plan);
        });
        apply.id = "agenda-carry";
        apply.hidden = !open.length;
        const undo = button(bar, "Undo", () => {
          if (!carryUndo || text.value !== carryUndo.after || busy) return;
          if (setDraft(carryUndo.original)) {
            say("Restored the previous draft.");
            if (!dirty && saved.trim()) readAgenda("Saved agenda", true);
            (inspect.hidden ? apply : inspect).focus();
          }
        });
        undo.id = "agenda-carry-undo";
        const blurb = minor(carry, "");
        blurb.setAttribute("role", "status");
        const changedTasks = node(carry, "div");
        invalidateCarry = () => {
          attempt++;
          needsCheck = true;
          if (receipt && status.textContent === receipt) say("");
          showCarry();
        };
        clearCarry = () => {
          attempt++;
          carryUndo = null;
          undo.hidden = true;
          inspect.hidden = summary.hidden = !exceptions || dirty;
          carry.hidden = !open.length && inspect.hidden;
          changedTasks.replaceChildren();
        };
        showCarry = (rows = []) => {
          if (!open.length) {
            current.hidden = true;
            if (!carryUndo) blurb.textContent = "";
            return;
          }
          // Only compare the draft if it has enough exact links. The review
          // also catches edited duplicates alongside a valid current line.
          const match =
            !needsCheck &&
            (text.value === saved
              ? review
              : rows.length >= open.length &&
                agendaTaskReview(text.value, board.actions, taskLine));
          const complete = match && match.current === open.length;
          current.hidden = !complete;
          apply.classList.toggle("rg-link", !!complete || needsCheck);
          apply.textContent =
            complete || needsCheck
              ? "Check again"
              : "Carry open tasks · " + open.length;
          const hint = needsCheck
            ? "Check the latest task list before carrying tasks."
            : carryUndo
              ? carryUndo.summary
              : complete
                ? ""
                : "Carry adds missing open tasks and refreshes their links. Your wording stays as written.";
          if (blurb.textContent !== hint) blurb.textContent = hint;
        };
        clearCarry();

        function reviewTasks() {
          output.replaceChildren();
          const box = node(output, "div", "", "rg-stack rg-task-review");
          const title = node(box, "h3", "Task changes");
          const { updates, additions, manual } = review;
          const canApply = updates.length + additions.length;
          const selected = new Set();
          const lines = saved.split("\n");
          const all = [...updates, ...manual, ...additions];
          minor(
            box,
            canApply
              ? "Choose changes for this draft. Closed tasks keep their lines. Save agenda sets the project default."
              : "Check these lines in the editor. Your wording stays as written.",
          );
          const groups = [
            ["all", "All differences", all],
            ["updates", "Changed links", updates],
            ["manual", "Check manually", manual],
            ["additions", "New to agenda", additions],
          ].filter(([, , rows]) => rows.length);
          const filter =
            all.length > pageSize && groups.length > 2
              ? choice(
                  box,
                  "Show tasks",
                  groups.map(([value, label, rows]) => [
                    value,
                    label + " · " + rows.length,
                  ]),
                  "all",
                )
              : null;
          const list = node(box, "div", "", "rg-stack");
          const tally = minor(box, "");
          tally.setAttribute("role", "status");
          const controls = line(box);
          const confirm = button(
            controls,
            "Apply to draft",
            async () => {
              if (!selected.size || dirty || text.value !== saved) return;
              list.inert = true;
              if (filter) filter.disabled = true;
              try {
                await applyTasks(confirm, saved, review.apply(selected));
              } finally {
                list.inert = false;
                if (filter) filter.disabled = false;
              }
            },
            true,
          );
          confirm.hidden = !canApply;
          button(controls, "Back to agenda", () => {
            output.replaceChildren();
            readAgenda("Saved agenda", true);
            inspect.focus();
          });
          function count() {
            confirm.disabled = !selected.size;
            tally.textContent = canApply
              ? selected.size + " of " + canApply + " selected"
              : "";
          }
          function draw(page, moveFocus = true) {
            const rows = filter
              ? groups.find(([key]) => key === filter.value)[2]
              : all;
            list.replaceChildren();
            for (const row of rows.slice(
              page * pageSize,
              (page + 1) * pageSize,
            )) {
              const card = node(list, "div", "", "rg-card");
              const item = board.actions[row.index];
              const task = actions[row.index];
              if (row.reason) {
                node(
                  card,
                  "strong",
                  row.reason + " · Line " + (row.pos + 1),
                  "rg-attention",
                );
                node(card, "p", lines[row.pos], "rg-prose");
                if (item)
                  minor(
                    card,
                    "Current task · " +
                      task.text +
                      " · " +
                      stateText(task, "actions", false),
                  );
                const bar = line(card);
                button(bar, "Find line", () => {
                  if (text.value !== saved) return;
                  const start =
                    lines.slice(0, row.pos).join("\n").length +
                    (row.pos ? 1 : 0);
                  text.focus();
                  text.setSelectionRange(start, start + lines[row.pos].length);
                  text.scrollIntoView({ block: "center" });
                });
                if (item) historyButton(card, bar, item, "actions", false);
                continue;
              }
              const prior = item.events[row.version];
              const kind = !prior
                ? "Add"
                : row.newlyClosed
                  ? "Now closed"
                  : "Update";
              minor(card, kind + " · Action " + (row.index + 1));
              const choice = check(
                card,
                task.text.replace(/\s+/g, " "),
                selected.has(row),
              );
              choice.addEventListener("change", () => {
                if (choice.checked) selected.add(row);
                else selected.delete(row);
                count();
              });
              const id = "agenda-task-" + row.index;
              choice.setAttribute(
                "aria-describedby",
                prior ? id + " " + id + "-change" : id,
              );
              const bar = line(card);
              node(bar, "p", stateText(task, "actions", false), "rg-owner").id =
                id;
              if (prior) {
                const delta = [];
                if (prior.status !== task.status)
                  delta.push(
                    "Status · " +
                      first(prior.status) +
                      " → " +
                      first(task.status),
                  );
                if (row.ownerChanged)
                  delta.push(
                    "Owner · " +
                      (prior.owner || "Unassigned") +
                      " → " +
                      (task.owner || "Unassigned"),
                  );
                if (row.dueChanged) {
                  const date = (e) =>
                    e.due
                      ? e.due + (task.zone !== prior.zone ? " " + e.zone : "")
                      : "No date";
                  delta.push("Due · " + date(prior) + " → " + date(task));
                }
                if (prior.text !== task.text)
                  delta.push("Previously · " + prior.text);
                node(
                  card,
                  "p",
                  delta.join("\n") || "New version · same agenda details",
                  "rg-delta",
                ).id = id + "-change";
              }
              historyButton(card, bar, item, "actions", false);
            }
            pager(list, page, rows.length, draw);
            if (moveFocus) focus(title);
          }
          filter?.addEventListener("change", () => draw(0, false));
          count();
          draw(0);
        }

        async function applyTasks(trigger, original, plan = null) {
          if (
            !trigger.isConnected ||
            trigger.disabled ||
            trigger.getAttribute("aria-disabled") === "true" ||
            busy
          )
            return;
          const token = epoch,
            request = ++attempt;
          const ready = () =>
            request === attempt &&
            same(token) &&
            !busy &&
            trigger.isConnected &&
            !trigger.closest("[hidden],[inert]");
          if (!ready()) return;
          if (plan) trigger.disabled = true;
          else trigger.setAttribute("aria-disabled", "true");
          try {
            const fresh = await opts.read("project:state", { projectId });
            if (!ready()) return;
            if (
              original !== text.value ||
              fresh.projectId !== projectId ||
              fresh.registryRevision !== registryRevision ||
              fresh.revision !== revision ||
              fresh.board?.projectId !== projectId ||
              fresh.board.revision !== board.revision ||
              fresh.board.agenda !== board.agenda ||
              !fresh.projects.some((p) => p.id === projectId && !p.archived)
            ) {
              invalidateExport?.();
              say(
                "The agenda or project changed. Reopen the project before applying task changes.",
                true,
              );
              return;
            }
            if (!plan) {
              const checked = agendaTaskReview(
                original,
                fresh.board.actions,
                taskLine,
              );
              const expected =
                review && original === saved
                  ? review
                  : agendaTaskReview(original, board.actions, taskLine);
              if (
                checked.current !== expected.current ||
                fresh.board.actions.map(C.latest).filter(eligible).length !==
                  open.length
              ) {
                invalidateExport?.();
                say(
                  "The agenda or project changed. Reopen the project to check the latest tasks.",
                  true,
                );
                return;
              }
              // A notice may concern another project. Only this task check
              // is current again. Keep saved-copy approval invalidated.
              needsCheck = false;
              showCarry(linkedRows());
              receipt = current.hidden
                ? "Task list checked. Review the agenda before carrying tasks."
                : dirty
                  ? "All open tasks are already in this draft."
                  : "All open tasks are already on the saved agenda.";
              say(receipt);
              return;
            }
            if (plan.draft.length > 16000) {
              say(
                "These tasks won’t all fit. Choose fewer tasks. Your draft is unchanged.",
                true,
              );
              return;
            }
            if (plan.draft === original) {
              say(
                plan.skipped
                  ? "No changes. Check edited or repeated task lines in the agenda."
                  : "All open tasks are already in this draft.",
              );
              return;
            }
            if (!setDraft(plan.draft)) return;
            carry.hidden = undo.hidden = false;
            blurb.textContent =
              [
                plan.added + " added",
                plan.updates.length + " updated",
                ...(plan.skipped
                  ? [plan.skipped + " left for manual review"]
                  : []),
              ].join(" · ") + ". Preview or save this draft.";
            carryUndo = {
              original,
              after: plan.draft,
              summary: blurb.textContent,
            };
            if (plan.updates.length) {
              const info = details(
                changedTasks,
                "Check updated tasks · " + plan.updates.length,
              );
              const diffs = node(info, "div", "", "rg-stack");
              const draw = (page) => {
                diffs.replaceChildren();
                for (const row of plan.updates.slice(
                  page * pageSize,
                  (page + 1) * pageSize,
                )) {
                  const card = node(diffs, "div", "", "rg-card");
                  minor(card, "Before");
                  node(card, "p", row.before, "rg-prose");
                  node(card, "strong", "Now");
                  node(card, "p", row.after, "rg-prose");
                }
                pager(diffs, page, plan.updates.length, draw);
              };
              draw(0);
            }
            undo.focus({ preventScroll: true });
            carry.scrollIntoView({ block: "nearest" });
          } catch {
            if (ready()) {
              invalidateExport?.();
              say(
                "Couldn’t check the latest task list. Reopen the project to try again.",
                true,
              );
            }
          } finally {
            if (trigger.isConnected) {
              trigger.disabled = false;
              trigger.removeAttribute("aria-disabled");
            }
          }
        }
      } else carry.hidden = true;
      if (!archived)
        button(
          controls,
          "Save agenda",
          () =>
            commit("project:agenda", {
              expectedRevision: board.revision,
              text: text.value,
            }),
          true,
        );
      button(controls, "Preview agenda", () => {
        if (!text.value.trim()) {
          say("Add an agenda item first.", true);
          return;
        }
        output.replaceChildren();
        const heading = readAgenda("Check before copying");
        const proof = node(output, "pre", text.value);
        proof.tabIndex = 0;
        copyControls(proof, false);
        focus(heading);
      });
      if (!archived && board.agenda)
        reset = button(controls, "Reset to saved agenda", () => {
          if (leave() && setDraft(board.agenda))
            focus(readAgenda("Saved agenda", true));
        });
      if (board.agendaHistory.length) {
        const prior = details(agenda, "Previous agendas");
        const revisions = board.agendaHistory.slice().reverse();
        if (revisions.some((r) => r.text.trim())) references.after(prior);
        const index = choice(
          prior,
          "Replaced on",
          revisions.map((r, i) => [
            String(i),
            dated(r.at) +
              " · " +
              (short(r.text.trim().replace(/\s+/g, " ")) || "Empty agenda"),
          ]),
          "0",
        );
        const chosen = () => revisions[Number(index.value)];
        const pre = node(prior, "pre");
        let pick, restore;
        if (!archived) {
          const row = line(prior);
          button(row, "Use this draft", () => {
            if (!leave() || !setDraft(chosen().text)) return;
            prior.open = false;
            say(
              "Previous agenda opened as a draft. Save agenda makes it the project default.",
            );
            text.focus();
          });
          pick = button(row, "Choose topics", () => {
            prior.open = false;
            pickTopics(chosen().text, true);
          });
          restore = button(row, "Make project default", () => {
            const previous = chosen();
            if (
              dirty ||
              !previous.text.trim() ||
              previous.text === board.agenda
            )
              return;
            if (
              window.confirm(
                `Use the agenda replaced on ${dated(previous.at)} as the default for “${project}”? The current version stays in Previous agendas. Meeting notes stay unchanged.`,
              )
            )
              return commit("project:agenda", {
                expectedRevision: board.revision,
                text: previous.text,
              });
          });
          minor(
            prior,
            "Use a draft to edit first. Save or reset unsaved changes before switching the project default.",
          );
        }
        updatePrior = () => {
          const value = chosen().text;
          if (pick) pick.disabled = !value.trim();
          if (restore)
            restore.disabled = dirty || !value.trim() || value === board.agenda;
        };
        const reflect = () => {
          pre.textContent = chosen().text || "Empty agenda";
          updatePrior();
        };
        index.addEventListener("change", reflect);
        reflect();
      }
      node(suggestions, "h3", "Carry forward");
      minor(
        suggestions,
        last
          ? "Last meeting · " + meetingName(last)
          : "No meetings assigned yet.",
      );
      const counts = node(suggestions, "div", "", "rg-quick");
      counts.setAttribute("role", "group");
      counts.setAttribute("aria-label", "Show agenda suggestions");
      for (const [key, label, n] of [
        ["open", "active", open.length],
        [
          "overdue",
          "overdue",
          open.filter((e) => deadline(e) === "overdue").length,
        ],
        [
          "blocked",
          "blocked",
          open.filter((e) => e.status === "blocked").length,
        ],
        ...C.decisionStates.map((s) => [
          s,
          s,
          decisions.filter((e) => e.status === s).length,
        ]),
      ]) {
        if (!n) continue;
        const b = button(counts, n + " " + label, () => {
          mode.value = mode.value === key ? "active" : key;
          update();
        });
        b.dataset.scope = key;
      }
      if (last) {
        const box = details(suggestions, "Unresolved questions");
        const selected = choice(
          box,
          "Review meeting",
          meetings.map((m) => [m.id, meetingName(m)]),
          last.id,
        );
        const body = node(box, "div", "", "rg-stack");
        let serial = 0;
        async function load() {
          const token = epoch,
            request = ++serial,
            sessionId = selected.value;
          body.textContent = "Checking saved review…";
          try {
            const result = await opts.ask("project:prepare", {
              projectId,
              sessionId,
              startedAt: meetings.find((m) => m.id === sessionId)?.startedAt,
            });
            if (!same(token) || request !== serial) return;
            if (result.stale || result.unavailable) {
              body.textContent = result.stale
                ? "Review changed. Recheck this meeting first."
                : "Reviewed questions unavailable.";
              return;
            }
            const rows = result.questions;
            function draw(offset) {
              body.replaceChildren();
              minor(
                body,
                rows.length +
                  " approved questions. Check whether they still need answers.",
              );
              for (const q of rows.slice(
                offset * pageSize,
                (offset + 1) * pageSize,
              )) {
                const card = node(body, "div", "", "rg-card");
                node(card, "p", q.text);
                citation(card, q.source);
                addButton(card, "Question · " + q.text.replace(/\s+/g, " "));
              }
              pager(body, offset, rows.length, draw);
              agendaState();
            }
            draw(0);
          } catch {
            if (same(token) && request === serial)
              body.textContent =
                "Questions unavailable. Reopen this section to retry.";
          }
        }
        box.addEventListener("toggle", () => {
          if (box.open) load();
        });
        selected.addEventListener("change", load);
      }
      const filter = node(suggestions, "div", "", "rg-agenda-filters");
      const since = field(filter, "Changes since", "", "date");
      const mode = choice(
        filter,
        "Include",
        [
          ["active", "Active tasks and decisions"],
          ["open", "Active tasks only"],
          ["overdue", "Overdue"],
          ["blocked", "Blocked"],
          ["decisions", "All decisions"],
          ...C.decisionStates.map((s) => [s, first(s) + " decisions"]),
          ["all", "All changes"],
        ],
        "active",
      );
      if (last) {
        const shortcuts = line(suggestions);
        button(shortcuts, "Since last meeting", () => {
          since.value = C.day(last.startedAt, localZone());
          update();
        }).classList.add("rg-link");
        button(shortcuts, "Clear date", () => {
          since.value = "";
          update();
        }).classList.add("rg-link");
      }
      const body = node(suggestions, "div", "", "rg-stack");
      const rows = ["actions", "decisions"]
        .flatMap((category) =>
          board[category].map((item) => ({
            category,
            item,
            event: C.latest(item),
          })),
        )
        .sort((a, b) => b.event.at - a.event.at);
      function update(offset = 0) {
        const min = since.value
          ? new Date(since.value + "T00:00:00").getTime()
          : 0;
        const matched = rows.filter(({ category, event }) => {
          if (event.at < min) return false;
          switch (mode.value) {
            case "all":
              return true;
            case "active":
              return category === "decisions" || active(event);
            case "open":
              return active(event);
            case "decisions":
              return category === "decisions";
            case "overdue":
              return deadline(event) === "overdue";
            default:
              return event.status === mode.value;
          }
        });
        for (const b of counts.children)
          b.setAttribute(
            "aria-pressed",
            String(b.dataset.scope === mode.value),
          );
        body.replaceChildren();
        minor(
          body,
          matched.length
            ? matched.length +
                (matched.length === 1 ? " entry" : " entries") +
                " · Latest changes first, in local time"
            : rows.length
              ? "Nothing matches this date and view. Try all changes."
              : "Confirmed actions and decisions will appear here.",
        );
        const pageRows = matched.slice(
          offset * pageSize,
          (offset + 1) * pageSize,
        );
        if (!archived && pageRows.length > 1) {
          const carry = node(body, "div", "", "rg-line");
          button(carry, "Add this page to agenda", () => {
            const included = new Set(text.value.split("\n"));
            const additions = pageRows
              .map(({ item, category }) =>
                snapshot(item, category, item.events.length - 1),
              )
              .filter((v) => !included.has(v));
            if (!additions.length) {
              say("This page is already in the agenda.");
              return;
            }
            if (append(additions.join("\n"))) text.focus();
          });
          minor(carry, pageRows.length + " entries on this page");
        }
        for (const { item, event, category } of pageRows) {
          const card = node(body, "article", "", "rg-card");
          node(card, "strong", first(entry(category)), "rg-meta");
          describe(card, event, category);
          const row = line(card);
          addButton(row, snapshot(item, category, item.events.length - 1));
          historyButton(card, row, item, category, false);
        }
        pager(body, offset, matched.length, update);
        agendaState();
      }
      since.addEventListener("change", () => update());
      mode.addEventListener("change", () => update());
      update();
      if (board.agenda.trim()) readAgenda("Saved agenda", true);
      if (seed?.fromBrief && !archived) {
        if (!board.agenda.trim()) {
          say(
            "Save an agenda here to reuse it in notes linked to this project.",
          );
        } else if (notes && canReuseAgenda(board, review, linkedRows())) {
          // This opens only the duplicate-aware preview. The user still
          // explicitly chooses whether to add anything to their unsaved note.
          void notes.preview();
        } else {
          say(
            "Check the agenda and any project changes before adding it to your notes.",
          );
          if (exceptions) focus(agenda.querySelector(".rg-task-summary"));
        }
      }
      if (
        !archived &&
        seed?.id &&
        ["actions", "decisions"].includes(seed.category)
      ) {
        const item = board[seed.category].find((i) => i.id === seed.id);
        if (item) append(snapshot(item, seed.category, item.events.length - 1));
      }
    }
    return {
      open,
      clear,
      invalidate: () => invalidateExport?.(),
      hasDrafts: () => dirty || busy,
      leave: () => !busy && leave(),
    };
  }
  root.MinutesRegisterUI = Object.freeze({
    create,
    agendaInsertion,
    previewInsertion,
    draftAddress,
    draftCopies,
    carryForward,
    agendaTaskReview,
    canReuseAgenda,
    canAppendAgenda,
  });
})(/** @type {any} */ (globalThis));
