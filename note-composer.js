/* A note is an editable Brief with no capture evidence. The archive worker owns
 * the durable save marker, verification and idempotent import receipt. */
(function attachNoteComposer(root) {
  "use strict";

  const S = root.MinutesSession;
  const TITLE_LIMIT = 180;
  const NOTE_LIMIT = 16000;
  const unsafe = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069\ufeff\ufffe\uffff]/u;
  const visible = (text) =>
    /\P{White_Space}/u.test(
      text.replace(/\p{Default_Ignorable_Code_Point}/gu, ""),
    );

  // Stop at the first line of writing, even in a long pasted note. An
  // outline's own headings and its empty bullet prompts aren't writing.
  function firstLine(value, headings) {
    for (const [raw] of value.matchAll(/\S[^\n]*/gu)) {
      const line = raw.trimEnd();
      if (headings.has(line)) continue;
      const words = line.replace(/^(?:•\s*|[-*+](?:\s+|$))/u, "");
      if (visible(words))
        return words.slice(0, TITLE_LIMIT + 1).replace(/\t/g, " ");
    }
    return "";
  }

  // As on the web, only the suggestion can be shortened. Leave a full
  // grapheme on either side of the cut, including joined emoji.
  let graphemes;
  function suggestedTitle(line) {
    if (line.length <= TITLE_LIMIT) return unsafe.test(line) ? "" : line;
    graphemes ??= new Intl.Segmenter();
    let title = "";
    for (const { segment } of graphemes.segment(line)) {
      if (title.length + segment.length >= TITLE_LIMIT) break;
      title += segment;
    }
    return visible(title) && !unsafe.test(title) ? title.trimEnd() + "…" : "";
  }

  function prepare(title, overview, now) {
    const doc = S.createDocument({
      id: "note-" + crypto.randomUUID(),
      title,
      now,
    });
    // Custom titles bypass the Teams window-title normalizer.
    doc.title = doc.rawTitle = title;
    doc.titleSource = "custom";
    doc.captureStatus = doc.captureHealth.currentState = "ended";
    doc.captureHealth.timeline = [];
    doc.endedAt = now;
    S.updateMeetingBrief(doc, { overview, now });
    // A title by itself is also a valid first revision.
    if (!doc.revision) doc.revision = 1;
    const checked = S.inspectV2Document(doc, doc.captions, {
      validateOnly: true,
    });
    if (!checked.ok || checked.addedFields.length) throw new Error();
    return { document: doc, operationId: "import-" + crypto.randomUUID() };
  }

  function confirmed(data, original) {
    const doc = data?.document;
    return Boolean(
      data?.id &&
      data.id === doc?.id &&
      data.originalId === original.id &&
      (data.id === original.id || data.conflict === true) &&
      doc.captureStatus === "ended" &&
      doc.saveStatus === "saved" &&
      doc.rawTitle === original.rawTitle &&
      doc.title ===
        original.title + (data.conflict ? " (imported copy)" : "") &&
      doc.meetingBrief?.overview === original.meetingBrief.overview &&
      doc.captions?.length === 0 &&
      doc.speakers?.length === 0,
    );
  }

  // The import has already committed. A link failure must never retry the
  // import, change destinations, or replay a possibly committed assignment.
  async function linkNote({ request, active, target, doc, operationId }) {
    const C = root.MinutesContinuity;
    try {
      const { projectId, name, revision, registryRevision, zone } = target;
      const { id: sessionId, startedAt, title, revision: sourceRevision } = doc;
      if (
        !active() ||
        !C.uuid(projectId) ||
        !C.text(name, 64, true) ||
        !C.time(revision) ||
        !C.time(registryRevision) ||
        !C.validZone(zone) ||
        !C.time(startedAt) ||
        !S.isManualNote(doc) ||
        doc.saveStatus !== "saved" ||
        doc.provenance ||
        sourceRevision !== 1 ||
        typeof operationId !== "string" ||
        !operationId.startsWith("import-") ||
        !C.uuid(operationId.slice(7))
      )
        return "unconfirmed";

      const fields = () => ({
        projectId,
        zone,
        meetings: [{ sessionId, startedAt, revision: sourceRevision }],
        freshNote: { operationId, name, revision, registryRevision },
      });
      function exact(data, from) {
        const row = data?.changes?.[0];
        return (
          data?.detached === 0 &&
          Array.isArray(data.changes) &&
          data.changes.length === 1 &&
          row?.freshNote === operationId &&
          row.sessionId === sessionId &&
          row.startedAt === startedAt &&
          row.revision === sourceRevision &&
          row.title === title &&
          row.from === from &&
          row.to === projectId &&
          row.slides === 0 &&
          row.priorGallery === "" &&
          row.galleryStamp === "" &&
          row.priorAnalysis === "" &&
          row.analysisStamp === "" &&
          typeof data.proof === "string" &&
          /^[a-f0-9]{64}$/.test(data.proof)
        );
      }
      async function inspect() {
        const preview = await request("project:preview", fields(), true);
        if (!active() || preview?.ok !== true) return null;
        const from = preview.data?.changes?.[0]?.from;
        if ((from !== "" && from !== projectId) || !exact(preview.data, from))
          return null;
        const { proof } = preview.data;
        const reply = await request(
          "project:state",
          { projectId, sessionId, compact: true },
          true,
        );
        const state = reply?.data;
        if (
          !active() ||
          reply?.ok !== true ||
          state?.projectId !== projectId ||
          state.meetingProject !== from ||
          state.registryRevision !== registryRevision ||
          state.revision !== revision + (from ? 1 : 0) ||
          !Array.isArray(state.projects) ||
          !Array.isArray(state.links)
        )
          return null;
        const projects = state.projects.filter((p) => p.id === projectId);
        const links = state.links.filter((l) => l.sessionId === sessionId);
        if (
          projects.length !== 1 ||
          projects[0].name !== name ||
          projects[0].archived !== false ||
          links.length !== (from ? 1 : 0) ||
          (from &&
            (links[0].projectId !== projectId ||
              links[0].startedAt !== startedAt ||
              links[0].zone !== zone))
        )
          return null;
        return { proof, linked: from === projectId };
      }

      const before = await inspect();
      if (!before || !active()) return "unconfirmed";
      if (before.linked) return "linked";
      let result;
      try {
        result = await request(
          "project:assign",
          { ...fields(), proof: before.proof },
          true,
        );
      } catch {
        // A lost reply can follow a durable write. Only read from here on.
      }
      if (!active()) return "unconfirmed";
      if (
        result?.ok === true &&
        exact(result.data, "") &&
        result.data.proof === before.proof
      )
        return "linked";
      return (await inspect())?.linked && active() ? "linked" : "unconfirmed";
    } catch {
      return "unconfirmed";
    }
  }

  function controls(prefix) {
    function el(parent, tag, name, text = "") {
      const node = document.createElement(tag);
      node.id = prefix + name;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    function button(parent, name, text, action) {
      const node = el(parent, "button", name, text);
      node.type = "button";
      node.className = "button button-quiet";
      node.addEventListener("click", action);
      return node;
    }
    return { el, button };
  }

  // Both editors share the same preview and insertion checks. The caller owns
  // the draft and supplies an exact undo for its particular editing surface.
  function mountOutline({ text, toggle, undo, picker, limit, scope, apply }) {
    const { el, button } = controls(picker.id.replace(/picker$/, ""));
    const styles = root.MinutesPersonalStyleUI;
    picker.className = "outline-picker";
    toggle.addEventListener("click", toggleOutline);
    undo.addEventListener("click", undoOutline);
    undo.setAttribute("aria-keyshortcuts", "Control+Z Meta+Z");
    toggle.setAttribute("aria-controls", picker.id);
    const style = el(picker, "select", "style");
    style.setAttribute("aria-label", "Note outline");
    const insert = button(picker, "insert", "Insert", insertOutline);
    const preview = el(picker, "div", "preview");
    preview.dir = "auto";
    preview.tabIndex = 0;
    const hint = el(picker, "p", "hint");
    hint.setAttribute("role", "status");
    style.setAttribute("aria-describedby", preview.id + " " + hint.id);
    insert.setAttribute("aria-describedby", preview.id + " " + hint.id);
    style.addEventListener("change", previewOutline);
    let owner = null,
      previous = null;
    function close(hide = false) {
      picker.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "Use outline";
      toggle.hidden = hide || !!previous;
      undo.hidden = hide || !previous;
      style.replaceChildren();
      preview.textContent = hint.textContent = "";
    }
    function clear(hide = false) {
      owner = previous = null;
      close(hide);
    }
    function toggleOutline() {
      if (toggle.hidden || previous) return;
      if (!picker.hidden) return clear();
      owner = scope();
      if (owner === null) return;
      const selected = root.MinutesExperience.styleId();
      const own = styles.items().filter((item) => item.outline);
      styles.choices(
        style,
        root.MinutesMeetingReview.styles,
        own.some((item) => item.id === selected)
          ? selected
          : styles.role(selected),
        own,
      );
      picker.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      toggle.textContent = "Hide outlines";
      previewOutline();
      style.focus();
      picker.scrollIntoView({ block: "nearest" });
    }
    function previewOutline() {
      if (picker.hidden) return;
      if (owner !== scope()) return clear();
      const id = style.value;
      const builtIn = Object.hasOwn(styles.outlines, id);
      const source = builtIn
        ? styles.outlines[id]
        : styles.get(id)?.outline || "";
      const outline = source.replace(/\r\n?/g, "\n");
      if (preview.textContent !== outline) {
        preview.textContent = outline;
        preview.scrollTop = 0;
      }
      const before = text.value;
      insert.textContent = before ? "Append" : "Insert";
      insert.setAttribute("aria-label", insert.textContent + " outline");
      const plan = planOutline(outline, builtIn);
      hint.textContent = plan.warning;
      insert.disabled = !!plan.warning;
      if (!insert.disabled) return plan;
    }
    function planOutline(outline, builtIn) {
      const before = text.value;
      const headings = outline.split("\n");
      const body = builtIn
        ? headings.map((heading) => heading + "\n• ").join("\n\n")
        : outline;
      const separator =
        !before || before.endsWith("\n\n")
          ? ""
          : before.endsWith("\n")
            ? "\n"
            : "\n\n";
      const prefix = before + separator;
      // Match whole headings in order, even with writing between them.
      // A large Brief should never be split into an array of all its lines.
      let start = 0;
      const lines = "\n" + before + "\n";
      const duplicate = headings.every((heading) => {
        const found = lines.indexOf("\n" + heading + "\n", start);
        start = found + heading.length + 1;
        return found !== -1;
      });
      const warning =
        !visible(outline) || unsafe.test(outline.replace(/[\t\n]/g, ""))
          ? "Choose another outline or edit this one in My styles."
          : duplicate
            ? "This outline is already in your note."
            : prefix.length + body.length > limit
              ? "This outline won’t fit within " +
                limit.toLocaleString() +
                " characters. Your note is unchanged."
              : "";
      return {
        warning,
        headings,
        next: prefix + body,
        caret: prefix.length + headings[0].length + (builtIn ? 3 : 0),
      };
    }
    function insertOutline() {
      const seen = preview.textContent;
      const plan = previewOutline();
      if (!plan || preview.textContent !== seen) return;
      insertText(plan, "Undo outline");
    }
    function insertText(plan, label) {
      const key = scope();
      if (key === null) return false;
      const position = {
        start: text.selectionStart,
        end: text.selectionEnd,
        direction: text.selectionDirection,
        scroll: text.scrollTop,
      };
      clear();
      const restore = apply(plan.next, plan.headings);
      if (scope() !== key || text.value !== plan.next) return false;
      owner = key;
      previous = { ...position, next: plan.next, restore };
      undo.textContent = label;
      close();
      text.focus();
      text.setSelectionRange(plan.caret, plan.caret);
      return true;
    }
    function undoOutline() {
      if (!previous || undo.hidden) return;
      const prior = previous;
      const matches = owner === scope() && text.value === prior.next;
      clear();
      if (!matches || !prior.restore()) return;
      text.focus();
      text.setSelectionRange(prior.start, prior.end, prior.direction);
      text.scrollTop = prior.scroll;
    }
    text.addEventListener("input", () => {
      if (previous && text.value !== previous.next) clear();
      // Typing in a Brief returns to writing without rescanning its contents.
      if (!picker.hidden) {
        if (limit === NOTE_LIMIT) previewOutline();
        else clear();
      }
    });
    text.addEventListener("keydown", (event) => {
      if (
        !previous ||
        undo.hidden ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "z" ||
        text.value !== previous.next ||
        owner !== scope()
      )
        return;
      event.preventDefault();
      undoOutline();
    });
    clear();
    return {
      close,
      clear,
      start({ outline, builtIn }) {
        if (previous || !picker.hidden || text.value) return false;
        const plan = planOutline(outline.replace(/\r\n?/g, "\n"), builtIn);
        return !plan.warning && insertText(plan, "Use blank");
      },
      appendAgenda(next) {
        return insertText({ next, caret: next.length }, "Undo agenda");
      },
      sync(replaced) {
        if (owner !== null && (replaced || owner !== scope())) clear();
      },
    };
  }

  function mount({ request, canUse, onImported }) {
    const { el, button } = controls("note-composer-");

    const dialog = el(
      document.getElementById("workspace") || document.body,
      "dialog",
      "dialog",
    );
    dialog.className = "editor-dialog note-composer";
    const head = el(dialog, "header", "header");
    const heading = el(head, "h2", "heading", "New note");
    const local = el(head, "span", "local", "On this device");
    local.dataset.icon = "lock-keyhole";
    const content = el(dialog, "div", "content");
    const titleLabel = el(content, "div", "title-label");
    const titleHead = el(titleLabel, "div", "title-head");
    const titleCaption = el(titleHead, "label", "title-caption", "Title");
    const titleHint = el(titleHead, "span", "title-hint", "Blank uses date");
    const useTitle = button(
      titleHead,
      "use-title",
      "Use first line",
      chooseTitle,
    );
    useTitle.className = "text-button";
    const titleBox = el(titleLabel, "div", "title-box");
    const title = el(titleBox, "input", "title");
    titleCaption.htmlFor = title.id;
    title.setAttribute("aria-describedby", titleHint.id);
    title.type = "text";
    const proposal = el(titleBox, "span", "title-preview");
    proposal.dir = "auto";
    useTitle.setAttribute("aria-describedby", proposal.id);
    const useSeries = button(titleLabel, "use-series", "", chooseSeries);
    useSeries.setAttribute("aria-controls", title.id);
    const agenda = el(titleLabel, "details", "agenda");
    const agendaTitle = el(
      agenda,
      "summary",
      "agenda-title",
      "Saved agenda · Reference only",
    );
    const agendaLines = el(agenda, "div", "agenda-lines");
    agendaLines.dir = "auto";
    agendaLines.tabIndex = 0;
    agendaLines.setAttribute("role", "region");
    agendaLines.setAttribute("aria-labelledby", agendaTitle.id);
    const noteLabel = el(content, "div", "body");
    const textHead = el(noteLabel, "div", "text-head");
    const caption = el(textHead, "label", "text-label", "Your note");
    const starter = el(textHead, "span", "starter");
    starter.setAttribute("role", "status");
    const text = el(noteLabel, "textarea", "text");
    caption.htmlFor = text.id;
    text.rows = 8;
    text.placeholder = "What do you want to remember?";
    const line = el(noteLabel, "div", "line");
    const toggle = el(line, "button", "outline");
    toggle.dataset.icon = "layout-template";
    const undo = el(line, "button", "undo", "Undo outline");
    toggle.type = undo.type = "button";
    toggle.className = undo.className = "text-button";
    const count = el(line, "span", "count");
    const picker = el(noteLabel, "div", "picker");
    text.setAttribute("aria-describedby", starter.id + " " + count.id);
    // Do not accept a silently clipped paste at the storage limit.
    title.maxLength = TITLE_LIMIT + 4;
    text.maxLength = NOTE_LIMIT + 4;
    for (const field of [title, text]) {
      field.autocomplete = "off";
      field.spellcheck = false;
      field.dir = "auto";
      field.addEventListener("input", edit);
      field.addEventListener("keydown", shortcut);
    }
    const privacy = el(
      content,
      "p",
      "privacy",
      "Closing this panel clears unsaved text.",
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", local.id + " " + privacy.id);

    const footer = el(dialog, "div", "footer");
    const destination = el(footer, "p", "destination");
    destination.dataset.icon = "folder-open";
    const status = el(footer, "p", "status");
    status.setAttribute("role", "status");
    const error = el(footer, "p", "error");
    error.setAttribute("role", "alert");
    for (const field of [title, text])
      field.setAttribute("aria-errormessage", error.id);
    const actions = el(footer, "div", "actions");
    const cancel = button(actions, "cancel", "Cancel", dismiss);
    const confirm = button(actions, "confirm", "Save note", save);
    confirm.className = "button button-primary";
    confirm.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
    confirm.title = "Save with Ctrl+Enter or ⌘+Enter";
    const choices = el(footer, "div", "choices");
    const keep = button(choices, "keep", "Keep editing", keepEditing);
    const discard = button(choices, "discard", "Discard", () => {
      if (!choices.hidden && !saving) clear();
    });

    let attempt = 0;
    let target = null;
    let savedId = "";
    let createdAt = 0;
    let pending = null;
    let saving = false;
    // A lock interrupts the save attempt but leaves the same note and its
    // automatic outline available to undo after an explicit return.
    let noteScope = {};
    let starterRead = null;
    let agendaRead = null;
    let guide = null;
    let appliedStarter = null;
    const isDirty = () =>
      !savedId &&
      Boolean(
        title.value ||
        (text.value && text.value !== appliedStarter?.value) ||
        pending,
      );
    function current(token = attempt) {
      if (token !== attempt || !dialog.open || held) return false;
      if (canUse()) return true;
      clear();
      return false;
    }
    function resetValidation() {
      error.textContent = "";
      title.setAttribute("aria-invalid", "false");
      text.setAttribute("aria-invalid", "false");
      count.textContent =
        text.value.length.toLocaleString() +
        " / " +
        NOTE_LIMIT.toLocaleString();
    }
    let held = false;
    let copied = null;
    let dateTitle = "";
    let acceptedTitle = "";
    let dateChosen = false;
    let lead = "";
    let headings = new Set();
    const outlines = mountOutline({
      text,
      toggle,
      undo,
      picker,
      limit: NOTE_LIMIT,
      scope: () =>
        !copied && !pending && choices.hidden && current() ? noteScope : null,
      apply(next, inserted) {
        const before = text.value;
        const previous = headings;
        headings = new Set(previous);
        for (const line of inserted) headings.add(line.trim());
        text.value = next;
        edit();
        return () => {
          headings = previous;
          text.value = before;
          edit();
          return true;
        };
      },
    });
    function showTitle(valid = true) {
      if (acceptedTitle !== title.value) acceptedTitle = "";
      if (title.value || !text.value) dateChosen = false;
      const allowed =
        valid &&
        !error.textContent &&
        !held &&
        !copied &&
        !pending &&
        choices.hidden;
      const line =
        allowed && !title.value && !dateChosen
          ? firstLine(text.value, headings)
          : "";
      // Avoid re-segmenting or announcing a stable first line as the rest
      // of the note grows. The proposal isn't a live region.
      if (line !== lead) {
        lead = line;
        proposal.textContent = suggestedTitle(line);
      }
      const placeholder = held
        ? ""
        : proposal.textContent
          ? "Suggested · " + proposal.textContent
          : dateTitle;
      if (title.placeholder !== placeholder) title.placeholder = placeholder;
      const action = acceptedTitle ? "Use date" : "Use first line";
      if (useTitle.textContent !== action) useTitle.textContent = action;
      const hidden = !allowed || !(acceptedTitle || proposal.textContent);
      if (useTitle.hidden !== hidden) useTitle.hidden = hidden;
      showAgenda(allowed);
    }
    function withdrawAgenda() {
      // The source and rule are a preview. Invalidation never erases an
      // accepted title, draft body or a user's deliberate edits.
      agendaRead = guide = null;
      useSeries.hidden = agenda.hidden = true;
      useSeries.textContent = agendaLines.textContent = "";
      agenda.open = false;
    }
    function showAgenda(allowed) {
      if (!guide) return;
      const suggest = allowed && guide.title && !title.value;
      const matches =
        allowed &&
        (!guide.prefix ||
          root.MinutesContinuity.fold(title.value).startsWith(guide.key));
      if (useSeries.hidden === !!suggest) useSeries.hidden = !suggest;
      if (agenda.hidden === !!matches) {
        agenda.hidden = !matches;
        agenda.open = !!matches;
        agendaLines.textContent = matches ? guide.text : "";
      }
    }
    function offerAgenda(token, prefix) {
      if (
        !token ||
        agendaRead !== token ||
        !target ||
        !current() ||
        pending ||
        !choices.hidden ||
        (prefix !== "" && !root.MinutesPersonalStyle.validAgendaPrefix(prefix))
      )
        return;
      const today = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
        .format(createdAt)
        .replace(/\p{Bidi_Control}/gu, "");
      const label = prefix ? prefix + " · " + today : "";
      if (label.length > TITLE_LIMIT || unsafe.test(label)) return;
      guide = {
        title: label,
        prefix,
        key: root.MinutesContinuity.fold(prefix),
        text: token.text,
      };
      if (label) {
        useSeries.textContent = "Use series title ";
        const name = el(useSeries, "bdi", "series-title", "“" + label + "”");
        name.dir = "auto";
      }
      showTitle();
    }
    function chooseSeries(event) {
      if (
        !event?.isTrusted ||
        !guide?.title ||
        useSeries.hidden ||
        title.value ||
        !current() ||
        pending ||
        saving ||
        !choices.hidden ||
        edit()
      )
        return;
      title.value = guide.title;
      edit();
      text.focus();
    }
    function chooseTitle() {
      if (!current() || useTitle.hidden || !choices.hidden || copied || pending)
        return;
      const seen = proposal.textContent;
      const reset = acceptedTitle;
      if (edit()) return;
      if (reset && acceptedTitle === reset) {
        title.value = acceptedTitle = "";
        dateChosen = true;
      } else if (seen && seen === proposal.textContent && !title.value) {
        title.value = acceptedTitle = seen;
      } else return;
      edit();
      title.focus();
      title.setSelectionRange(0, title.value.length);
    }
    function showDestination() {
      destination.replaceChildren();
      destination.hidden = !target || held || !!savedId;
      if (destination.hidden) {
        confirm.removeAttribute("aria-describedby");
      } else {
        const label = el(destination, "span", "project", "Link to ");
        el(label, "bdi", "project-name", target.name);
        confirm.setAttribute("aria-describedby", destination.id);
      }
    }
    function showStarter() {
      starter.textContent = "";
      if (appliedStarter && !held) {
        starter.textContent = appliedStarter.once
          ? "This note · "
          : appliedStarter.project
            ? "Project outline · "
            : "Default outline · ";
        el(starter, "bdi", "starter-name", appliedStarter.name);
      }
    }
    function stopStarterRead() {
      starterRead = null;
    }
    // Once the writer interacts, even an edit they erase or a picker they
    // close is a decision to keep control of this particular note.
    for (const type of [
      "pointerdown",
      "keydown",
      "focusin",
      "click",
      "beforeinput",
      "compositionstart",
    ])
      dialog.addEventListener(type, stopStarterRead, true);
    async function startNote(selected = null) {
      const token = (starterRead = {});
      const source = agendaRead;
      let choice;
      try {
        choice =
          selected ||
          (await root.MinutesExperience.starterOutline(
            target?.projectId,
            "",
            source ? (prefix) => offerAgenda(source, prefix) : undefined,
          ));
      } catch {
        // A failed preference read leaves the blank editor available.
      }
      if (starterRead !== token) return;
      stopStarterRead();
      if (
        !choice ||
        !dialog.open ||
        held ||
        !canUse() ||
        copied ||
        pending ||
        !choices.hidden ||
        title.value ||
        text.value ||
        text.selectionStart ||
        text.selectionEnd ||
        document.activeElement !== text ||
        typeof choice.name !== "string" ||
        !visible(choice.name) ||
        unsafe.test(choice.name) ||
        typeof choice.outline !== "string" ||
        choice.outline.length > root.MinutesPersonalStyle.limits.outline ||
        typeof choice.builtIn !== "boolean"
      )
        return;
      if (!outlines.start(choice)) return;
      appliedStarter = {
        name: choice.name,
        value: text.value,
        once: !!selected,
        project: !!choice.project,
      };
      showStarter();
    }
    function hold() {
      if (held || !dialog.open) return;
      held = true;
      withdrawAgenda();
      showDestination();
      stopStarterRead();
      showTitle();
      showStarter();
      if (appliedStarter) outlines.close(true);
      else outlines.clear(true);
      attempt++;
      if (saving) {
        saving = false;
        cancel.disabled = confirm.disabled = false;
        status.textContent = "";
        error.textContent = "Save interrupted. Retry to check the same note.";
        confirm.textContent = "Retry save";
      }
    }
    function resume() {
      held = false;
      showDestination();
      showTitle();
      showStarter();
      outlines.close(!!copied || !!pending || !choices.hidden);
    }
    function clear() {
      held = false;
      copied = target = null;
      withdrawAgenda();
      savedId = "";
      showDestination();
      cancel.hidden = privacy.hidden = false;
      confirm.title = "Save with Ctrl+Enter or ⌘+Enter";
      noteScope = {};
      stopStarterRead();
      appliedStarter = null;
      showStarter();
      heading.textContent = "New note";
      attempt++;
      pending = null;
      createdAt = 0;
      saving = false;
      title.value = title.placeholder = text.value = status.textContent = "";
      dateTitle = "";
      headings.clear();
      showTitle(false);
      text.readOnly = title.readOnly = false;
      choices.hidden = true;
      outlines.clear();
      actions.hidden = error.hidden = confirm.hidden = false;
      cancel.disabled = confirm.disabled = false;
      cancel.textContent = "Cancel";
      confirm.textContent = "Save note";
      content.scrollTop = 0;
      resetValidation();
      if (dialog.open) dialog.close();
    }
    function open(
      initial = null,
      outline = null,
      project = null,
      reference = "",
    ) {
      if (!canUse() || dialog.open || document.querySelector("dialog[open]"))
        return;
      clear();
      if (initial) {
        heading.textContent = "Save a separate note";
        // Never silently shorten an existing title or body.
        title.value = initial.title;
        text.value = initial.text;
        copied = initial;
        outlines.close(true);
        resetValidation();
      } else if (project) {
        target = Object.freeze({ ...project });
        if (typeof reference === "string" && reference)
          agendaRead = { text: reference };
        confirm.textContent = "Save & link";
        showDestination();
      }
      createdAt = Date.now();
      dateTitle =
        "Note · " +
        new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(createdAt);
      showTitle();
      dialog.showModal();
      text.focus();
      if (!initial && (outline || root.MinutesExperience?.starterOutline))
        void startNote(outline);
    }
    function keepEditing() {
      if (!current() || choices.hidden || saving) return;
      status.textContent = "";
      actions.hidden = error.hidden = false;
      choices.hidden = true;
      showTitle();
      outlines.close(!!copied || !!pending);
      text.readOnly = title.readOnly = Boolean(pending);
      (pending && !confirm.hidden ? confirm : text).focus();
    }
    function openSeparate() {
      const id = savedId;
      clear();
      return onImported({ id, count: 0, manual: true });
    }
    function dismiss() {
      if (!current() || saving) return;
      if (savedId) return openSeparate();
      if (!choices.hidden) return keepEditing();
      if (!isDirty()) return clear();
      text.readOnly = title.readOnly = true;
      actions.hidden = error.hidden = true;
      choices.hidden = false;
      showTitle();
      outlines.close(true);
      status.textContent = pending
        ? "Close this draft? A copy may already exist. You’ll lose the text here and the option to retry."
        : "Discard this unsaved note?";
      keep.textContent = pending ? "Go back" : "Keep editing";
      discard.textContent = pending ? "Close draft" : "Discard";
      keep.setAttribute("aria-describedby", status.id);
      keep.focus();
    }
    function shortcut(event) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (event.key !== "Enter" || !current() || pending || !choices.hidden)
        return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        return save();
      }
      if (event.target === title) {
        event.preventDefault();
        text.focus();
      }
    }
    function invalid(field, message) {
      showTitle(false);
      error.textContent = message;
      field.setAttribute("aria-invalid", "true");
      return field;
    }
    function edit() {
      if (!current() || pending || !choices.hidden) return;
      stopStarterRead();
      if (appliedStarter && text.value !== appliedStarter.value) {
        appliedStarter = null;
        showStarter();
      }
      resetValidation();
      if (title.value.length > TITLE_LIMIT)
        return invalid(title, "Shorten the title to 180 characters or fewer.");
      if (text.value.length > NOTE_LIMIT)
        return invalid(
          text,
          "Keep the original and shorten the note to 16,000 characters or fewer.",
        );
      if (unsafe.test(title.value))
        return invalid(title, "Remove control characters from the title.");
      if (unsafe.test(text.value.replace(/[\t\n]/g, "")))
        return invalid(text, "Remove control characters from the note.");
      showTitle();
    }
    async function save() {
      if (!current() || saving || !choices.hidden || confirm.hidden) return;
      if (savedId) return openSeparate();
      if (!pending) {
        const invalidField = edit();
        if (invalidField) return invalidField.focus();
        const named = visible(title.value);
        if (!named && !visible(text.value))
          return invalid(text, "Write a note or add a title to save.").focus();
        try {
          pending = prepare(
            // A suggestion is private body text until explicitly accepted.
            named ? title.value.trim() : dateTitle,
            text.value,
            createdAt,
          );
        } catch {
          error.textContent =
            "Couldn’t prepare this note. Keep a copy of your text and try again.";
          return;
        }
      }
      const token = attempt;
      saving = true;
      showTitle();
      appliedStarter = null;
      showStarter();
      outlines.clear(true);
      // A lost response can mean a committed save. Keep the exact operation
      // available to retry, with the original text still selectable for copying.
      title.readOnly = text.readOnly = true;
      cancel.disabled = confirm.disabled = true;
      error.textContent = "";
      status.textContent = "Saving in your vault. Keep this panel open.";
      let data;
      try {
        const response = await request("archive:import", pending, true);
        if (!current(token)) return;
        data = response?.data;
        if (!response?.ok || !confirmed(data, pending.document))
          throw new Error();
      } catch (failure) {
        if (!current(token)) return;
        const stopped = [
          "import-target-deleted",
          "import-operation-conflict",
          "payload-too-large",
        ].includes(failure?.code);
        saving = false;
        status.textContent = "";
        error.textContent = stopped
          ? "Can’t save this draft. Copy your text before closing, then check for a saved copy."
          : "Save unconfirmed. Retry to check the same copy. You can still select and copy your text.";
        cancel.disabled = false;
        cancel.textContent = "Close";
        confirm.disabled = confirm.hidden = stopped;
        confirm.textContent = "Retry save";
        (stopped ? cancel : confirm).focus();
        return;
      }
      const linked =
        !!target &&
        (await linkNote({
          request,
          active: () => current(token),
          target,
          doc: data.document,
          operationId: pending.operationId,
        })) === "linked";
      if (!current(token)) return;
      if (target && !linked) {
        savedId = data.id;
        saving = false;
        cancel.hidden = privacy.hidden = true;
        confirm.disabled = false;
        confirm.textContent = "Done";
        confirm.title = "";
        status.textContent = "";
        error.textContent =
          "Saved in the Library. Couldn’t confirm the project link. Check Projects before linking again.";
        showDestination();
        confirm.setAttribute("aria-describedby", error.id);
        confirm.focus();
        return;
      }
      const original = copied;
      clear();
      if (original && original.text === data.document.meetingBrief.overview)
        original.onSaved();
      await onImported({
        id: data.id,
        count: 0,
        manual: true,
        ...(linked ? { linked } : {}),
      });
    }

    dialog.addEventListener("cancel", (event) => {
      if (event.target !== dialog) return;
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener("close", () => {
      if (!held && !dialog.open) clear();
    });
    clear();
    return Object.freeze({
      open,
      clear,
      isDirty,
      hold,
      resume,
      withdrawAgenda,
    });
  }

  // The shelf only holds references to this panel's open edits. Nothing is
  // copied to extension storage, synchronized or written on a dialog action.
  function mountDrafts({
    drafts,
    saving,
    canUse,
    current,
    visibleCard,
    resume,
    refresh,
    copy,
    announce,
  }) {
    const P = root.MinutesPanelState;
    const el = (id) => /** @type {any} */ (document.getElementById(id));
    const shelf = el("pending-notes");
    const list = el("pending-list");
    const dialog = el("draft-review");
    const limit = 3;
    const attached = new Map();
    let page = 0;
    let last = [];
    let review = null;
    const date = (source) =>
      new Date(source.startedAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    function stillHere(key, draft) {
      return canUse() && drafts.snapshot(key) === draft && !saving.has(key);
    }
    function clear() {
      review = null;
      for (const id of ["draft-saved", "draft-mine"]) el(id).value = "";
      el("draft-alert").textContent = el("draft-origin").textContent = "";
      if (dialog.open) dialog.close();
    }
    function hold() {
      clear();
      for (const key of attached.keys()) detach(key);
      last = [];
      shelf.hidden = true;
      list.replaceChildren();
    }
    function show(key, draft, doc = null) {
      if (!stillHere(key, draft) || document.querySelector("dialog[open]"))
        return;
      const saved = doc && P.briefSource(doc);
      if (saved && P.briefKey(saved) !== key) return;
      review = { key, draft, saved };
      el("draft-title").textContent = saved
        ? "Notes changed elsewhere"
        : "Unsaved note";
      el("draft-origin").textContent =
        draft.source.title + " · " + date(draft.source);
      el("draft-message").textContent = saved
        ? "Choose what to open in the editor. The saved version stays the same until you save."
        : "Closing this window clears the draft. A separate note keeps the text only. If you edit the copy, this draft stays here too.";
      el("draft-saved-wrap").hidden = !saved;
      el("draft-saved").value = saved?.overview || "";
      el("draft-mine").value = draft.value;
      for (const id of ["draft-saved", "draft-mine"]) {
        const input = el(id);
        input.setSelectionRange(0, 0);
        input.scrollTop = 0;
      }
      el("draft-combine").hidden = !saved || !saved.overview || !draft.value;
      el("draft-keep").hidden = !saved;
      el("draft-copy").hidden = !!saved;
      const tooLong = draft.value.length > NOTE_LIMIT;
      el("draft-copy").disabled = tooLong;
      el("draft-discard").textContent = saved
        ? "Use saved text"
        : "Discard draft";
      el("draft-alert").textContent =
        !saved && tooLong
          ? "New notes allow 16,000 characters. Select and copy this longer draft before discarding."
          : "";
      dialog.showModal();
      el("draft-back").focus({ preventScroll: true });
    }
    function alertStale() {
      el("draft-alert").textContent =
        "This note changed again. Go back and review the latest version. Your draft is still here.";
      el("draft-back").focus();
      return false;
    }
    function valid() {
      if (!dialog.open || !review || !canUse()) return false;
      const { key, draft, saved } = review;
      if (!stillHere(key, draft)) return alertStale();
      if (saved) {
        const doc = current();
        if (
          !doc ||
          P.briefKey(doc) !== key ||
          (doc.meetingBrief?.overview || "") !== saved.overview
        )
          return alertStale();
      }
      return true;
    }
    function resolve(mode) {
      if (!valid()) return;
      const { key, draft, saved } = review;
      const origin = attached.get(key)?.target;
      if (mode === "discard") {
        if (
          !confirm(
            saved
              ? "Discard your unsaved draft and return to the saved text?"
              : "Discard this unsaved draft? Saved notes will stay unchanged.",
          )
        )
          return;
        if (!valid() || !drafts.discard(key, draft)) return;
      } else {
        if (!saved) return;
        const next =
          mode === "combine"
            ? P.combineBrief(draft, saved.overview)
            : draft.value;
        if (!drafts.rebase(key, draft, saved, next)) return;
      }
      clear();
      refresh();
      if (saved) el("brief-overview").focus();
      else if (origin?.card.isConnected) origin.open.focus();
      else if (!shelf.hidden) list.querySelector("button")?.focus();
      else el("archive-search").focus();
      announce(
        mode === "discard"
          ? "Draft discarded. Saved notes are unchanged."
          : "Review your draft in the editor and save when ready.",
      );
    }
    el("draft-back").addEventListener("click", clear);
    dialog.addEventListener("close", () => {
      if (!dialog.open) clear();
    });
    el("draft-combine").addEventListener("click", () => resolve("combine"));
    el("draft-keep").addEventListener("click", () => resolve("keep"));
    el("draft-discard").addEventListener("click", () => resolve("discard"));
    el("draft-copy").addEventListener("click", () => {
      if (!valid() || review.saved) return;
      const { key, draft } = review;
      if (draft.value.length > NOTE_LIMIT) return;
      clear();
      copy({
        title: draft.source.title,
        text: draft.value,
        onSaved() {
          if (stillHere(key, draft) && drafts.discard(key, draft)) refresh();
        },
      });
    });

    function actions(row, key, draft, busy, target = null, description = "") {
      function choice(label, action) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "text-button";
        button.textContent = label;
        if (target)
          button.setAttribute(
            "aria-describedby",
            target.name.id + " " + description,
          );
        else
          button.setAttribute(
            "aria-label",
            label + " · " + draft.source.title + " · " + date(draft.source),
          );
        button.disabled = busy;
        button.addEventListener("click", action);
        row.append(button);
        return button;
      }
      // Open on a written note already resumes its editor. A meeting's
      // Open action goes to the transcript, so keep Resume alongside it.
      if (!target?.manual)
        choice(busy ? "Saving…" : "Resume", async () => {
          if (!stillHere(key, draft)) return;
          if (!(await resume(key, draft)) && stillHere(key, draft))
            announce(
              "Couldn’t reopen that note. You can still read the draft or save a copy in Options.",
              true,
            );
        });
      choice("Options", () => show(key, draft)).setAttribute(
        "aria-haspopup",
        "dialog",
      );
    }
    function detach(key) {
      const { row, target } = attached.get(key);
      target.card.removeAttribute("aria-describedby");
      target.open.removeAttribute("aria-details");
      row.remove();
      attached.delete(key);
    }
    function attach(key, draft, target) {
      const busy = saving.has(key);
      const row = document.createElement("div");
      row.className = "meeting-draft";
      const status = document.createElement("div");
      status.id = target.name.id + "-draft";
      const label = document.createElement("strong");
      label.textContent = busy ? "Saving…" : "Unsaved edits";
      const scope = document.createElement("small");
      scope.textContent = "Only in this window";
      status.append(label, scope);
      const help = document.createElement("p");
      help.id = status.id + "-help";
      help.textContent = target.manual
        ? "Open resumes your edits. Copy uses the saved note."
        : "Open shows the transcript. Resume opens your note.";
      const description = status.id + " " + help.id;
      target.card.setAttribute("aria-describedby", description);
      target.open.setAttribute("aria-details", description);
      const buttons = document.createElement("div");
      buttons.className = "meeting-draft-actions";
      actions(buttons, key, draft, busy, target, description);
      row.append(status, buttons, help);
      target.card.append(row);
      attached.set(key, { row, draft, target, busy });
    }
    function render() {
      if (!canUse()) return;
      // Look up cards by draft, keeping the work independent of the number
      // of turns or library entries. Never replace a focused, unchanged row.
      for (const [key, entry] of attached) {
        if (
          drafts.snapshot(key) !== entry.draft ||
          saving.has(key) !== entry.busy ||
          visibleCard(entry.draft.source) !== entry.target
        )
          detach(key);
      }
      const notes = drafts.notes().filter(([key, draft]) => {
        if (attached.has(key)) return false;
        const target = visibleCard(draft.source);
        // Anything not displayed (including a filtered or missing source)
        // remains accessible on the original paged shelf.
        if (!target || P.briefKey(draft.source) !== key) return true;
        attach(key, draft, target);
        return false;
      });
      const count = notes.length;
      page = Math.max(0, Math.min(page, Math.ceil(count / limit) - 1));
      shelf.hidden = count === 0;
      if (!count) {
        if (last.length) list.replaceChildren();
        last = [];
        return;
      }
      const start = page * limit;
      el("pending-title").textContent =
        count === 1 ? "1 unsaved note" : count + " unsaved notes";
      el("pending-pages").hidden = count <= limit;
      el("pending-position").textContent =
        start + 1 + "–" + Math.min(count, start + limit) + " of " + count;
      el("pending-previous").disabled = page === 0;
      el("pending-next").disabled = start + limit >= count;
      const rows = notes
        .slice(start, start + limit)
        .map(([k, d]) => [k, d, saving.has(k)]);
      // Live caption and status updates must not steal focus from these buttons.
      if (
        last.length === rows.length &&
        rows.every(
          ([k, d, b], i) =>
            k === last[i][0] && d === last[i][1] && b === last[i][2],
        )
      )
        return;
      last = rows;
      list.replaceChildren();
      for (const [key, draft, busy] of rows) {
        const row = document.createElement("div");
        const title = document.createElement("div");
        title.dir = "auto";
        title.textContent = draft.source.title;
        const when = document.createElement("small");
        when.textContent = date(draft.source);
        title.append(when);
        row.append(title);
        actions(row, key, draft, busy);
        list.append(row);
      }
    }
    for (const [id, change] of [
      ["pending-previous", -1],
      ["pending-next", 1],
    ]) {
      el(id).addEventListener("click", () => {
        page += Number(change);
        render();
        list.querySelector("button")?.focus();
      });
    }
    return {
      render,
      hold,
      show,
      blocksRemoval(ids) {
        const match = drafts
          .notes()
          .find(([, draft]) => ids.includes(draft.source.id));
        if (!match) return false;
        announce(
          "Save or discard the unsaved note in the Library before deleting its source.",
          true,
        );
        const entry = attached.get(match[0]);
        (entry?.row || list).querySelector("button:not(:disabled)")?.focus();
        return true;
      },
    };
  }

  root.MinutesNoteComposer = Object.freeze({
    linkNote,
    mount,
    mountDrafts,
    mountOutline,
  });
})(typeof self !== "undefined" ? self : globalThis);
