/* Custom writing preferences live in the private vault. Legacy device
   values are read only for the six built-in defaults. Never grant consent. */
(function (root) {
  "use strict";
  const labels = root.MinutesMeetingReview.styles;
  const kinds = Object.freeze({
    recap: [labels.recap, "Recap key points, decisions and next steps."],
    team: [labels.team, "Organize updates, blockers and next steps."],
    client: [
      labels.client,
      "Prepare a client follow-up with agreed next steps.",
    ],
    interview: [
      labels.interview,
      "Separate questions, answers and follow-ups.",
    ],
    study: [labels.study, "Collect takeaways, questions and practice."],
    "one-on-one": [
      labels["one-on-one"],
      "Plan talking points, support and follow-ups.",
    ],
  });
  const key = "minutes:meetingStyle:v1";
  const valid = (v) => typeof v === "string" && Object.hasOwn(kinds, v);
  const read = () => {
    try {
      const value = root.localStorage?.getItem(key);
      if (valid(value)) return value;
    } catch {}
    return "recap";
  };
  const ui = (id) => /** @type {any} */ (document.getElementById(id));
  const styles = root.MinutesPersonalStyleUI;
  const usable = (id) => valid(id) || !!styles.get(id);
  let saved = read(),
    selected = saved,
    editor = null;
  function mount(opts) {
    const pref = ui("meeting-style"),
      starting = ui("new-note-outline"),
      choice = ui("setup-style"),
      brief = ui("brief-style"),
      recap = ui("brief-style-recap"),
      inspect = ui("brief-style-inspect"),
      preview = ui("brief-instruction-preview"),
      instruction = ui("use-style-instruction");
    // Only explicit picks are pinned. Unchanged records follow the default.
    // Keep IDs, never meeting text, until this panel closes or the vault locks.
    const picks = new Map();
    const record = () => {
      const doc = opts.current();
      return doc ? root.MinutesPanelState.briefKey(doc) : null;
    };
    let scope = null,
      suspended = false,
      group = null,
      savingLink = null;
    const cards = root.MinutesPracticeCards.mount({
      actions: ui("brief-style-actions"),
      active: () => !suspended && !opts.blocked(),
      source: () => (scope && scope === record() ? ui("brief-overview") : null),
    });
    // Keep unfinished filters in this panel only. A fresh membership check
    // must confirm the same project before its draft can be displayed again.
    const agendaDrafts = new Map();
    const project = {
      toggle: ui("brief-project-choose"),
      agenda: ui("brief-project-agenda"),
      filter: ui("brief-agenda-scope"),
      summary: ui("brief-agenda-scope-title"),
      series: ui("brief-agenda-series"),
      format: ui("brief-series-format"),
      formatName: ui("brief-series-name"),
      formatStatus: ui("brief-series-status"),
      formatSave: ui("brief-series-save"),
      formatClear: ui("brief-series-clear"),
      picker: ui("brief-agenda-picker"),
      start: ui("brief-agenda-start"),
      use: ui("brief-agenda-use"),
      prefix: ui("brief-agenda-prefix"),
      match: ui("brief-agenda-match"),
      titles: ui("brief-agenda-titles"),
      apply: ui("brief-agenda-apply"),
      cancel: ui("brief-agenda-cancel"),
      options: ui("brief-project-options"),
      title: ui("brief-project-title"),
      current: ui("brief-project-current"),
      preview: ui("brief-project-preview"),
      outline: ui("brief-project-outline"),
      headings: ui("brief-project-headings"),
      example: ui("brief-project-example"),
      exampleTitle: ui("brief-project-example-title"),
      exampleStyle: ui("brief-project-example-style"),
      exampleFormat: ui("brief-project-example-format"),
      exampleEmail: ui("brief-project-example-email"),
      exampleMinutes: ui("brief-project-example-minutes"),
      exampleText: ui("brief-project-example-text"),
      save: ui("brief-project-save"),
      clear: ui("brief-project-clear"),
      inherit: ui("brief-project-inherit"),
      close: ui("brief-project-dismiss"),
      status: ui("brief-project-status"),
    };
    const saveDescription = project.save.getAttribute?.("aria-describedby");
    const nameOf = (id) => styles.get(id)?.name || labels[id] || "";
    const linkedStyle = () =>
      group?.verified && group.key === scope
        ? editor?.projectDefault(group.binding.projectId) || ""
        : "";
    // A saved series affects the format of new drafts only. The project-wide
    // default still applies in Prepare and to an untitled, independent note.
    const seriesStyle = () =>
      group?.verified && group.key === scope
        ? editor?.seriesStyle?.(group.binding.projectId, currentTitle()) || ""
        : "";
    const inheritedStyle = () => seriesStyle() || linkedStyle() || saved;
    const resolveStyle = () => picks.get(scope) || inheritedStyle();
    // A menu command, never a style ID or a preference written to storage.
    const followToken = "@follow";
    const reviewStyle = (id) => {
      if (!scope || suspended || opts.blocked() || record() !== scope)
        return null;
      const style =
        picks.get(scope) ||
        (id &&
          group?.binding.projectId === id &&
          (seriesStyle() || linkedStyle())) ||
        saved;
      return { id: style, base: styles.role(style) };
    };
    function excerpt(lines) {
      const text = lines.slice(0, 3).join(" · ");
      // Keep long custom outlines short in the button description, too.
      if (text.length > 68) {
        const end = new Intl.Segmenter().segment(text).containing(68).index;
        return text.slice(0, end).trimEnd() + "…";
      }
      return lines.length > 3 ? text + " …" : text;
    }
    function projectPreviewStyle() {
      if (
        project.options.hidden ||
        !group?.verified ||
        group.key !== scope ||
        brief.value !== selected ||
        !visible(brief)
      )
        return null;
      return (
        styles.get(selected) || (valid(selected) ? { base: selected } : null)
      );
    }
    function closeProjectExample() {
      project.example.open = false;
      project.exampleStyle.textContent = project.exampleText.textContent = "";
      project.exampleEmail.checked = true;
    }
    function showProjectExample() {
      // A queued toggle can outlive the choice or the entire project view.
      if (!project.example.open || document.hidden || !active(project.example))
        return closeProjectExample();
      const item = projectPreviewStyle();
      if (!item) return closeProjectExample();
      // Use My styles' fictional workshop. Only the selected format reaches
      // this formatter, never the current meeting, review or note.
      const output = project.exampleMinutes.checked ? "minutes" : "email";
      const text = root.MinutesMeetingReview.sampleStyle({ ...item, output });
      project.exampleStyle.textContent = nameOf(selected);
      if (project.exampleText.textContent !== text) {
        project.exampleText.textContent = text;
        project.exampleText.scrollTop = 0;
      }
    }
    function showProjectPreview() {
      const item = projectPreviewStyle();
      project.preview.hidden = project.example.hidden = !item;
      if (!item) {
        closeProjectExample();
        project.outline.textContent = project.headings.textContent = "";
        return;
      }
      // Match Use outline's fallback. Standalone new notes have a separate
      // preference, and recap headings come from the formatter, not this text.
      const outline = item.outline || styles.outlines[item.base];
      project.outline.textContent = excerpt(
        outline
          .split(/\r\n?|\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );
      project.headings.textContent = excerpt(
        root.MinutesMeetingReview.sampleOrder(item),
      );
      if (project.example.open) showProjectExample();
    }
    function showOptions(open) {
      project.options.hidden = !open;
      if (!open) closeFilter();
      showSeriesFormat(open && group?.verified ? group.binding.projectId : "");
      showProjectPreview();
      if (project.toggle.getAttribute?.("aria-expanded") !== String(open))
        project.toggle.setAttribute?.("aria-expanded", String(open));
    }
    function showAgenda(id) {
      const enabled = !!id && editor.agendaOn(id);
      const matches =
        enabled && editor.agendaMatches(id, opts.current()?.title);
      if (!savingLink) project.agenda.checked = enabled;
      opts.agendaGuide?.(matches ? group.binding : null);
      if (group) group.matches = matches;
      showFilter(id);
    }
    // Hold the linked titles only while the disclosure is open. Typing tests
    // this snapshot, and a live repaint only checks the current note.
    let titlePreview = null;
    let prefixRejected = false;
    const titleNotice =
      "The Library changed. Reopen the title rule to check the latest matches.";
    function closeFilter() {
      project.filter.open = false;
      titlePreview = null;
      prefixRejected = false;
      project.series.hidden = true;
      project.series.replaceChildren();
      project.picker.hidden = true;
      project.start.replaceChildren();
      project.match.textContent = "";
      project.titles.hidden = true;
      project.titles.replaceChildren();
    }
    function currentTitle() {
      const title = opts.current()?.title;
      return typeof title === "string" ? title : "";
    }
    // Look for shared beginnings at word boundaries in a small sample.
    // Count against all available titles with the same fold as agendaMatches.
    function showTitleChoices(current) {
      const P = root.MinutesPersonalStyle;
      const { fold } = root.MinutesContinuity;
      const all = [current, ...titlePreview.titles];
      const names = new Map();
      const limit = P.agendaPrefixLimit;
      const graphemes = new Intl.Segmenter();
      for (const title of all) {
        let value = title.trim().replace(/\s+/gu, " ");
        if (value.length > limit) {
          const end = graphemes.segment(value).containing(limit).index;
          value = value.slice(0, end).trimEnd();
        }
        if (!P.validAgendaPrefix(value)) continue;
        const key = fold(value);
        if (!names.has(key)) names.set(key, value);
        if (names.size === 12) break;
      }
      const shared = new Map();
      const keys = [...names.keys()];
      const words = new Intl.Segmenter(undefined, { granularity: "word" });
      for (const [name, value] of names) {
        for (const part of [...words.segment(value)].reverse()) {
          if (!part.isWordLike || !/\p{L}/u.test(part.segment)) continue;
          const prefix = value.slice(0, part.index + part.segment.length);
          const key = fold(prefix);
          if (!keys.some((k) => k !== name && k.startsWith(key))) continue;
          if (!names.has(key) && !shared.has(key)) shared.set(key, prefix);
          break;
        }
        if (shared.size === 4) break;
      }
      const titles = all.map(fold);
      const previous = project.start.value;
      const options = [];
      let series = null;
      for (const [key, value] of [...shared, ...names]) {
        let count = 0;
        for (const title of titles) if (title.startsWith(key)) count++;
        if (!count || (shared.has(key) && count < 2)) continue;
        // The shortcut is a title rule, never a guessed calendar identity.
        // Only suggest a beginning already shared with this very note.
        if (
          count >= 2 &&
          titles[0]?.startsWith(key) &&
          (titles[0] === key || (shared.has(key) && [...key].length >= 3)) &&
          (!series || series.length < key.length)
        )
          series = { value, count, length: key.length };
        const option = document.createElement("option");
        option.dir = "auto";
        option.value = value;
        option.textContent =
          value + (count > 1 ? " · " + count + " matches" : "");
        options.push(option);
      }
      titlePreview.current = current;
      titlePreview.series = series;
      project.series.replaceChildren();
      project.picker.hidden = !options.length;
      project.start.replaceChildren(...options);
      // A rename can remove the previous choice. Never substitute another
      // title for it under a user's pointer.
      if (options.length && previous) {
        project.start.value = previous;
        if (!project.start.value) {
          const prompt = document.createElement("option");
          prompt.value = "";
          prompt.textContent = "Choose a beginning";
          prompt.disabled = true;
          project.start.prepend(prompt);
          project.start.value = "";
        }
      }
      syncTitleChoice();
    }
    function skippedTitle(parent, title) {
      if (!title) return;
      const sample = document.createElement("span");
      sample.id = "brief-agenda-skips";
      sample.textContent = "Outside this rule · ";
      const name = document.createElement("bdi");
      name.dir = "auto";
      name.textContent = excerpt([title]);
      sample.append(name);
      parent.append(sample);
      return sample;
    }
    function showSeriesChoice(id) {
      const snapshot = titlePreview;
      const proposal = snapshot.series;
      const available =
        proposal &&
        !prefixRejected &&
        !snapshot.missing &&
        !editor.agendaOn(id) &&
        !agendaDrafts.has(id) &&
        !project.prefix.value.trim() &&
        !savingLink;
      if (project.series.hidden === !!available)
        project.series.hidden = !available;
      if (!available) {
        if (project.series.firstElementChild) project.series.replaceChildren();
        return;
      }
      if (project.series.firstElementChild) return;
      const action = document.createElement("button");
      action.type = "button";
      action.className = "button button-quiet";
      action.textContent = "Show agenda for titles starting with ";
      const prefix = document.createElement("bdi");
      prefix.dir = "auto";
      prefix.textContent =
        "“" + proposal.value + "” · " + proposal.count + " matches";
      action.append(prefix);
      // Show examples from the *suggested* rule, never from the unfiltered
      // list below it. Only titles already loaded for this disclosure qualify.
      const { fold } = root.MinutesContinuity;
      const key = fold(proposal.value);
      const examples = document.createElement("ul");
      examples.id = "brief-series-examples";
      examples.setAttribute(
        "aria-label",
        "Other titles the suggestion includes",
      );
      for (const title of snapshot.titles) {
        if (!fold(title).startsWith(key)) continue;
        const sample = document.createElement("li");
        sample.dir = "auto";
        sample.textContent = excerpt([title]);
        examples.append(sample);
        if (examples.childElementCount === 2) break;
      }
      if (examples.childElementCount)
        action.setAttribute("aria-describedby", examples.id);
      project.series.append(action, examples);
      const excluded = skippedTitle(
        project.series,
        snapshot.titles.find((title) => !fold(title).startsWith(key)),
      );
      if (excluded)
        action.setAttribute(
          "aria-describedby",
          examples.id + " " + excluded.id,
        );
      action.addEventListener("click", (event) => {
        if (
          !event.isTrusted ||
          titlePreview !== snapshot ||
          !project.series.contains(action) ||
          snapshot.series !== proposal ||
          !active(action) ||
          snapshot.current !== currentTitle() ||
          !group?.verified ||
          group.key !== scope ||
          group.checking ||
          group.binding.projectId !== id ||
          !project.filter.open ||
          document.hidden ||
          savingLink ||
          editor.agendaOn(id) ||
          agendaDrafts.has(id) ||
          project.prefix.value.trim()
        )
          return;
        // Reuse the editable filter and the revision-checked assignment save.
        // On failure the proposed text is still a recoverable draft.
        project.prefix.value = proposal.value;
        proposePrefix(id);
        void saveProject(project.apply, "");
      });
    }
    function syncTitleChoice() {
      project.start.disabled = !!savingLink;
      project.use.disabled = !!savingLink || !project.start.value;
    }
    // A different panel may have edited an archived title since this
    // panel opened. Read summaries once per disclosure, never per keystroke.
    async function refreshTitles(snapshot, owner) {
      let updated;
      try {
        const reply = await opts.request(
          "session:get",
          { tabId: -1, includeDocument: false },
          true,
        );
        if (
          titlePreview !== snapshot ||
          owner !== group ||
          !project.filter.open ||
          !group.verified ||
          opts.blocked()
        )
          return;
        if (
          reply?.ok &&
          !reply.data?.recovery &&
          Array.isArray(reply.data?.meetings)
        ) {
          const rows = reply.data.meetings;
          updated = owner.otherTitles(rows);
          const doc = opts.current();
          if (updated && doc?.captureStatus === "ended") {
            const current = rows.find(
              (row) => row.id === doc.id && row.startedAt === doc.startedAt,
            );
            if (!current || current.storageIssue || current.title !== doc.title)
              updated.stale = true;
          }
        }
      } catch {
        // Keep the unavailable count explicit. Never assume a missing title matches.
      }
      if (titlePreview !== snapshot || owner !== group || !project.filter.open)
        return;
      if (updated) titlePreview = updated;
      titlePreview.loading = false;
      showTitleMatches();
    }
    function showTitleMatches(syncOnly = false) {
      if (
        !project.filter.open ||
        !group?.verified ||
        group.key !== scope ||
        document.hidden ||
        !active(project.filter)
      )
        return closeFilter();
      const id = group.binding.projectId;
      const prefix = project.prefix.value.trim();
      const P = root.MinutesPersonalStyle;
      if (!titlePreview) {
        if (project.status.textContent === titleNotice)
          project.status.textContent = "";
        titlePreview = group.otherTitles([]);
        if (!titlePreview) return closeFilter();
        titlePreview.loading = true;
        project.match.textContent = "Checking linked titles…";
        void refreshTitles(titlePreview, group);
      }
      if (prefixRejected) {
        project.match.textContent =
          "Enter up to 120 visible characters on one line to check a new match.";
        project.apply.disabled = true;
        project.series.hidden = project.titles.hidden = true;
        project.series.replaceChildren();
        project.titles.replaceChildren();
        return;
      }
      project.apply.disabled = !!savingLink || !agendaDrafts.has(id);
      if (titlePreview.loading) return;
      if (titlePreview.stale) {
        project.match.textContent =
          "This note’s title couldn’t be verified. Reopen the note to check the titles.";
        return;
      }
      const current = currentTitle();
      if (titlePreview.current !== current) showTitleChoices(current);
      showSeriesChoice(id);
      if (invalidPrefix(prefix)) {
        if (!syncOnly) {
          project.match.textContent =
            "Use up to 120 visible characters on one line.";
          project.titles.hidden = true;
          project.titles.replaceChildren();
        }
        return;
      }
      const rule = {
        agendaProjects: [id],
        agendaPrefixes: prefix ? { [id]: prefix } : undefined,
      };
      const matches = (title) => P.agendaMatches(rule, id, title);
      const here = current.trim() ? matches(current) : null;
      if (syncOnly && titlePreview.here === here) return;
      titlePreview.here = here;
      const { titles, missing } = titlePreview;
      const others = titles.filter(matches);
      const count = others.length + Number(here);
      const total = titles.length + Number(here !== null);
      const label = agendaDrafts.has(id)
        ? "Draft"
        : project.series.hidden
          ? "Preview"
          : "Without a filter";
      const result = total
        ? count + " of " + total + " match"
        : "No titles available";
      const note =
        here === null
          ? "This note has no title."
          : here
            ? "This note matches."
            : "This note doesn’t match.";
      let text = label + " · " + result + "\n" + note;
      if (missing)
        text +=
          " " +
          missing +
          (missing === 1 ? " title unavailable." : " titles unavailable.");
      const outside = prefix && titles.find((title) => !matches(title));
      const suffix = outside ? "Outside this rule · " + excerpt([outside]) : "";
      if (project.match.textContent !== text + suffix) {
        project.match.textContent = text;
        if (outside) skippedTitle(project.match, outside);
      }
      project.titles.hidden = !project.series.hidden || !others.length;
      project.titles.replaceChildren(
        ...others.slice(0, 3).map((title) => {
          const row = document.createElement("li");
          row.dir = "auto";
          row.textContent = excerpt([title]);
          return row;
        }),
      );
    }
    function showSeriesFormat(id) {
      const prefix =
        id &&
        !project.options.hidden &&
        !agendaDrafts.has(id) &&
        group?.verified &&
        group.key === scope &&
        editor.agendaPrefix(id);
      project.format.hidden = !prefix;
      if (!prefix) {
        project.formatName.textContent =
          project.formatStatus.textContent =
          project.formatSave.textContent =
            "";
        return;
      }
      const chosen = editor.seriesChoice(id);
      const locked = !!savingLink || group.checking;
      project.formatName.textContent = "Format for “" + prefix + "”";
      project.formatStatus.textContent = chosen
        ? "Series default · " +
          nameOf(chosen) +
          ". This overrides the project format for matching titles."
        : "Use the selected format for new drafts with matching titles. Other project notes keep their usual format.";
      project.formatSave.textContent =
        "Use “" + nameOf(selected) + "” for matches";
      project.formatSave.hidden = chosen === selected;
      project.formatSave.disabled = locked || !usable(selected);
      project.formatClear.hidden = !chosen;
      project.formatClear.disabled = locked;
    }
    function showFilter(id, typing = false) {
      showSeriesFormat(id);
      const enabled = !!id && editor.agendaOn(id);
      const prefix = enabled ? editor.agendaPrefix(id) : "";
      const draft = agendaDrafts.get(id);
      const editing = draft !== undefined;
      // Leave a cancellation path even if a project is archived or its
      // last linked note goes away. This notice exposes no filter values.
      const held = ui("agenda-pending");
      const none = suspended || !agendaDrafts.size;
      if (held.hidden !== none) {
        held.hidden = none;
        if (!none) ui("style-status").textContent = "";
      }
      ui("agenda-pending-clear").disabled = !!savingLink;
      project.filter.hidden = !id;
      if (project.filter.hidden) closeFilter();
      if (!typing && project.prefix.value !== (draft ?? prefix)) {
        project.prefix.value = draft ?? prefix;
        project.prefix.removeAttribute("aria-invalid");
      }
      project.prefix.disabled = project.cancel.disabled = !!savingLink;
      syncTitleChoice();
      // The checkbox already covers all notes. Only add filter actions
      // after someone changes the proposed title match.
      project.apply.hidden = project.cancel.hidden = !editing;
      project.apply.disabled = !!savingLink || !editing;
      project.apply.textContent =
        editing && !draft.trim()
          ? "Show for all linked notes"
          : enabled
            ? "Save filter"
            : "Save and show agenda";
      let label = enabled ? "Limit by title" : "Limit by title · Agenda off";
      if (editing) {
        const current = prefix
          ? "Using “" + prefix + "”"
          : enabled
            ? "All linked notes"
            : "Agenda off";
        label = "Unsaved filter · " + current;
      } else if (prefix) {
        label =
          "Starts with “" +
          prefix +
          "” · " +
          (group.matches ? "This title matches" : "No match here");
      }
      if (project.summary.textContent !== label)
        project.summary.textContent = label;
      if (project.filter.open) showTitleMatches();
    }
    function showProject() {
      const linked = linkedStyle();
      const shown = !!scope && group?.key === scope && !suspended;
      project.toggle.hidden = !shown;
      showAgenda(shown && group.verified ? group.binding.projectId : null);
      if (!shown) {
        project.current.textContent =
          project.title.textContent =
          project.status.textContent =
            "";
        showOptions(false);
        return;
      }
      const busy = !!savingLink || group.checking;
      project.toggle.disabled = busy;
      project.agenda.disabled = busy || !group.verified;
      project.save.disabled =
        project.clear.disabled =
        project.inherit.disabled =
          busy;
      project.title.textContent = group.name;
      const recurring = seriesStyle();
      const follow = recurring || linked || saved;
      project.current.textContent = group.verified
        ? (linked ? "Project default" : "Your usual default") +
          " · " +
          nameOf(linked || saved) +
          (recurring ? "\nSeries default · " + nameOf(recurring) : "") +
          (selected === follow ? "" : "\nSelected here · " + nameOf(selected))
        : "Check the saved style before making changes.";
      project.save.hidden = !!linked && selected === linked;
      project.save.textContent = group.verified
        ? "Make project default"
        : "Check again";
      // Explicit aria-describedby references also read hidden labels.
      if (saveDescription)
        project.save.setAttribute(
          "aria-describedby",
          group.verified ? saveDescription : project.current.id,
        );
      project.inherit.hidden = !group.verified || !picks.has(scope);
      project.clear.hidden = !linked;
      showProjectPreview();
    }
    async function assigned(membership) {
      if (suspended || opts.blocked()) return;
      sync();
      const prior = group;
      const clearing = prior?.verified && !!(seriesStyle() || linkedStyle());
      group = null;
      project.status.textContent = "";
      showOptions(false);
      if (
        !scope ||
        !membership ||
        scope !==
          root.MinutesPanelState.briefKey({
            id: membership.binding.sessionId,
            startedAt: membership.binding.startedAt,
          })
      ) {
        if (clearing) {
          selected = resolveStyle();
          opts.closeOutline();
          reflect();
        } else showProject();
        return;
      }
      const check = (group = {
        ...membership,
        key: scope,
        checking: true,
        verified: false,
      });
      if (clearing) {
        selected = resolveStyle();
        opts.closeOutline();
        reflect();
      } else showProject();
      const success = await editor.load(true);
      if (group !== check || scope !== record() || opts.blocked() || suspended)
        return;
      check.checking = false;
      check.verified = !!success;
      const next = resolveStyle();
      if (next !== selected) opts.closeOutline();
      selected = next;
      reflect();
    }
    function refreshChoices() {
      if (suspended || opts.blocked()) return;
      if (group) opts.recheckProject();
      else void editor.load(true);
    }
    function returnToStyle(message = "") {
      showOptions(false);
      project.status.textContent = message;
      if (!project.toggle.hidden) project.toggle.focus({ preventScroll: true });
      if (group?.changed && !group.checking) refreshChoices();
    }
    function invalidPrefix(prefix) {
      // Validate the raw length before trimming, including any non-native
      // edit that bypassed the browser's limit.
      return (
        project.prefix.value.length > 120 ||
        (prefix && !root.MinutesPersonalStyle.validAgendaPrefix(prefix))
      );
    }
    async function saveProject(target, id) {
      const series =
        target === project.formatSave || target === project.formatClear;
      const filter = target === project.apply;
      const agenda = filter || target === project.agenda;
      const enable = filter || (agenda && project.agenda.checked);
      if (
        !active(target) ||
        !group ||
        group.key !== scope ||
        group.checking ||
        savingLink ||
        project.options.hidden
      )
        return;
      if (!group.verified) {
        opts.recheckProject();
        return;
      }
      if (id && (!usable(id) || id !== selected || brief.value !== selected))
        return;
      const here = group;
      const projectId = here.binding.projectId;
      const seriesPrefix = editor.agendaPrefix(projectId);
      const priorFormat = editor.seriesChoice(projectId);
      if (
        series &&
        (document.hidden ||
          !seriesPrefix ||
          agendaDrafts.has(projectId) ||
          target.disabled ||
          (id ? priorFormat === id : !priorFormat))
      )
        return;
      const prefix = filter ? project.prefix.value.trim() : "";
      if (filter) {
        if (prefixRejected) return;
        if (titlePreview?.stale) {
          project.status.textContent =
            "Reopen this note before changing the rule.";
          return;
        }
        if (
          !project.filter.open ||
          agendaDrafts.get(projectId) !== project.prefix.value
        )
          return;
        if (invalidPrefix(prefix)) {
          project.prefix.setAttribute("aria-invalid", "true");
          project.status.textContent =
            "Use up to 120 visible characters on one line.";
          project.prefix.focus();
          return;
        }
      } else if (agenda && enable === editor.agendaOn(projectId)) {
        return;
      } else if (agenda && agendaDrafts.has(projectId)) {
        project.agenda.checked = editor.agendaOn(projectId);
        project.filter.open = true;
        project.status.textContent = "Save or cancel the title filter first.";
        project.prefix.focus();
        return;
      }
      if (agenda && priorFormat && (!enable || prefix !== seriesPrefix)) {
        if (
          !window.confirm(
            "Changing the title rule also clears its series format. Existing notes, drafts and the project default stay as they are. Continue?",
          )
        ) {
          project.agenda.checked = editor.agendaOn(projectId);
          target.focus();
          return;
        }
        if (
          document.hidden ||
          !active(target) ||
          group !== here ||
          !here.verified ||
          savingLink
        )
          return;
      }
      const request = {};
      savingLink = request;
      showProject();
      project.status.textContent = agenda
        ? "Saving agenda preference…"
        : "Saving project style…";
      let reason = "";
      const explain = (code) => (reason = code);
      const savedLink = agenda
        ? await editor.setAgenda(here.binding, enable, explain, prefix)
        : series
          ? await editor.setSeries(here.binding, seriesPrefix, id, explain)
          : await editor.setProject(here.binding, id, explain);
      if (savingLink !== request) return;
      savingLink = null;
      if (filter && savedLink) agendaDrafts.delete(projectId);
      showProject();
      if (group !== here || scope !== record() || opts.blocked() || suspended)
        return;
      if (!savedLink) {
        here.verified = false;
        project.status.textContent =
          reason === "project-changed" || reason === "style-conflict"
            ? "This project or its styles changed. Check again before saving."
            : "Save unconfirmed. Check the saved style before trying again.";
        selected = resolveStyle();
        reflect();
        project.save.focus({ preventScroll: true });
        return;
      }
      if (series) {
        if (id && picks.get(scope) === id && seriesStyle() === id)
          picks.delete(scope);
        selected = resolveStyle();
        reflect();
        project.status.textContent = id
          ? "Series format saved. Existing drafts stay as written."
          : "Series format cleared. The agenda title rule is unchanged.";
        const next = id ? project.formatClear : project.formatSave;
        if (!project.options.hidden && !next.hidden) next.focus();
        return;
      }
      if (filter) {
        closeFilter();
        project.status.textContent = prefix
          ? "Title filter saved."
          : "The agenda applies to all linked notes.";
        if (
          document.activeElement === document.body ||
          project.filter.contains(document.activeElement)
        )
          project.summary.focus();
        return;
      }
      if (agenda) {
        closeFilter();
        project.status.textContent = enable
          ? "Linked notes will show this project’s agenda."
          : "Agenda hidden. The project still keeps it.";
        project.agenda.focus({ preventScroll: true });
        return;
      }
      if (
        id &&
        picks.get(scope) === id &&
        (!seriesStyle() || seriesStyle() === id)
      )
        picks.delete(scope);
      selected = resolveStyle();
      reflect();
      returnToStyle(id ? "Project default saved." : "Project default cleared.");
    }
    project.toggle.addEventListener("click", () => {
      if (!active(project.toggle) || !group || group.checking || savingLink)
        return;
      if (!project.options.hidden) return returnToStyle();
      project.status.textContent = "";
      showOptions(true);
    });
    project.example.addEventListener("toggle", showProjectExample);
    project.exampleFormat.addEventListener("change", showProjectExample);
    project.example.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing || !project.example.open)
        return;
      event.preventDefault();
      closeProjectExample();
      project.exampleTitle.focus();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        closeProjectExample();
        closeFilter();
      }
    });
    project.filter.addEventListener("toggle", () => showTitleMatches());
    project.agenda.addEventListener(
      "change",
      () => void saveProject(project.agenda, ""),
    );
    function editPrefix(event) {
      if (
        !active(event.currentTarget) ||
        !group?.verified ||
        group.key !== scope ||
        document.hidden ||
        savingLink ||
        !project.filter.open
      )
        return;
      const fromPicker = event.currentTarget === project.use;
      if (fromPicker) {
        if (
          titlePreview?.current !== currentTitle() ||
          !root.MinutesPersonalStyle.validAgendaPrefix(project.start.value)
        )
          return;
        project.prefix.value = project.start.value;
      }
      proposePrefix(group.binding.projectId);
      if (fromPicker) project.prefix.focus();
    }
    function proposePrefix(id) {
      prefixRejected = false;
      const value = project.prefix.value;
      if (
        !invalidPrefix(value.trim()) &&
        value.trim() === editor.agendaPrefix(id)
      )
        agendaDrafts.delete(id);
      else agendaDrafts.set(id, value);
      project.prefix.removeAttribute("aria-invalid");
      project.status.textContent = "";
      showFilter(id, true);
    }
    project.prefix.addEventListener("input", editPrefix);
    // The shared paste guard leaves the previous text intact. Don't let a
    // rejected paste save that older draft under a misleading match count.
    function rejectPrefix() {
      if (!project.filter.open || savingLink) return;
      prefixRejected = true;
      showTitleMatches();
    }
    project.prefix.addEventListener("minutes:paste-rejected", rejectPrefix);
    // The shared guard leaves single keystrokes native. If the user keeps
    // typing at the boundary, avoid silently applying the shorter title.
    project.prefix.addEventListener("beforeinput", (event) => {
      const field = project.prefix;
      if (
        event.isComposing ||
        event.defaultPrevented ||
        event.inputType !== "insertText" ||
        event.data?.length !== 1 ||
        field.selectionStart !== field.selectionEnd ||
        field.value.length < field.maxLength
      )
        return;
      rejectPrefix();
    });
    project.start.addEventListener("change", syncTitleChoice);
    project.use.addEventListener("click", editPrefix);
    project.apply.addEventListener(
      "click",
      () => void saveProject(project.apply, ""),
    );
    function cancelFilter() {
      if (
        !active(project.cancel) ||
        !group?.verified ||
        savingLink ||
        !project.filter.open
      )
        return;
      const id = group.binding.projectId;
      agendaDrafts.delete(id);
      closeFilter();
      showFilter(id);
      project.status.textContent = "";
      (project.filter.hidden ? project.agenda : project.summary).focus();
    }
    project.cancel.addEventListener("click", cancelFilter);
    ui("agenda-pending-clear").addEventListener("click", () => {
      if (
        suspended ||
        opts.blocked() ||
        !agendaDrafts.size ||
        savingLink ||
        ui("agenda-pending-clear").closest("[hidden], [inert]") ||
        document.querySelector("dialog[open]") ||
        !window.confirm(
          "Discard all unsaved agenda filter edits in this panel? Saved filters and agendas stay as they are.",
        )
      )
        return;
      agendaDrafts.clear();
      showFilter(
        group?.verified && group.key === scope ? group.binding.projectId : null,
      );
      ui("style-heading").focus();
      ui("style-status").textContent = "Unsaved filters discarded.";
    });
    project.filter.addEventListener("keydown", (event) => {
      // Let the native menu handle Escape without discarding a draft.
      if (event.target === project.start) return;
      if (event.key !== "Escape" || event.isComposing || !project.filter.open)
        return;
      event.preventDefault();
      cancelFilter();
    });
    project.formatSave.addEventListener("click", (event) => {
      if (event.isTrusted) void saveProject(project.formatSave, selected);
    });
    project.formatClear.addEventListener("click", (event) => {
      if (event.isTrusted) void saveProject(project.formatClear, "");
    });
    project.save.addEventListener(
      "click",
      () => void saveProject(project.save, selected),
    );
    project.clear.addEventListener(
      "click",
      () => void saveProject(project.clear, ""),
    );
    project.close.addEventListener("click", () => returnToStyle());
    project.inherit.addEventListener("click", () => {
      if (
        !active(project.inherit) ||
        !group?.verified ||
        savingLink ||
        group.key !== scope
      )
        return;
      followDefault();
      returnToStyle("Following the default.");
    });
    function followDefault() {
      picks.delete(scope);
      selected = resolveStyle();
      project.status.textContent = "";
      opts.closeOutline();
      reflect();
    }
    function visible(target) {
      return (
        scope &&
        !suspended &&
        !opts.blocked() &&
        record() === scope &&
        !target.closest("[hidden], [inert]")
      );
    }
    function active(target) {
      return visible(target) && !document.querySelector("dialog[open]");
    }
    function hideInstruction() {
      preview.hidden = true;
      preview.textContent = "";
    }
    function canRecap() {
      const doc = opts.current();
      return (
        !!scope &&
        doc?.captureStatus === "ended" &&
        doc.saveStatus === "saved" &&
        doc.captions.length > 0
      );
    }
    function reflectRecap() {
      const hidden = !canRecap();
      if (recap.hidden !== hidden) recap.hidden = hidden;
      if (hidden) return;
      const fresh = ui("meeting-review").hidden;
      const label = fresh ? "Quick recap" : "Resume review";
      if (recap.textContent !== label) {
        recap.textContent = label;
        recap.title = fresh
          ? "Start a local recap in this style or reopen your saved draft."
          : "An open review keeps its own format and edits.";
      }
    }
    function reflect() {
      const recurring = seriesStyle();
      const linked = linkedStyle();
      const pinned = !!scope && picks.has(scope);
      const follow = recurring ? "series" : linked ? "project" : "your";
      const prompt =
        "Follow " +
        follow +
        " default · " +
        nameOf(recurring || linked || saved);
      const menu = pinned ? { [followToken]: prompt, ...labels } : labels;
      styles.choices(choice, menu, selected);
      styles.choices(pref, labels, saved);
      styles.choices(
        starting,
        { "": "Blank page", ...labels },
        editor?.starter?.() || "",
        (editor?.items?.() || []).filter((p) => p.outline),
      );
      if (scope) styles.choices(brief, menu, selected);
      else brief.replaceChildren();
      // Keep the visible choice short. Show its scope next to the label and
      // tag other defaults inside the list for a quick way back.
      if (scope) {
        for (const option of brief.options) {
          if (option.value === followToken) continue;
          const marker =
            option.value === selected
              ? ""
              : option.value === recurring
                ? " · Series"
                : option.value === linked
                  ? " · Project"
                  : option.value === saved
                    ? " · Default"
                    : "";
          const text = nameOf(option.value) + marker;
          if (option.textContent !== text) option.textContent = text;
        }
      }
      hideInstruction();
      ui("brief-format").hidden = !scope;
      cards.trigger.hidden = !scope || styles.role(selected) !== "study";
      showProject();
      ui("brief-style-scope").textContent =
        scope && !picks.has(scope)
          ? recurring
            ? "Series default"
            : linked
              ? "Project default"
              : "Your default"
          : scope && root.MinutesSession.isManualNote(opts.current())
            ? "This note only"
            : "This meeting only";
      const personal = styles.get(selected);
      const spoken = styles.spoken?.(selected) || "";
      ui("setup-spoken").textContent = spoken;
      ui("setup-language").hidden = !spoken;
      const item = styles.get(saved);
      ui("style-description").textContent =
        kinds[styles.role(saved)][1] +
        (item
          ? " Edit wording and outlines in My styles."
          : " Change it for one meeting or create your own.");
      choice.title = kinds[styles.role(selected)][1];
      instruction.hidden = inspect.hidden = !scope || !personal?.instruction;
      instruction.textContent =
        "Load instruction" + (instruction.hidden ? "" : " · " + personal.name);
      const outline = personal?.outline
        ? personal.name
        : (root.MinutesMeetingReview?.styles || labels)[styles.role(selected)];
      const hint =
        "Choose Use outline to preview “" +
        outline +
        "”." +
        (canRecap() ? " New recaps start in this style." : "") +
        (inspect.hidden
          ? ""
          : " View instruction before loading it into AI draft.") +
        " Changing the list leaves your drafts alone. A one-time choice lasts until the panel closes or locks.";
      ui("brief-style-help").textContent = brief.title = scope ? hint : "";
      reflectRecap();
      ui("home-format").textContent = item?.name || labels[styles.role(saved)];
      const starter = editor?.starter?.();
      ui("home-outline").textContent =
        (starter && nameOf(starter)) || "Blank page";
    }
    for (const field of [choice, brief]) {
      field.addEventListener("change", () => {
        if (active(field) && field.value === followToken && picks.has(scope)) {
          followDefault();
          return;
        }
        if (!active(field) || !usable(field.value)) {
          if (field === brief && project.example.open) closeProjectExample();
          field.value = selected;
          return;
        }
        selected = field.value;
        project.status.textContent = "";
        picks.delete(scope);
        picks.set(scope, selected);
        if (picks.size > 64) picks.delete(picks.keys().next().value);
        opts.closeOutline();
        // Rebuild both menus so an unlinked note or call also gets a way
        // back to automatic defaults without discarding edits or locking.
        reflect();
      });
    }
    function currentInstruction() {
      if (!active(instruction) || brief.value !== selected) return "";
      const text = styles.get(selected)?.instruction || "";
      return preview.hidden || preview.textContent === text ? text : "";
    }
    inspect.addEventListener("click", () => {
      if (!active(inspect) || brief.value !== selected) return;
      opts.openAITools?.();
      const text = currentInstruction();
      if (!text) return;
      preview.textContent = text;
      preview.hidden = false;
      preview.scrollTop = 0;
      preview.focus({ preventScroll: true });
      preview.scrollIntoView({ block: "center" });
    });
    recap.addEventListener("click", () => {
      const target = ui("review-recap");
      if (!active(recap) || !canRecap() || target.disabled) return;
      target.click();
      queueMicrotask(() => {
        const view = ui("view-review");
        if (!view.hidden && !opts.blocked() && record() === scope)
          view.focus({ preventScroll: true });
      });
    });
    editor = styles.mount({
      kinds,
      request: opts.request,
      refresh: refreshChoices,
      available: () => !suspended && !opts.blocked(),
      changed(defaultId) {
        saved = defaultId || read();
        for (const [key, id] of picks) if (!usable(id)) picks.delete(key);
        selected = resolveStyle();
        opts.closeOutline();
        reflect();
      },
    });
    starting.addEventListener("change", async () => {
      const id = starting.value;
      if ((id && !usable(id)) || !(await editor.setStarter(id))) reflect();
    });
    pref.addEventListener("change", async () => {
      const id = pref.value;
      if (!usable(id) || !(await editor.setDefault(id))) reflect();
    });
    reflect();
    void editor.load();
    const practice = root.MinutesPractice.mount({
      trigger: ui("home-sample"),
      base: () => styles.role(saved),
      active: () => !opts.blocked() && !ui("home").hidden,
      customize: async (starterId) => {
        if (!(await editor.open({ starterId })) && !opts.blocked())
          ui("home-style").click();
      },
    });
    const search = ui("go-query"),
      modal = ui("go-dialog"),
      results = ui("go-choices");
    /** @type {[string,string,string,string,string?,boolean?][]} */
    const all = [
      ["Home", "start recent notes", "house", "", "minutes-home", true],
      [
        "Transcript",
        "captions current words meeting",
        "message-square-text",
        "transcript",
      ],
      [
        "Toggle focus",
        "hide show navigation reading room call",
        "target",
        "",
        "focus-call",
        true,
      ],
      [
        "Find in transcript",
        "speaker search name phrase",
        "search",
        "transcript",
        "search",
      ],
      [
        "Quick recap",
        "draft summary minutes email offline local review",
        "clipboard-list",
        "",
        "review-recap",
        true,
      ],
      [
        "Meeting review",
        "approve correction follow up draft next steps",
        "clipboard-check",
        "",
        "review-meeting",
        true,
      ],
      [
        "Library",
        "archive past search history meetings find notes transcripts",
        "library",
        "meetings",
      ],
      [
        "Practice cards",
        "flashcards flash cards quiz study learn rehearse rehearsal self test recall exam",
        "graduation-cap",
        "",
        "cards",
      ],
      [
        "Try a sample",
        "example practice training recap demo",
        "book-open",
        "transcript",
        "home-sample",
        true,
      ],
      [
        "New note",
        "write personal blank call phone class notebook manual",
        "square-pen",
        "",
        "meetings-note",
        true,
      ],
      [
        "All actions",
        "assigned overdue work tasks deadlines across projects",
        "list-checks",
        "",
        "work",
      ],
      [
        "Trim a video",
        "make silent clip cut webm mp4 excerpt",
        "play",
        "",
        "clip",
      ],
      [
        "Import transcript",
        "open file text captions vtt webvtt srt txt zoom meet",
        "file-up",
        "meetings",
        "meetings-import",
        true,
      ],
      [
        "Backup & recovery",
        "encrypted copy library project slides restore file",
        "shield-check",
        "",
        "backup",
      ],
      [
        "Project workspace",
        "prepare agenda register actions commitments decisions search history backup restore",
        "folder-open",
        "",
        "project-open",
        true,
      ],
      [
        "Meeting brief",
        "bookmarks notes overview decisions actions",
        "notebook-pen",
        "brief",
      ],
      [
        "Style in Brief",
        "this meeting note format outline instruction recap",
        "layout-template",
        "brief",
        "brief-style",
      ],
      [
        "Slides",
        "presentation screenshots image exhibits",
        "presentation",
        "slides",
      ],
      ["People", "speaker names merge identity glossary", "users", "people"],
      [
        "Ask Minutes",
        "summary assistant questions",
        "sparkles",
        "",
        "live-assist",
        true,
      ],
      [
        "Capture health",
        "diagnostics performance status save",
        "activity",
        "",
        "capture-health-open",
        true,
      ],
      [
        "Speech and vocabulary",
        "dictionary pronunciation ai audio openai gemini",
        "audio-lines",
        "",
        "live-open",
        true,
      ],
      [
        "Meeting style",
        "template default personalize",
        "layout-template",
        "settings",
        "meeting-style",
      ],
      [
        "My styles",
        "custom template outline wording email",
        "layout-template",
        "settings",
        "styles-open",
        true,
      ],
      [
        "Appearance",
        "theme dark light",
        "sliders-horizontal",
        "settings",
        "appearance",
      ],
      [
        "Transcript size",
        "font text reading spacing",
        "align-left",
        "settings",
        "reading-size",
      ],
      [
        "Settings",
        "preferences help keyboard shortcuts local vault",
        "settings",
        "settings",
      ],
    ];
    function canShow(cmd) {
      if (!cmd) return false;
      if (
        cmd[4] === "minutes-home" &&
        ui("minutes-home").dataset.target !== "home"
      )
        return false;
      if (
        !cmd[4] ||
        cmd[4] === "work" ||
        cmd[4] === "cards" ||
        cmd[4] === "clip" ||
        cmd[4] === "backup" ||
        cmd[4] === "meetings-note"
      )
        return true;
      const target = ui(cmd[4]);
      if (!target || target.disabled) return false;
      // A destination in another view is still usable. An action suppressed by
      // the current meeting, vault or selection state must stay unavailable.
      const hidden = target.closest("[hidden]");
      return !hidden || (!!cmd[3] && hidden === ui("view-" + cmd[3]));
    }
    function run(cmd) {
      if (opts.blocked() || !canShow(cmd)) return;
      const view = cmd[3],
        id = cmd[4];
      modal.close();
      if (id === "work") return opts.work();
      if (id === "cards") return cards.open();
      if (id === "clip") return opts.videoTools.open();
      if (id === "backup") return opts.backup();
      if (view === "meetings" && !id && opts.library) opts.library();
      else if (view) opts.view(view);
      if (cmd[5]) ui(id).click();
      else {
        const target = id
          ? ui(id)
          : document.querySelector('[data-view="' + view + '"]');
        if (target && !target.closest("[hidden]")) {
          target.focus({ preventScroll: true });
          if (id) target.scrollIntoView({ block: "center" });
        }
      }
    }
    function list() {
      const words = search.value.trim().toLocaleLowerCase().split(/\s+/u);
      const filtered = all.filter(
        (cmd) =>
          canShow(cmd) &&
          words.every((w) =>
            (cmd[0] + " " + cmd[1]).toLocaleLowerCase().includes(w),
          ),
      );
      results.replaceChildren();
      for (const cmd of filtered) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.icon = cmd[2];
        button.textContent = cmd[0];
        button.addEventListener("click", () => run(cmd));
        results.append(button);
      }
      ui("go-summary").textContent = filtered.length
        ? filtered.length + " available"
        : "No match. Try “agenda”, “slides” or “theme”.";
    }
    function show() {
      if (opts.blocked() || document.querySelector("dialog[open]")) return;
      search.value = "";
      list();
      modal.showModal();
      search.focus();
    }
    ui("go-open").addEventListener("click", show);
    ui("go-close").addEventListener("click", () => modal.close());
    modal.addEventListener("close", () => {
      if (!modal.open) {
        search.value = "";
        results.replaceChildren();
      }
    });
    search.addEventListener("input", list);
    modal.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && document.activeElement === search) {
        event.preventDefault();
        results.firstElementChild?.click();
        return;
      }
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      const chain = [search, ...results.children];
      const i = chain.indexOf(document.activeElement);
      if (i < 0) return;
      event.preventDefault();
      chain[
        (i + (event.key === "ArrowDown" ? 1 : -1) + chain.length) % chain.length
      ].focus();
    });
    document.addEventListener("keydown", (event) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        opts.blocked() ||
        document.querySelector("dialog[open]")
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        show();
      }
    });
    ui("home-personal").addEventListener("click", () =>
      run(all.find((cmd) => cmd[0] === "My styles")),
    );
    for (const key of ["meetings", "projects", "style", "work"]) {
      ui("home-" + key).addEventListener("click", () =>
        run(
          all.find(
            (cmd) =>
              cmd[0] ===
              {
                meetings: "Library",
                projects: "Project workspace",
                work: "All actions",
                style: "Meeting style",
              }[key],
          ),
        ),
      );
    }
    function dismissNavigation() {
      if (modal.open) modal.close();
      search.value = "";
      results.replaceChildren();
      closeProjectExample();
      closeFilter();
      practice.clear();
      cards.dismissClean();
    }
    function sync() {
      if (project.filter.open) showTitleMatches(true);
      if (suspended || opts.blocked()) return;
      const id = record();
      if (scope !== id) {
        if (id) practice.clear();
        if (modal.open) modal.close();
        group = null;
        scope = id;
        selected = resolveStyle();
        reflect();
      } else {
        if (!preview.hidden && ui("view-brief").hidden) hideInstruction();
        if (project.example.open && brief.value !== selected)
          closeProjectExample();
        // Renaming a note keeps the same record key and project link.
        // Recheck the saved rule without retaining a copy of its title.
        if (
          group?.verified &&
          group.matches !==
            editor.agendaMatches(group.binding.projectId, opts.current()?.title)
        ) {
          const next = resolveStyle();
          if (selected !== next) opts.closeOutline();
          selected = next;
          reflect();
        }
        if (
          !project.options.hidden &&
          group?.verified &&
          project.preview.hidden !== ui("view-brief").hidden
        )
          showProjectPreview();
        reflectRecap();
      }
    }
    return {
      dismissNavigation,
      openAgendaSettings(binding) {
        // Prepare verified the saved agenda. Use this exact assignment and
        // the existing editor, including any unsaved filter for this project.
        if (
          !group?.verified ||
          group.binding !== binding ||
          group.key !== scope ||
          scope !== record() ||
          group.checking ||
          savingLink ||
          suspended ||
          opts.blocked() ||
          document.hidden ||
          document.querySelector("dialog[open]")
        )
          return false;
        opts.view("brief");
        showOptions(true);
        project.filter.open = true;
        showTitleMatches();
        project.agenda.focus({ preventScroll: true });
        project.agenda.scrollIntoView({ block: "start" });
        return true;
      },
      openStarter(starterId) {
        if (
          !valid(starterId) ||
          suspended ||
          opts.blocked() ||
          ui("home").hidden ||
          document.querySelector("dialog[open]")
        )
          return;
        ui("home-personal").focus({ preventScroll: true });
        void editor.open({ starterId, fromSetup: true });
      },
      currentInstruction,
      titlesChanged() {
        if (!project.filter.open) return;
        // Withdraw stale examples and any one-click proposal. A batch of
        // archive changes must not trigger repeated index reads. Keep drafts.
        const focused = project.filter.contains(document.activeElement);
        closeFilter();
        if (suspended || opts.blocked() || project.options.hidden) return;
        project.status.textContent = titleNotice;
        if (focused && !document.hidden)
          project.summary.focus({ preventScroll: true });
      },
      observeRevision(revision) {
        if (suspended || opts.blocked() || !editor.observeRevision(revision))
          return;
        if (group && !group.checking && !project.options.hidden) {
          // Don't remove or replace a choice under someone's pointer.
          // Hide any reference tied to an older preference right away.
          group.changed = true;
          group.verified = false;
          // Only the current record's explicit choice stays in effect. Hide
          // any stale preview until a fresh read verifies the assignment.
          selected = resolveStyle();
          opts.closeOutline();
          reflect();
          project.status.textContent =
            "Settings changed in another window. Check again before saving.";
          return;
        }
        refreshChoices();
      },
      assigned,
      reviewStyle,
      sync,
      clear() {
        // Other panels can repaint the header synchronously during teardown,
        // before the workspace becomes inert. Do not restore a record here.
        suspended = true;
        savingLink = group = null;
        dismissNavigation();
        scope = null;
        picks.clear();
        editor.clear();
        saved = selected = read();
        reflect();
      },
      reload() {
        if (opts.blocked()) return;
        suspended = false;
        sync();
        return editor.resume();
      },
      dirty() {
        return cards.dirty() || agendaDrafts.size > 0 || editor.dirty();
      },
    };
  }
  root.MinutesExperience = Object.freeze({
    mount,
    meetingStyle: () => styles.role(selected),
    personal: () => styles.get(selected),
    // An independent new note must not inherit an open record's one-off choice.
    styleId: () => (ui("note-composer-dialog")?.open ? saved : selected),
    // Prepare belongs to the selected project, even while another note is open.
    projectStyleId: (id) => editor?.projectDefault(id) || saved,
    newStyle: (opts) => editor?.open(opts),
    starterOutline: (projectId = "", id = "", showAgenda) =>
      editor?.starterOutline(projectId, id, showAgenda) ??
      Promise.resolve(null),
    styles: () => Object.keys(kinds),
    valid,
  });
})(globalThis);
