/* Local editor for writing preferences. Content is rendered as text only.
   Applying a style cannot start capture, write a meeting or send a prompt. */
(function (root) {
  "use strict";
  const P = root.MinutesPersonalStyle;
  const M = root.MinutesMeetingReview;
  const outlines = Object.freeze({
    recap: "Key points\nDecisions\nOpen questions\nNext steps",
    team: "Progress\nBlockers\nDecisions needed\nNext steps and owners",
    client: "Priorities\nAgreements\nPoints to clarify\nNext steps and dates",
    interview: "Questions\nKey responses\nPoints to clarify\nFollow-up",
    study: "Key ideas\nExamples\nQuestions to revisit\nPractice",
    "one-on-one": "Progress\nTopics to discuss\nSupport needed\nNext steps",
  });
  // Examples are ordinary editable style fields. Nothing here grants
  // consent, selects a meeting, or makes a style the default.
  const starters = Object.freeze({
    recap: {
      base: "recap",
      outline: outlines.recap,
      name: M.styles.recap,
      lead: "decision",
      subject: "In brief",
      greeting: "Hi everyone,",
      opening: "Here’s the short version.",
      closing: "Let me know if I missed anything.",
    },
    team: {
      base: "team",
      outline: outlines.team,
      name: M.styles.team,
      lead: "action",
      subject: "This week’s priorities",
      greeting: "Hi team,",
      opening: "Let’s start with who’s doing what.",
      closing: "Please flag anything that might get in the way.",
    },
    client: {
      base: "client",
      outline: outlines.client,
      name: M.styles.client,
      lead: "decision",
      subject: "Agreements and next steps",
      greeting: "Hello,",
      opening: "Thanks for your time. Here’s my recap.",
      closing:
        "Does this match your understanding? I’m happy to clarify anything.",
    },
    "one-on-one": {
      base: "one-on-one",
      outline: outlines["one-on-one"],
      name: M.styles["one-on-one"],
      lead: "completed",
      subject: "Our check-in",
      greeting: "Hi,",
      opening: "Thanks for making time to catch up.",
      closing: "What could I do to support you before our next check-in?",
    },
    interview: {
      base: "interview",
      outline: outlines.interview,
      name: M.styles.interview,
      lead: "question",
      subject: "Our conversation",
      greeting: "Hello,",
      opening: "Thanks for sharing your perspective.",
      closing: "Is there anything you’d like to add or correct?",
    },
    study: {
      base: "study",
      outline: outlines.study,
      name: M.styles.study,
      lead: "discussion",
      subject: "Takeaways and practice",
      greeting: "Hi all,",
      opening: "Here’s what stood out to me today.",
      closing: "What should we practice together next time?",
    },
    personal: {
      base: "recap",
      outline:
        "My priority\nFirst step\nTime to set aside\nWhat might get in the way",
      name: "Personal plan",
      lead: "action",
      subject: "My next steps",
      greeting: "Hi,",
      opening: "Here’s what I want to work on next.",
      closing: "What would make the first step easier?",
    },
    freelance: {
      base: "client",
      outline:
        "Project goal\nDeliverables and exclusions\nBudget and timeline\nQuestions for the client",
      name: "Freelance brief",
      lead: "question",
      subject: "Project scope and open questions",
      greeting: "Hello,",
      opening: "Here’s my understanding of the project scope.",
      closing: "What should I add or leave out of the brief?",
    },
    podcast: {
      base: "interview",
      outline:
        "Episode theme\nQuestions for the guest\nMoments to revisit\nLinks and credits to check",
      name: "Podcast notes",
      lead: "discussion",
      subject: "Episode notes and credits",
      greeting: "Hi,",
      opening: "Here are my notes for the episode.",
      closing: "Are there any names, links or credits I should double-check?",
    },
  });
  const starterIds = Object.keys(starters);
  // Both versions use only the fields the offline draft formatter needs.
  function formatting(item) {
    const {
      base,
      lead = "",
      subject = "",
      greeting = "",
      opening = "",
      closing = "",
    } = item;
    return {
      base,
      lead,
      subject,
      greeting,
      opening,
      closing,
      ...(item.layout ? { layout: item.layout } : {}),
    };
  }
  const find = (id) => /** @type {any} */ (document.getElementById(id));
  let state = P.initial();
  const get = (id) => state.items.find((p) => p.id === id);
  function starterName(name) {
    const taken = new Set(
      state.items.map((item) => item.name.normalize("NFC").toLowerCase()),
    );
    let candidate = name;
    for (let i = 2; taken.has(candidate.toLowerCase()); i++)
      candidate = name + " " + i;
    return candidate;
  }
  // Only user-entered preferences are available here. Quoting each title
  // separately retains its boundaries in Brief's single-line instruction.
  function recapInstruction({ spoken, output }, headings) {
    const text = [
      "Write a concise recap" + (output ? " in " + output : "") + ".",
    ];
    if (spoken) {
      text.push(
        "Allow for text or speech in " +
          spoken +
          " and for switches between languages.",
      );
      if (!output) text.push("Write in the main language of the source.");
    }
    if (headings.length) {
      const titles = headings.map((line) => "“" + line + "”").join(", ");
      text.push(
        "Use " +
          titles +
          (headings.length === 1
            ? " as the only heading."
            : " as the only headings, in that order."),
        "Keep heading text exactly as supplied.",
      );
    }
    text.push(
      "Use only the supplied text. Flag missing or unclear details. Never guess.",
      spoken || output
        ? "Keep names, prices, currencies, dates and figures exactly as written. For each price, date or decision, include a short verbatim quote in the original language. Never translate quotes."
        : "Keep names, dates and figures as written. Use short source quotes for key points.",
    );
    return text.join(" ");
  }
  function option(parent, label, id) {
    const item = document.createElement("option");
    item.value = id;
    item.textContent = label;
    item.dir = "auto";
    parent.append(item);
  }
  function choices(select, labels, current, items = state.items) {
    select.replaceChildren();
    if (items.length) {
      const own = document.createElement("optgroup");
      own.label = "My styles";
      for (const p of items) option(own, p.name, p.id);
      select.append(own);
    }
    for (const [id, label] of Object.entries(labels)) option(select, label, id);
    select.value = current;
  }
  const role = (id) => get(id)?.base || (P.isPreset(id) ? id : "recap");
  function mount({ kinds, request, available, changed, refresh }) {
    const labels = Object.fromEntries(
      Object.entries(kinds).map(([id, kind]) => [id, kind[0]]),
    );
    const ui = (id) => find("my-style-" + id);
    const dialog = ui("dialog"),
      form = ui("form"),
      list = ui("list"),
      notice = ui("notice"),
      error = ui("error");
    const inputs = Object.keys(P.limits);
    const starterFields = Object.keys(starters.recap);
    const status = find("style-status");
    const useMeeting = ui("use-meeting"),
      tryMeeting = ui("try-meeting"),
      variant = ui("variant"),
      other = ui("other"),
      use = ui("use"),
      makeDefault = ui("set-default"),
      sample = ui("sample"),
      previewStatus = ui("preview-status");
    const touched = new Set();
    let starter = "",
      setupSample = null;
    const headings = ui("headings"),
      spoken = ui("spoken"),
      language = ui("language"),
      instruction = ui("instruction"),
      draft = ui("draft"),
      undo = ui("undo"),
      feedback = ui("builder-status");
    let applied = "",
      previousInstruction = null;
    let edit = null,
      startingFormat = null,
      startingOutline = "",
      original = "",
      epoch = 0,
      pending = false,
      ready = false,
      returnTo = null,
      quickReview = false,
      reviewPick = "",
      previewMeeting = null,
      reviewSignal = null,
      previewTimer = 0,
      lastField = null,
      editScroll = 0,
      stale = false,
      held = null,
      openSerial = 0;
    // An editor checks out the catalog when opened. A new standalone note,
    // however, must honor the other panel's latest choice, without changing
    // whatever defaults the user is comparing in an already open editor.
    let observedRevision = 0,
      starterEpoch = 0;
    function observeRevision(n) {
      if (!Number.isSafeInteger(n) || n <= observedRevision) return false;
      observedRevision = n;
      return !pending && n > state.revision;
    }
    async function starterOutline(projectId = "", single = "", showAgenda) {
      if (!available() || pending || dialog.open || held) return null;
      const origin = starterEpoch;
      try {
        const catalog = P.validate(
          (await request("live:styles-get", {}, true)).data,
        );
        if (
          !available() ||
          origin !== starterEpoch ||
          pending ||
          dialog.open ||
          held ||
          catalog.revision < Math.max(observedRevision, state.revision)
        )
          return null;
        // Only the Project overview supplies this callback, and only for an
        // agenda whose saved references passed the one-click reuse checks.
        // Reuse this fresh read even when there is no outline for the body.
        if (
          projectId &&
          !single &&
          catalog.agendaProjects?.includes(projectId)
        ) {
          showAgenda?.(catalog.agendaPrefixes?.[projectId] || "");
        }
        const project = projectId && catalog.projectDefaults?.[projectId];
        const id = single || project || catalog.newNote;
        if (!id) return null;
        if (P.isPreset(id))
          return {
            id,
            name: M.styles[id],
            outline: outlines[id],
            builtIn: true,
            ...(project ? { project: true } : {}),
          };
        const item = catalog.items.find((p) => p.id === id);
        return item?.outline
          ? {
              id,
              name: item.name,
              outline: item.outline,
              builtIn: false,
              ...(project ? { project: true } : {}),
            }
          : null;
      } catch {
        return null;
      }
    }
    for (const [key, label] of Object.entries(labels))
      option(ui("base"), label, key);
    for (const [key, label] of Object.entries(P.first))
      option(ui("lead"), label, key);
    for (const key of inputs) ui(key).maxLength = P.limits[key];
    spoken.maxLength = language.maxLength = P.languageLimit;
    const active = (n) => n === epoch && available();
    const busy = (flag) => {
      pending = flag;
      for (const id of [
        "fields",
        "use-meeting",
        "output",
        "compare",
        "see",
        "close",
        "reload",
      ])
        ui(id).disabled = flag;
      for (const id of ["new", "list", "copy", "remove", "save", "try-meeting"])
        ui(id).disabled = flag || stale;
      variant.disabled = flag || stale;
      use.disabled = flag || stale || reviewPick === variant.value;
      makeDefault.disabled = flag || stale || isDefault(variant.value);
      find("meeting-style").disabled = flag;
      find("new-note-outline").disabled = flag;
      find("styles-open").disabled = flag;
    };
    const isDefault = (id) =>
      !!id && id === (state.defaultId || find("meeting-style").value);
    // Choosing a comparison never loads another style into the editor.
    function variants(selected = "") {
      variant.replaceChildren();
      option(variant, "Choose another style…", "");
      function group(label, entries) {
        if (!entries.length) return;
        const options = document.createElement("optgroup");
        options.label = label;
        for (const [id, name] of entries)
          option(options, name + (isDefault(id) ? " · Default" : ""), id);
        variant.append(options);
      }
      group(
        "My styles",
        state.items.filter((p) => p.id !== edit.id).map((p) => [p.id, p.name]),
      );
      group(
        "Built-in",
        Object.entries(previewMeeting || setupSample ? M.styles : labels),
      );
      variant.value = selected;
    }
    function alternative() {
      const id = variant.value;
      if (P.isPreset(id)) return { base: id, outline: outlines[id] };
      return get(id);
    }
    function showActions(showOther) {
      ui("save").hidden = showOther;
      use.hidden = !showOther || !quickReview;
      makeDefault.hidden = !showOther;
      makeDefault.disabled = pending || stale || isDefault(variant.value);
      makeDefault.textContent = isDefault(variant.value)
        ? "Default"
        : "Set default";
      use.disabled = pending || stale || reviewPick === variant.value;
      use.textContent =
        reviewPick && reviewPick === variant.value
          ? "In use"
          : "Use for review";
    }
    let sectionOrder = [],
      shownOrder = [];
    const headingInput = (kind) => ui("title-" + kind);
    const positionInput = (kind) => ui("position-" + kind);
    for (const kind of P.sectionKinds) {
      headingInput(kind).maxLength = P.sectionLimit + 1;
      for (let i = 1; i <= P.sectionKinds.length; i++)
        option(positionInput(kind), String(i), String(i));
    }
    function customLayout(trim) {
      const names = {};
      for (const kind of P.sectionKinds) {
        const input = headingInput(kind).value;
        const text = trim ? input.trim() : input;
        if (text) names[kind] = text;
      }
      return sectionOrder.length || Object.keys(names).length
        ? { order: [...sectionOrder], names }
        : null;
    }
    function loadLayout(item) {
      sectionOrder = [...(item.layout?.order || [])];
      for (const kind of P.sectionKinds)
        headingInput(kind).value = item.layout?.names?.[kind] || "";
      ui("sections").open = false;
      ui("position-status").textContent = "";
    }
    // Keep the stored category as the option value. Show the same heading
    // as the draft, distinguishing sections that share a heading.
    function reflectLead(sections = []) {
      const lead = ui("lead");
      const fallback = sectionOrder.length ? "Use my order" : P.first[""];
      let title = fallback;
      for (const choice of lead.children) {
        const kind = choice.value;
        const category = P.first[kind];
        const heading = kind
          ? sections.find((row) => row.kind === kind)?.heading || category
          : fallback;
        const shared =
          kind &&
          heading !== category &&
          (heading === fallback ||
            sections.some(
              (row) => row.kind !== kind && row.heading === heading,
            ));
        const label = shared ? category + " · " + heading : heading;
        if (choice.textContent !== label) choice.textContent = label;
        if (kind && kind === lead.value)
          title =
            heading === category
              ? heading + " first when present"
              : `Show ${category.toLowerCase()} first under “${heading}”`;
      }
      if (lead.title !== title) lead.title = title;
    }
    function reflectLayout(item) {
      const preset = M.sectionLabels({ base: item.base });
      for (const { kind, heading } of preset)
        headingInput(kind).placeholder = heading;
      const sections = M.sectionLabels(item);
      reflectLead(sections);
      const order = sections.map((row) => row.kind);
      if (order.some((kind, i) => kind !== shownOrder[i])) {
        const container = ui("section-list");
        const focused = document.activeElement;
        for (const [idx, kind] of order.entries()) {
          container.append(ui("row-" + kind));
          positionInput(kind).value = String(idx + 1);
        }
        if (P.sectionKinds.some((k) => positionInput(k) === focused))
          /** @type {HTMLElement} */ (focused).focus({ preventScroll: true });
        shownOrder = order;
      } else {
        for (const [idx, kind] of order.entries()) {
          const select = positionInput(kind);
          if (select.value !== String(idx + 1)) select.value = String(idx + 1);
        }
      }
      ui("section-note").textContent = item.layout
        ? "Customized"
        : "Names & order";
      ui("reset-order").disabled = !sectionOrder.length && !item.lead;
      ui("reset-names").disabled = !Object.keys(item.layout?.names || {})
        .length;
      return sections;
    }
    function moveSection(kind) {
      const position = Number(positionInput(kind).value);
      if (
        !shownOrder.includes(kind) ||
        !Number.isInteger(position) ||
        position < 1 ||
        position > shownOrder.length
      )
        return;
      sectionOrder = shownOrder.filter((key) => key !== kind);
      sectionOrder.splice(position - 1, 0, kind);
      ui("lead").value = "";
      touched.add(ui("lead"));
      ui("position-status").textContent =
        P.first[kind] + " moved to position " + position + ".";
    }
    ui("reset-order").addEventListener("click", () => {
      if (!edit || pending || !available()) return;
      sectionOrder = [];
      ui("lead").value = "";
      touched.add(ui("lead"));
      ui("after").checked = true;
      ui("position-status").textContent =
        "Preset order restored. Your headings are unchanged.";
      preview();
      positionInput(shownOrder[0]).focus();
    });
    ui("reset-names").addEventListener("click", () => {
      if (
        !edit ||
        pending ||
        !available() ||
        !window.confirm(
          "Remove the custom headings from this draft? The saved style stays unchanged until you save.",
        )
      )
        return;
      for (const kind of P.sectionKinds) headingInput(kind).value = "";
      ui("after").checked = true;
      ui("position-status").textContent =
        "Preset names restored. Your order is unchanged.";
      preview();
      headingInput(shownOrder[0]).focus();
    });
    function read(trim = true) {
      const item = {
        id: edit.id,
        base: ui("base").value,
        lead: ui("lead").value,
      };
      for (const key of inputs) {
        const text = ui(key).value;
        item[key] = trim ? text.trim() : text;
      }
      const layout = customLayout(trim);
      if (layout) item.layout = layout;
      const recipe = readRecipe(trim);
      if (recipe) item.recipe = recipe;
      return { item, makeDefault: ui("default").checked };
    }
    // Store these preferences separately from user-authored wording. Neither
    // is a local draft option. Only the instruction can be loaded in Brief.
    function readRecipe(trim = true) {
      const recipe = {
        spoken: trim ? spoken.value.trim() : spoken.value,
        output: trim ? language.value.trim() : language.value,
        headings: headings.checked,
      };
      return recipe.spoken || recipe.output || recipe.headings ? recipe : null;
    }
    function selection() {
      return JSON.stringify([
        readRecipe(),
        headings.checked ? ui("outline").value : null,
      ]);
    }
    function missingInstruction() {
      return (
        !instruction.value.trim() &&
        (!!language.value.trim() || headings.checked)
      );
    }
    function unapplied() {
      return (
        !!instruction.value &&
        selection() !== applied &&
        instruction.value !== proposedInstruction(readRecipe())
      );
    }
    function dirty() {
      return !!edit && JSON.stringify(read(false)) !== original;
    }
    function hold(revision) {
      held = {
        ...read(false),
        revision,
        fromSelection: !ui("selection").hidden,
        builder: { applied, previousInstruction },
      };
    }
    function proposedInstruction(recipe) {
      if (!recipe) return "";
      const lines = recipe.headings
        ? ui("outline")
            .value.split(/[\r\n\u2028\u2029]/u)
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
      return recipe.headings && !lines.length
        ? ""
        : recapInstruction(recipe, lines);
    }
    function describeBuilder(message = "", invalid = false) {
      const recipe = readRecipe();
      const readyToEdit =
        !!instruction.value &&
        instruction.value === proposedInstruction(recipe);
      draft.textContent = readyToEdit
        ? "Draft ready"
        : instruction.value
          ? "Replace instruction"
          : "Draft instruction";
      draft.disabled = !recipe || readyToEdit;
      undo.hidden = previousInstruction === null;
      const hint = missingInstruction()
        ? "Without an instruction, these choices are saved for later and won’t change your recap."
        : unapplied()
          ? recipe
            ? "Your choices changed. Replace the instruction to apply them, or keep your wording."
            : "Saving clears these choices and keeps the instruction below."
          : "";
      const next = message || hint;
      if (feedback.textContent !== next) feedback.textContent = next;
      feedback.toggleAttribute("data-invalid", invalid);
      if (invalid) feedback.focus();
    }
    function resetBuilder(recipe = null, snapshot = null) {
      headings.checked = recipe?.headings || false;
      spoken.value = recipe?.spoken || "";
      language.value = recipe?.output || "";
      applied = snapshot?.applied ?? selection();
      previousInstruction = snapshot?.previousInstruction ?? null;
      describeBuilder();
    }
    function draftInstruction() {
      if (!edit || pending || !available() || !dialog.open) return;
      const recipe = readRecipe();
      if (!recipe) return;
      try {
        P.validateRecipe(recipe);
      } catch (e) {
        describeBuilder(e.message, true);
        return;
      }
      const text = proposedInstruction(recipe);
      if (!text) {
        describeBuilder(
          "Add headings in Note outline or uncheck the headings option.",
          true,
        );
        return;
      }
      if (text.length > P.limits.instruction) {
        describeBuilder(
          "This draft exceeds the limit of " +
            P.limits.instruction +
            " characters. Shorten the headings or write your own instruction.",
          true,
        );
        return;
      }
      if (text !== instruction.value) {
        if (
          instruction.value &&
          !window.confirm(
            "Replace the current AI instruction with a new draft? You can undo this until you edit or save.",
          )
        )
          return;
        previousInstruction = { text: instruction.value, applied };
        instruction.value = text;
      }
      applied = selection();
      describeBuilder("Review the wording below before saving.");
      instruction.focus();
    }
    draft.addEventListener("click", draftInstruction);
    for (const field of [spoken, language])
      field.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        if (!event.repeat && !draft.disabled) draftInstruction();
      });
    undo.addEventListener("click", () => {
      if (
        !edit ||
        pending ||
        !available() ||
        !dialog.open ||
        previousInstruction === null
      )
        return;
      instruction.value = previousInstruction.text;
      applied = previousInstruction.applied;
      previousInstruction = null;
      describeBuilder("Previous instruction restored.");
      instruction.focus();
    });
    function confirmLeave() {
      return !dirty() || window.confirm("Discard your unsaved style changes?");
    }
    function setSetupSample(example) {
      setupSample = example;
      if (
        ui("more").nextElementSibling &&
        ui("more").nextElementSibling !== ui("sections")
      )
        ui("sections").before(ui("more"));
      ui("selection").hidden = true;
      ui("outcome").hidden = !example;
      ui("outcome-source").textContent = example
        ? "Sample · " + example.title
        : "";
      ui("outcome-heading").textContent = ui("outcome-quote").textContent = "";
      if (example)
        ui("name").setAttribute("aria-describedby", "my-style-outcome");
      else ui("name").removeAttribute("aria-describedby");
      for (const option of ui("base").children)
        option.textContent = (example ? M.styles : labels)[option.value];
    }
    function showStarter(id, expand = !ui("picks").hidden) {
      starter = id;
      for (const key of starterIds)
        ui("pick-" + key).ariaPressed = String(key === id);
      const offered = !!setupSample && !!id;
      const expanded = !offered || expand;
      ui("starter-title").textContent = offered
        ? starters[id].name
        : "Start with an example";
      ui("change").hidden = !offered;
      ui("change").ariaExpanded = String(expanded);
      ui("change").textContent = expanded ? "Hide choices" : "Change";
      ui("picks").hidden =
        ui("starter-help").hidden =
        ui("starter-hint").hidden =
          !expanded;
      ui("reset").hidden = !id || !expanded;
      const hint = ui("starter-hint");
      const text = !id
        ? ""
        : touched.has(ui("opening"))
          ? "Your edits stay in place, including fields you cleared."
          : "“" + starters[id].opening + "”";
      if (hint.textContent !== text) hint.textContent = text;
    }
    ui("change").addEventListener("click", () =>
      showStarter(starter, ui("picks").hidden),
    );
    function applyStarter(id, expand = true) {
      if (!edit || pending || !available() || ui("starters").hidden) return;
      const values = id
        ? { ...starters[id], name: starterName(starters[id].name) }
        : edit;
      // A typed field (even a deliberate blank) belongs to the writer.
      // Switches and Reset only affect fields filled by the example.
      for (const key of starterFields) {
        const field = ui(key);
        if (!touched.has(field)) field.value = values[key];
      }
      if (!id && document.activeElement === ui("reset"))
        ui("pick-" + starter).focus();
      showStarter(id, expand);
      if (headings.checked) describeBuilder();
      ui("after").checked = true;
      preview();
    }
    for (const id of starterIds)
      ui("pick-" + id).addEventListener("click", () =>
        applyStarter(starter === id ? "" : id),
      );
    ui("reset").title = "Remove the example and keep your edits";
    ui("reset").addEventListener("click", () => applyStarter(""));
    function viewExample(show) {
      const body = ui("body");
      if (show) editScroll = body.scrollTop;
      body.toggleAttribute("data-example", show);
      body.scrollTop = show ? 0 : editScroll;
      ui("see").dataset.icon = show ? "pen-line" : "eye";
      ui("see").textContent = show ? "Edit" : "Preview";
      ui("see").title = show
        ? "Return to the editor"
        : "Preview and compare styles";
    }
    ui("fields").addEventListener("focusin", (event) => {
      if (!ui("body").hasAttribute("data-example")) lastField = event.target;
    });
    ui("see").addEventListener("click", () => {
      const show = !ui("body").hasAttribute("data-example");
      if (!show && other.checked) {
        ui("after").checked = true;
        preview();
      }
      viewExample(show);
      if (show) variant.focus({ preventScroll: true });
      else (lastField || ui("name")).focus();
    });
    tryMeeting.addEventListener("click", () => {
      if (
        !edit ||
        pending ||
        stale ||
        !available() ||
        !previewMeeting ||
        !dialog.open
      )
        return;
      useMeeting.checked = true;
      ui("after").checked = true;
      viewExample(true);
      preview();
      // This shortcut goes straight to the output.
      const heading = ui("example-heading");
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start", behavior: "instant" });
    });
    form.addEventListener("invalid", () => viewExample(false), true);
    // The review owns the preview callback. Neither a style snapshot nor an
    // unlock can restore access to a previous meeting.
    function releaseReview() {
      clearTimeout(previewTimer);
      reviewSignal?.removeEventListener("abort", onReviewEnd);
      reviewSignal = previewMeeting = returnTo = null;
      quickReview = false;
      reviewPick = "";
      useMeeting.checked = false;
      ui("meeting-choice").hidden = tryMeeting.hidden = use.hidden = true;
      sample.textContent = previewStatus.textContent = "";
    }
    function onReviewEnd() {
      const focus =
        document.activeElement === useMeeting || document.activeElement === use
          ? ui("example-heading")
          : document.activeElement === tryMeeting
            ? ui("name")
            : null;
      const showing = useMeeting.checked;
      releaseReview();
      if (!edit || !dialog.open || !available()) return;
      variants(variant.value);
      preview();
      if (showing)
        previewStatus.textContent =
          "The review changed. Showing the fictional workshop again.";
      focus?.focus();
    }
    function drop() {
      releaseReview();
      lastField = null;
      editScroll = 0;
      viewExample(false);
      edit = null;
      touched.clear();
      setSetupSample(null);
      showStarter("");
      startingFormat = null;
      startingOutline = "";
      original = "";
      stale = false;
      form.reset();
      loadLayout({});
      reflectLead();
      ui("order-hint").textContent = "";
      shownOrder = [];
      list.replaceChildren();
      variant.replaceChildren();
      ui("body").toggleAttribute("data-comparing", false);
      showActions(false);
      for (const key of inputs) ui(key).value = "";
      resetBuilder();
      for (const id of ["note-sample", "notice", "error", "effect"])
        ui(id).textContent = "";
      ui("more").open = ui("ai").open = ui("email").open = false;
      ui("reload").hidden = true;
      ui("remove").hidden = ui("copy").hidden = true;
      ui("save").disabled = false;
    }
    function close() {
      if (pending || !confirmLeave()) return;
      dialog.close();
      drop();
    }
    function suggestedOutline() {
      const base = ui("base").value;
      return starter && starters[starter].base === base
        ? starters[starter].outline
        : outlines[base];
    }
    function outlinePreview(text, builtIn) {
      const outline = ui("outline");
      outline.placeholder = suggestedOutline();
      ui("insert").hidden = !!outline.value;
      ui("outline-caption").textContent = builtIn
        ? "New note · Built-in outline"
        : "Note outline";
      ui("note-sample").textContent =
        text.trim() || "No outline in this style.";
    }
    function editOutline() {
      const onlyOutline = ui("after").checked;
      ui("after").checked = true;
      if (headings.checked) describeBuilder();
      preview(onlyOutline);
    }
    ui("insert").addEventListener("click", () => {
      const outline = ui("outline");
      if (!edit || pending || !available() || outline.value) return;
      outline.value = suggestedOutline();
      touched.add(outline);
      outline.focus();
      editOutline();
    });
    function showEffect() {
      const checked = ui("default").checked;
      // Unchecking the current default restores its base in P.update.
      const id =
        edit.id === state.defaultId
          ? ui("base").value
          : state.defaultId || find("meeting-style").value;
      const name = get(id)?.name || labels[role(id)];
      const next = checked
        ? "You can still switch styles for one meeting."
        : "New meetings start with “" + name + "”.";
      const message =
        previewMeeting && returnTo && !reviewPick
          ? "Your next draft uses this style. " + next
          : next;
      if (ui("effect").textContent !== message)
        ui("effect").textContent = message;
      ui("save").textContent =
        checked && state.defaultId !== edit.id
          ? "Save as default"
          : get(edit.id)
            ? "Save changes"
            : "Save style";
    }
    function preview(onlyOutline = false) {
      // The outline is separate from the formatter. Editing it must not
      // reread a review or cancel a pending email preview.
      if (!onlyOutline) clearTimeout(previewTimer);
      if (!edit) return;
      const { item } = read();
      const d = M.emailDefaults(item.base);
      for (const key of ["greeting", "opening", "closing"])
        ui(key).placeholder = d[key];
      showEffect();
      const layout = reflectLayout(item);
      let sectionTitles;
      if (setupSample) {
        // Use only sections that also appear in this fictional draft.
        const { quotes } = setupSample;
        const sections = layout.filter(({ kind }) =>
          quotes.some((q) => q.kind === kind),
        );
        const first = sections[0];
        ui("outcome-heading").textContent = first.heading;
        ui("outcome-quote").textContent =
          "“" + quotes.find((q) => q.kind === first.kind).text + "”";
        sectionTitles = sections.map(({ heading }) => heading);
      } else sectionTitles = M.sampleOrder(formatting(item));
      const order = sectionTitles.slice(0, 2).join(" → ");
      const hint = "Sample · " + order;
      if (ui("order-hint").textContent !== hint)
        ui("order-hint").textContent = hint;
      const output = ui("show-minutes").checked ? "minutes" : "email";
      const current = formatting(item);
      const keys =
        output === "minutes" ? ["base", "lead"] : Object.keys(current);
      const compare =
        startingOutline !== item.outline ||
        JSON.stringify(startingFormat.layout) !==
          JSON.stringify(current.layout) ||
        keys.some(
          (key) => key !== "layout" && startingFormat[key] !== current[key],
        );
      const candidate = alternative();
      const selected = !!candidate && other.checked;
      if (selected && !ui("body").hasAttribute("data-example"))
        viewExample(true);
      ui("body").toggleAttribute("data-comparing", !!candidate);
      ui("compare").hidden = !compare && !candidate;
      ui("original").hidden = !compare;
      ui("alternative").hidden = !candidate;
      ui("before-title").textContent = candidate
        ? "Original"
        : "Original format";
      ui("after-title").textContent = compare ? "My edits" : "Current";
      if (!selected && (!compare || other.checked)) ui("after").checked = true;
      const before = compare && ui("before").checked;
      const format = selected
        ? formatting(candidate)
        : before
          ? startingFormat
          : current;
      outlinePreview(
        selected ? candidate.outline : before ? startingOutline : item.outline,
        selected && P.isPreset(variant.value),
      );
      showActions(selected);
      if (!onlyOutline) renderPreview({ ...format, output }, before, selected);
    }
    function renderPreview(options, before, selected) {
      let text = "",
        message = previewMeeting
          ? "Fictional workshop. Select approved findings to try this meeting."
          : "Fictional workshop. To try your approved findings, open My styles in Quick recap.";
      if (useMeeting.checked && previewMeeting) {
        if (!dialog.open || !available() || reviewSignal.aborted) {
          releaseReview();
          return;
        }
        const signal = reviewSignal;
        try {
          const result = previewMeeting(options)?.[options.output];
          if (typeof result === "string" && result.trim()) {
            text = result;
            message =
              "Only your approved selection appears here. Your draft stays unchanged.";
          } else {
            message =
              "Showing the fictional workshop. Approve and select a finding in Review to preview this meeting.";
          }
        } catch {
          message =
            "Showing the fictional workshop. Check the review or select fewer findings to try again.";
        }
        if (signal !== reviewSignal) return;
        if (!dialog.open || !available()) {
          releaseReview();
          return;
        }
      }
      if (!text) {
        useMeeting.checked = false;
        if (setupSample) {
          text = setupSample.preview(options);
          message = "This fictional meeting stays out of your saved style.";
        } else text = M.sampleStyle(options);
      }
      if (before)
        message = "Original format. Saving keeps your edits. " + message;
      if (selected)
        message += isDefault(variant.value)
          ? " This is the default for new meetings."
          : " Setting a default affects new meetings.";
      tryMeeting.textContent = useMeeting.checked
        ? "View meeting preview"
        : "Preview approved findings";
      sample.textContent = text;
      if (previewStatus.textContent !== message)
        previewStatus.textContent = message;
    }
    function showItem(
      p,
      makeDefault = false,
      template = false,
      source = null,
      example = null,
    ) {
      const known = get(p.id);
      edit = { ...p };
      touched.clear();
      setSetupSample(example);
      ui("starters").hidden = !!known || template;
      showStarter("");
      startingFormat = formatting(known || source || { base: p.base });
      startingOutline = (known || source)?.outline || "";
      ui("after").checked = true;
      list.replaceChildren();
      for (const it of state.items) option(list, it.name, it.id);
      if (!known) option(list, "New style", p.id);
      list.value = p.id;
      variants();
      ui("list-row").hidden = !state.items.length;
      ui("new").hidden = !known;
      ui("remove").hidden = ui("copy").hidden = !known;
      ui("default").checked = makeDefault;
      ui("base").value = p.base;
      ui("lead").value = p.lead;
      loadLayout(p);
      for (const key of inputs) ui(key).value = p[key];
      resetBuilder(p.recipe);
      notice.textContent = "";
      error.textContent = "";
      ui("email").open = !!(
        template ||
        p.greeting ||
        p.closing ||
        p.opening ||
        p.subject
      );
      ui("more").open = !!p.outline;
      ui("ai").open = !!(p.instruction || p.recipe);
      original = JSON.stringify(read(false));
      if (template) original = "";
      stale = !ready;
      busy(false);
      ui("reload").hidden = ready;
      dialog.scrollTop = 0;
      lastField = null;
      editScroll = 0;
      viewExample(false);
      for (const section of ui("body").children) section.scrollTop = 0;
      preview();
    }
    async function load(forProject = false) {
      const editing = () => forProject && (dialog.open || !!held || dirty());
      if (!available() || pending || editing()) return false;
      const stamp = ++epoch;
      try {
        const result = (await request("live:styles-get", {}, true)).data;
        if (!active(stamp) || editing()) return false;
        const catalog = P.validate(result);
        if (catalog.revision < observedRevision) return false;
        if (
          forProject &&
          ready &&
          !stale &&
          catalog.revision === state.revision
        )
          return true;
        state = catalog;
        ready = true;
        if (forProject) stale = false;
        changed(state.defaultId);
        return true;
      } catch {
        if (active(stamp)) {
          ready = false;
          status.textContent =
            "Your styles couldn’t be read. Reopen My styles to try again.";
        }
        return false;
      }
    }
    function markSelectedHeadings() {
      // Move the actual field, not a copy, so tab order follows the preview
      // and personal text is visible before any unrelated formatting options.
      ui("name").parentElement.after(ui("more"));
      ui("selection").hidden = false;
      ui("name").setAttribute("aria-describedby", "my-style-selection");
    }
    const opening = async (options = {}) => {
      const {
        id,
        from,
        selectedHeadings,
        fromSetup,
        starterId,
        then,
        previewMeeting: source,
        signal,
      } = /** @type {any} */ (options);
      if (
        !available() ||
        pending ||
        dialog.open ||
        document.querySelector("dialog[open]")
      )
        return false;
      const serial = ++openSerial;
      const origin = document.activeElement;
      if ((!ready || stale) && !(await load())) return false;
      // Only the built-in format crosses setup. Rebuild its full sample
      // locally, then recheck focus and availability after the async scan.
      let example = null;
      if (fromSetup && P.isPreset(starterId) && !held && !signal && !from) {
        try {
          example = await root.MinutesPractice.build(starterId);
        } catch {
          // A failed sample must not block editing the style.
        }
      }
      if (
        !available() ||
        pending ||
        signal?.aborted ||
        serial !== openSerial ||
        origin !== document.activeElement ||
        document.querySelector("dialog[open]")
      )
        return false;
      if (selectedHeadings && (held || dirty())) return false;
      releaseReview();
      if (held) return restore();
      if (selectedHeadings) {
        // Never inherit a meeting's format, defaults or AI preferences.
        // Treat the new outline as an edit from the moment it opens.
        const outline = selectedHeadings();
        if (!outline || outline.length > P.limits.outline) return false;
        const item = P.blank();
        if (get(item.id)) return false;
        showItem({ ...item, outline }, false, true);
        ui("email").open = false;
        markSelectedHeadings();
        dialog.showModal();
        ui("name").focus();
        return true;
      }
      const starterKey = starterIds.includes(starterId) ? starterId : null;
      const preferred = starterKey
        ? starters[starterKey].base
        : id || state.defaultId;
      const existing = get(preferred);
      let item = existing || P.blank(role(preferred));
      if (from) {
        item = {
          ...(get(from.id) || P.blank(from.base)),
          id: P.blank().id,
          name: "",
          base: role(from.base),
        };
        for (const key of ["greeting", "opening", "closing"]) {
          const value = from[key];
          if (typeof value === "string") {
            if (value.length > P.limits[key] || /[\r\n]/.test(value)) {
              status.textContent =
                "Shorten the " + key + " before reusing this format.";
              return false;
            }
            item[key] = value;
          }
        }
      }
      returnTo = then;
      if (signal) {
        reviewSignal = signal;
        signal.addEventListener("abort", onReviewEnd, { once: true });
        if (typeof source === "function") previewMeeting = source;
      }
      // Only Quick recap accepts an existing style for a single review.
      // Saving personalized wording and editing an agenda have different callbacks.
      quickReview = !!previewMeeting && !!returnTo && !from;
      ui("meeting-choice").hidden = tryMeeting.hidden = !previewMeeting;
      useMeeting.checked = false;
      ui("show-email").checked = true;
      showItem(
        item,
        state.defaultId === item.id,
        !!from,
        get(from?.id),
        example,
      );
      dialog.showModal();
      if (starterKey) {
        applyStarter(starterKey, !example);
        // The first-run offer is a preview until the writer makes an edit.
        if (fromSetup) original = JSON.stringify(read(false));
      }
      const focus =
        from || starterKey ? ui("name") : existing ? list : ui("pick-recap");
      focus.focus({ preventScroll: true });
      if (starterKey) focus.scrollIntoView({ block: "nearest" });
      return true;
    };
    async function save(change, onFailure = null) {
      if (!ready || pending || !available() || stale) return false;
      const token = ++epoch;
      busy(true);
      error.textContent = "";
      const inline = dialog.open;
      const where = inline ? notice : status;
      where.textContent = "Saving in your vault…";
      try {
        const next = P.update(state, change);
        const result = await request(
          "live:styles-edit",
          { revision: state.revision, change },
          true,
        );
        if (!active(token)) return false;
        const verified = P.validate(result.data);
        // Notices and replies travel on separate ports. Our own revision is
        // expected, but a newer one can already have removed this style.
        if (verified.revision < observedRevision)
          throw Object.assign(new Error(), { code: "style-conflict" });
        if (
          verified.revision !== next.revision ||
          (change.type === "project-agenda" &&
            (!!verified.agendaProjects?.includes(change.projectId) !==
              change.enabled ||
              verified.agendaPrefixes?.[change.projectId] !== change.prefix)) ||
          (change.type === "project-series" &&
            (verified.agendaPrefixes?.[change.projectId] !== change.prefix ||
              (verified.agendaStyles?.[change.projectId] || "") !== change.id))
        )
          throw new Error();
        state = verified;
        changed(state.defaultId);
        status.textContent =
          change.type === "project-agenda" ||
          change.type === "project-default" ||
          change.type === "project-series"
            ? "Project choice saved in this vault."
            : change.type === "new-note"
              ? change.id
                ? "Outline saved for new notes."
                : "New notes start blank."
              : change.type === "remove"
                ? "Style removed. Saved meeting notes are unchanged."
                : change.type === "default"
                  ? "Default saved in your vault."
                  : "Style saved in your vault.";
        return true;
      } catch (e) {
        if (!active(token)) return false;
        where.textContent = "";
        const conflict = e.code === "style-conflict";
        onFailure?.(e.code);
        if (conflict || e.code !== "invalid-style") {
          stale = true;
          ready = false;
          ui("reload").hidden = false;
        }
        const report = inline ? error : status;
        report.textContent = conflict
          ? "Styles changed in another panel. Reload to keep your edit as a new style."
          : e.code === "invalid-style"
            ? e.message
            : "Save not confirmed. Reload to check the saved styles.";
        if (inline) {
          if (other.checked) {
            ui("after").checked = true;
            preview();
          }
          viewExample(false);
          report.focus();
        }
        return false;
      } finally {
        if (token === epoch) busy(false);
      }
    }
    async function setProject(binding, id, onFailure) {
      if (dialog.open || held || dirty()) return false;
      return save({ type: "project-default", ...binding, id }, onFailure);
    }
    async function setSeries(binding, prefix, id, onFailure) {
      if (
        dialog.open ||
        held ||
        dirty() ||
        !prefix ||
        state.agendaPrefixes?.[binding.projectId] !== prefix
      )
        return false;
      return save(
        { type: "project-series", ...binding, prefix, id },
        onFailure,
      );
    }
    async function setAgenda(binding, enabled, onFailure, prefix = "") {
      if (dialog.open || held || dirty()) return false;
      return save(
        {
          type: "project-agenda",
          ...binding,
          enabled,
          ...(enabled && prefix ? { prefix } : {}),
        },
        onFailure,
      );
    }
    async function setStarter(id) {
      if (dialog.open || held || dirty()) return false;
      if (!ready || stale) {
        if (!(await load())) return false;
        stale = false;
      }
      return save({ type: "new-note", id });
    }
    async function setDefault(id) {
      if (!ready || stale) {
        if (!(await load())) return false;
        stale = false;
      }
      return save({ type: "default", id });
    }
    function canChoose() {
      return (
        !!edit &&
        ready &&
        !pending &&
        !stale &&
        available() &&
        dialog.open &&
        other.checked &&
        !!alternative()
      );
    }
    use.addEventListener("click", () => {
      if (!canChoose() || !quickReview || reviewSignal.aborted) return;
      const id = variant.value;
      const choose = returnTo;
      if (!dirty()) {
        dialog.close();
        drop();
        choose(id);
        return;
      }
      // Keep all unsaved fields and the instruction undo in place. Saving
      // them later must not undo the explicit choice for this review.
      reviewPick = id;
      choose(id);
      if (!quickReview) return;
      showActions(true);
      showEffect();
      notice.textContent =
        "Selected for this review. Your edits are still here.";
      variant.focus();
    });
    makeDefault.addEventListener("click", async () => {
      const id = variant.value;
      if (!canChoose() || isDefault(id) || !(await setDefault(id))) return;
      // The explicit default change supersedes the old checkbox. Keep the
      // original wording as the dirty baseline, including deliberate blanks.
      ui("default").checked = false;
      if (original)
        original = JSON.stringify({
          ...JSON.parse(original),
          makeDefault: false,
        });
      variants(id);
      showEffect();
      showActions(true);
      notice.textContent = "Default saved for new meetings.";
      variant.focus();
    });
    find("styles-open").addEventListener(
      "click",
      () => void opening({ id: find("meeting-style").value }),
    );
    list.addEventListener("change", () => {
      const p = get(list.value);
      if (!p || !confirmLeave()) {
        list.value = edit.id;
        return;
      }
      showItem(p, state.defaultId === p.id);
    });
    ui("new").addEventListener("click", () => {
      if (!confirmLeave()) return;
      showItem(P.blank(role(find("meeting-style").value)));
      ui("pick-recap").focus();
    });
    ui("copy").addEventListener("click", () => {
      if (!confirmLeave()) return;
      const copy = get(edit.id);
      showItem({ ...copy, id: P.blank().id, name: "" }, false, true, copy);
      ui("name").focus();
    });
    ui("reload").addEventListener("click", async () => {
      if (pending || !edit) return;
      const id = edit.id;
      const keep = dirty();
      const serial = ++openSerial;
      ui("reload").disabled = true;
      const ok = await load();
      if (!dialog.open || serial !== openSerial) return;
      ui("reload").disabled = false;
      if (!ok) {
        error.textContent =
          "Couldn’t read saved styles. Your edits are here. Retry or close without saving.";
        return;
      }
      if (keep || dirty()) {
        // Respect typing during a slow read. A stale style can only return as
        // a new copy, never as permission to overwrite another panel's save.
        hold(-1);
        restore();
      } else {
        const p =
          get(id) || get(state.defaultId) || state.items[0] || P.blank();
        showItem(p, state.defaultId === p.id);
        notice.textContent = "Saved styles reloaded.";
        ui("name").focus();
      }
    });
    ui("close").addEventListener("click", close);
    ui("remove").addEventListener("click", async () => {
      if (
        !edit ||
        !get(edit.id) ||
        !window.confirm(
          "Remove this style and unsaved edits? Project and series defaults using it will be cleared. Existing notes and approved drafts stay as they are.",
        )
      )
        return;
      if (await save({ type: "remove", id: edit.id })) {
        dialog.close();
        drop();
      }
    });
    form.addEventListener("input", ({ target }) => {
      if (target === variant) {
        if (alternative()) other.checked = true;
        else ui("after").checked = true;
        preview();
        return;
      }
      const position = P.sectionKinds.find(
        (kind) => target === positionInput(kind),
      );
      const sectionName = P.sectionKinds.some(
        (kind) => target === headingInput(kind),
      );
      if (target === ui("lead") || target === ui("base"))
        ui("position-status").textContent = "";
      if (position || sectionName) {
        if (position) moveSection(position);
        ui("after").checked = true;
        if (sectionName && useMeeting.checked) {
          clearTimeout(previewTimer);
          previewTimer = window.setTimeout(preview, 150);
        } else preview();
        return;
      }
      // Both panes are visible on wider screens. Editing always brings
      // the author's version back, even when changing a non-output field.
      if (other.checked && ui("fields").contains(target)) {
        ui("after").checked = true;
        preview();
      }
      if (
        !ui("starters").hidden &&
        starterFields.some((key) => target === ui(key))
      ) {
        touched.add(target);
        if (starter && target === ui("opening")) showStarter(starter);
      }
      if (target === ui("outline")) {
        editOutline();
        return;
      }
      if ([headings, spoken, language, instruction].includes(target)) {
        if (target === instruction) previousInstruction = null;
        describeBuilder();
        return;
      }
      if (target === ui("default")) {
        showEffect();
        return;
      }
      if ([list, ui("name")].includes(target)) return;
      // Large reviews recheck the evidence on each composition. Wait for a
      // short pause in typing, but switch formats and sources immediately.
      const wording = ui("email").contains(target);
      if (wording && ui("show-minutes").checked) return;
      if (wording || target === ui("lead") || target === ui("base"))
        ui("after").checked = true;
      if (useMeeting.checked && wording) {
        clearTimeout(previewTimer);
        previewTimer = window.setTimeout(preview, 150);
      } else preview();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!edit || pending || !available() || other.checked) return;
      const empty = missingInstruction();
      if (
        (empty || unapplied()) &&
        !window.confirm(
          empty
            ? "Save these preferences without an AI instruction? They won’t change your recap. Cancel to draft an instruction."
            : "The latest heading or language choices haven’t been applied. Save these choices and keep the instruction as written?",
        )
      ) {
        viewExample(false);
        ui("ai").open = true;
        (draft.disabled ? instruction : draft).focus();
        return;
      }
      const value = read();
      if (await save({ type: "save", ...value })) {
        const callback = reviewPick ? null : returnTo;
        dialog.close();
        drop();
        if (callback && available()) callback(value.item.id);
      }
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      drop();
      if (!held && observedRevision > state.revision && available())
        refresh?.();
    });
    function restore() {
      if (!held || !available()) return false;
      if (!dialog.open && document.querySelector("dialog[open]")) return false;
      const { item, makeDefault, revision } = held;
      const copy = ready && revision !== state.revision;
      showItem(
        copy ? { ...item, id: P.blank().id } : item,
        makeDefault && !copy,
        true,
      );
      resetBuilder(item.recipe, held.builder);
      if (held.fromSelection) markSelectedHeadings();
      held = null;
      notice.textContent = !ready
        ? "Your edit is held. Reload before saving."
        : copy
          ? "The saved list changed. Choose a new name to keep your edit as a separate style."
          : "Unsaved style restored. Check the current values before saving.";
      if (!dialog.open) dialog.showModal();
      ui("name").focus();
      if (copy) ui("name").select();
      return true;
    }
    async function resume() {
      await load();
      if (held) restore();
    }
    function clear() {
      if (dirty()) hold(state.revision);
      starterEpoch++;
      observedRevision = 0;
      epoch++;
      openSerial++;
      ready = false;
      state = P.initial();
      dialog.close();
      drop();
      busy(false);
      status.textContent = "";
    }
    return Object.freeze({
      open: opening,
      load,
      resume,
      clear,
      setDefault,
      setProject,
      setSeries,
      setAgenda,
      setStarter,
      observeRevision,
      starterOutline,
      agendaOn: (id) =>
        ready && !stale && state.agendaProjects?.includes(id) === true,
      agendaPrefix: (id) =>
        ready && !stale ? state.agendaPrefixes?.[id] || "" : "",
      agendaMatches: (id, title) =>
        ready && !stale && P.agendaMatches(state, id, title),
      seriesChoice: (id) =>
        ready && !stale ? state.agendaStyles?.[id] || "" : "",
      seriesStyle: (id, title) =>
        ready && !stale ? P.seriesStyle(state, id, title) : "",
      starter: () => (ready && !stale ? state.newNote || "" : ""),
      projectDefault: (id) =>
        ready && !stale ? state.projectDefaults?.[id] || "" : "",
      dirty: () => !!held || dirty(),
      items: () => state.items.slice(),
    });
  }
  root.MinutesPersonalStyleUI = Object.freeze({
    mount,
    role,
    choices,
    outlines,
    // Ready-to-write examples contain headings only. They never set a style,
    // edit a project or bring another meeting's content into this note.
    quickOutlines: Object.freeze(
      Object.fromEntries(
        starterIds.map((id) => [
          id,
          Object.freeze({
            name: starters[id].name,
            outline: starters[id].outline,
            builtIn: true,
          }),
        ]),
      ),
    ),
    get,
    spoken: (id) => get(id)?.recipe?.spoken || "",
    items: () => state.items.slice(),
  });
})(globalThis);
