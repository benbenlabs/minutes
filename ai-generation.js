/* Explicit preview/send UI, mounted inline in the Brief view. No persisted
   drafts or HTML rendering; a send needs a model, a reviewed preview and an
   explicit consent every time. */
(function (root) {
  "use strict";
  // Matches MinutesOpenRouter.MAX_INPUT in the worker, which rejects over it.
  const MAX_INPUT = 512000;

  // Only the digest leaves this function. Cap work even for oversized copy-only
  // previews. TextEncoder replaces lone surrogates, so don't claim a match there.
  function fingerprint(value) {
    if (value.length > MAX_INPUT || /[\ud800-\udfff]/u.test(value)) return null;
    try {
      return crypto.subtle
        .digest("SHA-256", new TextEncoder().encode(value))
        .then(
          (bytes) => new Uint8Array(bytes).join("."),
          () => null,
        );
    } catch {
      return null;
    }
  }

  function scopeLabel({ selected, turns, source = "Transcript" }) {
    if (selected !== null)
      return (
        (source === "Transcript" ? "" : source + " · ") +
        selected.toLocaleString() +
        (selected === 1 ? " selected turn" : " selected turns")
      );
    if (!turns) return source === "Transcript" ? "Saved overview" : source;
    return (
      (source === "Transcript" ? "Whole meeting" : source) +
      " (" +
      turns.toLocaleString() +
      (turns === 1 ? " turn)" : " turns)")
    );
  }

  function previewScope({ initial, text }) {
    if (initial.selected === null) return scopeLabel(initial);
    // The formatter counts the intersection with the current transcript.
    // Saved selections may refer to turns that are no longer present.
    const start = sectionStart(text, false, initial.source);
    if (start < 0) return "Selected excerpt";
    const lines = text
      .slice(0, start)
      .matchAll(
        /^Scope: (\d+) of (\d+) turns were selected by the user; the rest of the meeting is omitted\.$/gm,
      );
    const match = lines.next().value;
    if (!match || !lines.next().done || Number(match[2]) !== initial.turns)
      return "Selected excerpt";
    const count = Number(match[1]);
    if (!count) return "No matching turns";
    return (
      (initial.source && initial.source !== "Transcript"
        ? initial.source + " · "
        : "") +
      count.toLocaleString() +
      " of " +
      initial.turns.toLocaleString() +
      (initial.turns === 1 ? " turn" : " turns") +
      (initial.includeBrief || initial.includeDetails
        ? " + context"
        : " + instructions")
    );
  }

  async function describeChanges(before, now) {
    const [a, b, priorIds, ids, priorInstruction, instruction] =
      await Promise.all([
        before.digest,
        now.digest,
        before.selection,
        now.selection,
        before.instruction,
        now.instruction,
      ]);
    const sameLength = before.length === now.length;
    const text =
      !sameLength || (a && b && a !== b)
        ? "Text changed"
        : a && b
          ? "Text matches"
          : "Text comparison unavailable";
    const lines = [
      text +
        " · " +
        (sameLength ? "" : before.length.toLocaleString() + " → ") +
        now.length.toLocaleString() +
        (now.length === 1 ? " character" : " characters"),
      "OpenRouter · " +
        (before.model === now.model
          ? "Same model · " + now.model
          : before.model + " → " + (now.model || "Choose a model")),
    ];
    const changes = [];
    if (before.task !== now.task) changes.push(before.task + " → " + now.task);
    if (before.custom !== now.custom)
      changes.push(
        now.custom ? "Custom instruction added" : "Custom instruction removed",
      );
    else if (now.custom && (!priorInstruction || !instruction))
      changes.push("Custom instruction comparison unavailable");
    else if (now.custom && priorInstruction !== instruction)
      changes.push("Custom instruction changed");
    if (
      before.source !== now.source ||
      before.selected !== now.selected ||
      (now.selected === null && before.turns !== now.turns)
    )
      changes.push(scopeLabel(before) + " → " + scopeLabel(now));
    else if (now.selected !== null && (!priorIds || !ids))
      changes.push("Selection comparison unavailable");
    else if (priorIds !== ids)
      changes.push("Different turns · " + scopeLabel(now));
    if (before.hideNames !== now.hideNames)
      changes.push(
        now.hideNames ? "Speakers now numbered" : "Speaker labels now included",
      );
    for (const [key, label] of [
      [
        "includeDetails",
        now.source === "Written note"
          ? "title and creation time"
          : "title and start time",
      ],
      ["includeBrief", "saved Brief"],
    ])
      if (before[key] !== now[key])
        changes.push((now[key] ? "Added " : "Removed ") + label);
    lines.push(
      changes.length
        ? changes.join(" · ")
        : "Same choices · " +
            now.task +
            " · " +
            scopeLabel(now) +
            (now.custom ? " · Same instruction" : ""),
    );
    if (before.edited || now.edited)
      lines.push(
        (before.edited && now.edited
          ? "Both previews were edited."
          : before.edited
            ? "The earlier preview was edited."
            : "This preview was edited.") +
          " Choices describe the starting text.",
      );
    if (before.limit !== now.limit)
      lines.push(
        "Request limit · $" +
          before.limit +
          " → " +
          (Number.isFinite(now.limit) && now.limit > 0
            ? "$" + now.limit
            : "Enter a limit"),
      );
    return { at: before.at, lines };
  }

  // One panel, one meeting, one explicit approval. No title, text, selected
  // IDs, custom instructions or context string in the retained reference.
  function createApprovalComparison() {
    let last = null;
    const clear = () => {
      last = null;
    };
    function has(entry) {
      if (
        last &&
        (last.id !== entry?.id || last.startedAt !== entry?.startedAt)
      )
        clear();
      return Boolean(last);
    }
    function prepare({
      selectedIds,
      instruction,
      choices,
      turnCount,
      taskLabel,
      source = "Transcript",
      ...entry
    }) {
      has(entry);
      const selected = Array.isArray(selectedIds) ? selectedIds.length : null;
      entry.initial = {
        task: taskLabel,
        turns: turnCount,
        source,
        selected,
        selection:
          selected !== null && selected <= 10000
            ? fingerprint(JSON.stringify([...selectedIds].sort()))
            : null,
        custom: Boolean(instruction),
        instruction: instruction ? fingerprint(instruction) : null,
        hideNames: choices.hideNames,
        includeDetails: choices.includeDetails,
        includeBrief: choices.includeBrief,
      };
      return entry;
    }
    function snapshot(entry, text, model, limit) {
      return {
        id: entry.id,
        startedAt: entry.startedAt,
        ...entry.initial,
        model,
        limit,
        length: text.length,
        edited: text !== entry.text,
        digest: fingerprint(text),
      };
    }
    return Object.freeze({
      clear,
      has,
      prepare,
      approve(entry, text, model, limit) {
        if (!entry.id || !Number.isFinite(entry.startedAt)) return clear();
        last = { ...snapshot(entry, text, model, limit), at: Date.now() };
        return last.digest;
      },
      compare(entry, text, model, limit) {
        if (!has(entry)) return null;
        const prior = last;
        return describeChanges(prior, snapshot(entry, text, model, limit)).then(
          (result) => (prior === last ? result : null),
        );
      },
    });
  }

  // The formatter supplies the section name. A pasted "Transcript:" inside
  // a note or an edited request cannot establish provenance.
  const sectionMarker = (source) => "\n\n" + source + ":\n";
  function sectionStart(text, edited, source = "Transcript") {
    if (edited) return -1;
    const marker = sectionMarker(source);
    const split = text.indexOf(marker);
    return split >= 0 && split === text.lastIndexOf(marker)
      ? split + marker.length
      : -1;
  }

  // Read only a small page of the same, digest-checked request. A translated
  // phrase may have no literal match. Never infer which source line it means.
  function sentPassage(text, edited, page = 0, source = "Transcript") {
    if (
      !text ||
      text.length > MAX_INPUT ||
      !Number.isSafeInteger(page) ||
      page < 0
    )
      return null;
    const start = sectionStart(text, edited, source);
    const base = Math.max(0, start);
    const pageSize = 360;
    const pages = Math.ceil((text.length - base) / pageSize);
    if (page >= pages) return null;
    // Keep UTF-16 pairs together at a page boundary.
    const boundary = (index) =>
      /[\udc00-\udfff]/.test(text[index]) ? index - 1 : index;
    const left = boundary(base + page * pageSize);
    const right = boundary(base + (page + 1) * pageSize);
    return {
      label: start >= 0 ? "Sent " + source.toLowerCase() : "Sent request",
      text: text.slice(left, right),
      pages,
    };
  }

  // Literal search, with no translation, date parsing or currency conversion.
  // Don't offer part of a larger number as an exact price or date.
  const MAX_QUOTE = 240;
  const digit = /\p{Decimal_Number}/u;
  const separator = /[.,:/’'\u066b\u066c \u00a0\u2009\u202f-]/u;
  function findSentQuote(
    text,
    query,
    ordinal = 1,
    edited = false,
    source = "Transcript",
  ) {
    if (!query.trim() || query.length > MAX_QUOTE || text.length > MAX_INPUT)
      return null;
    const startsNumeric = digit.test(query[0]),
      endsNumeric = digit.test(query.at(-1));
    let count = 0,
      offset = -1;
    for (
      let i = text.indexOf(query);
      i !== -1;
      i = text.indexOf(query, i + 1)
    ) {
      const end = i + query.length;
      if (
        startsNumeric &&
        (digit.test(text[i - 1]) ||
          /[+\u2212-]/u.test(text[i - 1]) ||
          (separator.test(text[i - 1]) && digit.test(text[i - 2])))
      )
        continue;
      if (
        endsNumeric &&
        (digit.test(text[end]) ||
          (separator.test(text[end]) && digit.test(text[end + 1])))
      )
        continue;
      if (++count === ordinal) offset = i;
    }
    if (offset < 0) return null;
    const end = offset + query.length;
    const line = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
    const newline = text.indexOf("\n", end);
    const last = newline < 0 ? text.length : newline;
    const left = Math.max(line, offset - 100),
      right = Math.min(last, end + 100);
    const start = sectionStart(text, edited, source);
    let section = edited
      ? "Edited request · section unknown"
      : "Sent request · section unknown";
    if (start >= 0) {
      if (offset >= start) section = source + " section";
      else if (end <= start - sectionMarker(source).length)
        section =
          source === "Written note"
            ? "Instructions or note details"
            : "Instructions or meeting details";
    }
    return {
      count,
      section,
      before: (left > line ? "…" : "") + text.slice(left, offset),
      match: text.slice(offset, end),
      after: text.slice(end, right) + (right < last ? "…" : ""),
    };
  }

  function createSentLookup(suggestion, preview, allowed) {
    const quickFind = document.getElementById("ai-find-selection");
    const details = document.createElement("details");
    details.id = "ai-sent-lookup";
    details.hidden = true;
    const summary = document.createElement("summary");
    summary.textContent = "Find in sent text";
    const body = document.createElement("div");
    const label = document.createElement("label");
    label.textContent = "Exact words, date or amount";
    const query = document.createElement("textarea");
    query.id = "ai-sent-query";
    query.autocomplete = "off";
    query.spellcheck = false;
    query.autocapitalize = "off";
    query.rows = 1;
    query.dir = "auto";
    label.htmlFor = query.id;
    const help = document.createElement("p");
    help.className = "legal-note";
    help.textContent =
      "Local search includes instructions. Match case, accents and number formats. A match alone can’t confirm a fact.";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const excerpt = document.createElement("blockquote");
    excerpt.dir = "auto";
    const passage = document.createElement("div");
    passage.id = "ai-sent-passage";
    const pageTitle = document.createElement("strong");
    const words = document.createElement("p");
    words.dir = "auto";
    words.tabIndex = 0;
    function button(title, click) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "button button-quiet";
      el.textContent = title;
      el.addEventListener("click", click);
      return el;
    }
    const actions = document.createElement("div");
    const nav = document.createElement("div");
    const prev = button("Previous", () => find(position - 1));
    const next = button("Next", () => find(position + 1));
    const earlier = button("Earlier text", () => find(1, page - 1));
    const later = button("More text", () => find(1, page + 1));
    passage.append(pageTitle, words, earlier, later);
    nav.append(prev, next);
    actions.append(
      button("Find", () => find()),
      button("Use selection", useSelection),
      button("Read original", () => find(1, 0)),
    );
    body.append(label, query, actions, status, excerpt, nav, passage, help);
    details.append(summary, body);
    // Preserve Tab from suggestion to Copy and Add to Brief.
    document.getElementById("ai-suggestion-section").append(details);
    let reference = null,
      position = 0,
      page = 0,
      version = 0;
    function reset() {
      version++;
      page = position = 0;
      status.textContent = "";
      words.textContent = pageTitle.textContent = "";
      excerpt.replaceChildren();
      passage.hidden = excerpt.hidden = nav.hidden = true;
    }
    function close() {
      reset();
      query.value = "";
      details.open = false;
    }
    function clear() {
      if (!reference && details.hidden) return;
      close();
      quickFind.hidden = details.hidden = true;
      reference = null;
    }
    function useSelection() {
      const { selectionStart, selectionEnd } = suggestion;
      if (selectionStart === selectionEnd) {
        reset();
        status.textContent = "Select words in the suggestion first.";
        suggestion.focus();
        return;
      }
      if (selectionEnd - selectionStart > MAX_QUOTE) {
        reset();
        query.value = "";
        status.textContent = "Select up to " + MAX_QUOTE + " characters.";
        return;
      }
      query.value = suggestion.value.slice(selectionStart, selectionEnd);
      void find();
    }
    async function find(ordinal = 1, requestedPage = null) {
      if (!reference || !allowed()) return clear();
      const term = query.value;
      if (requestedPage === null && (!term.trim() || term.length > MAX_QUOTE)) {
        reset();
        status.textContent = "Enter up to " + MAX_QUOTE + " characters.";
        query.focus();
        return;
      }
      const token = ++version;
      // Reuse the editor. A digest is the only binding to the successful
      // request. Never retain another preview, fetch a meeting or search a
      // generated template that may contain redacted material.
      const text = preview.value;
      const [sent, current] = await Promise.all([
        reference.digest,
        fingerprint(text),
      ]);
      if (token !== version || !details.open) return;
      if (!sent || current !== sent || text !== preview.value || !allowed())
        return clear();
      const hit =
        requestedPage === null &&
        findSentQuote(text, term, ordinal, reference.edited, reference.source);
      if (!hit) {
        reset();
        page = requestedPage ?? 0;
        const part = sentPassage(
          text,
          reference.edited,
          page,
          reference.source,
        );
        if (!part) return clear();
        if (requestedPage === null)
          status.textContent =
            "No exact match in the sent text. Check the original wording below.";
        pageTitle.textContent =
          part.label +
          (part.pages > 1
            ? " · " +
              (page + 1).toLocaleString() +
              " of " +
              part.pages.toLocaleString()
            : "");
        words.textContent = part.text;
        earlier.hidden = later.hidden = part.pages === 1;
        earlier.disabled = page === 0;
        later.disabled = page + 1 === part.pages;
        passage.hidden = false;
        words.scrollTop = 0;
        passage.scrollIntoView({ block: "nearest" });
        return;
      }
      reset();
      position = ordinal;
      status.textContent =
        hit.section +
        " · Match " +
        ordinal.toLocaleString() +
        " of " +
        hit.count.toLocaleString();
      const mark = document.createElement("mark");
      mark.textContent = hit.match;
      excerpt.replaceChildren(hit.before, mark, hit.after);
      excerpt.hidden = false;
      nav.hidden = hit.count < 2;
      prev.disabled = position === 1;
      next.disabled = position === hit.count;
      excerpt.scrollIntoView({ block: "nearest" });
    }
    quickFind.addEventListener("click", () => {
      if (!reference || !allowed()) return clear();
      if (suggestion.selectionStart === suggestion.selectionEnd) {
        quickFind.textContent = "Select words in the draft first";
        suggestion.focus();
        return;
      }
      if (!details.open) details.open = true;
      else useSelection();
      summary.focus({ preventScroll: true });
    });
    suggestion.addEventListener("select", () => {
      quickFind.textContent = "Find selected words";
    });
    details.addEventListener("toggle", () => {
      if (!details.open) return close();
      if (!reference || !allowed()) return clear();
      if (suggestion.selectionStart !== suggestion.selectionEnd) useSelection();
      else query.focus();
    });
    query.addEventListener("input", reset);
    query.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      void find();
    });
    suggestion.addEventListener("input", () => {
      if (!suggestion.value) return clear();
      query.value = "";
      reset();
    });
    return {
      clear,
      close,
      attach(digest, edited, source) {
        if (!digest || !allowed()) return;
        close();
        reference = { digest, edited, source };
        quickFind.textContent = "Find selected words";
        quickFind.hidden = details.hidden = false;
      },
    };
  }

  function createUI(options) {
    const el = (id) => /** @type {any} */ (document.getElementById(id));
    const preview = el("ai-output"),
      model = el("ai-model"),
      jump = el("ai-text-jump"),
      choose = el("ai-model-jump"),
      consent = el("ai-send-consent"),
      suggestion = el("ai-suggestion"),
      host = el("ai-workspace"),
      note = el("ai-generation-feedback");
    // Models are listed once per panel session and kept for 15 minutes; the
    // Refresh control always asks OpenRouter again. The list request carries
    // the saved key only, never meeting text.
    const MODELS_TTL = 15 * 60 * 1000;
    const limit = document.createElement("input"),
      amount = document.createElement("p"),
      label = document.createElement("label");
    limit.type = "number";
    limit.id = "ai-spend-limit";
    limit.min = "0.000001";
    limit.step = "any";
    limit.value = "0.25";
    amount.id = "ai-estimate";
    amount.className = "legal-note";
    label.append("Max estimate (USD)", limit);
    el("ai-request-price").append(amount, label);
    const comparisons = createApprovalComparison();
    const changes = document.createElement("div");
    changes.id = "ai-request-changes";
    changes.hidden = true;
    consent.closest("label").before(changes);
    let source = null,
      models = [],
      modelsLoadedAt = 0,
      expiryTimer = 0,
      freshPreview = false,
      busy = false,
      sending = false,
      connected = Boolean(options.connected?.()),
      comparisonTimer = 0,
      comparisonVersion = 0,
      epoch = 0;
    const hasDrafts = () =>
      Boolean(suggestion.value) ||
      Boolean(source && preview.value !== source.text);
    // Notes and overview-only previews have no other evidence. Revoke an
    // outdated approval, without discarding an edited request or suggestion.
    function checkSource() {
      if (
        !source ||
        (options.owns && !options.owns(source)) ||
        !options.stale?.(source)
      )
        return true;
      consent.checked = false;
      dismissChanges();
      if (sending) return false;
      if (hasDrafts()) {
        note.textContent =
          "The source text changed. Sending is blocked. Keep a copy of any edits, then discard this AI work and preview the saved text again.";
      } else {
        lookup.clear();
        source = null;
        preview.value = "";
        el("ai-preview-context").textContent = "";
        host.hidden = true;
        el("ai-preview").hidden = false;
      }
      return false;
    }
    const current = (token) =>
      token === epoch && options.canUse() && !host.hidden;
    const lookup = createSentLookup(
      suggestion,
      preview,
      () =>
        source &&
        suggestion.value &&
        options.canUse() &&
        !host.hidden &&
        (!options.owns || options.owns(source)) &&
        (!options.sameScope || options.sameScope(source)),
    );
    function dismissChanges() {
      window.clearTimeout(comparisonTimer);
      comparisonVersion++;
      consent.removeAttribute("aria-describedby");
      changes.hidden = true;
      changes.replaceChildren();
    }
    function refreshChanges(delay = 0) {
      dismissChanges();
      if (
        !source ||
        host.hidden ||
        !options.canUse() ||
        !comparisons.has(source)
      )
        return;
      const version = comparisonVersion;
      // Never hash each keystroke. Superseded comparisons cannot repaint
      // after another edit, a lock, navigation or a different approval.
      comparisonTimer = window.setTimeout(async () => {
        const result = await comparisons.compare(
          source,
          preview.value,
          model.value,
          limit.valueAsNumber,
        );
        if (
          !result ||
          version !== comparisonVersion ||
          host.hidden ||
          !options.canUse() ||
          (options.owns && !options.owns(source)) ||
          (options.sameScope && !options.sameScope(source))
        )
          return;
        const heading = document.createElement("strong");
        heading.textContent = "Since your last approval";
        const reference = document.createElement("span");
        reference.textContent =
          (source.initial.source === "Written note"
            ? "This note in this panel · "
            : "This meeting’s Brief in this panel · ") +
          new Date(result.at).toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          });
        changes.append(heading, reference);
        for (const line of result.lines) {
          const row = document.createElement("p");
          row.textContent = line;
          changes.append(row);
        }
        changes.hidden = false;
        consent.setAttribute("aria-describedby", changes.id);
      }, delay);
    }
    function show() {
      host.hidden = false;
      changed();
      preview.focus({ preventScroll: true });
      // A long instruction can fill the entire editor. On a new selection,
      // show the actual remarks at the end, with one click back to the top.
      // Never change a person's cursor or selection on a held draft.
      if (freshPreview) {
        const selected = source.initial.selected !== null;
        moveTo(selected);
        freshPreview = false;
      }
      host.scrollIntoView({ block: "start" });
      if (options.connected?.()) void loadModels({ silent: true });
    }
    function updateJump() {
      jump.hidden = preview.scrollHeight <= preview.clientHeight + 1;
      jump.textContent =
        preview.scrollTop > 1 ? "Read from start" : "Jump to end";
    }
    function moveTo(end) {
      const index = end ? preview.value.length : 0;
      preview.setSelectionRange(index, index);
      preview.scrollTop = end ? preview.scrollHeight : 0;
      updateJump();
    }
    jump.addEventListener("click", () => {
      const end = preview.scrollTop <= 1;
      preview.focus({ preventScroll: true });
      moveTo(end);
    });
    preview.addEventListener("scroll", updateJump);
    new ResizeObserver(updateJump).observe(preview);
    // The connection can change in Settings with a preview still open.
    // Revoke its consent immediately, even if the model name is unchanged.
    new MutationObserver(() => {
      const ready = Boolean(options.connected?.());
      if (ready === connected) return;
      connected = ready;
      if (!ready) {
        window.clearTimeout(expiryTimer);
        modelsLoadedAt = 0;
      }
      consent.checked = false;
      if (!host.hidden && options.canUse()) changed();
    }).observe(el("ai-model-block"), {
      attributes: true,
      attributeFilter: ["hidden"],
    });
    choose.addEventListener("click", () => {
      const target = el("ai-model-block").hidden
        ? el("ai-status-connect")
        : model;
      target.focus();
      target.scrollIntoView({ block: "center" });
    });
    function applyPreferredModel() {
      const preferred = options.preferredModel?.();
      if (preferred && models.some((item) => item.id === preferred))
        model.value = preferred;
    }
    function hide() {
      lookup.close();
      stop();
      host.hidden = true;
      options.onHide?.();
    }
    function controls(pending, dispatch = false) {
      busy = pending;
      sending = pending && dispatch;
      for (const id of [
        "ai-load-models",
        "ai-send",
        "ai-model",
        "ai-model-jump",
        "ai-send-consent",
        "ai-suggestion-append",
        "ai-discard",
      ])
        el(id).disabled = pending;
      preview.disabled = jump.disabled = sending;
      limit.disabled = pending;
      el("ai-send-cancel").hidden = !pending;
    }
    function estimate() {
      return /** @type {any} */ (root).MinutesLiveAnalysis.estimate(
        preview.value,
        models.find((item) => item.id === model.value),
      );
    }
    function changed(delay = 0) {
      consent.checked = false;
      refreshChanges(delay);
      const connected = options.connected?.();
      const expired =
        modelsLoadedAt && Date.now() - modelsLoadedAt >= MODELS_TTL;
      const cost = connected && !expired ? estimate() : null;
      el("ai-request-model").textContent = !connected
        ? "Copy without AI"
        : model.value || "No model selected";
      choose.textContent = !connected
        ? "Connection settings"
        : model.value
          ? "Change model"
          : "Choose model";
      amount.classList.remove("ai-price-warning");
      if (cost === null) {
        amount.textContent = !connected
          ? "Connect to send."
          : expired
            ? "Refresh models for current prices."
            : "Choose a model with listed prices.";
      } else {
        const price = document.createElement("strong");
        price.textContent = "$" + cost.toFixed(6);
        amount.replaceChildren("Estimated reserve", price);
        if (!(cost <= limit.valueAsNumber)) {
          amount.classList.add("ai-price-warning");
          amount.append("Above this request’s limit.");
        }
      }
      if (!source) return;
      const text = preview.value;
      el("ai-request-scope").textContent =
        text === source.text ? source.scope : "Edited request";
      const size = el("ai-input-size");
      size.classList.toggle("ai-price-warning", text.length > MAX_INPUT);
      size.textContent =
        `${text.length.toLocaleString()} / ${MAX_INPUT.toLocaleString()} characters` +
        (text.length > MAX_INPUT
          ? ". Too long to send. Shorten the text or copy it. Nothing is truncated."
          : "");
      if (!host.hidden) updateJump();
    }
    function pricing() {
      changed();
      const selected = models.find((item) => item.id === model.value);
      const rate = (value) =>
        value === null
          ? "unavailable"
          : `$${(Number(value) * 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
      el("ai-model-pricing").textContent = selected
        ? `${selected.name} (${selected.id}). Listed USD per million tokens: input ${rate(selected.prompt)}, output ${rate(selected.completion)}. Per-request fee: ${selected.request === null ? "unavailable" : `$${selected.request}`}. Other charges or provider differences may apply; check OpenRouter limits.`
        : "No model selected. API usage is billed separately.";
    }
    async function request(type, fields = {}) {
      let response;
      try {
        response = await options.request({ version: 2, type, ...fields });
      } catch {
        /* No blind retry. */
      }
      if (!response?.ok)
        throw new Error(
          response?.message ||
            "The response is unconfirmed. A sent request may still be billed. Check OpenRouter activity before explicitly trying again; your preview is unchanged.",
        );
      return response.data;
    }
    async function loadModels({ silent = false, force = false } = {}) {
      if (busy || !options.canUse()) return;
      if (
        !force &&
        modelsLoadedAt &&
        Date.now() - modelsLoadedAt < MODELS_TTL
      ) {
        if (!silent)
          note.textContent = `Models loaded · ${models.length} available · listed ${Math.round((Date.now() - modelsLoadedAt) / 60000)} min ago. Refresh to ask OpenRouter again.`;
        return;
      }
      const token = ++epoch;
      controls(true);
      if (!silent)
        note.textContent =
          "Loading models from OpenRouter. No meeting text is sent.";
      try {
        const result = await request("ai:models");
        // The picker sits on the Brief card, so listing works while the
        // preview workspace is still hidden.
        if (token !== epoch || !options.canUse()) return;
        models = result.models;
        modelsLoadedAt = Date.now();
        window.clearTimeout(expiryTimer);
        expiryTimer = window.setTimeout(() => {
          if (!busy && !host.hidden && options.canUse()) changed();
        }, MODELS_TTL);
        const previous = model.value;
        model.replaceChildren(new Option("Choose a model", ""));
        for (const item of models) model.add(new Option(item.name, item.id));
        if (models.some((item) => item.id === previous)) model.value = previous;
        else applyPreferredModel();
        pricing();
        options.onModelsLoaded?.();
        note.textContent = models.length
          ? `Models loaded · ${models.length} available · refreshed just now. ${model.value ? "Your usual model is chosen; change it if you like." : "Choose one,"} review the text and confirm before sending.`
          : "No supported text models were returned. Copy text is still available.";
      } catch (error) {
        if (token === epoch) note.textContent = error.message;
      } finally {
        if (token === epoch) controls(false);
      }
    }
    async function send() {
      if (busy || !source || !options.canUse()) return;
      if (options.owns && !options.owns(source)) {
        consent.checked = false;
        note.textContent =
          "This preview belongs to another meeting. Return to its source to send it. Nothing was sent.";
        return;
      }
      if (!checkSource()) return;
      if (options.sameScope && !options.sameScope(source)) {
        consent.checked = false;
        note.textContent =
          "This edited preview has different sharing choices. Restore the earlier choices, or keep a local copy and discard the old preview to start again. Nothing was sent.";
        return;
      }
      if (suggestion.value) {
        note.textContent =
          "Copy or add the existing suggestion to your Brief draft before starting another request, or discard this AI work.";
        return;
      }
      if (!options.connected?.()) {
        changed();
        note.textContent =
          "Connect to OpenRouter or copy the text. Nothing was sent.";
        choose.focus();
        return;
      }
      if (!model.value || !models.some((item) => item.id === model.value)) {
        note.textContent = "Load and choose a model first. Nothing was sent.";
        model.focus();
        return;
      }
      if (!preview.value.trim() || preview.value.length > MAX_INPUT) {
        note.textContent =
          "Review the preview size before sending. Nothing was sent or truncated.";
        preview.focus();
        return;
      }
      const cost = estimate();
      if (cost === null || Date.now() - modelsLoadedAt >= MODELS_TTL) {
        changed();
        note.textContent =
          "Refresh the models and select one with current prices. Nothing was sent.";
        return;
      }
      if (!(cost <= limit.valueAsNumber)) {
        note.textContent =
          "The estimate exceeds this request’s limit. Nothing was sent.";
        limit.focus();
        return;
      }
      if (!consent.checked) {
        note.textContent =
          "Confirm that you reviewed the exact text, model, external processing and possible charges. Nothing was sent.";
        consent.focus();
        return;
      }
      const token = ++epoch;
      const text = preview.value,
        chosen = model.value;
      lookup.clear();
      el("ai-suggestion-section").hidden = true;
      dismissChanges();
      controls(true, true);
      note.textContent =
        "Waiting for OpenRouter. A long text can take up to two minutes. Your saved text is unchanged.";
      try {
        const pending = request("ai:generate", {
          requestId: crypto.randomUUID(),
          text,
          model: chosen,
          sessionId: source.id,
          cost,
          limit: limit.valueAsNumber,
          confirmed: true,
        });
        // The click passed every send check. This records approval only,
        // regardless of whether delivery or billing is ever confirmed.
        const digest = comparisons.approve(
          source,
          text,
          chosen,
          limit.valueAsNumber,
        );
        const result = await pending;
        if (!current(token)) return;
        suggestion.value = result.text;
        el("ai-suggestion-section").hidden = false;
        if (preview.value === text)
          lookup.attach(digest, text !== source.text, source.initial.source);
        note.textContent = result.truncated
          ? "Suggestion received but cut off at the output limit. Review it carefully; nothing was saved."
          : "Suggestion received. Review and edit it; nothing was saved or replaced.";
        if (result.budget?.warning)
          note.textContent += " Close to your spending limit.";
        suggestion.focus();
      } catch (error) {
        if (current(token)) note.textContent = error.message;
      } finally {
        if (token === epoch) {
          consent.checked = false;
          controls(false);
          refreshChanges();
        }
      }
    }
    function stop() {
      epoch++;
      dismissChanges();
      consent.checked = false;
      if (busy) {
        void options
          .request({ version: 2, type: "ai:cancel" })
          .catch(() => undefined);
        note.textContent =
          "Request cancelled. A sent request may still be billed; check OpenRouter activity before trying again. Your preview is kept.";
      }
      controls(false);
    }
    function suspend() {
      lookup.clear();
      comparisons.clear();
      stop();
    }
    preview.addEventListener("input", () => {
      lookup.clear();
      changed(250);
    });
    limit.addEventListener("input", () => changed(250));
    model.addEventListener("change", () => {
      pricing();
      options.onModelChange?.(model.value);
    });
    el("ai-load-models").addEventListener(
      "click",
      () => void loadModels({ force: true }),
    );
    el("ai-send").addEventListener("click", () => void send());
    el("ai-send-cancel").addEventListener("click", () => {
      lookup.clear();
      stop();
      refreshChanges();
    });
    el("ai-close").addEventListener("click", hide);
    addEventListener("pagehide", suspend);
    el("ai-suggestion-copy").addEventListener("click", async () => {
      if (!options.canUse()) return;
      const copied = await options.copy(suggestion.value);
      note.textContent = copied
        ? "Suggestion copied. This did not save it to your meeting."
        : "Copy failed. Select and copy the suggestion manually; it is still here.";
    });
    el("ai-suggestion-append").addEventListener("click", () => {
      if (!source || busy || !suggestion.value || !options.canUse()) return;
      if (
        (options.owns && !options.owns(source)) ||
        !options.append(source.id, suggestion.value)
      ) {
        note.textContent =
          "The source meeting is not ready for this draft. Open that meeting or wait for its save; your suggestion is kept.";
        return;
      }
      lookup.clear();
      suggestion.value = "";
      el("ai-suggestion-section").hidden = true;
      hide();
      options.showBrief();
    });
    el("ai-discard").addEventListener("click", () => {
      if (busy) return;
      lookup.clear();
      source = null;
      preview.value = "";
      suggestion.value = "";
      consent.checked = false;
      el("ai-suggestion-section").hidden = true;
      note.textContent = "AI work discarded. Saved meetings are unchanged.";
      hide();
    });
    return Object.freeze({
      hasDrafts,
      checkSource,
      suspend,
      show,
      hide,
      listModels: () => loadModels({ silent: true }),
      meetingChanged() {
        suspend();
        host.hidden = true;
        if (!hasDrafts()) {
          source = null;
          preview.value = "";
          el("ai-preview-context").textContent = "";
          note.textContent = "";
          el("ai-suggestion-section").hidden = true;
        }
      },
      rekey(from, to) {
        lookup.clear();
        comparisons.clear();
        dismissChanges();
        if (source?.id === from) source.id = to;
      },
      prepare(next) {
        // The catalogue may already be loading when a user opens selected
        // turns directly from Transcript. Only a send owns the current text.
        if (sending || hasDrafts()) {
          comparisons.has(next);
          consent.checked = false;
          if (source && options.owns && !options.owns(source)) {
            lookup.clear();
            note.textContent =
              "Earlier meeting · Your edited preview or suggestion is kept below. Return to that meeting to use it, or discard this AI work to start a new preview.";
            return;
          }
          if (!checkSource()) return;
          if (source && options.sameScope && !options.sameScope(source)) {
            lookup.clear();
            note.textContent =
              "Earlier preview · This is your existing work, with different sharing choices. Sending is blocked. Restore those choices, or keep a local copy and discard the earlier preview to start again.";
            return;
          }
          note.textContent =
            "Your previous edited preview or suggestion is kept below. Finish it or discard this AI work before starting a new preview.";
          return;
        }
        lookup.clear();
        source = comparisons.prepare(next);
        preview.value = next.text;
        source.scope = previewScope({
          initial: source.initial,
          text: source.text,
        });
        freshPreview = true;
        el("ai-preview-context").textContent =
          `From ${next.title} · ${source.initial.task}`;
        note.textContent = "";
      },
    });
  }
  /** @type {any} */ (root).MinutesAIGeneration = Object.freeze({
    createUI,
    createApprovalComparison,
    previewScope,
    findSentQuote,
    sentPassage,
  });
})(typeof self !== "undefined" ? self : globalThis);
