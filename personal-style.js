/* Reusable writing preferences are private vault records. No meeting, task,
   participant, credential or per-provider data belongs in the catalog. */
(function (root) {
  "use strict";
  const presets = Object.freeze([
    "recap",
    "team",
    "client",
    "interview",
    "study",
    "one-on-one",
  ]);
  const first = Object.freeze({
    "": "Use the preset order",
    decision: "Decisions",
    action: "Commitments",
    question: "Questions",
    discussion: "Discussion",
    proposal: "Proposals",
    completed: "Completed work",
    negated: "Exceptions",
    register: "Selected project entries",
  });
  const limits = Object.freeze({
    name: 60,
    subject: 120,
    greeting: 100,
    opening: 420,
    closing: 420,
    outline: 2400,
    instruction: 1000,
  });
  const catalogKey = "personal-styles-1";
  const isPreset = (v) => typeof v === "string" && presets.includes(v);
  const fields = Object.keys(limits);
  const matches = (obj, expected) =>
    !!obj &&
    typeof obj === "object" &&
    !Array.isArray(obj) &&
    Object.keys(obj).length === expected.length &&
    expected.every((k) => Object.hasOwn(obj, k));
  function fail(
    message = "These styles could not be opened safely. Your saved settings are unchanged.",
  ) {
    throw Object.assign(new Error(message), {
      code: "invalid-style",
      retryable: false,
    });
  }
  const blank = (base = "recap") => ({
    id: "style-" + crypto.randomUUID(),
    base: isPreset(base) ? base : "recap",
    lead: "",
    name: "",
    subject: "",
    greeting: "",
    opening: "",
    closing: "",
    outline: "",
    instruction: "",
  });
  const initial = () => ({ version: 1, revision: 0, defaultId: "", items: [] });
  const single = new Set(["name", "subject", "greeting", "opening", "closing"]);
  const control = new Set([
    0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
    23, 24, 25, 26, 27, 28, 29, 30, 31, 127,
  ]);
  const sectionKinds = Object.freeze(Object.keys(first).filter(Boolean));
  const sectionLimit = 80;
  const languageLimit = 80;
  const agendaPrefixLimit = 120;
  function visibleLabel(value, limit) {
    return (
      typeof value === "string" &&
      value.length <= limit &&
      value === value.trim() &&
      !/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value) &&
      !!value.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim()
    );
  }
  function validAgendaPrefix(value) {
    return (
      visibleLabel(value, agendaPrefixLimit) &&
      !/[\p{Bidi_Control}\p{Noncharacter_Code_Point}\ufeff]/u.test(value)
    );
  }
  // Match the current title locally. Only the user's explicit prefix is saved.
  function agendaMatches(state, id, title) {
    if (
      !Array.isArray(state?.agendaProjects) ||
      !state.agendaProjects.includes(id)
    )
      return false;
    const prefix = state.agendaPrefixes?.[id];
    if (prefix === undefined) return true;
    const { fold } = root.MinutesContinuity;
    return (
      typeof title === "string" &&
      validAgendaPrefix(prefix) &&
      fold(title).startsWith(fold(prefix))
    );
  }
  // A project-wide agenda never supplies a series format. Damaged or stale
  // references must not select a format for the current meeting.
  function seriesStyle(state, id, title) {
    if (
      state?.version !== 7 ||
      typeof id !== "string" ||
      !Object.hasOwn(state.agendaStyles || {}, id)
    )
      return "";
    try {
      return agendaMatches(validate(state), id, title)
        ? state.agendaStyles[id]
        : "";
    } catch {
      return "";
    }
  }
  function validateRecipe(value) {
    if (
      !matches(value, ["spoken", "output", "headings"]) ||
      typeof value.headings !== "boolean" ||
      (!value.spoken && !value.output && !value.headings)
    )
      fail();
    for (const key of ["spoken", "output"]) {
      if (value[key] !== "" && !visibleLabel(value[key], languageLimit))
        fail(
          "Use a visible " + key + " language of 1–80 characters on one line.",
        );
    }
  }
  function validateLayout(value) {
    if (
      !matches(value, ["names", "order"]) ||
      !value.names ||
      typeof value.names !== "object" ||
      Array.isArray(value.names) ||
      !Array.isArray(value.order) ||
      (value.order.length &&
        (value.order.length !== sectionKinds.length ||
          !sectionKinds.every((k) => value.order.includes(k)))) ||
      (!value.order.length && !Object.keys(value.names).length)
    )
      fail();
    for (const [kind, title] of Object.entries(value.names)) {
      if (!sectionKinds.includes(kind) || !visibleLabel(title, sectionLimit))
        fail("Use a visible section name of 1–80 characters on one line.");
    }
  }
  function validateProfile(p) {
    const custom = !!p && Object.hasOwn(p, "layout");
    const recipe = !!p && Object.hasOwn(p, "recipe");
    if (
      !matches(p, [
        "id",
        "base",
        "lead",
        ...fields,
        ...(custom ? ["layout"] : []),
        ...(recipe ? ["recipe"] : []),
      ]) ||
      typeof p.id !== "string" ||
      !/^style-[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(p.id) ||
      !isPreset(p.base) ||
      typeof p.lead !== "string" ||
      !Object.hasOwn(first, p.lead)
    )
      fail();
    for (const key of fields) {
      const text = p[key];
      if (
        typeof text !== "string" ||
        text.length > limits[key] ||
        text !== text.trim() ||
        (single.has(key) && /[\r\n\u2028\u2029]/u.test(text)) ||
        /[\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text) ||
        Array.from(text).some((c) => control.has(c.codePointAt(0)))
      )
        fail("Check the length and characters in " + key + ".");
    }
    if (custom) validateLayout(p.layout);
    if (recipe) validateRecipe(p.recipe);
    if (!p.name) fail("Name this style before saving.");
    return p;
  }
  function validate(state) {
    if (
      ![1, 2, 3, 4, 5, 6, 7].includes(state?.version) ||
      !matches(state, [
        "version",
        "revision",
        "defaultId",
        "items",
        ...(state.version >= 4 ? ["projectDefaults"] : []),
        ...(state.version >= 5 ? ["newNote", "agendaProjects"] : []),
        ...(state.version >= 6 ? ["agendaPrefixes"] : []),
        ...(state.version === 7 ? ["agendaStyles"] : []),
      ]) ||
      !Number.isSafeInteger(state.revision) ||
      state.revision < 0 ||
      typeof state.defaultId !== "string" ||
      !Array.isArray(state.items)
    )
      fail();
    if (state.items.length > 24)
      fail("You can save 24 styles. Remove a style before creating another.");
    const ids = new Set(),
      names = new Set();
    for (const item of state.items) {
      validateProfile(item);
      if (state.version === 1 && item.layout) fail();
      if (state.version < 3 && item.recipe) fail();
      if (ids.has(item.id)) fail();
      ids.add(item.id);
      const name = item.name.normalize("NFC").toLowerCase();
      if (names.has(name))
        fail("That style name is taken. Choose another name.");
      names.add(name);
    }
    if (state.version === 3 && !state.items.some((item) => item.recipe)) fail();
    const known = (id) => ids.has(id) || isPreset(id);
    if (state.defaultId && !known(state.defaultId)) fail();
    if (state.version >= 5) {
      const { newNote, agendaProjects } = state;
      if (
        typeof newNote !== "string" ||
        (newNote &&
          !isPreset(newNote) &&
          !state.items.some((p) => p.id === newNote && p.outline)) ||
        !Array.isArray(agendaProjects) ||
        agendaProjects.length > 48 ||
        (!newNote && !agendaProjects.length) ||
        new Set(agendaProjects).size !== agendaProjects.length ||
        Array.from(agendaProjects).some(
          (id) => !root.MinutesContinuity.uuid(id),
        )
      )
        fail();
      if (state.version >= 6) {
        const prefixes = state.agendaPrefixes;
        if (
          !prefixes ||
          typeof prefixes !== "object" ||
          Array.isArray(prefixes)
        )
          fail();
        const entries = Object.entries(prefixes);
        if (!entries.length || entries.length > agendaProjects.length) fail();
        for (const [id, prefix] of entries)
          if (!agendaProjects.includes(id) || !validAgendaPrefix(prefix))
            fail();
        if (state.version === 7) {
          const styles = state.agendaStyles;
          if (!styles || typeof styles !== "object" || Array.isArray(styles))
            fail();
          const series = Object.entries(styles);
          if (!series.length || series.length > entries.length) fail();
          for (const [id, style] of series)
            if (!Object.hasOwn(prefixes, id) || !known(style)) fail();
        }
      }
    }
    if (state.version >= 4) {
      const links = state.projectDefaults;
      if (!links || typeof links !== "object" || Array.isArray(links)) fail();
      const entries = Object.entries(links);
      // The registry permits 48 projects. Store only opaque project IDs
      // and existing style IDs, never the meeting used to make a choice.
      if ((!entries.length && state.version === 4) || entries.length > 48)
        fail();
      for (const [projectId, id] of entries)
        if (!root.MinutesContinuity.uuid(projectId) || !known(id)) fail();
    }
    return state;
  }
  // Reading an older catalog never changes it. Once the last private link
  // goes away the catalog is readable by the earlier format again.
  function finish(next, links, series) {
    // Disabling an agenda and deleting its project both remove its scope.
    if (next.agendaPrefixes) {
      const retained = Object.entries(next.agendaPrefixes).filter(([id]) =>
        next.agendaProjects.includes(id),
      );
      if (retained.length) next.agendaPrefixes = Object.fromEntries(retained);
      else delete next.agendaPrefixes;
    }
    if (Object.keys(series).length) next.agendaStyles = series;
    else delete next.agendaStyles;
    if (next.newNote || next.agendaProjects?.length) {
      next.version = next.agendaStyles ? 7 : next.agendaPrefixes ? 6 : 5;
      next.projectDefaults = links;
      next.newNote ??= "";
      next.agendaProjects ??= [];
      return validate(next);
    }
    delete next.newNote;
    delete next.agendaProjects;
    if (Object.keys(links).length) {
      next.projectDefaults = links;
      next.version = 4;
    } else {
      delete next.projectDefaults;
      if (next.items.some((item) => item.recipe)) next.version = 3;
      else if (next.version >= 4)
        next.version = next.items.some((item) => item.layout) ? 2 : 1;
      else if (next.version === 3) next.version = 2;
    }
    return validate(next);
  }
  function validateProjectChange(change) {
    const C = root.MinutesContinuity;
    const agenda = change.type === "project-agenda";
    const scoped =
      change.type === "project-series" ||
      (agenda && change.enabled === true && Object.hasOwn(change, "prefix"));
    if (
      !matches(change, [
        "type",
        "projectId",
        agenda ? "enabled" : "id",
        ...(scoped ? ["prefix"] : []),
        "registryRevision",
        "directoryRevision",
        "sessionId",
        "startedAt",
      ]) ||
      !C.uuid(change.projectId) ||
      (agenda
        ? typeof change.enabled !== "boolean"
        : typeof change.id !== "string") ||
      !Number.isSafeInteger(change.registryRevision) ||
      change.registryRevision < 0 ||
      !C.time(change.directoryRevision) ||
      !C.text(change.sessionId, 512, true) ||
      !C.time(change.startedAt)
    )
      fail();
    if (scoped && !validAgendaPrefix(change.prefix))
      fail("Use a visible title prefix of 1–120 characters on one line.");
  }
  function update(state, change) {
    validate(state);
    const next = { ...state, revision: state.revision + 1 };
    const links = { ...state.projectDefaults };
    const series = { ...state.agendaStyles };
    if (change?.type === "default" && matches(change, ["type", "id"])) {
      if (!change.id) fail();
      next.defaultId = change.id;
    } else if (change?.type === "new-note" && matches(change, ["type", "id"])) {
      if (typeof change.id !== "string") fail();
      next.newNote = change.id;
    } else if (change?.type === "project-agenda") {
      validateProjectChange(change);
      const ids = new Set(state.agendaProjects || []);
      if (change.enabled) ids.add(change.projectId);
      else if (!ids.delete(change.projectId)) fail();
      next.agendaProjects = [...ids];
      if (change.enabled) {
        next.agendaPrefixes = { ...state.agendaPrefixes };
        if (Object.hasOwn(change, "prefix"))
          next.agendaPrefixes[change.projectId] = change.prefix;
        else delete next.agendaPrefixes[change.projectId];
      }
      // Title matching folds text. A saved choice belongs only to the exact
      // prefix the user saw, even when an edit would match the same titles.
      if (state.agendaPrefixes?.[change.projectId] !== change.prefix)
        delete series[change.projectId];
    } else if (
      change?.type === "project-default" ||
      change?.type === "project-series"
    ) {
      validateProjectChange(change);
      const scoped = change.type === "project-series";
      if (scoped && state.agendaPrefixes?.[change.projectId] !== change.prefix)
        fail();
      const choices = scoped ? series : links;
      if (change.id) choices[change.projectId] = change.id;
      else {
        if (!Object.hasOwn(choices, change.projectId)) fail();
        delete choices[change.projectId];
      }
    } else if (change?.type === "remove" && matches(change, ["type", "id"])) {
      const prior = state.items.find((p) => p.id === change.id);
      if (!prior) fail();
      next.items = state.items.filter((p) => p.id !== change.id);
      if (state.defaultId === change.id) next.defaultId = prior.base;
      if (state.newNote === change.id) next.newNote = "";
      for (const choices of [links, series])
        for (const [projectId, id] of Object.entries(choices))
          if (id === change.id) delete choices[projectId];
    } else if (
      change?.type === "save" &&
      matches(change, ["type", "item", "makeDefault"]) &&
      typeof change.makeDefault === "boolean"
    ) {
      const p = validateProfile(change.item);
      if (p.layout && next.version === 1) next.version = 2;
      next.items = state.items.some((x) => x.id === p.id)
        ? state.items.map((x) => (x.id === p.id ? p : x))
        : [...state.items, p];
      if (state.newNote === p.id && !p.outline) next.newNote = "";
      if (change.makeDefault) next.defaultId = p.id;
      else if (state.defaultId === p.id) next.defaultId = p.base;
    } else fail();
    return finish(next, links, series);
  }
  // Called only in the worker's existing serialized, revocable private queue.
  async function read(store, signal) {
    signal.throwIfAborted();
    const value = await store.read(catalogKey);
    signal.throwIfAborted();
    return value === null || value === undefined ? initial() : validate(value);
  }
  // Publish the cleanup with the registry deletion in a single transaction.
  // Restoring a project with the old UUID must not revive its preference.
  async function removeProjects(ids, store, signal) {
    const current = await read(store, signal);
    const links = { ...current.projectDefaults };
    const series = { ...current.agendaStyles };
    const agendas = current.agendaProjects || [];
    const retained = agendas.filter((id) => !ids.includes(id));
    if (
      retained.length === agendas.length &&
      !ids.some((id) => Object.hasOwn(links, id))
    )
      return {};
    for (const id of ids) {
      delete links[id];
      delete series[id];
    }
    return {
      [catalogKey]: finish(
        {
          ...current,
          revision: current.revision + 1,
          agendaProjects: retained,
        },
        links,
        series,
      ),
    };
  }
  async function handle(m, store, signal, verifyProject) {
    const current = await read(store, signal);
    signal.throwIfAborted();
    if (m.type === "live:styles-get") return current;
    if (m.type !== "live:styles-edit") fail();
    if (current.revision !== m.revision)
      throw Object.assign(
        new Error(
          "Styles changed in another panel. Reload before saving again.",
        ),
        { code: "style-conflict", retryable: false },
      );
    if (
      m.change?.type === "project-default" ||
      m.change?.type === "project-agenda" ||
      m.change?.type === "project-series"
    ) {
      // Validate the envelope before reading membership. A moved record
      // must not be reported as a bad style or silently unlinked.
      validateProjectChange(m.change);
      if (typeof verifyProject !== "function") fail();
      await verifyProject(m.change);
      signal.throwIfAborted();
    }
    const next = update(current, m.change);
    await store.write({ [catalogKey]: next }, signal);
    signal.throwIfAborted();
    return next;
  }
  root.MinutesPersonalStyle = Object.freeze({
    presets,
    isPreset,
    first,
    sectionKinds,
    sectionLimit,
    languageLimit,
    agendaPrefixLimit,
    validAgendaPrefix,
    agendaMatches,
    seriesStyle,
    limits,
    blank,
    initial,
    validate,
    validateProfile,
    validateRecipe,
    update,
    removeProjects,
    handle,
  });
})(globalThis);
