/* Version 1 project vocabulary. Only explicitly saved profiles enter the
 * private registry. The current selection, file and pending review are local
 * to this panel and are never persisted. Loading this script performs no I/O. */
(function (root) {
  "use strict";
  const templates = {
    custom: ["Project terms", []],
    permitting: [
      "Environmental permitting",
      [
        "CEQA",
        "NEPA",
        "EIR",
        "EIS",
        "IS/MND",
        "Notice of Determination",
        "mitigation monitoring",
      ],
    ],
    biology: [
      "Biological resources",
      [
        "USFWS",
        "CDFW",
        "CESA",
        "Gopherus agassizii",
        "burrowing owl",
        "incidental take permit",
      ],
    ],
    cultural: [
      "Cultural resources",
      [
        "SHPO",
        "THPO",
        "AB 52",
        "Section 106",
        "tribal cultural resources",
        "archaeological survey",
      ],
    ],
    water: [
      "Water and stormwater",
      ["SWPPP", "NPDES", "RWQCB", "SWRCB", "BMP", "TMDL", "hydromodification"],
    ],
    remediation: [
      "Remediation",
      [
        "PFAS",
        "PFOA",
        "PFOS",
        "DTSC",
        "VOC",
        "groundwater plume",
        "bioremediation",
      ],
    ],
    energy: [
      "Renewable energy",
      [
        "BESS",
        "CAISO",
        "photovoltaic",
        "interconnection",
        "inverter",
        "repowering",
      ],
    ],
    construction: [
      "Construction",
      [
        "EPC",
        "RFI",
        "submittal",
        "change order",
        "grading permit",
        "right-of-way",
      ],
    ],
  };
  const keys = Object.keys(templates);
  // These are ideas for individual spellings, never registry keys or defaults.
  // They remain separate from the fixed v1 profiles, even on export.
  /** @type {[string, string, string[]][]} */
  const libraries = [
    [
      "team",
      "Team planning",
      [
        "OKR",
        "KPI",
        "QBR",
        "RACI",
        "DRI",
        "one-on-one",
        "stand-up",
        "retrospective",
        "timebox",
        "cross-functional",
      ],
    ],
    [
      "sales",
      "Sales & partnerships",
      [
        "B2B",
        "CRM",
        "ICP",
        "MQL",
        "SQL",
        "RFP",
        "SOW",
        "ARR",
        "upsell",
        "proof of concept",
      ],
    ],
    [
      "support",
      "Customer support",
      [
        "CSAT",
        "NPS",
        "SLA",
        "FAQ",
        "first response time",
        "triage",
        "escalation",
        "knowledge base",
        "onboarding",
        "follow-up",
      ],
    ],
    [
      "product",
      "Product & design",
      [
        "UX",
        "UI",
        "MVP",
        "PRD",
        "Figma",
        "wireframe",
        "design system",
        "usability testing",
        "A/B test",
        "product-market fit",
      ],
    ],
    [
      "tech",
      "Software & IT",
      [
        "API",
        "CI/CD",
        "GitHub",
        "TypeScript",
        "PostgreSQL",
        "Kubernetes",
        "OAuth",
        "SSO",
        "DevOps",
        "pull request",
      ],
    ],
    [
      "education",
      "Teaching & learning",
      [
        "LMS",
        "STEM",
        "STEAM",
        "IEP",
        "504 plan",
        "ESL",
        "rubric",
        "lesson plan",
        "formative assessment",
        "office hours",
      ],
    ],
    [
      "people",
      "Hiring & HR",
      [
        "HRIS",
        "ATS",
        "FTE",
        "PTO",
        "onboarding",
        "offboarding",
        "phone screen",
        "panel interview",
        "career ladder",
        "pay band",
      ],
    ],
    [
      "finance",
      "Finance & operations",
      [
        "P&L",
        "EBITDA",
        "CapEx",
        "OpEx",
        "COGS",
        "ROI",
        "YoY",
        "QoQ",
        "cash flow",
        "break-even",
      ],
    ],
    [
      "media",
      "Marketing & media",
      [
        "SEO",
        "SEM",
        "CTR",
        "CTA",
        "CPC",
        "ROAS",
        "UTM",
        "brand lift",
        "go-to-market",
        "storyboard",
      ],
    ],
    [
      "community",
      "Community & nonprofits",
      [
        "NGO",
        "PTA",
        "RSVP",
        "bylaws",
        "quorum",
        "town hall",
        "motion to adjourn",
        "fundraising",
        "grant proposal",
        "volunteer coordinator",
      ],
    ],
  ];
  const MAX_TERMS = 128;
  const SPEECH_LIMIT = 100;
  const MAX_LINES = 256;
  const MAX_BYTES = 512 * 1024;
  const MAX_PROJECTS = 48;
  const entry = (word, variants = [], pronunciation = "") => ({
    word,
    variants,
    pronunciation,
  });
  const fold = (value) => value.normalize("NFC").toLowerCase();
  const bytes = (text) => new TextEncoder().encode(text).length;
  class InputError extends Error {}
  function check(ok, message = "Invalid dictionary format.") {
    if (!ok) throw new InputError(message);
  }
  function shape(value, fields) {
    return (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === fields.length &&
      fields.every((k) => Object.hasOwn(value, k))
    );
  }
  function validWord(s) {
    return (
      typeof s === "string" &&
      s.length > 0 &&
      s.length <= 64 &&
      s.trim() === s &&
      /[\p{L}\p{N}]/u.test(s) &&
      !/[<>|\p{C}\p{Zl}\p{Zp}]/u.test(s)
    );
  }
  function validEntry(e) {
    return (
      shape(e, ["word", "variants", "pronunciation"]) &&
      validWord(e.word) &&
      (e.pronunciation === "" || validWord(e.pronunciation)) &&
      Array.isArray(e.variants) &&
      e.variants.length <= 8 &&
      e.variants.every(validWord) &&
      new Set(e.variants).size === e.variants.length
    );
  }
  function validateProfile(entries) {
    check(
      Array.isArray(entries) && entries.length <= MAX_TERMS,
      "Each profile can hold up to 128 terms.",
    );
    check(
      entries.every(validEntry),
      "Use 1–64 characters per term and up to eight distinct variants. Leave out angle brackets, vertical bars and control characters.",
    );
    check(
      new Set(entries.map((e) => fold(e.word))).size === entries.length,
      "That spelling already exists. Select the term to edit it.",
    );
  }
  function readDictionary(json) {
    const data = JSON.parse(json);
    check(
      shape(data, ["format", "version", "entries"]) &&
        data.format === "minutes-dictionary" &&
        data.version === 1,
    );
    validateProfile(data.entries);
    return data.entries;
  }
  function dictionary(entries) {
    validateProfile(entries);
    return JSON.stringify(
      { format: "minutes-dictionary", version: 1, entries },
      null,
      2,
    );
  }

  // Refuse unknown versions, unexpected fields, invalid IDs and duplicate
  // scopes. Do not silently normalize or replace an unreadable registry.
  function validateRegistry(data) {
    check(
      shape(data, ["version", "revision", "projects"]) &&
        data.version === 1 &&
        Number.isSafeInteger(data.revision) &&
        data.revision >= 0 &&
        Array.isArray(data.projects),
    );
    check(
      data.projects.length <= MAX_PROJECTS,
      "You can save up to 48 projects.",
    );
    const ids = new Set(),
      names = new Set();
    for (const p of data.projects) {
      check(
        shape(p, ["id", "name", "enabled", "profiles"]) &&
          typeof p.id === "string" &&
          /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(p.id) &&
          !ids.has(p.id),
      );
      check(
        validWord(p.name) && !names.has(fold(p.name)),
        "Choose a unique project name of 1–64 characters.",
      );
      ids.add(p.id);
      names.add(fold(p.name));
      check(
        Array.isArray(p.enabled) &&
          p.enabled.length <= keys.length &&
          p.enabled.every((k) => keys.includes(k)) &&
          new Set(p.enabled).size === p.enabled.length,
      );
      check(
        p.profiles &&
          typeof p.profiles === "object" &&
          !Array.isArray(p.profiles),
      );
      for (const [key, list] of Object.entries(p.profiles)) {
        check(keys.includes(key));
        validateProfile(list);
      }
    }
    check(
      bytes(JSON.stringify(data)) <= MAX_BYTES,
      "Project storage is full. Export and remove unused terms first.",
    );
    return data;
  }
  function entriesFor(p, key) {
    return p.profiles[key] ?? templates[key][1].map((word) => entry(word));
  }
  function active(p) {
    return keys
      .filter((key) => p.enabled.includes(key))
      .flatMap((key) => entriesFor(p, key));
  }
  function snapshot(p) {
    const words = new Map();
    if (p)
      for (const { word } of active(p))
        if (!words.has(fold(word))) words.set(fold(word), word);
    return {
      id: p?.id ?? "",
      name: p?.name ?? "",
      terms: Array.from(words.values()),
    };
  }

  // Never truncate a pasted name or silently turn a paragraph into terms.
  // Preserve the first capitalization and keep aliases on saved entries intact.
  function prepare(list, existing) {
    const saved = new Set(existing.map((e) => fold(e.word)));
    const seen = new Set();
    const items = [];
    let duplicates = 0,
      skipped = 0;
    for (const e of list) {
      if (!validEntry(e) || saved.has(fold(e.word))) {
        skipped++;
        continue;
      }
      const key = fold(e.word);
      if (seen.has(key)) {
        duplicates++;
        continue;
      }
      seen.add(key);
      items.push(e);
    }
    return { items, skipped, duplicates };
  }

  function pasted(text) {
    const limit =
      "Use up to 256 words or phrases, one per line, and 32,768 characters in total.";
    check(text.length <= 32768, limit);
    const lines = text.split(/\r\n?|\n/);
    const items = [],
      invalid = [];
    lines.forEach((line, i) => {
      const word = line.trim();
      if (!word) return;
      check(items.length + invalid.length < MAX_LINES, limit);
      if (validWord(word)) items.push(entry(word));
      else invalid.push(i + 1);
    });
    const warning = invalid.length
      ? "Skipped line" +
        (invalid.length === 1 ? " " : "s ") +
        invalid.slice(0, 8).join(", ") +
        (invalid.length > 8 ? " and " + (invalid.length - 8) + " more" : "") +
        ". Use 1–64 characters including a letter or number. Leave out angle brackets, vertical bars and control characters."
      : "";
    return { items, warning };
  }

  // The local file worker returns only valid candidates and line numbers,
  // never the original text, invalid lines or a filename.
  function readWordList(text) {
    try {
      const { items, warning } = pasted(text);
      if (!items.length && !warning)
        return { error: "This list is blank. Put one term on each line." };
      return { entries: items, warning };
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      return { error: error.message };
    }
  }

  // Count the exact UTF-8 envelope once per review. Include the next revision
  // and a new profile's property name, even for a formerly implicit template.
  function profileBytesLeft(registry, project, key) {
    const envelope = {
      ...registry,
      revision: registry.revision + 1,
      projects: registry.projects.map((p) =>
        p === project ? { ...p, profiles: { ...p.profiles, [key]: [] } } : p,
      ),
    };
    return MAX_BYTES - bytes(JSON.stringify(envelope)) + 2; // Empty [] above.
  }
  // One-way bridge from a meeting's existing local glossary. No automatic
  // replacements in either transcript. Review the aliases with the spelling.
  function fromGlossary(glossary) {
    const entries = new Map();
    let skipped = 0;
    for (const { term, replacement } of glossary) {
      if (!validWord(term) || !validWord(replacement)) {
        skipped++;
        continue;
      }
      const key = fold(replacement);
      if (!entries.has(key) && entries.size >= MAX_TERMS) {
        skipped++;
        continue;
      }
      const next = entries.get(key) ?? entry(replacement);
      if (next.word !== replacement || next.variants.length >= 8) {
        skipped++;
        continue;
      }
      if (term !== replacement && !next.variants.includes(term))
        next.variants.push(term);
      entries.set(key, next);
    }
    return { entries: Array.from(entries.values()), skipped };
  }

  function mount({
    host,
    request,
    onChange = (_project) => {},
    getGlossary = () => [],
  }) {
    let registry,
      selected = "",
      editing = "custom";
    let generation = 0,
      pending,
      reader,
      reviewPersonalList,
      editor,
      message,
      controls,
      drafts = {};
    const project = () => registry?.projects.find((p) => p.id === selected);
    const current = () => snapshot(project());
    function stopReader() {
      if (!reader) return;
      clearTimeout(reader.timer);
      reader.worker.terminate();
      reader = null;
    }
    function reset() {
      generation++;
      stopReader();
      drafts = {};
      registry =
        pending =
        editor =
        controls =
        message =
        reviewPersonalList =
          null;
      selected = "";
      editing = "custom";
      host.replaceChildren();
    }
    function clear() {
      reset();
      onChange(current());
    }
    function select(id) {
      if (!registry) return false;
      const found = registry.projects.some((p) => p.id === id);
      selected = found ? id : "";
      editing = "custom";
      stopReader();
      draw();
      onChange(current());
      return found || id === "";
    }
    async function load() {
      const prior = selected;
      reset();
      if (prior) onChange(current());
      const stamp = generation;
      try {
        const saved = await request("projects:get", {});
        if (stamp !== generation) return false;
        registry = validateRegistry(
          saved === null
            ? { version: 1, revision: 0, projects: [] }
            : structuredClone(saved),
        );
        draw();
      } catch {
        if (stamp !== generation) return false;
        reset();
        const notice = node(
          "p",
          "Project vocabulary unavailable. Unlock the vault and try again.",
        );
        notice.setAttribute("role", "alert");
        host.append(notice, button("Retry loading projects", load));
      }
      onChange(current());
      return !!registry;
    }
    function say(text, error = false) {
      message.textContent = text;
      message.classList.toggle("lp-error", error);
      if (error) message.focus();
    }
    // Vault/meeting switches always clear everything. In-panel changes give
    // the user a chance to keep work in another open part of the editor.
    function leave(parts) {
      return (
        !parts.some((part) => drafts[part]?.()) ||
        confirm(
          "Discard unsaved vocabulary edits and selections affected by this change?",
        )
      );
    }
    // The worker rechecks revision and vault access atomically. Recheck locally
    // before a write too, and never retry an unconfirmed save automatically.
    async function save(update, success, nextId = selected, source = "") {
      if (!registry || pending) return false;
      if (!leave(Object.keys(drafts).filter((part) => part !== source)))
        return false;
      const original = registry,
        id = selected,
        before = controls,
        focus = focusKey();
      pending = original;
      controls.disabled = true;
      let value;
      let completed = false;
      try {
        value = structuredClone(original);
        update(
          value,
          value.projects.find((p) => p.id === id),
        );
        value.revision++;
        validateRegistry(value);
        const saved = await request("projects:get", {});
        if (registry !== original || before !== controls) return false;
        check(
          (saved === null ? 0 : saved.revision) === original.revision,
          "Projects changed in another panel. Choose Reload projects before editing again.",
        );
        await request("projects:save", { value });
        if (registry !== original) return false;
        registry = value;
        completed = true;
      } catch (error) {
        if (registry === original && before === controls)
          say(
            error instanceof InputError
              ? error.message
              : "Project save unconfirmed. Choose Reload projects to check before retrying.",
            true,
          );
      } finally {
        if (pending === original) {
          pending = null;
          controls.disabled = false;
        }
      }
      if (completed) {
        const same = before === controls;
        if (same) selected = nextId;
        if (!project()) selected = "";
        if (id !== selected) editing = "custom";
        draw(same && editor?.open, same && focus);
        if (same) say(success);
        onChange(current());
      }
      return completed;
    }

    async function remember(term, replacement, expectedId = selected) {
      if (
        !project() ||
        selected !== expectedId ||
        !validWord(term) ||
        !validWord(replacement)
      )
        return false;
      return save((_data, p) => {
        const list = entriesFor(p, "custom");
        const item = list.find((e) => fold(e.word) === fold(replacement));
        check(
          !item || item.word === replacement,
          "Edit the existing term to change its capitalization.",
        );
        const next = item ?? entry(replacement);
        if (!next.variants.includes(term) && term !== replacement)
          next.variants.push(term);
        if (!item) list.unshift(next);
        p.profiles.custom = list;
      }, "Correction saved to this project’s terms.");
    }

    // An excerpt from Findings is only a draft. Reuse the normal dictionary
    // editor, including its revision check and explicit Save term action.
    function stageTerm(id, alias, word) {
      const p = project();
      if (
        !p ||
        selected !== id ||
        unfinished() ||
        !validWord(word) ||
        (alias && !validWord(alias)) ||
        !editor ||
        !host.contains(editor)
      )
        return false;
      const entries = entriesFor(p, "custom");
      const index = entries.findIndex((item) => fold(item.word) === fold(word));
      editing = "custom";
      editor.open = true;
      editProfile(p, index, { alias, word });
      return true;
    }
    function unfinished() {
      return (
        !!pending ||
        !!reader ||
        !!controls?.querySelector('[data-lp="name"]')?.value.trim() ||
        Object.values(drafts).some((test) => test())
      );
    }

    function suggest(text, id) {
      const p = project();
      if (!p || p.id !== id || typeof text !== "string" || text.length > 4000)
        return [];
      const matches = [];
      const lower = text.toLowerCase();
      for (const { word, variants, pronunciation } of active(p)) {
        for (const alias of [...variants, pronunciation]) {
          if (!alias || !lower.includes(alias.toLowerCase())) continue;
          const escaped = alias.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
          const match = new RegExp(
            "(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])",
            "iu",
          ).exec(text);
          if (match && match[0] !== word) {
            matches.push({ term: match[0], replacement: word });
            break;
          }
        }
        if (matches.length >= 12) break;
      }
      return matches;
    }

    // All file and vault content is rendered as text. Button handlers from a
    // detached scope cannot act on the newly selected project.
    function node(tag, text = "") {
      const element = document.createElement(tag);
      if (text) element.textContent = text;
      return element;
    }
    function button(text, action) {
      const b = node("button", text);
      b.type = "button";
      b.className = "button button-quiet";
      b.addEventListener("click", () => {
        if (host.contains(b) && !pending && !b.disabled) return action();
      });
      return b;
    }
    function mark(element, key) {
      element.setAttribute("data-lp", key);
      return element;
    }
    function row(...children) {
      const box = node("div");
      box.className = "lp-row";
      box.append(...children);
      return box;
    }
    function label(text, input) {
      const tag = node("label", text);
      tag.append(input);
      return tag;
    }
    function input() {
      const field = node("input");
      field.type = "text";
      field.maxLength = 64;
      field.autocomplete = "off";
      field.spellcheck = false;
      return field;
    }
    function option(value, text) {
      const item = node("option", text);
      item.value = value;
      return item;
    }
    function checkbox(text, checked) {
      const box = node("input");
      box.type = "checkbox";
      box.checked = checked;
      const tag = node("label");
      tag.className = "lp-checkbox";
      const caption = node("span", text);
      caption.dir = "auto";
      tag.append(box, caption);
      return { box, tag };
    }
    function group(title) {
      const details = node("details");
      details.append(node("summary", title));
      return details;
    }
    function focusKey() {
      return (
        host.contains(document.activeElement) &&
        document.activeElement.getAttribute("data-lp")
      );
    }
    function draw(openEditor = false, focused = focusKey()) {
      stopReader();
      drafts = {};
      const p = project();
      editor = reviewPersonalList = null;
      controls = node("fieldset");
      controls.disabled = !!pending;
      controls.className = "lp-fields";
      controls.append(node("legend", "Your vocabulary"));
      message = node("p");
      message.setAttribute("role", "status");
      message.tabIndex = -1;
      message.className = "lp-status";
      const selector = node("select");
      selector.setAttribute("data-lp", "selector");
      selector.append(option("", "No project"));
      for (const item of registry.projects)
        selector.append(option(item.id, item.name));
      selector.value = selected;
      selector.addEventListener("change", () => {
        if (!host.contains(selector) || pending) return;
        if (leave(Object.keys(drafts))) select(selector.value);
        else selector.value = selected;
      });
      controls.append(
        label("Vocabulary source", selector),
        node(
          "p",
          "Choosing a project here doesn’t assign this meeting. Saving words sends nothing.",
        ),
      );
      const manage = group(p ? "Manage projects" : "Create a project");
      manage.open = !p && !registry.projects.length;
      const name = input();
      name.setAttribute("data-lp", "name");
      if (!p) {
        name.placeholder = "My vocabulary";
        manage.append(
          node(
            "p",
            "Leave the name blank to create “My vocabulary”, or name a list for your team, class or client.",
          ),
        );
      }
      manage.append(label("Project name", name));
      const useTerms = checkbox(
        "Use personal terms as hints in the new project",
        true,
      );
      mark(useTerms.box, "create-hints");
      manage.append(useTerms.tag);
      const create = button("Create project", () => {
        const id = crypto.randomUUID();
        return save(
          (data) =>
            data.projects.push({
              id,
              name: name.value.trim() || (p ? "" : "My vocabulary"),
              enabled: useTerms.box.checked ? ["custom"] : [],
              profiles: {},
            }),
          "Project created.",
          id,
        );
      });
      const buttons = row(mark(create, "create"));
      if (p) {
        const remove = button("Delete project", () => {
          if (
            confirm(
              "Delete “" +
                p.name +
                "” and its saved vocabulary from the vault? You won’t be able to reopen revisions linked to this project. Rename it to keep access.",
            )
          )
            return save(
              (data) => {
                data.projects = data.projects.filter(
                  (item) => item.id !== p.id,
                );
              },
              "Project deleted.",
              "",
            );
        });
        buttons.append(
          button("Rename selected", () =>
            save((_data, draft) => {
              draft.name = name.value.trim();
            }, "Project renamed."),
          ),
          remove,
        );
      }
      buttons.append(
        button("Reload projects", () => {
          if (
            confirm(
              "Reload the saved project list? This clears the current project selection, unsaved fields and file suggestions.",
            )
          )
            return load();
        }),
      );
      manage.append(buttons);
      if (p) {
        controls.append(personal(p));
        editor = group("Edit or import a dictionary");
        editor.open = !!openEditor;
        controls.append(editor, recognition(p, focused));
        editProfile(p);
      }
      controls.append(manage);
      host.replaceChildren(controls, message);
      if (focused === "create" || focused === "add-selected") focused = "batch";
      if (["put", "remove", "prioritize", "import"].includes(focused))
        focused = "item";
      if (focused)
        (
          controls.querySelector('[data-lp="' + focused + '"]') ?? selector
        ).focus();
    }
    function toggleProfile(p, key) {
      const { box, tag } = checkbox(
        key === "custom"
          ? "Use my words as recognition hints"
          : templates[key][0] + " (" + entriesFor(p, key).length + ")",
        p.enabled.includes(key),
      );
      mark(box, "profile-" + key);
      box.addEventListener("change", async () => {
        if (!host.contains(box) || pending) return;
        const ok = await save((_data, draft) => {
          draft.enabled = keys.filter((k) =>
            k === key ? box.checked : draft.enabled.includes(k),
          );
          if (box.checked) draft.profiles[key] ??= entriesFor(p, key);
        }, "Active profiles saved.");
        if (!ok) box.checked = p.enabled.includes(key);
      });
      return tag;
    }
    function recognition(p, focused) {
      const words = snapshot(p).terms;
      const hints = words.slice(0, SPEECH_LIMIT);
      const section = group("Recognition hints (" + hints.length + " of 100)");
      const specialist = keys.filter((key) => key !== "custom");
      const enabled = specialist.filter((key) => p.enabled.includes(key));
      const profiles = group("Specialist profiles · " + enabled.length + " on");
      profiles.append(
        node("p", "Optional industry terms. Edit any list in the dictionary."),
      );
      for (const key of specialist) profiles.append(toggleProfile(p, key));
      profiles.open = section.open =
        !!focused &&
        focused.startsWith("profile-") &&
        focused !== "profile-custom";
      section.append(
        node(
          "p",
          "Speech can use the first 100 unique spellings after separate approval. Your words come first. Check the final preview before sharing.",
        ),
        profiles,
        wordList("In the speech preview", hints),
      );
      if (words.length > SPEECH_LIMIT) {
        section.append(
          wordList("Outside the speech preview", words.slice(SPEECH_LIMIT)),
          node(
            "p",
            "To give a word priority, choose it in the dictionary and move it to the front of its profile.",
          ),
        );
      }
      return section;
    }
    function wordList(title, words) {
      const box = node("div");
      const text = node("div", words.join(" · ") || "No terms selected.");
      text.dir = "auto";
      text.className = "lp-word-list";
      if (words.length) {
        text.tabIndex = 0;
        text.setAttribute("role", "region");
        text.setAttribute("aria-label", title);
      }
      box.append(node("strong", title + " · " + words.length), text);
      return box;
    }
    function personal(p) {
      const section = node("div");
      section.className = "lp-personal";
      const saved = entriesFor(p, "custom");
      const heading = row(
        node("strong", "Your words"),
        node("span", saved.length + " of " + MAX_TERMS + " saved"),
      );
      heading.className += " lp-heading";
      section.append(heading);
      if (saved.length) {
        const quick = row();
        quick.className += " lp-quick";
        function openEntry(index) {
          if (!leave(["edit", "import"])) return;
          editing = "custom";
          editor.open = true;
          editProfile(p, index);
        }
        saved.slice(0, 3).forEach(({ word }, i) => {
          const edit = mark(
            button(word, () => openEntry(i)),
            "edit-" + i,
          );
          edit.dir = "auto";
          edit.setAttribute("aria-label", "Edit " + word);
          quick.append(edit);
        });
        if (saved.length > 3)
          quick.append(
            mark(
              button("Find all " + saved.length, () => openEntry(-1)),
              "find",
            ),
          );
        section.append(quick);
      }
      section.append(toggleProfile(p, "custom"));
      if (saved.length === MAX_TERMS) {
        section.append(
          node(
            "p",
            "This list is full. Remove a word in the dictionary to make room.",
          ),
        );
        return section;
      }
      const batch = mark(node("textarea"), "batch");
      batch.rows = 3;
      batch.autocomplete = "off";
      batch.spellcheck = false;
      batch.dir = "auto";
      batch.placeholder = "Sofía\nعود\n琵琶";
      const library = mark(node("select"), "library");
      library.append(option("", "No starter list"));
      for (const [value, title] of libraries)
        library.append(option(value, title));
      const notice = mark(node("p"), "batch-status");
      notice.setAttribute("role", "status");
      const review = node("div");
      review.className = "lp-review";
      let reviewedSource;
      const discard = mark(
        button("Clear draft", () => {
          batch.value = library.value = "";
          clearReview();
          batch.focus();
        }),
        "discard",
      );
      drafts.batch = () => !!batch.value.trim();
      function clearReview() {
        reviewedSource = null;
        review.replaceChildren();
        drafts.batch = () => !!batch.value.trim();
        notice.textContent = "";
        discard.hidden = !batch.value && !library.value;
      }
      function preview() {
        if (!host.contains(batch) || pending) return;
        if (review.children.length && reviewedSource?.()) {
          notice.focus();
          return;
        }
        clearReview();
        const raw = batch.value,
          source = library.value;
        const starter = libraries.find(([id]) => id === source);
        try {
          const { items, warning } = pasted(raw);
          if (starter) items.push(...starter[2].map((word) => entry(word)));
          if (!items.length && !warning) {
            notice.textContent =
              "Enter a name, acronym or phrase, or choose a starter list.";
            return;
          }
          reviewedSource = () =>
            batch.value === raw && library.value === source;
          reviewEntries({
            p,
            key: "custom",
            list: items,
            notice,
            review,
            warning,
            currentSource: reviewedSource,
          });
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          notice.textContent = error.message;
        }
      }
      discard.hidden = true;
      notice.tabIndex = -1;
      batch.addEventListener("input", () => {
        if (!host.contains(batch) || pending) return;
        const reviewed = !!review.children.length;
        clearReview();
        if (reviewed)
          notice.textContent = "Words changed. Review your selection again.";
      });
      library.addEventListener("change", preview);
      // A list selected here always belongs to Your words. Wait until a
      // file was actually chosen before asking to leave another profile.
      const list = mark(node("input"), "personal-list");
      list.type = "file";
      list.accept = ".txt";
      list.hidden = true;
      const openList = mark(
        button("Open TXT list", () => list.click()),
        "open-list",
      );
      list.addEventListener("change", () => {
        const file = list.files[0];
        list.value = "";
        if (!file || !host.contains(list) || pending || project() !== p) return;
        if (editing !== "custom") {
          if (!leave(["edit", "import"])) return;
          editing = "custom";
          editProfile(p);
        }
        reviewPersonalList?.(file);
      });
      section.append(
        label("Names or phrases, one per line", batch),
        label("Starter library (optional)", library),
        list,
        row(
          mark(button("Review words", preview), "preview"),
          openList,
          discard,
        ),
        notice,
        review,
      );
      return section;
    }

    // All sources share the same explicit, unchecked review. Quick additions
    // append so they cannot displace an existing personal spelling. File and
    // glossary imports keep their original, front-of-profile ordering.
    function reviewEntries({
      p,
      key,
      list,
      notice,
      review,
      warning = "",
      currentSource = null,
    }) {
      const quick = !!currentSource;
      const existing = entriesFor(p, key);
      const room = MAX_TERMS - existing.length;
      const scope =
        p.name + " · " + (key === "custom" ? "Your words" : templates[key][0]);
      const { items, skipped, duplicates } = prepare(list, existing);
      notice.textContent = [
        items.length ? "Choose words for " + scope + "." : "No new terms.",
        skipped ? skipped + " existing or invalid entries skipped." : "",
        duplicates ? duplicates + " repeated. First spelling kept." : "",
        warning,
      ]
        .filter(Boolean)
        .join(" ");
      review.replaceChildren();
      if (!items.length) return false;
      if (!room) {
        notice.textContent +=
          " This profile is full. Remove terms to make room.";
        return false;
      }
      const rows = mark(node("div"), quick ? "choices" : "import-choices");
      rows.className = "lp-options";
      rows.setAttribute("role", "group");
      rows.setAttribute("aria-label", "Suggested vocabulary for " + scope);
      const status = mark(node("p"), quick ? "selection" : "import-selection");
      status.setAttribute("role", "status");
      status.tabIndex = -1;
      const impact = mark(
        group("Review speech changes"),
        quick ? "impact" : "import-impact",
      );
      const byteLimit = profileBytesLeft(registry, p, key);
      const enabled = p.enabled.includes(key);
      const activeTerms = snapshot(p).terms;
      const before = activeTerms.slice(0, SPEECH_LIMIT);
      const merge = (picked) =>
        quick ? [...existing, ...picked] : [...picked, ...existing];
      const saveChosen = mark(
        button(quick ? "Add selected words" : "Save selected terms", () => {
          if (project() !== p || (!quick && editing !== key)) return;
          if (quick && !currentSource()) {
            review.replaceChildren();
            notice.textContent = "Words changed. Review your selection again.";
            return;
          }
          const picked = chosen();
          if (!picked.length || picked.length > room) return;
          return save(
            (_data, draft) => {
              draft.profiles[key] = merge(picked);
            },
            "Saved " +
              picked.length +
              (picked.length === 1 ? " word to " : " words to ") +
              scope +
              "." +
              (enabled ? "" : " Hints for this list are still off."),
            p.id,
            quick ? "batch" : "import",
          );
        }),
        quick ? "add-selected" : "import",
      );
      saveChosen.className = "button button-primary";
      saveChosen.disabled = true;
      const activeWords = new Set(activeTerms.map(fold));
      const boxes = items.map((e) => {
        const text = [
          e.word,
          e.variants.length ? "Also heard as " + e.variants.join(", ") : "",
          e.pronunciation ? "Pronounced " + e.pronunciation : "",
          activeWords.has(fold(e.word))
            ? "Already in another active profile"
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const { tag, box } = checkbox(text, false);
        box.addEventListener("change", refresh);
        rows.append(tag);
        return box;
      });
      const chosen = () => items.filter((_e, i) => boxes[i].checked);
      const hasPick = () =>
        review.contains(rows) && boxes.some((box) => box.checked);
      if (!quick) drafts.import = hasPick;
      else {
        const hasTypedWords = drafts.batch;
        drafts.batch = () => hasTypedWords() || hasPick();
      }
      const all = mark(
        button(
          items.length > room ? "Select first " + room : "Select all",
          () => {
            boxes.forEach((box, i) => {
              box.checked = i < room;
            });
            refresh();
          },
        ),
        quick ? "all" : "import-all",
      );
      const none = mark(
        button("Clear selection", () => {
          for (const box of boxes) box.checked = false;
          refresh();
        }),
        quick ? "none" : "import-none",
      );
      function refresh() {
        if (!host.contains(rows) || pending) return;
        const picked = chosen();
        const count = picked.length;
        const over = count > room;
        const merged = merge(picked);
        const full = count > 0 && bytes(JSON.stringify(merged)) > byteLimit;
        saveChosen.disabled = !count || over || full;
        none.disabled = !count;
        status.classList.toggle("lp-error", over || full);
        impact.hidden = true;
        impact.replaceChildren(node("summary", "Review speech changes"));
        const summary = [
          count +
            " selected · " +
            room +
            (room === 1 ? " space" : " spaces") +
            " available.",
        ];
        if (over) summary.push("Deselect " + (count - room) + " to fit.");
        else if (full)
          summary.push(
            "This exceeds project storage. Select fewer words or remove unused terms.",
          );
        else if (!enabled) summary.push("Hints for this list will stay off.");
        else if (count) {
          const after = snapshot({
            ...p,
            profiles: { ...p.profiles, [key]: merged },
          }).terms;
          const hints = new Set(after.slice(0, SPEECH_LIMIT));
          const omitted = picked
            .map((e) => e.word)
            .filter((word) => !hints.has(word));
          const displaced = before.filter((word) => !hints.has(word));
          if (omitted.length) {
            summary.push(
              omitted.length + " selected outside the speech preview.",
            );
            impact.append(
              wordList("Selected but outside the preview", omitted),
            );
          }
          if (displaced.length) {
            summary.push(
              displaced.length +
                (displaced.length === 1
                  ? " previous spelling"
                  : " previous spellings") +
                " would leave the speech preview.",
            );
            impact.append(wordList("Leaving the preview", displaced));
          }
          impact.hidden = !omitted.length && !displaced.length;
          if (after.length > SPEECH_LIMIT)
            summary.push("Speech uses at most 100 terms.");
        }
        status.textContent = summary.join(" ");
      }
      const actions = row(all, none);
      if (boxes.length > 12)
        actions.append(button("Skip list", () => status.focus()));
      review.append(actions, rows, status, impact, saveChosen);
      refresh();
      return true;
    }

    function editProfile(p, initial = null, proposal = null) {
      stopReader();
      delete drafts.import;
      const profile = node("select");
      for (const k of keys)
        profile.append(
          option(k, k === "custom" ? "Your words" : templates[k][0]),
        );
      profile.value = editing;
      profile.setAttribute("data-lp", "editor");
      profile.addEventListener("change", () => {
        if (!host.contains(profile) || pending) return;
        if (!keys.includes(profile.value) || !leave(["edit", "import"])) {
          profile.value = editing;
          return;
        }
        editing = profile.value;
        editProfile(p);
        editor.querySelector("select").focus({ preventScroll: true });
      });
      const key = editing;
      const entries = entriesFor(p, key);
      const item = mark(node("select"), "item");
      const search = mark(input(), "search");
      search.type = "search";
      search.placeholder = "Spelling, variant or pronunciation";
      const matches = node("p");
      matches.setAttribute("role", "status");
      let selectedItem = "",
        singleMatch = "";
      function filter() {
        const query = fold(search.value.trim());
        let count = 0;
        item.replaceChildren(option("", "New term"));
        entries.forEach(({ word, variants, pronunciation }, i) => {
          const hit =
            !query ||
            [word, ...variants, pronunciation].some((text) =>
              fold(text).includes(query),
            );
          if (hit) {
            count++;
            singleMatch = String(i);
          }
          if (hit || String(i) === selectedItem)
            item.append(option(String(i), word));
        });
        item.value = selectedItem;
        if (!query || count !== 1) singleMatch = "";
        matches.textContent = !query
          ? ""
          : singleMatch !== ""
            ? "Press Enter to edit “" + entries[Number(singleMatch)].word + "”."
            : count + " matches in Dictionary entry.";
      }
      search.addEventListener("input", () => {
        if (host.contains(search) && !pending) filter();
      });
      filter();
      const word = mark(input(), "word"),
        pronunciation = input(),
        variants = node("textarea");
      variants.maxLength = 519;
      variants.autocomplete = "off";
      variants.spellcheck = false;
      const optional = group("Variants and pronunciation (optional)");
      optional.append(
        label("Variants, one per line (up to 8)", variants),
        label("Pronunciation (optional)", pronunciation),
        node("p", "These stay out of speech hints. Exports include them."),
      );
      const selectedEntry = () =>
        selectedItem === "" ? entry("") : entries[Number(selectedItem)];
      drafts.edit = () => {
        const e = selectedEntry();
        return (
          word.value !== e.word ||
          pronunciation.value !== e.pronunciation ||
          variants.value !== e.variants.join("\n")
        );
      };
      const remove = mark(
        button("Remove term", () => {
          if (selectedItem === "" || selectedItem !== item.value) return;
          if (
            !confirm(
              "Remove “" +
                selectedEntry().word +
                "” and its variants and pronunciation from " +
                p.name +
                "? This can’t be undone.",
            )
          )
            return;
          return save(
            (_data, draft) => {
              draft.profiles[key] = entries.filter(
                (_v, i) => String(i) !== selectedItem,
              );
            },
            "Term removed.",
            p.id,
            "edit",
          );
        }),
        "remove",
      );
      const prioritize = mark(
        button("Move to front", () => {
          if (!Number(selectedItem) || selectedItem !== item.value) return;
          return save((_data, draft) => {
            const list = entries.slice();
            list.unshift(...list.splice(Number(selectedItem), 1));
            draft.profiles[key] = list;
          }, "Moved to the front of this list.");
        }),
        "prioritize",
      );
      const put = button("Save term", () =>
        save(
          (_data, draft) => {
            check(
              selectedItem === item.value,
              "Choose the entry again before saving.",
            );
            const next = entry(
              word.value.trim(),
              variants.value
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
              pronunciation.value.trim(),
            );
            const list = entries.slice();
            if (selectedItem === "") list.unshift(next);
            else list[Number(selectedItem)] = next;
            draft.profiles[key] = list;
          },
          "Term saved.",
          p.id,
          "edit",
        ),
      );
      put.setAttribute("data-lp", "put");
      const sourceNote = node("p");
      sourceNote.setAttribute("role", "status");
      sourceNote.className = "lp-proposed";
      sourceNote.id = "lp-proposed";
      function showEntry(value) {
        sourceNote.hidden = true;
        sourceNote.textContent = "";
        word.removeAttribute("aria-describedby");
        item.value = selectedItem = value;
        const next = selectedEntry();
        word.value = next.word;
        variants.value = next.variants.join("\n");
        pronunciation.value = next.pronunciation;
        optional.open = !!(variants.value || pronunciation.value);
        remove.disabled = value === "";
        prioritize.hidden = !Number(value);
        prioritize.disabled = prioritize.hidden;
      }
      showEntry(initial !== null && initial >= 0 ? String(initial) : "");
      if (proposal) {
        const current = selectedEntry();
        let guidance = "";
        if (initial < 0) word.value = proposal.word;
        else if (current.word !== proposal.word)
          guidance = "The saved capitalization is shown. ";
        const alias = proposal.alias;
        if (
          alias &&
          alias !== current.word &&
          alias !== proposal.word &&
          !current.variants.includes(alias)
        ) {
          optional.open = true;
          if (current.variants.length < 8)
            variants.value = [...current.variants, alias].join("\n");
          else
            guidance +=
              "All eight variant slots are full. The new variant was left out. ";
        }
        sourceNote.textContent =
          "Review for “" +
          p.name +
          "”. " +
          guidance +
          (drafts.edit()
            ? "Choose Save term to add your changes. The meeting stays unchanged."
            : "This spelling is already saved. You can edit it here.");
        sourceNote.hidden = false;
        word.setAttribute("aria-describedby", sourceNote.id);
      }
      search.addEventListener("keydown", (event) => {
        if (
          event.key !== "Enter" ||
          event.isComposing ||
          !host.contains(search) ||
          pending
        )
          return;
        event.preventDefault();
        if (singleMatch === "") return;
        if (singleMatch !== selectedItem) {
          if (!leave(["edit"])) return;
          showEntry(singleMatch);
        }
        word.focus();
      });
      item.addEventListener("change", () => {
        if (!host.contains(item) || pending) return;
        if (
          (item.value !== "" && !entries[Number(item.value)]) ||
          !leave(["edit"])
        ) {
          item.value = selectedItem;
          return;
        }
        showEntry(item.value);
      });
      const exportButton = button("Export plaintext JSON", () => {
        const url = URL.createObjectURL(
          new Blob([dictionary(entries)], { type: "application/json" }),
        );
        const link = node("a");
        link.href = url;
        link.download = "minutes-dictionary.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        say("Download requested. The dictionary file is unencrypted.");
      });
      exportButton.disabled = !entries.length;
      editor.replaceChildren(
        node("summary", "Edit or import a dictionary"),
        label("Profile", profile),
        node(
          "p",
          "Changes apply only to " +
            p.name +
            ". " +
            (p.enabled.includes(key)
              ? "Only preferred spellings enter the hint list."
              : "Hints for this list are off. Saving won’t enable them."),
        ),
        ...(entries.length
          ? [label("Find a saved word", search), matches]
          : []),
        label("Dictionary entry", item),
        sourceNote,
        label("Preferred spelling", word),
        optional,
        row(put, prioritize, remove),
        exportButton,
        importTools(p, key),
      );
      if (proposal) {
        word.focus({ preventScroll: true });
        sourceNote.scrollIntoView({ block: "start" });
      } else if (initial !== null) (initial === -1 ? search : word).focus();
    }
    function importTools(p, key) {
      const section = group("Review suggested terms");
      const picker = node("input");
      picker.type = "file";
      picker.accept = ".txt,.pdf,.docx,.json";
      picker.hidden = true;
      const listPicker = mark(node("input"), "list-file");
      listPicker.type = "file";
      listPicker.accept = ".txt";
      listPicker.hidden = true;
      const review = node("div");
      review.className = "lp-review";
      const notice = node("p");
      notice.setAttribute("role", "status");
      const choose = button("Choose local file", () => picker.click());
      const chooseList = button("Choose TXT list", () => listPicker.click());
      let returnTo = choose;
      const cancel = button("Discard", () => {
        stopReader();
        review.replaceChildren();
        notice.textContent = "";
        cancel.hidden = true;
        returnTo.focus();
      });
      cancel.hidden = true;
      function showSuggestions(list, warning = "") {
        cancel.hidden = !reviewEntries({
          p,
          key,
          list,
          notice,
          review,
          warning,
        });
      }
      const glossary = button("Review meeting glossary", () => {
        if (!leave(["import"])) return;
        stopReader();
        returnTo = glossary;
        const { entries, skipped } = fromGlossary(getGlossary() || []);
        showSuggestions(
          entries,
          skipped ? skipped + " glossary entries could not be imported." : "",
        );
      });
      reviewPersonalList =
        key === "custom" ? (file) => readFile(listPicker, file) : null;
      function readFile(input, fromShortcut = null) {
        const file = fromShortcut || input.files[0];
        input.value = "";
        if (!file || !host.contains(input) || pending || !leave(["import"]))
          return;
        stopReader();
        const wordList = input === listPicker;
        returnTo = wordList ? chooseList : choose;
        if (fromShortcut) {
          editor.open = section.open = true;
          returnTo.focus();
          returnTo.scrollIntoView({ block: "center" });
        }
        review.replaceChildren();
        cancel.hidden = false;
        notice.textContent = "Reading locally…";
        try {
          const worker = new Worker("live-extract.js");
          function finish(data) {
            if (reader?.worker !== worker) return;
            stopReader();
            cancel.hidden = true;
            if (data.error) {
              notice.textContent = data.error;
              return;
            }
            if (wordList) return showSuggestions(data.entries, data.warning);
            const warning =
              (data.limited ? "Showing the first 96 terms. " : "") +
              (data.skipped ? "Some PDF streams could not be read." : "");
            showSuggestions(
              data.entries ?? data.words.map((word) => entry(word)),
              warning,
            );
          }
          const timer = setTimeout(
            () =>
              finish({ error: "Reading timed out. Try a shorter excerpt." }),
            8000,
          );
          reader = { worker, timer };
          worker.onmessage = ({ data }) => finish(data);
          worker.onerror = (event) => {
            event.preventDefault();
            finish({ error: "Cannot read this file locally." });
          };
          worker.onmessageerror = () =>
            finish({ error: "Cannot read this file locally." });
          worker.postMessage({ file, wordList });
        } catch {
          stopReader();
          cancel.hidden = true;
          notice.textContent = "Local file reader unavailable.";
        }
      }
      picker.addEventListener("change", () => readFile(picker));
      listPicker.addEventListener("change", () => readFile(listPicker));
      section.append(
        picker,
        listPicker,
        node(
          "p",
          "Files stay on this device. Check each suggestion before saving. Only saved terms can appear in the sharing preview.",
        ),
        node(
          "p",
          "For a TXT list, put one term per line. Use up to 256 terms and 32,768 characters in total.",
        ),
        chooseList,
        node(
          "p",
          "Find terms in a TXT, PDF or DOCX document or open a Minutes dictionary JSON file. Up to 4 MiB per file and 1 MiB of text. Scans, embedded content and some PDF fonts are unsupported.",
        ),
        row(choose, glossary),
        notice,
        review,
        cancel,
      );
      return section;
    }
    return Object.freeze({
      load,
      clear,
      current,
      select,
      remember,
      suggest,
      stageTerm,
      unfinished,
    });
  }
  root.MinutesLiveProjects = Object.freeze({
    mount,
    readWordList,
    readDictionary,
    dictionary,
    validWord,
    validateRegistry,
    snapshot,
  });
})(typeof self !== "undefined" ? self : globalThis);
