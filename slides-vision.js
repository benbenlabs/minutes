/* Local outgoing-copy editor and separate, one-use image approval. Only
   flattened copies can leave here. Gallery pixels and transcripts are read-only. */
(function (root) {
  "use strict";
  const V = /** @type {any} */ (root).MinutesSlideVisionCore;
  const S = /** @type {any} */ (root).MinutesSession;
  const MAX_TEXT = 60000;
  function node(parent, tag, text = "", className = "", id = "") {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    if (id) element.id = "vision-" + id;
    parent.append(element);
    return element;
  }
  function button(parent, label, id, click, primary = false) {
    const b = node(
      parent,
      "button",
      label,
      primary ? "button button-primary" : "button button-quiet",
      id,
    );
    b.type = "button";
    b.addEventListener("click", click);
    return b;
  }
  function field(parent, label, id, type = "text") {
    const wrap = node(
      parent,
      "label",
      "",
      type === "checkbox" ? "check-label" : "backup-field",
    );
    const f = node(
      wrap,
      ["textarea", "select"].includes(type) ? type : "input",
      "",
      "",
      id,
    );
    if (f.tagName === "INPUT") f.type = type;
    const text = node(wrap, "span", label);
    if (type !== "checkbox") wrap.prepend(text);
    return f;
  }
  function hint(parent, text) {
    return node(parent, "p", text, "vision-hint");
  }
  function actions(parent) {
    return node(parent, "div", "", "vision-actions");
  }
  function raster(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  function paint(canvas) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Unable to prepare a local copy.");
    ctx.imageSmoothingEnabled = false;
    return ctx;
  }
  async function flattened(uri) {
    const source = await createImageBitmap(V.blob(uri));
    try {
      const scale = Math.min(
        1,
        V.MAX_SIDE / Math.max(source.width, source.height),
      );
      const canvas = raster(
        Math.max(1, Math.floor(source.width * scale)),
        Math.max(1, Math.floor(source.height * scale)),
      );
      const ctx = paint(canvas);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      source.close();
    }
  }
  function encode(canvas) {
    return new Promise((resolve, reject) => {
      const fail = () =>
        reject(new Error("Unable to make a private copy. Try a smaller crop."));
      canvas.toBlob((data) => {
        if (!data || data.size > V.MAX_ENCODED * 0.75) return fail();
        const reader = new FileReader();
        reader.onerror = fail;
        reader.onload = () => {
          try {
            resolve(V.png(reader.result, true).image);
          } catch {
            fail();
          }
        };
        reader.readAsDataURL(data);
      }, "image/png");
    });
  }
  // Numeric inputs work independently of scale, pointer availability or zoom.
  // Selection is transient. Only applied edits change the outgoing canvas.
  function editor(parent, copy, index, { change, remove, status }) {
    const c = copy.canvas,
      box = node(parent, "section", "", "vision-copy");
    const head = node(box, "div", "", "vision-copy-head");
    const heading = node(
      head,
      "h4",
      "Figure " +
        (index + 1) +
        " · " +
        (copy.slide.title ? copy.slide.title + " · " : "") +
        copy.time,
    );
    const size = hint(head, "");
    const area = node(box, "div", "", "vision-area");
    c.setAttribute("role", "img");
    c.setAttribute(
      "aria-label",
      "Outgoing slide " + (index + 1) + " at " + copy.time,
    );
    area.append(c);
    const outline = node(area, "span", "", "vision-region");
    outline.hidden = true;
    const detail = node(box, "details");
    node(detail, "summary", "Crop or mask a rectangle");
    const controls = node(detail, "div", "", "vision-values");
    const fields = ["x", "y", "width", "height"].map((axis, i) => {
      const input = field(
        controls,
        ["Left", "Top", "Width", "Height"][i] + " (px)",
        "",
        "number",
      );
      input.min = i < 2 ? "0" : "1";
      input.step = "1";
      input.dataset.axis = axis;
      input.addEventListener("input", select);
      return input;
    });
    const row = actions(detail);
    const crop = button(row, "Keep area", "", () => apply(false));
    crop.classList.add("vision-crop");
    const mask = button(row, "Mask area", "", () => apply(true));
    mask.classList.add("vision-mask");
    button(row, "Cancel area", "", () => {
      reset();
      change();
    });
    const drop = button(head, "Remove copy", "", () => remove(copy));
    drop.classList.add("vision-remove");
    const rect = () => fields.map((field) => field.valueAsNumber);
    function select() {
      copy.pending = true;
      const [x, y, w, h] = rect();
      const ok =
        [x, y, w, h].every(Number.isInteger) &&
        x >= 0 &&
        y >= 0 &&
        w > 0 &&
        h > 0 &&
        x + w <= c.width &&
        y + h <= c.height;
      crop.disabled = mask.disabled = !ok;
      outline.hidden = !ok;
      if (ok) {
        for (const [k, v] of Object.entries({
          left: x / c.width,
          top: y / c.height,
          width: w / c.width,
          height: h / c.height,
        }))
          outline.style[k] = v * 100 + "%";
      }
      change();
      status(
        ok
          ? "Keep, mask or cancel the area to continue."
          : "Keep the rectangle within the copy.",
      );
    }
    function reset() {
      outline.hidden = true;
      copy.pending = false;
      size.textContent =
        c.width +
        " × " +
        c.height +
        " px" +
        (copy.edits
          ? " · " +
            copy.edits +
            (copy.edits === 1 ? " edit applied" : " edits applied")
          : "");
      fields.forEach((f, i) => {
        f.value = String([0, 0, c.width, c.height][i]);
        f.max = String([c.width - 1, c.height - 1, c.width, c.height][i]);
      });
      crop.disabled = mask.disabled = true;
    }
    function apply(redact) {
      if (!copy.pending || mask.disabled) return;
      const [x, y, w, h] = rect();
      const ctx = paint(c);
      if (redact) {
        ctx.fillStyle = "#000";
        ctx.fillRect(x, y, w, h);
      } else {
        // Integer 1:1 pixel transfer prevents interpolation from pulling in a
        // surrounding face, label or notification on the crop boundary.
        const pixels = ctx.getImageData(x, y, w, h);
        c.width = w;
        c.height = h;
        paint(c).putImageData(pixels, 0, 0);
      }
      copy.image = null;
      copy.edits++;
      reset();
      change();
      detail.open = false;
      detail.querySelector("summary").focus();
      status(
        redact
          ? "Black mask baked into the copy."
          : "Only this area remains in the copy.",
      );
    }
    let anchor;
    function point(e) {
      const bounds = c.getBoundingClientRect();
      return [
        Math.max(
          0,
          Math.min(
            c.width - 1,
            Math.floor(((e.clientX - bounds.left) * c.width) / bounds.width),
          ),
        ),
        Math.max(
          0,
          Math.min(
            c.height - 1,
            Math.floor(((e.clientY - bounds.top) * c.height) / bounds.height),
          ),
        ),
      ];
    }
    function draw(e) {
      if (anchor?.id !== e.pointerId) return;
      const [x, y] = point(e),
        a = anchor.point;
      const coords = [
        Math.min(x, a[0]),
        Math.min(y, a[1]),
        Math.abs(x - a[0]) + 1,
        Math.abs(y - a[1]) + 1,
      ];
      for (let i = 0; i < 4; i++) fields[i].value = String(coords[i]);
      select();
    }
    c.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      anchor = { id: e.pointerId, point: point(e) };
      detail.open = true;
      draw(e);
    };
    c.onpointermove = draw;
    c.onpointerup = (e) => {
      draw(e);
      anchor = null;
    };
    c.onlostpointercapture = () => {
      anchor = null;
    };
    reset();
    heading.tabIndex = -1;
  }

  function mount(options) {
    const { host, request, doc, project, selected } = options;
    const rpc = async (type, fields = {}) =>
      (await request(type, fields, true)).data;
    host.classList.add("vision-workspace");
    host.replaceChildren();
    const local = node(host, "div", "", "vision-stack vision-local");
    const bar = actions(local);
    node(bar, "h3", "Report copies");
    hint(
      local,
      "Only these copies change. The originals stay encrypted in your vault. Changing the selection discards these edits.",
    );
    const controlsHost = options.selectionBar || bar;
    const prepare = button(controlsHost, "Prepare copies", "prepare", () => {
      if (copies.length) cards.querySelector("h4")?.focus();
      else void load();
    });
    const selectionLimit = hint(
      controlsHost,
      "Choose up to four for a report. Back up larger sets below.",
    );
    const abandon = button(bar, "Discard copies", "discard", () => {
      clearCopies();
      prepare.focus();
      status("Copies discarded.");
    });
    const stage = node(host, "div", "", "vision-stack", "stage");
    hint(
      stage,
      "Drag a box or enter pixels. Keep area crops the copy. Mask area covers it in solid black. Check every image and caption for private details.",
    );
    const cards = node(stage, "div", "", "vision-stack");
    const exportOK = field(
      stage,
      "Use these exact copies in the export preview",
      "exhibits",
      "checkbox",
    );
    const online = node(stage, "details", "", "vision-stack", "online");
    node(online, "summary", "Ask about these images with OpenRouter");
    hint(
      online,
      "Optional external analysis. Connect OpenRouter in Settings. Refreshing requests the catalogue with your key only. A send shares the copies above and the exact text below once.",
    );
    const modelsButton = button(
      online,
      "Refresh image models",
      "models",
      () => void list(),
    );
    const picker = field(online, "Choose one image model", "model", "select");
    picker.add(new Option("Refresh to see eligible models", ""));
    const task = field(online, "Task", "task", "select");
    task.add(new Option("Ask a question", "ask"));
    task.add(new Option("Draft illustrated minutes", "draft"));
    const question = field(online, "Question", "question", "textarea");
    question.maxLength = 500;
    question.rows = 2;
    question.placeholder = "Which dates changed between these slides?";
    const discussion = field(
      online,
      "Discussion to include",
      "discussion",
      "select",
    );
    discussion.add(new Option("Images only", "none"));
    discussion.add(new Option("Linked remarks", "linked"));
    discussion.add(
      new Option("Linked remarks and two turns either side", "nearby"),
    );
    const terms = field(
      online,
      "Include this project’s name and active terms",
      "terms",
      "checkbox",
    );
    const limit = field(
      online,
      "Maximum estimate for this request (USD)",
      "limit",
      "number",
    );
    limit.min = "0.000001";
    limit.step = "any";
    limit.value = "0.25";
    const review = button(
      online,
      "Preview one send",
      "preview",
      () => void preview(),
    );
    const approval = node(online, "div", "", "vision-stack");
    const prompt = field(approval, "Exact outgoing text", "prompt", "textarea");
    prompt.readOnly = true;
    prompt.rows = 8;
    const quote = node(approval, "p", "", "vision-quote", "quote");
    hint(
      approval,
      "The estimate allows 8,192 input tokens per image plus any image fees, one token per text byte, 256 framing tokens and up to 1,024 output tokens with a 25% margin. Actual charges may differ.",
    );
    hint(
      approval,
      "OpenRouter and the listed provider can read these copies. Minutes requests zero retention, denied data collection and no fallback. Account settings may permit safety retention. Check ZDR only and disable prompt logging in OpenRouter. Cancellation cannot recall shared data.",
    );
    const consent = field(
      approval,
      "I reviewed these exact images, text, destination and cost. I approve sharing them once, with possible charges.",
      "consent",
      "checkbox",
    );
    const send = button(
      approval,
      "Send images once",
      "send",
      () => void generate(),
      false,
    );
    const cancel = button(host, "Cancel request", "cancel", () => suspend());
    const notice = node(host, "p", "", "vision-status", "status");
    notice.setAttribute("role", "status");
    const answer = node(host, "div", "", "vision-stack", "answer");
    const edit = node(host, "details", "", "vision-stack", "draft");
    node(edit, "summary", "Illustrated minutes revision");
    hint(
      edit,
      "A separate editable draft. Save text and exhibit references locally. Prepare and approve the pixels again for each export.",
    );
    const template = button(
      edit,
      "Start with selected exhibits",
      "template",
      localRevision,
    );
    const draft = field(edit, "Editable revision", "revision", "textarea");
    draft.maxLength = MAX_TEXT;
    draft.rows = 10;
    const flags = hint(edit, "");
    const draftControls = actions(edit);
    const save = button(
      draftControls,
      "Save revision",
      "save",
      () => void persist(),
      true,
    );
    const undo = button(draftControls, "Undo draft change", "undo", undoEdit);
    const reject = button(draftControls, "Revert to saved", "revert", revert);
    const reload = button(
      draftControls,
      "Reload saved",
      "reload",
      () => void readDraft(),
    );
    const draftStatus = node(edit, "p", "", "vision-status", "draft-status");
    draftStatus.setAttribute("role", "status");

    let sessionId = null,
      projectId = null,
      copies = [],
      selectionKey = "",
      models = [],
      listedAt = 0;
    let reading = 0,
      saving = false,
      ready = false,
      prior = null,
      ids = [],
      history = null;
    let operation = "",
      epoch = 0,
      version = 0,
      quoteData = null,
      target = "",
      network = false;
    const status = (text) => {
      if (notice.textContent !== text) notice.textContent = text;
    };
    const sourceKey = () =>
      JSON.stringify(
        selected().map((s) => [
          s.id,
          s.revision,
          s.turnId,
          s.at,
          s.sessionId,
          s.projectId,
        ]),
      );
    const current = () =>
      sessionId &&
      doc()?.id === sessionId &&
      projectId === (project()?.id || null);
    const matching = () =>
      current() && copies.length && selectionKey === sourceKey();
    const incomplete = () => copies.some((c) => c.pending);
    const chosen = () => models.find((m) => m.id === picker.value);
    const pictureIds = () => copies.map((c) => c.slide.id);
    const snapshot = () =>
      V.preview(
        doc(),
        copies.map((c) => c.slide),
        project(),
        {
          task: task.value,
          question: question.value,
          includeProject: terms.checked,
          discussion: discussion.value,
        },
      );
    const hasEdits = () =>
      draft.value !== (prior?.text || "") ||
      JSON.stringify(ids) !== JSON.stringify(prior?.ids || []);
    function controls() {
      const busy = Boolean(operation);
      const amount = selected().length;
      prepare.hidden = !amount || amount > 4;
      selectionLimit.hidden = amount <= 4;
      prepare.disabled = busy || !sessionId || !amount || amount > 4;
      const label = copies.length ? "Review copies" : "Prepare copies";
      if (prepare.textContent !== label) prepare.textContent = label;
      local.hidden = stage.hidden = abandon.hidden = !copies.length;
      cancel.hidden = !busy;
      exportOK.disabled = busy || incomplete();
      for (const input of [
        modelsButton,
        picker,
        task,
        question,
        discussion,
        limit,
      ])
        input.disabled = busy;
      terms.disabled = busy || !projectId;
      terms.parentElement.hidden = !projectId;
      question.parentElement.hidden = task.value !== "ask";
      review.disabled = busy || incomplete() || !chosen();
      approval.hidden = !quoteData;
      consent.disabled = busy || !quoteData;
      send.disabled = busy || !quoteData || !consent.checked;
      template.disabled = !ready || saving || !copies.length || incomplete();
      template.hidden = !copies.length;
      save.disabled = !ready || saving || !hasEdits();
      draft.disabled = !ready || saving;
      undo.disabled = !history || saving;
      undo.hidden = !history;
      reject.disabled = !ready || saving || !hasEdits();
      reject.hidden = !hasEdits();
      reload.disabled = !sessionId || saving || hasEdits();
    }
    function invalidate() {
      consent.checked = false;
      quoteData = null;
      prompt.value = "";
      quote.textContent = "";
      controls();
    }
    function suspend() {
      ++epoch;
      if (network)
        void rpc("ai:cancel", target ? { target } : {}).catch(() => {});
      target = "";
      if (operation)
        status(
          network
            ? "Request cancelled. A reservation or charge may remain."
            : "Cancelled.",
        );
      operation = "";
      network = false;
      invalidate();
    }
    function change() {
      if (operation) suspend();
      version++;
      exportOK.checked = false;
      invalidate();
      answer.replaceChildren();
    }
    function release(copy) {
      copy.image = null;
      copy.canvas.width = copy.canvas.height = 1;
    }
    function render() {
      cards.replaceChildren();
      copies.forEach((c, i) => editor(cards, c, i, { change, remove, status }));
      controls();
    }
    function remove(copy) {
      change();
      release(copy);
      copies = copies.filter((c) => c !== copy);
      // A redraw must not carry over an uncommitted area or its approval.
      render();
      (cards.querySelector("h4") || prepare).focus();
      status("Copy removed. The gallery is unchanged.");
    }
    function clearCopies() {
      suspend();
      for (const c of copies) release(c);
      copies = [];
      selectionKey = "";
      change();
      render();
    }
    function clear() {
      sessionId = null;
      projectId = null;
      clearCopies();
      ++reading;
      prior = history = null;
      ready = saving = false;
      ids = [];
      models = [];
      listedAt = 0;
      question.value =
        draft.value =
        flags.textContent =
        draftStatus.textContent =
          "";
      picker.replaceChildren(new Option("Refresh to see eligible models", ""));
      discussion.value = "none";
      task.value = "ask";
      limit.value = "0.25";
      terms.checked = online.open = edit.open = false;
      controls();
      status("");
    }
    function refresh() {
      if (!doc()?.id) {
        clear();
        return;
      }
      const pid = project()?.id || null;
      if (sessionId !== doc().id) {
        clear();
        sessionId = doc().id;
        projectId = pid;
        void readDraft();
      } else if (
        pid !== projectId ||
        (selectionKey && sourceKey() !== selectionKey)
      ) {
        clearCopies();
        projectId = pid;
        terms.checked = false;
        status(
          selected().length
            ? "The selection changed. Prepare and review new copies."
            : "Copies discarded. The originals are unchanged.",
        );
      }
      controls();
    }
    async function load() {
      if (operation) return;
      refresh();
      const slides = selected();
      try {
        V.checkSelection(doc(), slides, project());
      } catch (e) {
        status(e.message);
        return;
      }
      clearCopies();
      selectionKey = sourceKey();
      operation = "prepare";
      const token = ++epoch;
      controls();
      status("Preparing local copies…");
      const pending = [];
      try {
        for (const item of slides) {
          const uri = await options.image(item.id);
          if (token !== epoch || !current()) return;
          const canvas = await flattened(uri);
          pending.push({
            slide: { ...item },
            time: S.formatClock(Math.max(0, item.at - doc().startedAt)),
            canvas,
            edits: 0,
            image: null,
            pending: false,
          });
          if (token !== epoch || !current() || sourceKey() !== selectionKey)
            return;
        }
        copies = pending.splice(0);
        render();
        cards.querySelector("h4")?.focus();
        status(
          copies.length +
            (copies.length === 1
              ? " local copy ready."
              : " local copies ready.") +
            " Review before sharing.",
        );
      } catch {
        if (token === epoch)
          status(
            "Unable to load these copies. Reopen the saved slides and try again.",
          );
      } finally {
        for (const copy of pending) release(copy);
        if (token === epoch) {
          operation = "";
          controls();
        }
      }
    }

    async function exhibits(forSend = false) {
      const stamp = version;
      const valid = () =>
        stamp === version &&
        matching() &&
        !incomplete() &&
        (forSend || exportOK.checked);
      const check = () => {
        if (!valid())
          throw new Error(
            "Prepare the selected slides, finish each area and approve the exact copies.",
          );
      };
      check();
      const output = [];
      for (const c of copies) {
        const image = c.image || (await encode(c.canvas));
        check();
        c.image = image;
        output.push({
          id: c.slide.id,
          image,
          title: c.slide.title || "",
          caption: c.slide.notes || "",
        });
      }
      return output;
    }

    function changedDraft() {
      const found = V.reviewFlags(draft.value);
      flags.textContent = found.length
        ? "Check dates, measurements, codes and similar acronyms against the original evidence. " +
          found.join(" · ")
        : "";
      controls();
    }
    function replace(text, nextIds) {
      history = { text: draft.value, ids };
      ids = nextIds;
      draft.value = text;
      changedDraft();
      draftStatus.textContent = hasEdits()
        ? "Unsaved revision. Review before saving."
        : "Showing the saved revision.";
      edit.open = true;
      draft.focus();
    }
    function append(text) {
      if (!matching() || saving || !ready || incomplete()) {
        status(
          "Wait for the saved draft and finish any area before adding this revision.",
        );
        return;
      }
      const next = [draft.value, text].filter(Boolean).join("\n\n");
      if (next.length > MAX_TEXT) {
        status(
          "Keep the revision within 60,000 characters. Your current text has been preserved.",
        );
        return;
      }
      replace(next, [...new Set([...ids, ...pictureIds()])]);
    }
    function localRevision() {
      if (!matching()) return;
      append(
        V.revision(
          null,
          V.preview(
            doc(),
            copies.map((c) => c.slide),
            project(),
            { task: "draft", discussion: "none" },
          ),
        ),
      );
    }
    function undoEdit() {
      if (history && !saving) {
        const last = history;
        replace(last.text, last.ids);
      }
    }
    function revert() {
      if (!saving && ready) replace(prior?.text || "", prior?.ids || []);
    }
    async function readDraft() {
      if (!sessionId || saving || hasEdits()) return;
      const token = ++reading,
        id = sessionId;
      ready = false;
      controls();
      draftStatus.textContent = "Opening the local revision…";
      try {
        const result = await rpc("slides:revision", { sessionId: id });
        if (token !== reading || id !== doc()?.id) return;
        prior = result || null;
        ids = prior?.ids || [];
        draft.value = prior?.text || "";
        ready = true;
        history = null;
        changedDraft();
        draftStatus.textContent = prior
          ? "Saved revision · " + ids.length + " exhibit references."
          : "No revision yet.";
      } catch {
        if (token === reading)
          draftStatus.textContent =
            "Could not confirm the saved revision. Reload before editing.";
      } finally {
        if (token === reading) controls();
      }
    }
    async function persist() {
      if (!ready || saving || !current() || !hasEdits()) return;
      const token = reading,
        meeting = sessionId;
      const value = {
        id: crypto.randomUUID(),
        previousId: prior?.id || null,
        text: draft.value,
        ids: ids.slice(),
      };
      saving = true;
      controls();
      draftStatus.textContent = "Saving this revision…";
      try {
        const result = await rpc("slides:revision", {
          sessionId: meeting,
          value,
        });
        if (token !== reading || meeting !== doc()?.id) return;
        if (result?.id !== value.id)
          throw new Error("The save is unconfirmed.");
        prior = result;
        draft.value = result.text;
        ids = result.ids;
        draftStatus.textContent =
          "Revision saved locally · " + ids.length + " exhibit references.";
      } catch {
        if (token === reading)
          draftStatus.textContent =
            "Save unconfirmed or changed elsewhere. Copy your edits before reverting and reloading the saved revision.";
      } finally {
        if (token === reading) {
          saving = false;
          controls();
        }
      }
    }

    async function list() {
      if (!matching() || operation) return;
      const token = ++epoch;
      network = true;
      operation = "models";
      models = [];
      listedAt = 0;
      picker.replaceChildren(new Option("Choose an eligible model", ""));
      invalidate();
      status("Requesting the OpenRouter catalogue without meeting data…");
      try {
        const result = await rpc("ai:models");
        if (token !== epoch || !matching()) return;
        models = result.models.filter((model) => model.vision?.provider);
        listedAt = Date.now();
        for (const model of models)
          picker.add(
            new Option(model.id + " · " + model.vision.provider, model.id),
          );
        status(
          models.length
            ? "Choose a priced image model."
            : "No eligible image models with verified rates and context. Local copies remain available.",
        );
      } catch {
        if (token === epoch)
          status(
            "Could not load eligible models. Check the OpenRouter connection in Settings.",
          );
      } finally {
        if (token === epoch) {
          network = false;
          operation = "";
          controls();
        }
      }
    }
    function price(snapshot, model) {
      const cost = V.estimate(snapshot.text, snapshot.figures.length, model);
      if (Date.now() - listedAt >= 15 * 60000 || Date.now() < listedAt)
        throw new Error("Refresh image models and review this request again.");
      if (!cost)
        throw new Error(
          "Rates or model capacity unavailable for this selection. Reduce it or try another model.",
        );
      if (!(cost <= limit.valueAsNumber))
        throw new Error(
          "The estimate of $" + cost.toFixed(6) + " exceeds the request limit.",
        );
      return cost;
    }
    async function preview() {
      if (/** @type {any} */ (globalThis).MinutesCaptureHealth?.limited())
        return status(
          "Caption saves have priority. Retry the preview when caught up.",
        );
      if (!matching() || operation || incomplete() || !chosen()) return;
      const token = ++epoch;
      operation = "preview";
      invalidate();
      status("Checking images, evidence, model and spending limits locally…");
      try {
        const snap = snapshot(),
          model = chosen(),
          cost = price(snap, model);
        const pictures = (await exhibits(true)).map((c) => c.image);
        if (token !== epoch || !matching()) return;
        if (pictures.reduce((n, v) => n + v.length, 0) > V.MAX_ENCODED)
          throw new Error(
            "The encoded images exceed 6 MiB. Crop or remove a copy.",
          );
        const { usage } = await rpc("live:settings", { sessionId });
        if (token !== epoch || !matching()) return;
        if (snapshot().text !== snap.text)
          throw new Error("Linked evidence changed. Prepare another preview.");
        if (
          ![
            usage?.used,
            usage?.total,
            usage?.meetingLimit,
            usage?.monthLimit,
          ].every(Number.isSafeInteger)
        )
          throw new Error("Meeting and monthly limits are unavailable.");
        const remaining = Math.min(
          usage.meetingLimit - usage.used,
          usage.monthLimit - usage.total,
        );
        if (Math.ceil(cost * 1e6) > remaining)
          throw new Error(
            "The estimate of $" +
              cost.toFixed(6) +
              " exceeds the remaining meeting or monthly budget.",
          );
        // Freeze the gallery revisions with the reviewed pixels. A replacement
        // can retain its original slide ID when restored from backup.
        quoteData = {
          snap,
          pictures,
          model,
          cost,
          limit: limit.valueAsNumber,
          slideIds: pictureIds(),
          slideRevisions: copies.map((c) => c.slide.revision),
        };
        prompt.value = snap.text;
        const usd = (v) => "$" + (v / 1e6).toFixed(6);
        quote.textContent =
          "OpenRouter → " +
          model.vision.provider +
          " · " +
          model.id +
          "\n" +
          pictures.length +
          " PNG copies in the order shown · estimated reserve $" +
          cost.toFixed(6) +
          "\nRates (USD) per million tokens · input $" +
          Number(model.prompt) * 1e6 +
          " · output $" +
          Number(model.completion) * 1e6 +
          "\nPer image $" +
          model.vision.image +
          " · per request $" +
          model.request +
          "\nRequest ceiling $" +
          limit.valueAsNumber +
          "\nMeeting " +
          usd(usage.used) +
          " of " +
          usd(usage.meetingLimit) +
          "\nMonth " +
          usd(usage.total) +
          " of " +
          usd(usage.monthLimit);
        status("Review all copies above and this exact text before approving.");
      } catch (error) {
        if (token === epoch) status(error.message);
      } finally {
        if (token === epoch) {
          operation = "";
          controls();
          if (quoteData) prompt.focus();
        }
      }
    }

    function showAnswer(result, snap) {
      answer.replaceChildren();
      const title = node(
        answer,
        "h4",
        "Draft answer · verify the cited evidence",
      );
      title.tabIndex = -1;
      hint(
        answer,
        "Only this selection was considered. Citations are checked against the shared list, but a model can still misread an image or invent a claim.",
      );
      if (result.omitted)
        hint(answer, result.omitted + " unsupported items withheld.");
      for (const item of result.items) {
        const row = node(answer, "div", "", "vision-result");
        node(row, "p", V.itemText(item));
        const flags = V.reviewFlags(item.text);
        if (flags.length)
          hint(row, "Verify units, codes and values · " + flags.join(" · "));
        const refs = actions(row);
        for (const ref of item.refs) {
          const link = snap.refs.get(ref);
          button(refs, link.label, "", () => {
            if (!matching()) return;
            if (link.slideId) options.showSlide(link.slideId);
            else options.jump(link.turnId);
          });
        }
      }
      const row = actions(answer);
      button(
        row,
        "Append to revision",
        "append",
        () => {
          if (!matching()) return;
          if (snapshotChanged(snap)) {
            status(
              "The evidence changed. Preview the current copies and discussion again.",
            );
            return;
          }
          append(V.revision(result, snap));
        },
        true,
      );
      button(row, "Reject answer", "reject", () => {
        answer.replaceChildren();
        review.focus();
        status("Answer discarded. Saved text is unchanged.");
      });
      title.focus();
    }
    function snapshotChanged(snap) {
      try {
        return !matching() || snap.text !== snapshot().text;
      } catch {
        return true;
      }
    }
    async function generate() {
      if (/** @type {any} */ (globalThis).MinutesCaptureHealth?.limited())
        return status(
          "Caption saves have priority. Review and retry when caught up.",
        );
      if (
        !quoteData ||
        operation ||
        !consent.checked ||
        !matching() ||
        incomplete()
      )
        return;
      const token = ++epoch;
      const {
        snap,
        pictures,
        slideIds,
        slideRevisions,
        model,
        cost,
        limit: confirmedLimit,
      } = quoteData;
      operation = "generate";
      invalidate();
      try {
        if (
          snapshotChanged(snap) ||
          chosen() !== model ||
          price(snap, model) !== cost ||
          limit.valueAsNumber !== confirmedLimit ||
          copies.length !== pictures.length ||
          !copies.every(
            (c, i) =>
              c.image === pictures[i] &&
              c.slide.id === slideIds[i] &&
              c.slide.revision === slideRevisions[i],
          )
        )
          throw new Error(
            "Evidence, approval or pricing changed. Review again before sending.",
          );
        network = true;
        status("Checking the shared budget and sending this selection once…");
        target = crypto.randomUUID();
        const response = await rpc("ai:generate", {
          requestId: target,
          confirmed: true,
          visualConsent: true,
          sessionId,
          projectId,
          model: model.id,
          text: snap.text,
          cost,
          limit: confirmedLimit,
          slideIds,
          slideRevisions,
          pictures,
        });
        if (token !== epoch || !matching()) return;
        if (snapshotChanged(snap))
          throw new Error(
            "The linked evidence changed. The reply was discarded.",
          );
        const result = V.parseReply(response, snap);
        if (!result)
          throw new Error(
            "No complete, valid cited answer was returned. Nothing was added.",
          );
        status(
          (response.budget?.warning ? "Near your spending limit. " : "") +
            "Review the answer before adding it to your draft.",
        );
        showAnswer(result, snap);
      } catch (error) {
        if (token === epoch)
          status(
            error.message +
              (network
                ? " No automatic retry. Check OpenRouter activity before trying again."
                : ""),
          );
      } finally {
        if (token === epoch) {
          target = "";
          network = false;
          operation = "";
          controls();
        }
      }
    }

    for (const control of [question, terms, discussion, picker, task, limit]) {
      control.addEventListener(
        control === question || control === limit ? "input" : "change",
        () => {
          invalidate();
          answer.replaceChildren();
        },
      );
    }
    online.addEventListener("toggle", () => {
      if (!online.open && (quoteData || network || operation === "preview"))
        suspend();
    });
    consent.addEventListener("change", controls);
    draft.addEventListener("input", () => {
      history = null;
      changedDraft();
      draftStatus.textContent = hasEdits()
        ? "Unsaved revision."
        : "Saved revision.";
    });
    addEventListener("pagehide", clear);
    clear();
    return Object.freeze({
      refresh,
      clear,
      suspend,
      hasDrafts: () => saving || hasEdits(),
      exhibits: () => exhibits(false),
      revision: () => (current() && ready ? draft.value : ""),
      revisionExhibits: () => (current() && ready ? ids.slice() : []),
    });
  }
  /** @type {any} */ (root).MinutesSlideVision = Object.freeze({ mount });
})(typeof self !== "undefined" ? self : globalThis);
