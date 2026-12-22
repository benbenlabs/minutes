/* The side panel owns every visual lease. Only bounded metadata survives a
 * change of view. No full image belongs on the caption render path. */
(function (root) {
  "use strict";
  const S = root.MinutesSession;
  const ui = (id) => /** @type {any} */ (document.getElementById(id));
  function el(parent, tag, text = "", cls = "") {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    parent.append(e);
    return e;
  }
  function button(parent, text, onClick, id = "") {
    const b = el(parent, "button", text, "button button-quiet");
    b.type = "button";
    if (id) b.id = id;
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }
  function field(parent, name, id, kind = "text") {
    const label = el(parent, "label", name, "slide-field");
    const input = el(label, kind === "textarea" ? "textarea" : "input");
    if (kind !== "textarea") input.type = kind;
    input.id = id;
    return input;
  }
  function release(canvas) {
    canvas.width = canvas.height = 0;
  }
  // A slide cites one whole turn by ID. Retain the saved link and any
  // explicit draft while bounding the menu even for dense, unordered imports.
  function nearbyRemarks(doc, slide, draft = slide.turnId) {
    const rows = [];
    let cutoff;
    function omitted(distance, index) {
      if (
        !cutoff ||
        distance < cutoff.distance ||
        (distance === cutoff.distance && index < cutoff.index)
      )
        cutoff = { distance, index };
    }
    for (let index = 0; index < doc.captions.length; index++) {
      const t = doc.captions[index];
      const distance = Math.abs(t.at - slide.at);
      const rank = t.id === slide.turnId || t.id === draft ? -1 : distance;
      if (rank > 30000) continue;
      if (rows.length === 15 && rank >= rows[14].rank) {
        omitted(distance, index);
        continue;
      }
      const pos = rows.findIndex((r) => r.rank > rank);
      rows.splice(pos < 0 ? rows.length : pos, 0, { t, index, distance, rank });
      if (rows.length > 15) {
        const dropped = rows.pop();
        omitted(dropped.distance, dropped.index);
      }
    }
    if (!rows.length) return [];
    const timeline = doc.captureHealth?.timeline || [];
    const resolve = S.createTextResolver(doc),
      speaker = S.createSpeakerResolver(doc);
    return rows
      .sort((a, b) => a.t.at - b.t.at || a.index - b.index)
      .map(({ t, distance, rank, index }) => {
        const gap = timeline.some(
          (e, n) =>
            [
              "paused",
              "captions-off",
              "selector-warning",
              "meeting-unavailable",
              "storage-error",
            ].includes(e.state) &&
            e.at <= Math.max(t.at, slide.at) &&
            (timeline[n + 1]?.at ?? Infinity) > Math.min(t.at, slide.at),
        );
        return {
          id: t.id,
          source: t.sourceTurnId,
          at: t.at,
          speaker: speaker(t),
          text: resolve(t),
          gap,
          // Keep isolated links in the menu, never jump over omitted turns.
          isolated:
            gap ||
            distance > 30000 ||
            !!(
              rank < 0 &&
              cutoff &&
              (distance > cutoff.distance ||
                (distance === cutoff.distance && index > cutoff.index))
            ),
        };
      });
  }
  function adjacentRemarks(rows, id, at) {
    const index = id
      ? rows.findIndex((r) => r.id === id)
      : rows.findLastIndex((r) => r.at <= at);
    if (id && (!rows[index] || rows[index].isolated)) return {};
    const previous = rows[id ? index - 1 : index],
      next = rows[index + 1];
    return {
      earlier: previous?.isolated ? undefined : previous,
      later: next?.isolated ? undefined : next,
    };
  }
  async function draw(canvas, value, valid) {
    const parts = /^data:image\/(png|webp|jpeg);base64,/.exec(value);
    if (!parts || value.length > 5 * 1024 * 1024)
      throw Error("Image unavailable.");
    const blob = new Blob(
      [
        Uint8Array.from(atob(value.slice(parts[0].length)), (c) =>
          c.charCodeAt(0),
        ),
      ],
      { type: "image/" + parts[1] },
    );
    const bitmap = await createImageBitmap(blob);
    try {
      if (!valid()) return;
      if (
        bitmap.width * bitmap.height > 12000000 ||
        bitmap.width > 8192 ||
        bitmap.height > 8192
      )
        throw Error("Image too large.");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
  }
  function download(data, name, type) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = el(document.body, "a");
    a.download = name;
    a.href = url;
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }
  function mount(o) {
    const host = ui("view-slides"),
      status = ui("slide-message"),
      save = ui("save-slide"),
      halt = ui("stop-slides");
    const ask = async (type, p) =>
      (await o.request("slides:" + type, p, true)).data;
    const notify = (message, error = false) => o.announce(message, error);
    const issue = (e) =>
      notify(e?.message || "Slides unavailable. Reopen the meeting.", true);
    let sid = null,
      projectId = null,
      items = [],
      epoch = 0,
      pending = null,
      lastUndo = null,
      dirty = false,
      discussionChanged = null,
      seenView = false;
    const selectedIds = new Set(),
      blankIds = new Set(),
      byTurn = new Map(),
      thumbs = new Map();
    const selected = () => items.filter((i) => selectedIds.has(i.id));
    const image = (id) => ask("image", { sessionId: sid, id });
    const title = (i) => i.title || "Slide " + (items.indexOf(i) + 1);
    const clock = (at) => S.formatClock(Math.max(0, at - o.doc().startedAt));
    const label = (i) => title(i) + " · " + clock(i.at);
    function task(fn) {
      return () => {
        const at = epoch;
        void Promise.resolve()
          .then(fn)
          .catch((e) => {
            if (at === epoch) issue(e);
          });
      };
    }
    const header = el(host, "section", "", "slide-section slide-source");
    const intro = el(header, "div", "", "slide-intro");
    const illustration = el(intro, "span", "", "slide-symbol");
    illustration.dataset.icon = "presentation";
    illustration.setAttribute("aria-hidden", "true");
    const headline = el(intro, "h2");
    const summary = el(intro, "p");
    const setupHost = el(header, "div");
    const saveHere = button(header, "Save slide", saveSlide, "slide-save-now");
    saveHere.dataset.icon = "camera";
    saveHere.title = "Save slide · Take one screenshot of the approved area";
    saveHere.className = "button button-primary";
    const saved = el(ui("slide-status"), "div", "", "slide-saved");
    ui("slide-status").prepend(saved);
    saved.append(status);
    const preview = button(saved, "", null, "slide-check-save");
    preview.hidden = true;
    preview.className = "text-button";
    preview.dataset.icon = "eye";
    preview.setAttribute("aria-haspopup", "dialog");
    const peek = el(document.body, "div", "", "slide-peek");
    peek.id = "slide-peek";
    peek.setAttribute("popover", "auto");
    peek.setAttribute("role", "dialog");
    peek.setAttribute("aria-labelledby", "slide-peek-heading");
    preview.setAttribute("popovertarget", peek.id);
    const undo = button(
      ui("slide-status"),
      "Undo",
      task(undoChange),
      "slide-undo",
    );
    undo.hidden = true;
    const galleryHost = el(host, "section", "", "slide-section slide-library");
    const panel = el(galleryHost, "div", "", "slide-row slide-library-head");
    const count = el(panel, "h2", "Gallery");
    const selectBrief = button(
      panel,
      "Select Brief",
      () => {
        resetSearch();
        selectedIds.clear();
        for (const i of items) if (i.brief) selectedIds.add(i.id);
        render();
      },
      "slides-select-brief",
    );
    selectBrief.title = "Select all slides included in the Brief";
    const tools = el(galleryHost, "div", "", "slide-search");
    const lookup = el(tools, "label", "", "slide-lookup");
    lookup.dataset.icon = "search";
    const filter = el(lookup, "input");
    filter.id = "slides-find";
    filter.type = "search";
    filter.placeholder = "Find slides";
    filter.setAttribute(
      "aria-label",
      "Find slides by title, note, time, speaker or linked remark",
    );
    filter.maxLength = 160;
    const subset = el(tools, "select");
    subset.id = "slides-filter";
    subset.setAttribute("aria-label", "Filter slides");
    for (const [value, name] of [
      ["all", "All slides"],
      ["brief", "In Brief"],
      ["linked", "Linked"],
      ["silent", "Time only"],
      ["selected", "Selected"],
    ])
      subset.add(new Option(name, value));
    function resetSearch() {
      filter.value = "";
      subset.value = "all";
      project?.clearResults();
    }
    const queryResults = el(galleryHost, "p", "", "legal-note slide-results");
    queryResults.setAttribute("role", "status");
    const reset = button(
      galleryHost,
      "Show all slides",
      () => {
        resetSearch();
        render();
        filter.focus();
      },
      "slides-reset",
    );
    const projectHost = el(galleryHost, "div", "", "slide-project");
    const gallery = el(galleryHost, "div", "", "slide-gallery");
    gallery.id = "slide-gallery";
    const selectionBar = el(
      galleryHost,
      "div",
      "",
      "slide-row slide-selection",
    );
    const selectedCount = el(selectionBar, "strong");
    selectedCount.setAttribute("role", "status");
    const clearButton = button(
      selectionBar,
      "Clear",
      () => {
        selectedIds.clear();
        if (subset.value === "selected") subset.value = "all";
        render();
        filter.focus({ preventScroll: true });
      },
      "slides-clear",
    );
    clearButton.setAttribute("aria-label", "Clear selection");
    const scope = el(galleryHost, "p", "", "legal-note slide-scope");
    const visionHost = el(host, "div"),
      filesHost = el(host, "div", "", "slide-section slide-files");
    const viewer = el(document.body, "dialog", "", "slide-viewer");
    viewer.setAttribute("aria-labelledby", "slide-heading");
    viewer.id = "slide-viewer";
    function close() {
      if (dirty && !confirm("Discard unsaved slide edits?")) return;
      viewer.close();
    }
    viewer.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    viewer.addEventListener("close", () => {
      if (viewer.open) return;
      dirty = false;
      discussionChanged = null;
      viewer.onkeydown = null;
      viewer.querySelectorAll("canvas").forEach(release);
      viewer.replaceChildren();
    });
    const context = () => {
      const d = o.doc();
      return d?.id &&
        o.active() &&
        !["paused", "ended"].includes(d.captureStatus)
        ? {
            sessionId: d.id,
            tabId: o.tab(),
            projectId: o.project()?.id || null,
            title: d.title,
          }
        : null;
    };
    let lastMode;
    function sourceControls({ active, recheck }) {
      const live = !!context();
      const mode = [
        live,
        active,
        !!recheck,
        !!items.length,
        o.doc()?.captureStatus,
      ].join(".");
      if (mode === lastMode) return;
      lastMode = mode;
      setupHost.hidden = !live;
      saveHere.hidden = !live || !active;
      header.hidden = !live && !!items.length;
      intro.hidden = !!items.length || active || !!recheck;
      header.classList.toggle("slide-welcome", !intro.hidden);
      headline.textContent = live
        ? "Capture a slide or demo"
        : "No slides saved";
      summary.textContent = live
        ? "Choose an area to save a screenshot alongside the discussion. Each image stays in your local vault."
        : o.doc()?.captureStatus === "paused"
          ? "Resume the meeting and choose a source to save screenshots."
          : "Save screenshots during a live meeting, or restore a slide backup for this meeting.";
    }
    function changed(state) {
      if (state.busy || !state.active) hidePeek();
      halt.hidden = !state.active;
      preview.disabled = save.disabled = saveHere.disabled = state.busy;
      sourceControls(state);
      const action = state.recheck ? "Check crop" : "Save slide";
      if (save.textContent !== action) save.textContent = action;
      status.classList.toggle("slide-warning", !!state.recheck);
      const last =
        state.lastAt && state.lastAt !== lastUndo?.added?.at
          ? " · " + clock(state.lastAt)
          : "";
      status.textContent = state.active
        ? (state.busy ? "Saving…" : state.automatic ? "Monitoring" : "Ready") +
          " · " +
          state.label +
          " · " +
          state.count +
          last
        : state.recheck
          ? state.recheck + " Slides off."
          : "Slides off";
      status.title = (context()?.title || "") + " · " + state.status;
    }
    const capture = root.MinutesSlideCapture.mount({
      host: setupHost,
      context,
      notify,
      changed,
      validate: (ctx) => ask("validate", ctx),
      onStop: (ctx) => ctx.callTag && ask("stop", ctx),
      persist: async (p, signal, blank) => {
        const at = epoch;
        signal.throwIfAborted();
        const i = await ask("add", p);
        if (at !== epoch || signal.aborted) return false;
        pending = null;
        if (!items.some((t) => t.id === i.id)) items.push(i);
        if (blank) blankIds.add(i.id);
        projectId = i.projectId;
        if (!p.auto) setUndo({ added: i, tabId: p.tabId });
        sync();
        if (blank)
          notify(
            "The image saved at " +
              clock(i.at) +
              " looks blank. Check Slides and reselect the source if needed.",
            true,
          );
        else
          notify(
            "Slide saved locally · " +
              clock(i.at) +
              (i.turnId ? " · Discussion linked" : " · Time only"),
          );
        return true;
      },
    });
    setupHost.querySelector(".slide-buttons").prepend(saveHere);
    const api = {
      ...o,
      host: visionHost,
      selectionBar,
      selected,
      image,
      showSlide: open,
      project: () => {
        const p = o.project();
        return p?.id === projectId ? p : null;
      },
    };
    const briefLinks = el(ui("view-brief"), "section", "", "slide-section");
    briefLinks.id = "brief-exhibits";
    briefLinks.hidden = true;
    function brief() {
      const rows = items.filter((i) => i.brief);
      briefLinks.hidden = !rows.length;
      briefLinks.replaceChildren();
      if (!rows.length) return;
      el(briefLinks, "h3", "Selected exhibits");
      el(
        briefLinks,
        "p",
        "Open an image to review it, or prepare copies for illustrated minutes.",
        "legal-note",
      );
      for (const i of rows)
        button(briefLinks, label(i), () => open(i.id)).dataset.icon =
          "presentation";
      button(
        briefLinks,
        "Prepare exhibits",
        () => {
          o.setView("slides");
          selectBrief.click();
          gallery.scrollIntoView({ block: "start" });
        },
        "brief-prepare-slides",
      );
    }
    const vision = root.MinutesSlideVision?.mount(api);
    const files = root.MinutesSlideFiles?.mount({
      ...api,
      host: filesHost,
      project: o.project,
      ask,
      notify,
      task,
      draw,
      el,
      button,
      field,
      release,
      download,
      clock,
      title,
      reload,
      vision,
      projectId: () => projectId,
      all: () => items,
      epoch: () => epoch,
    });
    if (ui("slides-export")) ui("slides-export").dataset.icon = "download";
    const project = root.MinutesSlideSearch?.mount({
      ...api,
      host: projectHost,
      project: o.project,
      reveal: async (id) => {
        await reload();
        open(id);
      },
      query: () => filter.value.trim(),
      ask,
      el,
      button,
      task,
      projectId: () => projectId,
    });
    filter.addEventListener("input", () => {
      project?.clearResults();
      render();
    });
    subset.addEventListener("change", render);
    ui("illustrated").addEventListener("click", () => files?.open());
    async function saveSlide(event) {
      // Disabling a focused button during capture sends focus to the body.
      // A shortcut invoked from another control must leave that control alone.
      const control = event.currentTarget,
        focused = document.activeElement === control,
        view = o.view(),
        at = epoch;
      const saved = await capture.save();
      const recheck = capture.state().recheck;
      if (
        (saved || recheck) &&
        focused &&
        at === epoch &&
        view === o.view() &&
        document.activeElement === document.body
      )
        (recheck && control === saveHere ? ui("slide-setup") : control).focus({
          preventScroll: true,
        });
    }
    save.addEventListener("click", saveSlide);
    halt.addEventListener("click", () => capture.stop());
    function setUndo(value) {
      hidePeek();
      const focused = document.activeElement;
      lastUndo = value;
      undo.hidden = !value;
      undo.textContent = value?.removed ? "Undo remove" : "Undo save";
      const i = value?.added;
      preview.hidden = !i;
      preview.textContent = i ? "Preview " + clock(i.at) : "";
      preview.title = i
        ? "Show the last manually saved slide and its discussion in this panel"
        : "";
      if ((focused === preview && !i) || (focused === undo && !value))
        save.focus({ preventScroll: true });
    }
    // Only a deliberate reveal reads the saved thumbnail. Never retain a
    // capture buffer or replace an open preview with a later automatic save.
    function hidePeek() {
      if (peek.matches(":popover-open")) peek.hidePopover();
    }
    peek.addEventListener("beforetoggle", (event) => {
      if (event.newState === "closed") {
        if (peek.contains(document.activeElement) && document.hasFocus())
          preview.focus({ preventScroll: true });
        peek.querySelectorAll("canvas").forEach(release);
        peek.replaceChildren();
        return;
      }
      const action = lastUndo,
        i = items.find((s) => s.id === action?.added?.id),
        doc = o.doc();
      if (
        !i ||
        doc?.id !== sid ||
        sid !== i.sessionId ||
        action.tabId !== o.tab() ||
        capture.state().busy ||
        i.revision !== action.added.revision
      ) {
        event.preventDefault();
        return;
      }
      const head = el(peek, "div", "", "slide-row slide-viewer-head");
      el(head, "h2", label(i)).id = "slide-peek-heading";
      const closePeek = button(head, "", hidePeek, "slide-peek-close");
      closePeek.dataset.icon = "x";
      closePeek.setAttribute("aria-label", "Close slide preview");
      closePeek.autofocus = true;
      const { width, height } = i.crop;
      el(
        peek,
        "p",
        "Saved locally · " + width + " × " + height + " px",
        "slide-meta",
      );
      const canvas = el(peek, "canvas");
      release(canvas);
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "Saved thumbnail of " + title(i));
      const progress = el(peek, "p", "Loading preview…", "legal-note");
      progress.setAttribute("role", "status");
      if (blankIds.has(i.id))
        el(peek, "p", "This image looks blank.", "slide-alert");
      const turn = i.turnId && doc.captions.find((t) => t.id === i.turnId);
      if (turn) {
        const quote = el(peek, "p", "", "slide-passage");
        el(quote, "strong", S.displayName(doc, turn) + " · " + clock(turn.at));
        el(quote, "span", S.resolvedText(doc, turn));
      } else
        el(
          peek,
          "p",
          i.turnId
            ? "Linked remark unavailable."
            : "Time only · No remark linked.",
          "legal-note",
        );
      const actions = el(peek, "div", "", "slide-row");
      button(
        actions,
        "Edit slide & link",
        () => {
          hidePeek();
          open(i.id);
        },
        "slide-peek-edit",
      ).className = "button button-primary";
      if (turn)
        button(
          actions,
          "Jump to discussion",
          () => {
            hidePeek();
            o.jump(turn.id);
          },
          "slide-peek-jump",
        ).className = "text-button";
      const current = () =>
        canvas.isConnected &&
        lastUndo === action &&
        action.tabId === o.tab() &&
        sid === i.sessionId;
      if (root.MinutesCaptureHealth?.limited()) {
        progress.textContent = "Preview paused to protect caption saving.";
        return;
      }
      void ask("thumb", { sessionId: sid, id: i.id })
        .then(async (value) => {
          if (!current()) return;
          await draw(canvas, value, current);
          if (current()) progress.remove();
        })
        .catch(() => {
          if (current())
            progress.textContent =
              "Preview unavailable. Open Edit slide to check the original.";
        });
    });
    peek.addEventListener("focusout", (event) => {
      if (
        event.relatedTarget instanceof Node &&
        !peek.contains(event.relatedTarget)
      )
        requestAnimationFrame(() => {
          if (!peek.contains(document.activeElement)) hidePeek();
        });
    });
    root.addEventListener("blur", hidePeek);
    chrome.tabs.onActivated.addListener(hidePeek);
    document.addEventListener("visibilitychange", hidePeek);
    async function undoChange() {
      const current = lastUndo,
        at = epoch;
      if (!current) return;
      if (current.removed)
        await ask("restore", {
          ...current.removed,
          startedAt: o.doc().startedAt,
          confirm: true,
        });
      else
        await ask("remove", {
          id: current.added.id,
          sessionId: sid,
          revision: current.added.revision,
        });
      if (epoch !== at) return;
      if (current === lastUndo) setUndo(null);
      await reload();
      notify(current.removed ? "Slide restored." : "Slide save undone.");
    }
    function finishEdit(editor) {
      // A pending write belongs to the slide that started it. Closing the
      // dialog and opening another image must preserve the new editor.
      if (!viewer.open || !editor.isConnected) return;
      dirty = false;
      viewer.close();
    }
    async function remove(i, editor) {
      const at = epoch;
      const p = { sessionId: sid, id: i.id };
      const full = await image(i.id);
      const thumbnail = await ask("thumb", p);
      if (epoch !== at) return;
      await ask("remove", { ...p, revision: i.revision });
      if (epoch !== at) return;
      finishEdit(editor);
      setUndo({ removed: { ...i, image: full, thumbnail } });
      selectedIds.delete(i.id);
      await reload();
      notify("Slide removed. Undo is available until the next change or lock.");
    }
    async function update(i, patch, editor) {
      const at = epoch;
      const v = await ask("update", {
        sessionId: sid,
        id: i.id,
        revision: i.revision,
        ...patch,
      });
      if (at !== epoch) return;
      // A view change may have refreshed the same immutable IDs while
      // the editor was open. Do not bind a save to object identity.
      pending = null;
      const idx = items.findIndex((current) => current.id === i.id);
      finishEdit(editor);
      setUndo(null);
      if (idx < 0) return reload();
      items[idx] = v;
      sync();
      notify("Slide updated.");
    }
    function editDiscussion(i, changed) {
      const box = el(viewer, "div", "", "slide-field slide-discussion");
      const row = el(box, "div", "", "slide-row");
      el(row, "label", "Discussion").htmlFor = "slide-link";
      const earlier = button(row, "Earlier", () => step(-1), "slide-earlier");
      const later = button(row, "Later", () => step(1), "slide-later");
      earlier.setAttribute("aria-label", "Earlier remark");
      later.setAttribute("aria-label", "Later remark");
      const picker = el(box, "select");
      picker.id = "slide-link";
      const passage = el(box, "p", "", "slide-passage");
      passage.setAttribute("role", "status");
      passage.tabIndex = 0;
      const notice = el(box, "p", "", "legal-note");
      notice.id = "slide-link-notice";
      notice.setAttribute("role", "status");
      picker.setAttribute("aria-describedby", notice.id);
      const refresh = button(
        box,
        "Refresh nearby remarks",
        () => {
          populate(picker.value);
          picker.focus();
        },
        "slide-link-refresh",
      );
      refresh.className = "text-button";
      const saved = i.turnId || "";
      let rows;
      const remarkLabel = (r) => clock(r.at) + " · " + r.speaker;
      const selected = () => rows.find((r) => r.id === picker.value);
      function populate(id) {
        rows = nearbyRemarks(o.doc(), i, id);
        refresh.hidden = true;
        picker.replaceChildren(
          new Option("Time only · no speaker assumed", ""),
        );
        if (saved && !rows.some((r) => r.id === saved))
          picker.add(new Option("Linked remark unavailable", saved));
        for (const r of rows)
          picker.add(
            new Option(remarkLabel(r) + " · " + r.text.slice(0, 100), r.id),
          );
        picker.value = id;
        const missing = id && picker.selectedIndex < 0;
        if (missing) {
          picker.value = saved;
          changed();
        }
        showLink(
          missing
            ? "That remark is unavailable. The original selection is shown."
            : "",
        );
      }
      function showLink(message = "") {
        const turn = selected();
        const options = adjacentRemarks(rows, picker.value, i.at);
        earlier.disabled = !options.earlier;
        later.disabled = !options.later;
        earlier.hidden = later.hidden =
          !rows.length || (rows.length === 1 && rows[0].id === saved);
        passage.hidden = !turn;
        passage.replaceChildren();
        // The selected remark is printed in full just below the menu.
        // Keep every option's text and ID intact for comparison and search.
        picker.querySelector("option[label]")?.removeAttribute("label");
        if (turn) {
          const position =
            rows.length > 1
              ? " · " + (rows.indexOf(turn) + 1) + " of " + rows.length
              : "";
          picker.selectedOptions[0].label = remarkLabel(turn) + position;
          el(
            passage,
            "span",
            turn.speaker + " · " + clock(turn.at) + " · ",
            "sr-only",
          );
          el(passage, "span", turn.text).dir = "auto";
          passage.scrollTop = 0;
        }
        notice.textContent =
          message ||
          (turn?.gap ||
          (!options.earlier && !options.later && rows.some((r) => r.gap))
            ? "Possible capture gap. Check the remark before linking."
            : !rows.length && !saved
              ? "No remarks within 30 seconds."
              : "");
      }
      function step(direction) {
        const { earlier, later } = adjacentRemarks(rows, picker.value, i.at);
        const target = direction < 0 ? earlier : later;
        if (!target || picker.disabled) return;
        const focused = document.activeElement;
        picker.value = target.id;
        changed();
        showLink();
        if (focused instanceof HTMLButtonElement && focused.disabled)
          picker.focus({ preventScroll: true });
      }
      picker.addEventListener("change", () => {
        changed();
        showLink();
      });
      // Keep the menu steady during live speech. A refresh or a failed
      // preflight never replaces the title, notes or Brief checkbox.
      discussionChanged = (delta) => {
        if (
          delta?.turns?.some(
            (t) =>
              Math.abs(t.at - i.at) <= 30000 ||
              t.id === saved ||
              t.id === picker.value,
          )
        )
          refresh.hidden = false;
      };
      function reviewed() {
        const id = picker.value;
        if (!id || id === saved) return true;
        const t = selected();
        const now = nearbyRemarks(o.doc(), i, id).find((r) => r.id === id);
        if (
          t &&
          now &&
          t.source === now.source &&
          t.at === now.at &&
          t.speaker === now.speaker &&
          t.text === now.text &&
          t.gap === now.gap
        )
          return true;
        populate(id);
        if (now) showLink("This remark changed. Check it before saving.");
        picker.focus();
        return false;
      }
      populate(saved);
      return {
        controls: [picker, earlier, later, refresh],
        reviewed,
        changed: () => picker.value !== saved,
        patch: () =>
          picker.value === saved ? {} : { turnId: picker.value || null },
      };
    }
    function open(id, direction = 0) {
      const i = items.find((i) => i.id === id);
      if (!i || (viewer.open && !direction)) return;
      if (direction && dirty && !confirm("Discard unsaved slide edits?"))
        return;
      const at = epoch;
      dirty = false;
      viewer.querySelectorAll("canvas").forEach(release);
      viewer.replaceChildren();
      const head = el(viewer, "div", "", "slide-row slide-viewer-head");
      el(head, "h2", label(i)).id = "slide-heading";
      button(head, "Close", close, "slide-close");
      const visible = Array.from(
        gallery.children,
        (card) => /** @type {HTMLElement} */ (card).dataset.id,
      );
      const order = visible.includes(id) ? visible : items.map((s) => s.id);
      const index = order.indexOf(id);
      const nav = el(viewer, "div", "", "slide-row slide-navigation");
      nav.hidden = order.length < 2;
      const prev = button(
        nav,
        "",
        () => open(order[index - 1], -1),
        "slide-previous",
      );
      prev.title = "Previous slide";
      prev.setAttribute("aria-label", prev.title);
      prev.dataset.icon = "chevron-left";
      prev.disabled = index === 0;
      el(
        nav,
        "span",
        index +
          1 +
          " of " +
          order.length +
          (order.length === items.length ? "" : " matches"),
      ).setAttribute("role", "status");
      const next = button(
        nav,
        "",
        () => open(order[index + 1], 1),
        "slide-next",
      );
      next.title = "Next slide";
      next.setAttribute("aria-label", next.title);
      next.dataset.icon = "chevron-right";
      next.disabled = index === order.length - 1;
      viewer.onkeydown = (event) => {
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !event.target.closest("button") ||
          event.repeat
        )
          return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const left = event.key === "ArrowLeft";
          if (event.target.closest(".slide-discussion"))
            (left ? ui("slide-earlier") : ui("slide-later")).click();
          else (left ? prev : next).click();
        }
      };
      const { width, height } = i.crop;
      const sourceName = {
        area: "Teams area",
        tab: "Teams tab",
        window: "Window",
        monitor: "Screen",
      }[i.source];
      el(
        viewer,
        "p",
        (sourceName || i.source) +
          " · " +
          width +
          " × " +
          height +
          " px · " +
          (i.auto ? "Automatic" : "Manual"),
        "legal-note",
      );
      if (blankIds.has(i.id))
        el(
          viewer,
          "p",
          "This image looks blank. Check the source before saving another.",
          "slide-alert",
        );
      const zoom = el(viewer, "div", "", "slide-row slide-zoom");
      zoom.setAttribute("role", "group");
      zoom.setAttribute("aria-label", "Image zoom");
      const frame = el(viewer, "div", "", "slide-scroll");
      frame.tabIndex = 0;
      frame.setAttribute("role", "region");
      frame.setAttribute("aria-label", "Pan saved presentation");
      const canvas = el(frame, "canvas");
      canvas.width = canvas.height = 0;
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", title(i));
      for (const [text, value] of [
        ["Fit", "100%"],
        ["Actual", width + "px"],
        ["2×", width * 2 + "px"],
        ["4×", width * 4 + "px"],
      ]) {
        const control = button(zoom, text, () => {
          canvas.style.width = value;
          for (const b of zoom.children)
            b.setAttribute("aria-pressed", String(b === control));
        });
        control.setAttribute("aria-pressed", String(text === "Fit"));
      }
      const discussion = editDiscussion(i, markDirty);
      const name = field(viewer, "Title", "slide-title");
      name.value = i.title;
      name.placeholder = title(i);
      name.maxLength = 140;
      const notes = field(viewer, "Notes", "slide-notes", "textarea");
      notes.maxLength = 2000;
      notes.value = i.notes;
      notes.placeholder = "Add context for the report";
      const brief = field(
        viewer,
        "Include in Brief",
        "slide-brief",
        "checkbox",
      );
      brief.checked = i.brief;
      function markDirty() {
        dirty =
          discussion.changed() ||
          name.value !== i.title ||
          notes.value !== i.notes ||
          brief.checked !== i.brief;
      }
      for (const input of [notes, name, brief])
        input.addEventListener("input", markDirty);
      const bar = el(viewer, "div", "", "slide-row slide-viewer-actions");
      function editTask(write, check = () => true) {
        return task(async () => {
          if (
            at !== epoch ||
            !head.isConnected ||
            !viewer.open ||
            commit.disabled ||
            !check()
          )
            return;
          const controls = [
            prev,
            next,
            ...discussion.controls,
            notes,
            name,
            brief,
            commit,
            discard,
          ].filter((node) => !node.disabled);
          for (const node of controls) node.disabled = true;
          try {
            await write();
          } finally {
            for (const node of controls) node.disabled = false;
          }
        });
      }
      const commit = button(
        bar,
        "Save changes",
        editTask(
          () =>
            update(
              i,
              {
                title: name.value.trim(),
                notes: notes.value,
                brief: brief.checked,
                ...discussion.patch(),
              },
              head,
            ),
          discussion.reviewed,
        ),
        "slide-edit-save",
      );
      commit.className = "button button-primary";
      commit.dataset.icon = "check";
      const discard = button(
        bar,
        "Remove",
        editTask(() => remove(i, head)),
        "slide-remove",
      );
      if (!viewer.open) viewer.showModal();
      else {
        const target = direction === 1 ? next : prev;
        (target.disabled ? (direction === 1 ? prev : next) : target).focus();
      }
      viewer.scrollTop = 0;
      void image(id)
        .then((value) =>
          draw(
            canvas,
            value,
            () => at === epoch && viewer.open && canvas.isConnected,
          ),
        )
        .catch(() => {
          if (at === epoch && canvas.isConnected)
            el(frame, "p", "Image unavailable. Reopen to retry.");
        });
    }
    // Decode only visible thumbnails, with one private read at a time.
    let reading = false;
    async function readNext() {
      if (reading) return;
      reading = true;
      try {
        while (thumbs.size) {
          if (/** @type {any} */ (globalThis).MinutesCaptureHealth?.limited())
            return;
          const [c, id] = thumbs.entries().next().value;
          thumbs.delete(c);
          const at = epoch;
          try {
            const value = await ask("thumb", { id, sessionId: sid });
            await draw(
              c,
              value,
              () => at === epoch && c.isConnected && c.dataset.seen,
            );
          } catch {
            if (c.isConnected)
              c.setAttribute(
                "aria-label",
                "Thumbnail unavailable. Open original.",
              );
          }
        }
      } finally {
        reading = false;
      }
    }
    globalThis.addEventListener?.("minutes-health-recovered", () => {
      if (thumbs.size) void readNext();
    });
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const c = /** @type {any} */ (e.target);
          if (e.isIntersecting && c.isConnected) {
            c.dataset.seen = "true";
            thumbs.set(c, c.dataset.id);
          } else {
            delete c.dataset.seen;
            thumbs.delete(c);
            release(c);
          }
        }
        void readNext();
      },
      { rootMargin: "160px" },
    );
    function unload() {
      observer.disconnect();
      thumbs.clear();
      gallery.querySelectorAll("canvas").forEach(release);
      gallery.replaceChildren();
    }
    function choice() {
      sourceControls(capture.state());
      count.textContent = "Gallery · " + items.length;
      panel.hidden = !items.length;
      tools.hidden = !items.length && !o.project()?.id && !filter.value;
      selectBrief.hidden = !items.some((i) => i.brief);
      selectionBar.hidden = !selectedIds.size;
      selectedCount.textContent = selectedIds.size + " selected";
      scope.hidden = !items.length;
      selectionBar.classList.toggle("slide-archive-selection", !context());
      vision?.refresh();
      files?.refresh();
    }
    function render() {
      unload();
      choice();
      if (o.view() !== "slides" || !sid) return;
      const q = filter.value.trim().toLowerCase(),
        doc = o.doc();
      const mode = subset.value;
      const scoped = Boolean(q || mode !== "all");
      galleryHost.hidden =
        !items.length &&
        !o.project()?.id &&
        !doc.provenance?.sourceSessionIds?.length &&
        !scoped;
      const terms = [
        ...(o.project()?.id === projectId ? o.project()?.terms || [] : []),
        ...(doc.glossary || []).flatMap((g) =>
          [g.term, g.replacement].filter(Boolean),
        ),
      ];
      const glossary =
        q &&
        terms
          .filter((t) => t.toLowerCase().includes(q))
          .slice(0, 8)
          .join(", ");
      const matches = (text) => text.toLowerCase().includes(q);
      const alias = (doc.glossary || [])
        .flatMap(({ term, replacement }) =>
          q && [term, replacement].some((v) => v?.toLowerCase() === q)
            ? [term, replacement].filter(Boolean)
            : [],
        )
        .slice(0, 6);
      const match = (text) =>
        matches(text) ||
        alias.some((a) => text.toLowerCase().includes(a.toLowerCase()));
      const excerpt = (text, max = 110) => {
        if (text.length <= max) return text;
        const start = Math.max(0, text.toLowerCase().indexOf(q) - 28);
        return (
          (start ? "…" : "") +
          text.slice(start, start + max) +
          (text.length > start + max ? "…" : "")
        );
      };
      const rows = new Map();
      if (byTurn.size)
        for (const turn of doc.captions)
          if (byTurn.has(turn.id)) rows.set(turn.id, turn);
      let resolve, name;
      let n = 0;
      for (const i of items) {
        const t = rows.get(i.turnId);
        if (
          (mode === "brief" && !i.brief) ||
          (mode === "selected" && !selectedIds.has(i.id)) ||
          (mode === "linked" && !t) ||
          (mode === "silent" && t)
        )
          continue;
        if (t) {
          resolve ??= S.createTextResolver(doc);
          name ??= S.createSpeakerResolver(doc);
        }
        const speech = t ? resolve(t) : "";
        const speaker = t ? name(t) : "";
        const meta = match(label(i) + " " + i.notes);
        const originalHit =
          q && t && !meta && !match(speech) && !match(speaker) && match(t.text);
        if (!meta && !match(speech) && !match(speaker) && !originalHit)
          continue;
        const card = el(gallery, "article", "", "slide-tile");
        card.dataset.id = i.id;
        const img = button(card, "", () => open(i.id));
        img.className = "slide-open";
        img.setAttribute("aria-label", "Open " + label(i));
        const c = el(img, "canvas");
        c.width = c.height = 0;
        c.dataset.id = i.id;
        c.setAttribute("aria-hidden", "true");
        observer.observe(c);
        const caption = el(img, "span", "", "slide-caption");
        el(caption, "strong", title(i), "slide-name");
        const metaLine = el(caption, "span", "", "slide-meta");
        el(metaLine, "span", clock(i.at));
        if (i.brief) el(metaLine, "span", "In Brief", "slide-brief-tag");
        if (i.notes) el(caption, "span", excerpt(i.notes), "slide-note");
        const picked = field(card, "", "choose-" + i.id, "checkbox");
        picked.setAttribute("aria-label", "Select " + label(i));
        picked.parentElement.title = "Select for export or backup";
        picked.checked = selectedIds.has(i.id);
        picked.addEventListener("change", () => {
          if (picked.checked) selectedIds.add(i.id);
          else selectedIds.delete(i.id);
          if (mode === "selected") {
            const next = card.nextElementSibling || card.previousElementSibling;
            const nextId = next?.dataset.id;
            render();
            (ui("choose-" + nextId) || subset).focus();
          } else choice();
        });
        if (blankIds.has(i.id))
          el(
            card,
            "p",
            "This image looks blank. Open it to check.",
            "slide-alert",
          );
        if (t) {
          const passage = el(card, "p", "", "slide-passage");
          el(passage, "strong", speaker + " · ");
          el(
            passage,
            "span",
            originalHit
              ? "Original wording · " + excerpt(t.text)
              : excerpt(speech),
          );
          const jump = button(card, "Jump to discussion", () =>
            o.jump(i.turnId),
          );
          jump.className = "text-button slide-jump";
          jump.dataset.icon = "arrow-up-right";
        } else el(card, "p", "Time only · Open to link a remark", "legal-note");
        n++;
      }
      queryResults.hidden = !scoped;
      reset.hidden = !scoped || n > 0;
      queryResults.textContent =
        (glossary ? "Glossary · " + glossary + ". " : "") +
        (n ? n + " of " + items.length + " shown" : "No matching slides here") +
        (q ? " · Local text only. Images aren’t scanned." : "");
      scope.textContent =
        (projectId
          ? o.project()?.id === projectId
            ? o.project().name
            : "Saved project · reselect for project tools"
          : "Local vault") +
        " · " +
        (items.reduce((s, i) => s + i.bytes, 0) / 1048576).toFixed(1) +
        " of 96 MiB · 180 slides max";
      project?.refresh();
    }
    function decorate(item, id) {
      const old = item.querySelector(".slide-marker");
      const linked = byTurn.get(id);
      if (!linked) {
        old?.remove();
        return;
      }
      const marker =
        old ||
        el(item.querySelector(".turn-body") || item, "div", "", "slide-marker");
      marker.replaceChildren();
      for (const i of linked) {
        button(marker, title(i) + " · " + clock(i.at), () => {
          resetSearch();
          o.setView("slides");
          render();
          open(i.id);
        }).dataset.icon = "presentation";
      }
    }
    function sync() {
      ui("slide-count").textContent = String(items.length);
      brief();
      byTurn.clear();
      for (const i of items)
        if (i.turnId) {
          if (!byTurn.has(i.turnId)) byTurn.set(i.turnId, []);
          byTurn.get(i.turnId).push(i);
        }
      for (const id of selectedIds)
        if (!items.some((i) => i.id === id)) selectedIds.delete(id);
      document
        .querySelectorAll("#transcript [data-turn-id]")
        .forEach((item) => decorate(item, item.getAttribute("data-turn-id")));
      if (o.view() === "slides") render();
      else choice();
    }
    async function reload() {
      const at = epoch;
      if (!sid) return;
      const ticket = (pending = {});
      const value = await ask("list", { sessionId: sid });
      if (at !== epoch || pending !== ticket) return;
      items = value.items;
      projectId = value.projectId;
      const added = lastUndo?.added;
      if (
        added &&
        !items.some((i) => i.id === added.id && i.revision === added.revision)
      )
        setUndo(null);
      sync();
    }
    function suspend() {
      hidePeek();
      unload();
      seenView = false;
      vision?.suspend();
      project?.reset();
    }
    function clear() {
      epoch++;
      capture.stop();
      suspend();
      setUndo(null);
      if (viewer.open) viewer.close();
      viewer.querySelectorAll("canvas").forEach(release);
      viewer.onkeydown = null;
      discussionChanged = null;
      viewer.replaceChildren();
      dirty = false;
      sid = null;
      items = [];
      projectId = null;
      selectedIds.clear();
      blankIds.clear();
      subset.value = "all";
      byTurn.clear();
      host.removeAttribute("data-session-id");
      scope.textContent = queryResults.textContent = filter.value = "";
      ui("slide-count").textContent = "0";
      briefLinks.hidden = true;
      briefLinks.replaceChildren();
      vision?.clear();
      files?.clear();
    }
    function refresh(delta = undefined) {
      capture.refresh();
      const current = o.doc()?.id || null;
      if (current !== sid) {
        clear();
        if (!current) return;
        sid = current;
        host.dataset.sessionId = sid;
        void reload().catch(issue);
      }
      sourceControls(capture.state());
      if (viewer.open) discussionChanged?.(delta);
      if (ui("slide-setup")) ui("slide-setup").disabled = !context();
      if (o.view() === "slides" && !seenView) {
        seenView = true;
        render();
        if (sid) void reload().catch(issue);
      }
      if (sid && delta === undefined) {
        vision?.refresh();
        if (seenView) project?.refresh();
      }
      if (delta?.replace && sid) void reload().catch(issue);
    }
    root.addEventListener("pagehide", clear);
    return Object.freeze({
      refresh,
      clear,
      suspend,
      stop: () => capture.stop(),
      decorate,
      hasDrafts: () => dirty || !!vision?.hasDrafts(),
      moments: () =>
        items
          .filter((i) => i.turnId)
          .map((i) => ({ turnId: i.turnId, label: label(i) })),
      exportDialog: () => files?.open(),
      openSource: async (id) => {
        await reload();
        open(id);
      },
      reviewReport: (minutes, verify) => {
        selectedIds.clear();
        for (const i of items) if (i.brief) selectedIds.add(i.id);
        sync();
        files?.open(minutes, verify);
      },
    });
  }
  root.MinutesSlides = Object.freeze({ mount, nearbyRemarks, adjacentRemarks });
})(/** @type {any} */ (typeof self !== "undefined" ? self : globalThis));
