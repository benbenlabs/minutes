/* The worker projects one validated register at a time. Date changes and
 * evidence checks go through the original project register. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity;
  const pageSize = 6;
  const scopes = [
    ["all", "All"],
    ["overdue", "Overdue"],
    ["today", "Due today"],
    ["future", "Upcoming"],
    ["blocked", "Blocked"],
    ["undated", "No date"],
    ["unassigned", "Unassigned"],
    ["changed", "Date changed"],
  ];

  // Compare confirmed calendar dates in saved order, never raw deadline text.
  // Undo restores the snapshot two events back, so skip both the restoration
  // and its canceled edit. Restoring the same date after a gap isn't a shift.
  function previousDeadline({ events }, due) {
    let gap = false;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (
        event.operation === "undo" ||
        event.operation === "undo · source removed"
      ) {
        if (events[i - 2]?.due !== event.due) return;
        i--;
      } else if (!event.due) gap = true;
      else if (event.due !== due) return event;
      else if (gap) return;
    }
  }

  function preview(item, event, previous = null) {
    const text = event.text.trim().replace(/\s+/gu, " ");
    return {
      ...(previous && previous.zone !== event.zone
        ? { previousZone: previous.zone }
        : {}),
      text:
        text.length > 200
          ? Array.from(text).slice(0, 199).join("") + "…"
          : text,
      unresolved: !!event.rawDue.trim() && !event.due,
      cited: event.source
        ? "current"
        : item.events.some((e) => !!e.source)
          ? "earlier"
          : "",
    };
  }

  async function read(m, { registry, directory, board, pause, signal }) {
    const { projectId, ids, sourceOp } = m;
    C.check(
      C.uuid(projectId) &&
        (sourceOp === undefined || (C.uuid(sourceOp) && ids?.length === 1)) &&
        (ids === undefined ||
          (Array.isArray(ids) &&
            ids.length > 0 &&
            ids.length <= pageSize &&
            ids.every(C.uuid) &&
            new Set(ids).size === ids.length &&
            C.time(m.revision))),
    );
    const checkpoint = () => {
      signal.throwIfAborted();
      pause();
    };
    checkpoint();
    const projects = await registry();
    checkpoint();
    const membership = await directory();
    C.changed(
      projects.revision === m.registryRevision &&
        membership.revision === m.directoryRevision &&
        projects.projects.some((p) => p.id === projectId) &&
        !membership.archived.includes(projectId),
    );
    checkpoint();
    const b = await board(projectId);
    checkpoint();
    C.changed(b.projectId === projectId && (!ids || m.revision === b.revision));

    // The only historical field in a large board's index is a calendar date.
    // Page requests resolve at most six descriptions. Only a separate request
    // bound to one action version can return its last citation for verification.
    const rows = [];
    const inline = !!ids || b.actions.length <= 4 * pageSize;
    for (const item of b.actions) {
      if (ids && !ids.includes(item.id)) continue;
      const e = C.latest(item);
      if (
        e.related ||
        e.operation === "merged into" ||
        !["open", "in progress", "blocked"].includes(e.status)
      )
        continue;
      if (sourceOp) {
        const source = item.events.findLast((event) => event.source)?.source;
        C.changed(
          source &&
            e.opId === sourceOp &&
            membership.links.some(
              (link) =>
                link.projectId === projectId &&
                link.sessionId === source.sessionId &&
                link.startedAt === source.startedAt,
            ),
        );
        return {
          projectId,
          revision: b.revision,
          id: item.id,
          opId: e.opId,
          earlier: !e.source,
          source,
        };
      }
      const previous = previousDeadline(item, e.due);
      rows.push({
        id: item.id,
        opId: e.opId,
        owner: e.owner.trim().replace(/\s+/gu, " "),
        status: e.status,
        due: e.due,
        zone: e.zone,
        ...(previous ? { previousDue: previous.due } : {}),
        ...(inline ? { preview: preview(item, e, previous) } : {}),
      });
    }
    C.changed(!ids || rows.length === ids.length);
    return { projectId, revision: b.revision, rows };
  }

  function order(rows, now) {
    const days = new Map();
    for (const row of rows) {
      const { due, zone } = row;
      if (due && !days.has(zone)) days.set(zone, C.day(now, zone));
      const today = days.get(zone);
      row.deadline = !due
        ? "undated"
        : due < today
          ? "overdue"
          : due === today
            ? "today"
            : "future";
      row.ownerKey ??= C.fold(row.owner);
      row.priority =
        row.deadline === "overdue"
          ? 0
          : row.deadline === "today"
            ? 1
            : row.status === "blocked"
              ? 2
              : !row.ownerKey
                ? 3
                : due
                  ? 4
                  : 5;
    }
    rows.sort(
      (a, b) =>
        a.priority - b.priority ||
        Number(!a.due) - Number(!b.due) ||
        a.due.localeCompare(b.due) ||
        a.project.name.localeCompare(b.project.name) ||
        a.id.localeCompare(b.id),
    );
    return days;
  }

  function select(rows, owner, exact, scope) {
    const key = C.fold(owner);
    const counts = Object.fromEntries(scopes.map(([name]) => [name, 0]));
    const matches = [];
    for (const row of rows) {
      if (key && !(exact ? row.ownerKey === key : row.ownerKey.includes(key)))
        continue;
      counts.all++;
      counts[row.deadline]++;
      const blocked = row.status === "blocked";
      if (blocked) counts.blocked++;
      if (!row.ownerKey) counts.unassigned++;
      if (row.previousDue) counts.changed++;
      if (
        scope === "all" ||
        scope === row.deadline ||
        (row.previousDue && scope === "changed") ||
        (blocked && scope === "blocked") ||
        (!row.ownerKey && scope === "unassigned")
      )
        matches.push(row);
    }
    return { counts, matches };
  }

  function node(parent, tag, text = "", cls = "") {
    const el = /** @type {any} */ (document.createElement(tag));
    if (cls) el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent, text, run, icon = "") {
    const el = node(parent, "button", text, "button button-quiet");
    el.type = "button";
    if (icon) el.dataset.icon = icon;
    el.addEventListener("click", run);
    return el;
  }

  function validViewLabel(text, limit) {
    return (
      C.text(text, limit, true) &&
      text === text.trim() &&
      !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Noncharacter_Code_Point}\u2028-\u2029\ufeff]/u.test(
        text,
      ) &&
      /[^\s\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\u2800]/u.test(text)
    );
  }
  const validScope = (value) =>
    typeof value === "string" && scopes.some(([key]) => key === value);

  // The list remains empty until the user asks for their private filters.
  // Recheck a choice on use. It can have been removed in another panel.
  function viewPicker(toolbar, { read, apply, available, request }) {
    const box = node(toolbar, "details");
    box.id = "work-views";
    box.hidden = true;
    const summary = node(box, "summary", "Saved filters");
    const area = node(box, "div", "", "wl-saved");
    const message = node(area, "p", "", "pj-meta");
    message.id = "work-view-status";
    message.setAttribute("role", "status");
    const list = node(area, "div", "", "wl-saved");
    const edit = node(area, "div", "", "wl-view-form");
    const label = node(edit, "label", "", "wl-field");
    node(label, "span", "Filter name");
    const name = node(label, "input");
    name.id = "work-view-name";
    name.type = "text";
    name.autocomplete = "off";
    name.dir = "auto";
    name.spellcheck = false;
    name.maxLength = 61; // Reject a clipped paste instead of saving the first 60.
    const hint = node(edit, "p", "", "pj-meta");
    hint.id = "work-view-hint";
    const save = button(edit, "Save filter", saveFilter);
    save.id = "work-view-save";
    for (const el of [name, save]) el.setAttribute("aria-describedby", hint.id);
    const privacy = node(
      area,
      "p",
      "Only the name and filter settings stay in this vault. Backups leave them out. Choose a filter to apply it.",
      "pj-meta",
    );
    let catalog = null,
      epoch = 0,
      pending = null,
      interrupted = null,
      last = "",
      criteriaRevision = 0;
    function labelFor(view) {
      const status = scopes.find(([key]) => key === view.scope)?.[1];
      return [status, view.owner, view.exact ? "Exact name" : ""]
        .filter(Boolean)
        .join(" · ");
    }
    function same(a, b) {
      return (
        a.scope === b.scope &&
        a.exact === b.exact &&
        C.fold(a.owner) === C.fold(b.owner)
      );
    }
    function sync(reset = false) {
      if (!available()) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      if (!box.open || !catalog) return;
      const choice = read();
      const label = labelFor(choice);
      const key = JSON.stringify(choice);
      const different = last !== key;
      if (different) {
        criteriaRevision++;
        last = key;
        if (!pending) message.textContent = "";
      }
      const filtered = !!choice.owner || choice.scope !== "all";
      const suggestion = filtered && validViewLabel(label, 60) ? label : "";
      // Keep names typed during a preview, including edits to the filters.
      if (reset) name.value = "";
      name.placeholder = suggestion || "Name this filter";
      const text = name.value.trim() || suggestion;
      const match = catalog.views.find((item) => same(item, choice));
      const issue = !filtered
        ? "Choose an owner or a filter above to save this view."
        : match
          ? "Saved as “" + match.name + "”."
          : catalog.views.length >= 8
            ? "Remove a filter to save another. You can keep up to eight."
            : choice.scope === "unassigned" && choice.owner
              ? "Clear the owner to find unassigned actions."
              : choice.owner && !validViewLabel(choice.owner, 180)
                ? "Check the owner name."
                : !validViewLabel(text, 60) || name.value.length > 60
                  ? "Use a name with 1 to 60 visible characters."
                  : catalog.views.some(
                        (row) => C.fold(row.name) === C.fold(text),
                      )
                    ? "Choose a different name. That one is already saved."
                    : "";
      hint.textContent = issue || "Save these settings · " + label;
      name.disabled =
        !filtered || !!match || catalog.views.length >= 8 || !!pending;
      save.disabled = !!issue || !!pending;
      if (issue || pending) return;
      return { ...choice, name: text };
    }
    function clear() {
      epoch++;
      pending = interrupted = null;
      catalog = null;
      list.inert = false;
      list.replaceChildren();
      edit.hidden = true;
      name.value =
        name.placeholder =
        hint.textContent =
        message.textContent =
        last =
          "";
      save.disabled = true;
      privacy.hidden = false;
    }
    function close() {
      box.hidden = !available();
      box.open = false;
      clear();
    }
    function populate() {
      list.replaceChildren();
      const saved = catalog;
      for (const row of saved.views) {
        const group = node(list, "div", "", "wl-view-row");
        const valid = () =>
          !pending &&
          box.open &&
          saved === catalog &&
          group.isConnected &&
          available();
        const use = button(group, "", () => {
          if (valid()) void transact(null, row);
        });
        use.classList.add("wl-view-apply");
        node(use, "bdi", row.name).dir = "auto";
        node(use, "span", labelFor(row)).dir = "auto";
        const remove = button(group, "Remove", () => {
          if (
            !valid() ||
            !root.confirm(
              "Remove the saved filter “" +
                row.name +
                "”? Your actions and current filters stay as they are.",
            ) ||
            !valid()
          )
            return;
          void transact({ type: "remove", id: row.id });
        });
        remove.classList.add("wl-view-remove");
        remove.setAttribute(
          "aria-label",
          "Remove saved filter “" + row.name + "”",
        );
      }
      edit.hidden = false;
    }
    function saveFilter() {
      if (!available() || pending || save.disabled || !catalog || !box.open)
        return;
      const view = sync();
      if (view)
        void transact({
          type: "save",
          view: { ...view, id: crypto.randomUUID() },
        });
    }
    // Settings can hide this pane without unmounting it. Keep only the
    // operation and its ID. Never repeat a write or apply an abandoned pick.
    function visibility() {
      if (!box.open) return;
      if (!available()) {
        if (!pending) return;
        const check = pending;
        clear();
        interrupted = check;
      } else if (interrupted) {
        const check = interrupted;
        interrupted = null;
        void transact(null, null, check);
      }
    }
    function result(check) {
      if (check.type === "apply") return "Current filters kept.";
      if (check.type === "save" || check.type === "remove") {
        const found = catalog.views.some((row) => row.id === check.id);
        if (check.type === "save")
          return found
            ? "Filter saved."
            : "Filter not found. Check the list before saving again.";
        return found
          ? "Filter still saved. Check the list before removing it again."
          : "Filter removed.";
      }
      return catalog.views.length
        ? ""
        : "Save a filter here to use it after unlocking.";
    }
    async function transact(change = null, selected = null, check = null) {
      if (!box.open || !available() || pending) return;
      const active = ++epoch;
      const previous = catalog;
      const checked = criteriaRevision;
      const current = () => active === epoch && box.open && available();
      pending = check || {
        type: change?.type || (selected ? "apply" : "read"),
        id: change?.view?.id || change?.id,
      };
      list.inert = true;
      name.disabled = save.disabled = true;
      message.textContent = change
        ? "Saving filters…"
        : "Checking saved filters…";
      try {
        const next = change
          ? await request(
              "project:views-edit",
              { revision: previous.revision, change },
              current,
            )
          : await request("project:views-get", {}, current);
        if (!current()) return;
        C.check(
          next?.version === 1 &&
            Array.isArray(next.views) &&
            next.views.length <= 8,
        );
        if (selected) {
          const match = next.views.find((v) => v.id === selected.id);
          C.changed(
            next.revision === previous.revision &&
              match &&
              same(match, selected) &&
              match.name === selected.name,
          );
          C.changed(checked === criteriaRevision);
          if (apply(match)) {
            close();
            summary.focus();
            return;
          }
        }
        catalog = next;
        const operation = pending;
        pending = null;
        list.inert = false;
        populate();
        sync(true);
        message.textContent = result(operation);
        if (change || selected) summary.focus();
      } catch (error) {
        if (!current()) return;
        clear();
        if (/^vault-/.test(error?.code)) return close();
        privacy.hidden = true;
        message.textContent =
          (error?.code === "project-changed"
            ? "Filters changed. Your current results are unchanged."
            : error?.code === "project-busy"
              ? "Capture has priority."
              : "Couldn’t verify saved filters.") +
          " Close and reopen Saved filters to check again.";
        summary.focus();
      }
    }
    name.addEventListener("input", () => sync());
    name.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        saveFilter();
      }
    });
    box.addEventListener("toggle", () => {
      clear();
      if (!box.open) return;
      if (available()) void transact();
      else interrupted = { type: "read" };
    });
    clear();
    return { sync, close, visibility };
  }

  function projectLine(parent, row) {
    const line = node(parent, "div", "", "wl-line");
    node(line, "span", row.project.name, "wl-project").dir = "auto";
    node(
      line,
      "span",
      row.status === "blocked"
        ? "Blocked"
        : row.status === "in progress"
          ? "In progress"
          : "Open",
      row.status === "blocked" ? "wl-blocked" : "pj-meta",
    );
    return line;
  }

  function deadline(parent, row, info, changed) {
    const date = node(parent, "span", "", "wl-date");
    date.dataset.icon = "calendar-days";
    date.dataset.deadline = row.deadline;
    const label =
      row.deadline === "overdue"
        ? "Overdue · "
        : row.deadline === "today"
          ? "Due today · "
          : "";
    const current =
      row.due || (info.unresolved ? "Date unresolved" : "No date");
    if (!changed) {
      date.textContent = row.due
        ? (label || "Due ") + current + " · " + row.zone
        : current;
      return;
    }

    // Say which side is current even when a screen reader skips punctuation.
    date.classList.add("wl-change");
    const previousZone = info.previousZone || (!row.due ? row.zone : "");
    node(date, "span", "Previous due date ", "sr-only");
    node(
      date,
      "span",
      row.previousDue + (previousZone ? " · " + previousZone : ""),
      "wl-from",
    );
    node(date, "span", " → ").setAttribute("aria-hidden", "true");
    node(date, "span", "Current due date ", "sr-only");
    node(date, "strong", current);
    if (row.due) node(date, "span", label + row.zone, "wl-zone");
  }

  // Only an explicit edit reads the selected register. Keep its full wording
  // and owner, never the shortened text or normalized name from the index.
  function dateEntry(state, row, revision) {
    const project = state.projects.find((p) => p.id === row.project.id);
    const item = state.board?.actions.find((i) => i.id === row.id);
    C.changed(
      project &&
        !project.archived &&
        project.name === row.project.name &&
        state.projectId === project.id &&
        state.board?.projectId === project.id &&
        (revision === undefined || state.board.revision === revision) &&
        item &&
        C.latest(item).opId === row.opId,
    );
    const { text, owner, due, rawDue, status, zone, related, operation } =
      C.latest(item);
    C.changed(
      !related &&
        operation !== "merged into" &&
        C.states.slice(0, 3).includes(status) &&
        status === row.status &&
        due === row.due &&
        zone === row.zone &&
        owner.trim().replace(/\s+/gu, " ") === row.owner,
    );
    return {
      value: { text, owner, due, rawDue, status, zone },
      revision: state.board.revision,
      registryRevision: state.registryRevision,
      directoryRevision: state.revision,
    };
  }

  function mount({ host, ask, send, limited, openItem }) {
    // A validated due date is a calendar day, independent of the viewer's zone.
    const calendarDay = new Intl.DateTimeFormat(undefined, {
      calendar: "gregory",
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    function dueLabel(day) {
      // Intl renders year 0000 as year 1 when the era is omitted.
      if (!day || day.startsWith("0000-")) return day;
      return calendarDay.format(new Date(day + "T12:00:00Z"));
    }
    function changeLabel(from, to) {
      return (
        "From " +
        (dueLabel(from) || "no date") +
        " to " +
        (dueLabel(to) || "no date")
      );
    }
    let owner = "",
      exact = false,
      scope = "all",
      view = null;
    // A filter change, refresh or navigation can supersede an in-flight read.
    // Wait for that single read and drop obsolete requests before they start.
    let tail = Promise.resolve();
    function request(type, fields, current) {
      const job = tail.then(() => {
        C.changed(current());
        C.check(!limited?.(), "Capture has priority.", "project-busy");
        return ask(type, fields);
      });
      tail = job.then(
        () => {},
        () => {},
      );
      return job;
    }
    function close() {
      view?.remove();
      view = null;
    }
    function clear() {
      close();
      owner = "";
      exact = false;
      scope = "all";
    }
    function invalidate() {
      view?.invalidate();
    }
    function hasDrafts() {
      return !!view?.dirty();
    }
    function leave() {
      return (
        !view?.busy() &&
        (!hasDrafts() || root.confirm("Discard your unsaved date and note?"))
      );
    }
    function beforeLock() {
      if (hasDrafts())
        view.reset("Check the saved action again before confirming.");
      else clear();
    }
    async function open(startPage = 0, receipt = null) {
      close();
      const shell = node(host, "div", "", "wl-shell");
      const toolbar = node(shell, "section", "", "pj-card wl-tools");
      const top = node(toolbar, "div", "", "wl-line");
      const heading = node(top, "h2", "Open actions");
      heading.tabIndex = -1;
      const refresh = button(
        top,
        "Refresh",
        () => {
          if (connected() && leave()) void open();
        },
        "rotate-ccw",
      );
      refresh.id = "work-refresh";
      const options = node(toolbar, "div", "", "wl-options");
      const field = node(options, "label", "", "wl-field");
      node(field, "span", "Owner").dataset.icon = "user-round-search";
      const search = node(field, "input");
      search.id = "work-owner";
      search.type = "search";
      search.placeholder = "All owners";
      search.autocomplete = "off";
      search.spellcheck = false;
      search.maxLength = 180;
      search.dir = "auto";
      search.value = owner;
      const check = node(options, "label", "", "wl-exact");
      const toggle = node(check, "input");
      toggle.type = "checkbox";
      toggle.checked = exact;
      node(check, "span", "Exact name");
      const resetFilters = button(options, "Clear filters", () => {
        if (!connected() || !dismiss()) return;
        scope = "all";
        search.value = owner = "";
        toggle.checked = exact = false;
        search.focus();
        update();
      });
      const filters = node(toolbar, "div", "", "wl-filters");
      filters.setAttribute("role", "group");
      filters.setAttribute("aria-label", "Open action filters");
      const status = node(toolbar, "p", "", "pj-meta");
      status.id = "work-status";
      status.setAttribute("role", "status");
      const savedFilters = viewPicker(toolbar, {
        read: () => ({
          owner: owner.trim(),
          exact: !!owner.trim() && exact,
          scope,
        }),
        apply: (filter) => {
          if (!connected() || !data || !dismiss()) return false;
          scope = filter.scope;
          search.value = owner = filter.owner;
          toggle.checked = exact = filter.exact;
          update();
          return true;
        },
        available: () => connected() && !!data,
        request,
      });
      const warning = node(toolbar, "p", "", "wl-warning");
      warning.setAttribute("role", "status");
      const detail = node(shell, "div", "", "wl-detail");
      const results = node(shell, "div", "", "pj-card wl-results");
      results.id = "work-results";
      let version = 0,
        data = null,
        loadingPage = false,
        interrupted = false,
        opening = false,
        busy = false,
        editor = null,
        sourceView = null,
        pageIndex = startPage;
      const connected = () =>
        view === pane && shell.isConnected && !shell.closest("[hidden]");
      const pane = {
        remove() {
          watch?.disconnect();
          editor = null;
          reset("");
          search.value = "";
          shell.remove();
        },
        reset,
        invalidate() {
          // The writer replies through a MessagePort. Its separate change
          // broadcast may arrive after that reply, during our fresh scan.
          // Start over once, retaining Undo only if the saved operation is
          // still the latest version. A peer edit always invalidates a draft.
          if (
            receipt &&
            !receipt.rechecked &&
            !editor &&
            !busy &&
            connected()
          ) {
            void open(pageIndex, { ...receipt, rechecked: true });
            return;
          }
          reset("Projects changed. Refresh to check the latest actions.");
        },
        busy: () => busy,
        dirty: () => busy || editor?.dirty(),
        resume: () =>
          editor ? editor.focus() : detail.querySelector("button")?.focus(),
      };
      view = pane;
      // Back from Settings unhides the same workspace. A reply received
      // while hidden cannot paint, and an earlier read must not win after a
      // quick return. Only retry an unfinished scan or page, never an edit.
      const workspace = host.closest("[data-view-panel]");
      const watch =
        workspace &&
        new MutationObserver(() => {
          if (view !== pane || !shell.isConnected) return;
          savedFilters.visibility();
          if (!connected()) {
            closeSource();
            if (refresh.disabled || loadingPage) {
              version++;
              interrupted = true;
            }
          } else if (interrupted) {
            interrupted = false;
            if (data) update(pageIndex);
            else void open(pageIndex, receipt);
          }
        });
      watch?.observe(workspace, { attributeFilter: ["hidden"] });
      function dismiss() {
        if (!leave()) return false;
        closeSource();
        receipt = null;
        editor?.restore();
        editor = null;
        detail.replaceChildren();
        return true;
      }
      function reset(message) {
        version++;
        interrupted = loadingPage = false;
        data = null;
        savedFilters.close();
        closeSource();
        if (editor) editor.stale(message);
        else detail.replaceChildren();
        results.replaceChildren();
        filters.replaceChildren();
        warning.textContent = "";
        status.textContent = message;
        refresh.disabled = false;
      }
      function failed(error) {
        if (/^vault-/.test(error?.code)) {
          clear();
          return;
        }
        if (error?.code === "project-changed") return invalidate();
        reset(
          error?.code === "project-busy"
            ? "Capture has priority. Refresh when it catches up."
            : "Actions unavailable. Refresh to check the saved registers.",
        );
      }
      search.addEventListener("input", () => {
        if (!connected()) return;
        if (!dismiss()) {
          search.value = owner;
          return;
        }
        owner = search.value;
        update();
      });
      toggle.addEventListener("change", () => {
        if (!connected()) return;
        if (!dismiss()) {
          toggle.checked = exact;
          return;
        }
        exact = toggle.checked;
        update();
      });
      function update(page = 0, focus = false) {
        savedFilters.sync();
        resetFilters.disabled = !owner && !exact && scope === "all";
        if (!data) return;
        const ticket = ++version;
        const current = () => connected() && ticket === version;
        void draw(page, current, focus).catch((error) => {
          if (current()) failed(error);
        });
      }
      function controls() {
        for (const [key, label] of scopes) {
          const b = button(filters, label, () => {
            if (!connected() || !data || !dismiss()) return;
            scope = key;
            update();
          });
          b.dataset.workScope = key;
        }
      }

      // Keep at most one page of on-demand descriptions. Key by the indexed
      // row because an action ID can occur in two different projects.
      async function draw(page, current, focus) {
        const { rows, checked, fields } = data;
        const now = Date.now();
        // Recheck the calendar when a panel stays open past midnight. Don't
        // rescan the vault or reorder the list on each owner keystroke.
        const minute = Math.floor(now / 60000);
        if (minute !== data.minute) {
          data.minute = minute;
          if (
            !data.days ||
            [...data.days].some(([zone, day]) => C.day(now, zone) !== day)
          )
            data.days = order(rows, now);
        }
        const { counts, matches } = select(rows, owner, exact, scope);
        for (const [i, [key, label]] of scopes.entries()) {
          const b = filters.children[i];
          b.textContent = label + " " + counts[key];
          b.setAttribute("aria-pressed", String(key === scope));
        }
        results.replaceChildren();
        page = Math.min(
          page,
          Math.max(0, Math.ceil(matches.length / pageSize) - 1),
        );
        pageIndex = page;
        const start = page * pageSize;
        const visible = matches.slice(start, start + pageSize);
        const missing = new Map();
        const details = new Map();
        for (const row of visible) {
          if (row.preview) continue;
          if (data.previews.has(row)) {
            details.set(row, data.previews.get(row));
            continue;
          }
          if (!missing.has(row.project)) missing.set(row.project, []);
          missing.get(row.project).push(row);
        }
        loadingPage = missing.size > 0;
        if (loadingPage) status.textContent = "Checking this page…";
        for (const [project, batch] of missing) {
          const { id: projectId, revision } = project;
          const r = await request(
            "project:work",
            {
              ...fields,
              projectId,
              revision,
              ids: batch.map((row) => row.id),
            },
            current,
          );
          if (!current()) return;
          C.changed(r.projectId === projectId && r.revision === revision);
          for (const row of batch) {
            const item = r.rows.find((v) => v.id === row.id);
            C.changed(item?.preview && item.opId === row.opId);
            details.set(row, item.preview);
          }
        }
        if (!current()) return;
        loadingPage = false;
        data.previews = details;
        const end = start + visible.length;
        const total = matches.length;
        status.textContent =
          (total > pageSize ? start + 1 + "–" + end + " of " : "") +
          total +
          (total === 1 ? " action" : " actions") +
          " · " +
          checked +
          (checked === 1
            ? " active project checked"
            : " active projects checked");
        if (!total) {
          node(
            results,
            "p",
            !rows.length
              ? "No open actions in the projects checked. Confirm an action in a project to see it here."
              : scope === "changed"
                ? C.fold(owner)
                  ? "No changed due dates match this owner. Choose All to keep the owner or clear the filters."
                  : "No open actions have a changed or removed due date. Setting the first date doesn't count as a change."
                : "No actions match these filters. Try a different owner or clear the filters.",
          );
          return;
        }
        for (const row of visible) {
          card(row, row.preview || details.get(row), current);
        }
        if (total > pageSize) {
          const nav = node(results, "div", "", "wl-line wl-nav");
          const go = (n) => {
            if (current() && dismiss()) update(n, true);
          };
          button(nav, "Previous", () => go(page - 1)).disabled = page === 0;
          node(
            nav,
            "span",
            page + 1 + " of " + Math.ceil(total / pageSize),
            "pj-meta",
          );
          button(nav, "Next", () => go(page + 1)).disabled = end === total;
        }
        if (focus) results.querySelector("h3")?.focus();
      }

      async function readEntry(row, current, revision = undefined) {
        const state = await request(
          "project:state",
          { projectId: row.project.id },
          current,
        );
        C.changed(current());
        return dateEntry(state, row, revision);
      }

      // Recheck the exact row just before handing a confirmed edit to the
      // single writer. Its expectedRevision also covers a race after this read.
      async function commit(row, stamp, input, nextDate, current) {
        const projectId = row.project.id;
        const { revision, registryRevision, directoryRevision } = stamp;
        const checked = await request(
          "project:work",
          {
            projectId,
            revision,
            registryRevision,
            directoryRevision,
            ids: [row.id],
          },
          current,
        );
        C.changed(
          current() &&
            checked.projectId === projectId &&
            checked.revision === revision &&
            checked.rows[0]?.id === row.id &&
            checked.rows[0].opId === row.opId,
        );
        C.check(!limited?.(), "Capture has priority.", "project-busy");
        const { board } = await send("project:change", {
          projectId,
          input: {
            kind: "actions",
            id: row.id,
            expectedRevision: revision,
            ...input,
          },
        });
        const item = board?.actions.find((i) => i.id === row.id);
        C.changed(
          current() &&
            board?.projectId === projectId &&
            board.revision === revision + 1 &&
            item &&
            C.latest(item).opId === input.opId &&
            C.latest(item).due === nextDate,
        );
        void open(pageIndex, {
          projectId,
          id: row.id,
          opId: input.opId,
          from: row.due,
          to: nextDate,
          undo: !!input.undo,
          title: preview(item, C.latest(item)).text,
        });
      }

      function showReceipt(saved) {
        const row = data.rows.find(
          (r) =>
            r.project.id === saved.projectId &&
            r.id === saved.id &&
            r.opId === saved.opId,
        );
        if (!row) return;
        const box = node(detail, "div", "", "pj-card wl-receipt");
        const message = node(box, "p", "", "wl-saved");
        message.tabIndex = -1;
        message.setAttribute("role", "status");
        message.textContent =
          (saved.undo ? "Restored · " : "Saved · ") +
          changeLabel(saved.from, saved.to);
        node(box, "p", row.project.name + " · " + saved.title, "pj-meta").dir =
          "auto";
        if (!saved.undo) {
          const undo = button(
            box,
            "Undo",
            async () => {
              if (
                !connected() ||
                busy ||
                !box.isConnected ||
                !root.confirm(
                  "Restore " +
                    (dueLabel(saved.from) || "no due date") +
                    " for “" +
                    saved.title +
                    "” in " +
                    row.project.name +
                    "? Both versions will stay in History.",
                )
              )
                return;
              const ticket = version;
              const current = () =>
                connected() && ticket === version && box.isConnected;
              busy = undo.disabled = true;
              try {
                await commit(
                  row,
                  { ...data.fields, revision: row.project.revision },
                  { undo: true, opId: crypto.randomUUID() },
                  saved.from,
                  current,
                );
              } catch {
                if (current())
                  reset(
                    "Undo unconfirmed. Refresh and check this action’s History.",
                  );
              } finally {
                busy = false;
              }
            },
            "rotate-ccw",
          );
          undo.id = "work-undo";
        }
        message.focus();
      }

      function editDate(row, entry, item, trigger) {
        const old = entry.value;
        const blocked = old.status === "blocked";
        const box = node(detail, "section", "", "pj-card wl-editor");
        item.hidden = true;
        const head = projectLine(box, row);
        head.id = "work-date-context";
        const person = node(
          head,
          "span",
          row.owner || "Unassigned",
          row.owner ? "wl-person" : "wl-unassigned",
        );
        person.dataset.icon = "user-round";
        person.dir = "auto";
        const title = node(box, "h3", old.text);
        title.id = "work-date-title";
        title.dir = "auto";
        box.setAttribute("aria-labelledby", title.id);
        const fields = node(box, "div", "", "wl-date-fields");
        const picker = node(fields, "div", "", "wl-picker");
        const dates = node(picker, "div", "", "wl-dates");
        const previous = node(dates, "div", "", "pj-field");
        previous.id = "work-previous-date";
        node(previous, "span", "Current due date");
        node(
          previous,
          "span",
          dueLabel(old.due) || (old.rawDue ? "Unresolved" : "No date"),
          "wl-previous",
        );
        const field = node(dates, "label", "", "pj-field");
        node(field, "span", "New due date");
        const due = node(field, "input");
        due.id = "work-date";
        due.type = "date";
        due.value = old.due;
        due.max = "9999-12-31";
        due.setAttribute(
          "aria-describedby",
          "work-date-context work-previous-date work-calendar",
        );
        const calendar = node(
          picker,
          "p",
          old.zone +
            (old.rawDue ? " · Original deadline “" + old.rawDue + "”" : ""),
          "pj-meta",
        );
        calendar.id = "work-calendar";
        const quick = node(picker, "div", "", "wl-quick");
        for (const label of ["Today", "Tomorrow", "In 7 days"]) {
          button(quick, label, () => {
            if (!connected() || busy || !box.isConnected) return;
            due.value = C.suggestDate(label, Date.now(), old.zone);
            sync();
          });
        }
        const reason = node(fields, "label", "", "pj-field");
        node(
          reason,
          "span",
          blocked ? "Blocker (required)" : "Reason (optional)",
        );
        const note = node(reason, "textarea");
        note.id = "work-note";
        note.dir = "auto";
        note.rows = 2;
        note.maxLength = 1500;
        note.required = blocked;
        const review = node(box, "p", "", "wl-review");
        review.id = "work-review";
        review.setAttribute("role", "status");
        const error = node(box, "p", "", "wl-warning");
        error.setAttribute("role", "alert");
        const buttons = node(box, "div", "", "wl-commit");
        const save = button(buttons, "Confirm date", () => run(false));
        save.className = "button button-primary";
        save.id = "work-confirm";
        save.setAttribute(
          "aria-describedby",
          "work-date-title work-date-context work-review work-calendar",
        );
        const retry = button(buttons, "Check latest", () => run(true));
        retry.hidden = true;
        const cancel = button(buttons, "Cancel", () => {
          if (!connected() || !box.isConnected || !dismiss()) return;
          if (trigger.isConnected) trigger.focus();
          else void open(pageIndex);
        });
        let stale = false,
          fingerprint = "",
          opId = "";
        const dirty = () =>
          due.validity.badInput || old.due !== due.value || !!note.value;
        editor = {
          dirty,
          focus: () => due.focus(),
          restore: () => {
            item.hidden = false;
          },
          stale(message) {
            stale = true;
            error.textContent = message + " Your draft is still here.";
            sync();
          },
        };
        function sync() {
          const valid =
            !due.validity.badInput && (!due.value || C.dateOnly(due.value));
          const changed = valid && due.value !== old.due;
          save.disabled =
            stale || busy || !changed || (blocked && !note.value.trim());
          save.hidden = stale;
          retry.hidden = !stale;
          retry.disabled =
            cancel.disabled =
            due.disabled =
            note.disabled =
              busy;
          quick.inert = busy;
          review.textContent = !valid
            ? "Enter a complete calendar date."
            : !changed
              ? "Choose a new date to confirm."
              : changeLabel(old.due, due.value) + " · Manual change";
        }
        async function run(recheck) {
          if (!connected() || !box.isConnected || busy || recheck !== stale)
            return;
          sync();
          if (!recheck && save.disabled) return;
          if (
            !recheck &&
            due.value &&
            old.rawDue &&
            C.suggestDate(old.rawDue, undefined, old.zone) !== due.value &&
            !root.confirm(
              "Confirm " +
                dueLabel(due.value) +
                " in " +
                old.zone +
                " for the original deadline “" +
                old.rawDue +
                "”?",
            )
          )
            return;
          const ticket = version;
          const current = () =>
            connected() && version === ticket && box.isConnected;
          const value = {
            ...old,
            due: due.value,
            note: note.value,
            confirmed: true,
            source: null,
          };
          busy = true;
          sync();
          error.textContent = "";
          review.textContent = recheck
            ? "Checking the saved action…"
            : "Saving in this vault…";
          try {
            if (recheck) {
              const fresh = await readEntry(row, current);
              C.changed(
                current() &&
                  JSON.stringify(fresh.value) === JSON.stringify(old),
              );
              entry = fresh;
              stale = false;
              status.textContent =
                "Action checked. Confirm the date or cancel to reload the list.";
            } else {
              const key = JSON.stringify(value);
              if (key !== fingerprint) {
                opId = crypto.randomUUID();
                fingerprint = key;
              }
              await commit(row, entry, { value, opId }, value.due, current);
            }
          } catch (failure) {
            if (!current()) return;
            if (failure?.code === "project-changed") {
              reset("The saved action or project changed.");
              if (recheck)
                error.textContent =
                  "This action changed. Keep a copy of your draft before canceling to review the latest version.";
            } else {
              error.textContent =
                failure?.code === "project-busy"
                  ? "Capture has priority. Try again when it catches up."
                  : failure?.code === "project-limit"
                    ? "This register is full. Keep your draft and back up the project."
                    : "Save unconfirmed. Check the latest action before retrying.";
            }
          } finally {
            busy = false;
            if (box.isConnected) {
              sync();
              if (connected()) (stale ? retry : due).focus();
            }
          }
        }
        due.addEventListener("input", sync);
        note.addEventListener("input", sync);
        sync();
        due.focus();
        box.scrollIntoView({ block: "nearest" });
      }

      function closeSource(focus = false) {
        if (!sourceView) return;
        const { box, trigger } = sourceView;
        sourceView = null;
        trigger.setAttribute("aria-expanded", "false");
        box.remove();
        if (focus) trigger.focus();
      }

      // Keep evidence out of the index and the page cache. A closed disclosure,
      // including one reopened for the same action, cannot receive a late quote.
      async function showSource(row, earlier, item, trigger, current, history) {
        if (sourceView?.trigger === trigger) return closeSource(true);
        closeSource();
        const box = node(item, "div", "", "wl-source");
        sourceView = { box, trigger };
        trigger.setAttribute("aria-expanded", "true");
        const visible = () => current() && sourceView?.box === box;
        const body = node(box, "div", "", "wl-source-body");
        body.setAttribute("role", "status");
        body.textContent = "Checking the saved source…";
        const controls = node(box, "div", "", "wl-line");
        button(controls, "Full history", history, "history");
        button(controls, "Close", () => closeSource(true));
        const { id: projectId, revision } = row.project;
        try {
          const ref = await request(
            "project:work",
            {
              ...data.fields,
              projectId,
              revision,
              ids: [row.id],
              sourceOp: row.opId,
            },
            visible,
          );
          if (!visible()) return;
          C.changed(
            ref.projectId === projectId &&
              ref.revision === revision &&
              ref.id === row.id &&
              ref.opId === row.opId &&
              ref.earlier === earlier &&
              ref.source,
          );
          const { source } = ref;
          const result = await request(
            "project:source",
            { projectId, source },
            visible,
          );
          if (!visible()) return;
          body.textContent = "";
          if (earlier)
            node(
              body,
              "p",
              "An earlier version cited this meeting. The current version has no citation.",
              "wl-earlier",
            );
          if (result.stale)
            node(
              body,
              "p",
              "The meeting has changed since it was cited. Check the current source below.",
              "wl-warning",
            );
          const stamp = new Date(result.at ?? source.startedAt).toLocaleString(
            undefined,
            {
              dateStyle: "medium",
              timeStyle: "short",
            },
          );
          const who = source.turnId
            ? result.speaker || "Speaker unknown"
            : "Slide";
          node(body, "p", who + " · " + stamp, "pj-meta").dir = "auto";
          if (source.turnId) {
            const quote = (parent, text) => {
              const passage = node(parent, "blockquote", text);
              passage.dir = "auto";
              passage.tabIndex = 0;
            };
            quote(body, result.quote || "No wording available.");
            if (result.original && result.original !== result.quote) {
              const original = node(body, "details");
              node(original, "summary", "Original caption");
              quote(original, result.original);
            }
          }
          if (source.slideId)
            node(
              body,
              "p",
              "Slide · " + (result.slideTitle || "Untitled"),
            ).dir = "auto";
        } catch (error) {
          if (!visible()) return;
          if (/^vault-|^project-changed$/.test(error?.code))
            return failed(error);
          body.textContent =
            error?.code === "project-busy"
              ? "Capture has priority. Reopen this source when it catches up."
              : "Source unavailable. Check the link in Full history.";
        }
        if (document.activeElement === trigger)
          box.scrollIntoView({ block: "nearest" });
      }

      function card(row, info, current) {
        const item = node(results, "article", "", "wl-item");
        const content = node(item, "div", "", "wl-content");
        projectLine(content, row);
        const title = node(content, "h3", info.text);
        title.tabIndex = -1;
        title.dir = "auto";
        const meta = node(content, "div", "", "wl-meta");
        if (row.owner) {
          const assigned = button(
            meta,
            row.owner,
            () => {
              if (!current() || !dismiss()) return;
              search.value = owner = row.owner;
              toggle.checked = exact = true;
              search.focus();
              update();
            },
            "user-round",
          );
          assigned.classList.add("wl-owner");
          assigned.setAttribute("aria-label", "Show only " + row.owner);
          assigned.dir = "auto";
        } else
          node(meta, "span", "Unassigned", "wl-unassigned").dataset.icon =
            "user-round";
        deadline(meta, row, info, scope === "changed");
        const tools = node(item, "div", "", "wl-actions");
        const earlier = info.cited === "earlier";
        const go = async (action, trigger) => {
          if (!current() || opening || busy) return;
          if (action === "source")
            return showSource(row, earlier, item, trigger, current, () =>
              go("inspect", trigger),
            );
          if (!dismiss()) return;
          opening = true;
          try {
            if (action === "reschedule" && send) {
              const entry = await readEntry(row, current, row.project.revision);
              if (!current()) return;
              C.changed(
                entry.registryRevision === data.fields.registryRevision &&
                  entry.directoryRevision === data.fields.directoryRevision,
              );
              editDate(row, entry, item, trigger);
              return;
            }
            await openItem({
              projectId: row.project.id,
              revision: row.project.revision,
              id: row.id,
              opId: row.opId,
              inspect: action === "inspect",
              reschedule: action === "reschedule",
            });
          } catch (error) {
            if (current()) failed(error);
          } finally {
            opening = false;
          }
        };
        for (const [action, label, icon] of [
          ["edit", "Edit", "square-pen"],
          ["reschedule", row.due ? "Reschedule" : "Set date", "calendar-check"],
          info.cited
            ? ["source", earlier ? "Earlier source" : "Source", "link2"]
            : ["inspect", "History", "history"],
        ]) {
          const b = button(tools, label, () => go(action, b), icon);
          b.dataset.workAction = action;
          if (action === "source") {
            b.setAttribute("aria-expanded", "false");
            item.addEventListener("keydown", (event) => {
              if (event.key === "Escape" && sourceView?.trigger === b) {
                event.preventDefault();
                closeSource(true);
              }
            });
          }
          b.setAttribute(
            "aria-label",
            label + " · " + info.text + " · " + row.project.name,
          );
        }
      }

      const ticket = version;
      const current = () => connected() && version === ticket;
      const directory = () =>
        request("project:state", { projectId: "", compact: true }, current);
      refresh.disabled = true;
      status.textContent = "Reading active projects…";
      update();
      heading.focus();
      try {
        const state = await directory();
        if (!current()) return;
        const fields = {
          registryRevision: state.registryRevision,
          directoryRevision: state.revision,
        };
        const projects = state.projects.filter((p) => !p.archived);
        C.changed(
          projects.length <= 48 &&
            new Set(projects.map((p) => p.id)).size === projects.length,
        );
        if (!projects.length) {
          reset("No active projects. Create or unarchive one in Overview.");
          return;
        }
        const rows = [],
          unavailable = [];
        for (const [index, p] of projects.entries()) {
          status.textContent =
            "Checking project " + (index + 1) + " of " + projects.length + "…";
          try {
            const response = await request(
              "project:work",
              { ...fields, projectId: p.id },
              current,
            );
            if (!current()) return;
            C.changed(response.projectId === p.id && C.time(response.revision));
            C.check(
              response.rows.length <= 2000 &&
                new Set(response.rows.map((row) => row.id)).size ===
                  response.rows.length,
            );
            const project = {
              id: p.id,
              name: p.name,
              revision: response.revision,
            };
            for (const row of response.rows) {
              row.project = project;
              rows.push(row);
            }
          } catch (error) {
            if (!current()) return;
            if (
              /^(?:vault-|project-(?:busy|changed)|extension-unavailable|untrusted-sender)/.test(
                error?.code,
              )
            )
              throw error;
            unavailable.push(p.name);
          }
        }
        const final = await directory();
        if (!current()) return;
        C.changed(
          final.revision === fields.directoryRevision &&
            final.registryRevision === fields.registryRevision,
        );
        refresh.disabled = false;
        if (unavailable.length) {
          warning.textContent =
            "Unavailable · " +
            unavailable.slice(0, 3).join(", ") +
            (unavailable.length > 3
              ? " and " + (unavailable.length - 3) + " more"
              : "") +
            ". Refresh to retry.";
        }
        const checked = projects.length - unavailable.length;
        if (!checked) {
          status.textContent = "No registers could be checked.";
          return;
        }
        data = { rows, checked, fields, previews: new Map() };
        controls();
        update(startPage);
        if (receipt) showReceipt(receipt);
      } catch (error) {
        if (current()) failed(error);
      }
    }
    return Object.freeze({
      open,
      close,
      clear,
      invalidate,
      hasDrafts,
      leave,
      beforeLock,
      resume: () => view?.resume(),
    });
  }
  root.MinutesWorkList = Object.freeze({
    read,
    mount,
    validScope,
    validViewLabel,
  });
})(/** @type {any} */ (globalThis));
