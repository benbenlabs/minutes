/* A private panel owns visual authorization and all short-lived image buffers.
 * Only the approved crop goes through the slide writer. Speech stays independent. */
(function (root) {
  "use strict";
  const IMAGE_LIMIT = 3 * 1024 * 1024,
    THUMB_LIMIT = 48 * 1024;
  // slides-surface assigns a UUID once per top-level document. An older or
  // malformed reply can never identify a previous crop for the guide.
  const documentUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const labels = {
    area: "Teams area",
    tab: "Visible Teams tab",
    window: "Window",
    monitor: "Screen",
  };
  const changedSource =
    "Source or layout changed. Choose the presentation area again.";
  const sizeChanged = "Source size changed.";
  const layoutChanged = "Source size or layout changed.";
  const notReady = "Return to an active meeting and start capture first.";
  const noTab =
    "Keep this Teams tab active. Invoke Minutes from its toolbar icon and choose the source again.";
  const busySource = "Source did not respond. Choose the source again.";
  const saveProblem =
    "Slide save could not be confirmed. Check Slides and available space before retrying.";
  const reasonText = new Set([
    changedSource,
    notReady,
    noTab,
    busySource,
    saveProblem,
  ]);
  function fault(message) {
    reasonText.add(message);
    return new Error(message);
  }
  function validDimensions(w, h) {
    return (
      Number.isInteger(w) &&
      Number.isInteger(h) &&
      w >= 32 &&
      h >= 32 &&
      w <= 8192 &&
      h <= 8192 &&
      w * h <= 12000000
    );
  }
  function rectangle(rect, w, h) {
    const { x, y, width, height } = rect;
    return (
      validDimensions(w, h) &&
      validDimensions(width, height) &&
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      y >= 0 &&
      x + width <= w &&
      y + height <= h
    );
  }
  // Only a previously approved partial Teams crop can provide a visual guide.
  // A new browser picker cannot prove it returned the same window or screen.
  function areaGuide(l) {
    const r = l.crop;
    if (
      !l.active ||
      l.source !== "area" ||
      !l.watch.documentId ||
      !r ||
      (r.width === r.sourceWidth && r.height === r.sourceHeight)
    )
      return null;
    return {
      documentId: l.watch.documentId,
      left: r.x / r.sourceWidth,
      top: r.y / r.sourceHeight,
      right: (r.x + r.width) / r.sourceWidth,
      bottom: (r.y + r.height) / r.sourceHeight,
    };
  }
  function scaleGuide(guide, w, h) {
    // Round edges inward. The small tolerance preserves exact integer edges
    // after division and multiplication at any supported frame size.
    const x = Math.ceil(guide.left * w - 1e-9),
      y = Math.ceil(guide.top * h - 1e-9);
    const r = {
      x,
      y,
      width: Math.floor(guide.right * w + 1e-9) - x,
      height: Math.floor(guide.bottom * h + 1e-9) - y,
    };
    return rectangle(r, w, h) ? r : null;
  }
  function sample(detector, frame, crop) {
    if (!rectangle(crop, frame.width, frame.height)) throw fault(changedSource);
    const canvas = document.createElement("canvas");
    canvas.width = detector.width;
    canvas.height = detector.height;
    try {
      const ctx = canvas.getContext("2d", {
        alpha: false,
        willReadFrequently: true,
      });
      // Nearest neighbor keeps the sampler inside the exact integer region.
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        frame,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      return detector.digest(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data,
      );
    } finally {
      release(canvas);
    }
  }
  function release(canvas) {
    canvas.width = canvas.height = 0;
  }
  function draw(canvas, image, r, width = r.width, height = r.height) {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    // The first copy is 1:1 at integer edges. Thumbnail interpolation is only
    // applied to the resulting crop, never across its boundaries.
    ctx.drawImage(image, r.x, r.y, r.width, r.height, 0, 0, width, height);
  }
  function fit(w, h, limit) {
    const factor = Math.min(1, limit / Math.max(w, h));
    return [
      Math.max(1, Math.round(w * factor)),
      Math.max(1, Math.round(h * factor)),
    ];
  }
  // Inspect only the thumbnail made from the approved rectangle. A blank
  // image can be deliberate, so report it without retrying or dropping it.
  function appearsBlank(thumbnail) {
    const { width, height } = thumbnail;
    const pixels = thumbnail
      .getContext("2d")
      .getImageData(0, 0, width, height).data;
    let dark = true,
      light = true;
    for (let p = 0; p < pixels.length; p += 4) {
      dark &&= pixels[p] <= 20 && pixels[p + 1] <= 20 && pixels[p + 2] <= 20;
      light &&=
        pixels[p] >= 235 && pixels[p + 1] >= 235 && pixels[p + 2] >= 235;
      if (!dark && !light) return false;
    }
    return true;
  }
  function encode(canvas, mime, q = 1) {
    if (canvas.convertToBlob)
      return canvas.convertToBlob({ type: mime, quality: q });
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(fault("Image encoding failed. Try a smaller area.")),
        mime,
        q,
      ),
    );
  }
  async function serialize(canvas, limit, signal) {
    const large = canvas.width * canvas.height > 2200000;
    let blob = await encode(canvas, large ? "image/webp" : "image/png", 0.94);
    signal.throwIfAborted();
    if (blob.size > limit) {
      blob = await encode(canvas, "image/webp", 0.82);
      signal.throwIfAborted();
    }
    if (
      !blob.size ||
      blob.size > limit ||
      !["image/webp", "image/png"].includes(blob.type)
    )
      throw fault("Slide exceeds the local size limit. Choose a smaller area.");
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(fault("Unable to prepare the slide."));
      r.readAsDataURL(blob);
    });
  }
  async function encodeCrop(frame, rect, signal) {
    if (!rectangle(rect, frame.width, frame.height)) throw fault(changedSource);
    // Background extension pages can defer HTML canvas encodes to separate
    // idle frames. Use one bounded pair of offscreen rasters when supported.
    const make = () =>
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(1, 1)
        : document.createElement("canvas");
    const image = make(),
      thumbnail = make();
    const clear = () => {
      release(image);
      release(thumbnail);
    };
    signal.addEventListener("abort", clear, { once: true });
    try {
      signal.throwIfAborted();
      draw(image, frame, rect);
      const [w, h] = fit(rect.width, rect.height, 240);
      draw(
        thumbnail,
        image,
        { x: 0, y: 0, width: rect.width, height: rect.height },
        w,
        h,
      );
      const [full, small] = await Promise.all([
        serialize(image, IMAGE_LIMIT, signal),
        serialize(thumbnail, THUMB_LIMIT, signal),
      ]);
      signal.throwIfAborted();
      return {
        image: full,
        thumbnail: small,
        blank: appearsBlank(thumbnail),
      };
    } finally {
      signal.removeEventListener("abort", clear);
      clear();
    }
  }
  function checkFrame(width, height, expected) {
    if (
      expected.width &&
      (width !== expected.width || height !== expected.height)
    )
      throw fault(sizeChanged);
    if (!validDimensions(width, height))
      throw fault("Unsupported frame dimensions. Try a smaller window.");
  }
  function png(data, expected) {
    // captureVisibleTab produces a data URL. No fetch or CSP exception.
    const prefix = "data:image/png;base64,";
    if (
      typeof data !== "string" ||
      !data.startsWith(prefix) ||
      data.length > 48 * 1024 * 1024 ||
      data.length < prefix.length + 32
    )
      throw fault(
        "Chrome could not provide a bounded PNG. Try a smaller window.",
      );
    const header = Uint8Array.from(
      atob(data.slice(prefix.length, prefix.length + 32)),
      (c) => c.charCodeAt(0),
    );
    const fields = new DataView(header.buffer);
    if (
      fields.getUint32(0) !== 0x89504e47 ||
      fields.getUint32(12) !== 0x49484452
    )
      throw fault("Unsupported frame dimensions. Try a smaller window.");
    // Reject a resized tab before decoding the body. Independently check
    // the actual bitmap below, including frames supplied by a display.
    checkFrame(fields.getUint32(16), fields.getUint32(20), expected);
    const parts = [];
    for (let i = prefix.length; i < data.length; i += 65536) {
      const segment = atob(data.slice(i, i + 65536)),
        bytes = new Uint8Array(segment.length);
      for (let j = 0; j < bytes.length; j++) bytes[j] = segment.charCodeAt(j);
      parts.push(bytes);
    }
    return new Blob(parts, { type: "image/png" });
  }
  function same(ctx, other) {
    return (
      !!ctx &&
      !!other &&
      ctx.sessionId === other.sessionId &&
      ctx.tabId === other.tabId &&
      ctx.projectId === other.projectId
    );
  }
  function liveTab(tab, tabId) {
    if (
      !tab ||
      tab.id !== tabId ||
      !tab.active ||
      tab.discarded ||
      tab.frozen ||
      tab.pendingUrl ||
      tab.status !== "complete" ||
      !Number.isInteger(tab.windowId) ||
      tab.windowId < 0 ||
      tab.splitViewId >= 0
    )
      return false;
    try {
      const u = new URL(tab.url);
      return (
        u.protocol === "https:" &&
        !u.port &&
        !u.username &&
        !u.password &&
        /^(?:(?:[a-z0-9-]+\.)*teams\.(?:microsoft\.com|cloud\.microsoft)|teams\.live\.com)$/.test(
          u.hostname,
        )
      );
    } catch {
      return false;
    }
  }
  function within(work, signal, ms = 5000) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => finish(reject, signal.reason);
      const timer = setTimeout(() => finish(reject, fault(busySource)), ms);
      function finish(fn, value) {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        fn(value);
      }
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve(work).then(
        (v) => finish(resolve, v),
        (e) => finish(reject, e),
      );
    });
  }
  function node(parent, tag, label = "", className = "") {
    const el = /** @type {any} */ (document.createElement(tag));
    if (label) el.textContent = label;
    if (className) el.className = className;
    parent.append(el);
    return el;
  }
  function button(host, id, text, action, kind = "quiet") {
    const el = node(host, "button", text, "button button-" + kind);
    el.type = "button";
    el.id = "slide-" + id;
    el.addEventListener("click", action);
    return el;
  }
  function consent(host, id, text) {
    const row = node(host, "label", "", "check-label slide-check");
    const el = node(row, "input");
    el.type = "checkbox";
    el.id = "slide-" + id;
    node(row, "span", text);
    return el;
  }
  // Coordinates always refer to the original bitmap. CSS scrolling, zoom and
  // panel resizing affect pointer mapping only. Typing gives pixel precision.
  function cropEditor(parent, update) {
    const head = node(parent, "div", "", "slide-crop-head");
    const dims = node(head, "strong");
    const controls = node(head, "label", "Zoom ");
    const zoom = node(controls, "select");
    zoom.id = "slide-zoom";
    for (const scale of [1, 2, 4, 8])
      node(zoom, "option", scale === 1 ? "Fit" : scale + "×").value = scale;
    const viewport = node(parent, "div", "", "slide-viewport");
    viewport.setAttribute("aria-label", "Scrollable slide preview");
    viewport.setAttribute("role", "region");
    viewport.tabIndex = 0;
    const map = node(viewport, "div", "", "slide-plane");
    const canvas = node(map, "canvas");
    canvas.id = "slide-crop-canvas";
    canvas.setAttribute("role", "img");
    canvas.setAttribute(
      "aria-label",
      "Source preview. Drag a rectangle or set the pixel fields below.",
    );
    const outline = node(map, "div", "", "slide-boundary");
    const dashed = node(map, "div", "", "slide-guide");
    dashed.id = "slide-guide";
    dashed.hidden = true;
    dashed.setAttribute("aria-hidden", "true");
    const help = node(parent, "p", "", "slide-hint");
    help.id = "slide-crop-help";
    const adjust = button(parent, "adjust-guide", "Adjust from guide", () => {
      if (!guide || whole) return;
      set(guide);
      inputs.x.focus();
    });
    adjust.hidden = true;
    adjust.setAttribute("aria-describedby", help.id);
    const fields = node(parent, "div", "", "slide-fields"),
      inputs = {};
    let w = 0,
      h = 0,
      whole = false,
      guide = null,
      pointer = null;
    const result = node(parent, "p", "", "slide-hint");
    result.id = "slide-area-readout";
    result.setAttribute("role", "status");
    function get() {
      const r = {
        x: inputs.x.valueAsNumber,
        y: inputs.y.valueAsNumber,
        width: inputs.width.valueAsNumber,
        height: inputs.height.valueAsNumber,
      };
      return rectangle(r, w, h) ? r : null;
    }
    function position(el, r) {
      el.hidden = !r;
      Object.assign(el.style, {
        left: r ? (r.x * 100) / w + "%" : "",
        top: r ? (r.y * 100) / h + "%" : "",
        width: r ? (r.width * 100) / w + "%" : "",
        height: r ? (r.height * 100) / h + "%" : "",
      });
    }
    function paint() {
      const r = get();
      if (r) guide = null;
      position(outline, r);
      position(dashed, guide);
      adjust.hidden = !guide;
      help.textContent = guide
        ? "The dashed box shows your previous area scaled to this preview. Check the edges or draw a new box."
        : "Drag a box or enter exact pixels. Zoom and scroll to check the edges.";
      result.textContent = !r
        ? guide
          ? "No area selected."
          : "Choose a rectangle inside the preview, at least 32 × 32 px."
        : whole
          ? "The entire visible Teams tab will be kept."
          : "Save " +
            r.width +
            " × " +
            r.height +
            " px from " +
            r.x +
            ", " +
            r.y +
            ".";
      update();
    }
    for (const [name, title] of Object.entries({
      x: "Left",
      y: "Top",
      width: "Width",
      height: "Height",
    })) {
      const label = node(fields, "label", title + " (px)");
      const field = (inputs[name] = node(label, "input"));
      field.type = "number";
      field.step = "1";
      field.id = "slide-" + name;
      field.min = name === "x" || name === "y" ? "0" : "32";
      field.setAttribute("aria-describedby", result.id);
      field.addEventListener("input", () => {
        guide = null;
        paint();
      });
    }
    function set(r) {
      for (const name of Object.keys(inputs))
        inputs[name].value = String(r[name]);
      paint();
    }
    function point(e) {
      const box = canvas.getBoundingClientRect();
      return [
        Math.max(
          0,
          Math.min(w, Math.round(((e.clientX - box.left) * w) / box.width)),
        ),
        Math.max(
          0,
          Math.min(h, Math.round(((e.clientY - box.top) * h) / box.height)),
        ),
      ];
    }
    canvas.addEventListener("pointerdown", (e) => {
      if (whole || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      pointer = { id: e.pointerId, start: point(e) };
    });
    function drag(e) {
      if (!pointer || pointer.id !== e.pointerId) return;
      const [x, y] = point(e),
        [a, b] = pointer.start;
      guide = null;
      set({
        x: Math.min(x, a),
        y: Math.min(y, b),
        width: Math.abs(x - a),
        height: Math.abs(y - b),
      });
    }
    canvas.addEventListener("pointermove", drag);
    canvas.addEventListener("pointerup", (e) => {
      drag(e);
      pointer = null;
    });
    canvas.addEventListener("lostpointercapture", () => {
      pointer = null;
    });
    zoom.addEventListener(
      "change",
      () => (map.style.width = 100 * Number(zoom.value) + "%"),
    );
    return {
      get,
      show(frame, tab, reviewing, previous) {
        w = frame.width;
        h = frame.height;
        whole = tab;
        guide = previous;
        zoom.value = "1";
        map.style.width = "100%";
        viewport.scrollLeft = viewport.scrollTop = 0;
        fields.hidden = help.hidden = tab;
        map.classList.toggle("slide-full", tab);
        dims.textContent = w + " × " + h + " px";
        for (const k of Object.keys(inputs))
          inputs[k].max = k === "x" || k === "width" ? w : h;
        const [pw, ph] = fit(w, h, 1920);
        draw(canvas, frame, { x: 0, y: 0, width: w, height: h }, pw, ph);
        if (reviewing && !tab) {
          // No rectangle is valid until the user selects one on this image.
          for (const k of Object.keys(inputs)) inputs[k].value = "";
          paint();
          return;
        }
        const x = tab || w < 64 ? 0 : Math.floor(w * 0.1),
          y = tab || h < 64 ? 0 : Math.floor(h * 0.1);
        set({ x, y, width: w - 2 * x, height: h - 2 * y });
      },
      clear() {
        release(canvas);
        pointer = null;
        guide = null;
        position(dashed, null);
        position(outline, null);
        adjust.hidden = true;
        help.textContent = "";
        w = h = 0;
        for (const k of Object.keys(inputs)) inputs[k].value = "";
        result.textContent = dims.textContent = "";
      },
    };
  }

  function stopStream(stream) {
    for (const track of stream.getTracks()) track.stop();
  }
  // Both sources depend on the same active meeting document in this panel's
  // window. captureVisibleTab takes a WINDOW id, not a tab id. Check both
  // boundaries and also revoke on intervening switches, including A → B → A.
  function watchMeeting(ctx, signal, revoke) {
    const tabs = chrome.tabs;
    const id = ctx.tabId;
    let windowId, url, stamp, documentId;
    const listen = (event, listener) => {
      event.addListener(listener);
      signal.addEventListener("abort", () => event.removeListener(listener), {
        once: true,
      });
    };
    const lost = (tabId) => {
      if (tabId === id) revoke(changedSource);
    };
    listen(tabs.onRemoved, lost);
    listen(tabs.onDetached, lost);
    listen(tabs.onReplaced, (_next, old) => lost(old));
    listen(tabs.onZoomChange, (info) => {
      if (info.tabId === id) revoke(layoutChanged);
    });
    listen(tabs.onUpdated, (tabId, change) => {
      if (
        change.url ||
        change.status === "loading" ||
        change.discarded ||
        change.frozen
      )
        lost(tabId);
    });
    listen(tabs.onActivated, (info) => {
      if (info.windowId === windowId && info.tabId !== id) revoke(noTab);
    });
    // The panel is the only owner. Closing it never leaves a hidden worker
    // or offscreen document running a second audio/video capture.
    root.addEventListener("pagehide", () => revoke(), { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") revoke();
      },
      { signal },
    );
    async function check() {
      signal.throwIfAborted();
      const [tab, panel, surface] = await within(
        Promise.all([
          tabs.get(id),
          chrome.windows.getCurrent(),
          tabs.sendMessage(
            id,
            { type: "slides:surface", version: 1 },
            { frameId: 0 },
          ),
        ]),
        signal,
      );
      signal.throwIfAborted();
      if (
        !liveTab(tab, id) ||
        tab.windowId !== panel.id ||
        !surface?.stamp ||
        typeof surface.stamp !== "string" ||
        surface.stamp.length > 65536
      )
        throw fault(noTab);
      const doc =
        typeof surface.documentId === "string" &&
        documentUuid.test(surface.documentId)
          ? surface.documentId
          : "";
      if (
        stamp &&
        (tab.windowId !== windowId || url !== tab.url || doc !== documentId)
      )
        throw fault(changedSource);
      if (stamp && stamp !== surface.stamp) throw fault(layoutChanged);
      windowId = tab.windowId;
      url = tab.url;
      stamp = surface.stamp;
      documentId = doc;
    }
    return {
      check,
      get documentId() {
        return documentId;
      },
      visible: () => tabs.captureVisibleTab(windowId, { format: "png" }),
    };
  }
  // getDisplayMedia must run in the user activation stack. Native picker
  // hints are advisory, so reject unsupported actual surfaces and tracks.
  async function chooseDisplay(signal, revoke) {
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw fault("Window sharing is unavailable here. Choose the Teams area.");
    const picker = /** @type {any} */ ({
      video: { displaySurface: "window", frameRate: { ideal: 2, max: 4 } },
      audio: false,
      systemAudio: "exclude",
      surfaceSwitching: "exclude",
      selfBrowserSurface: "exclude",
    });
    const request = navigator.mediaDevices.getDisplayMedia(picker);
    request.then(
      (stream) => {
        if (signal.aborted) stopStream(stream);
      },
      () => {},
    );
    const stream = await within(request, signal, 90000);
    const video = document.createElement("video");
    const close = () => {
      stopStream(stream);
      video.pause();
      video.srcObject = null;
    };
    if (signal.aborted) {
      close();
      signal.throwIfAborted();
    }
    signal.addEventListener("abort", close, { once: true });
    const track = stream.getVideoTracks()[0];
    const source = track?.getSettings().displaySurface;
    if (
      !["window", "monitor"].includes(source) ||
      stream.getTracks().length !== 1
    )
      throw fault(
        "Choose a window or screen without audio. For Teams use Presentation area.",
      );
    const ended = () =>
      revoke("Sharing ended or changed. Choose the source again.");
    for (const event of ["ended", "mute", "capturehandlechange"])
      track.addEventListener(event, ended, { signal });
    for (const event of ["addtrack", "removetrack", "inactive"])
      stream.addEventListener(event, ended, { signal });
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await within(video.play(), signal);
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!validDimensions(w, h))
      throw fault("Choose a smaller window. The limit is 12 megapixels.");
    const resized = () => video.videoWidth !== w || video.videoHeight !== h;
    function check() {
      signal.throwIfAborted();
      if (
        !stream.active ||
        stream.getTracks().length !== 1 ||
        stream.getVideoTracks()[0] !== track ||
        track.readyState !== "live" ||
        track.muted ||
        !track.enabled ||
        track.getSettings().displaySurface !== source ||
        video.paused ||
        video.readyState < 2
      )
        throw fault(changedSource);
      if (resized()) throw fault(sizeChanged);
    }
    video.addEventListener(
      "resize",
      () => {
        if (resized()) revoke(sizeChanged);
      },
      { signal },
    );
    check();
    return { source, check, video };
  }
  function failure(e, fallback = noTab) {
    if (e?.name === "NotAllowedError" || e?.name === "AbortError")
      return "No preview shared. Allow access or choose a different source.";
    return reasonText.has(e?.message) ? e.message : fallback;
  }
  function mount({
    host,
    context,
    validate,
    persist,
    notify,
    changed,
    onStop,
  }) {
    let lease = null,
      recheck = null,
      lastRequest = -Infinity;
    const box = node(host, "div", "", "slide-capture");
    const info = node(box, "p", "", "slide-hint");
    info.id = "slide-current";
    const buttons = node(box, "div", "", "slide-buttons");
    const setup = button(buttons, "setup", "Choose source", open);
    setup.setAttribute("data-icon", "camera");
    setup.title = "Preview a slide, demo or whiteboard and choose what to save";
    const end = button(buttons, "stop", "Stop sharing", () => stop());
    const detector = root.MinutesSlideDetector;
    const autoLabel =
      "Save new slides automatically. Check this area locally every few seconds and save stable images.";
    const autoControls = node(box, "div", "", "slide-stack");
    const enable = consent(autoControls, "monitor-enable", autoLabel);
    const start = button(
      autoControls,
      "monitor-start",
      "Start monitoring",
      startMonitoring,
    );
    const pauseButton = button(buttons, "monitor-pause", "Pause slides", () =>
      pause(),
    );
    const details = node(box, "p", "", "slide-hint");
    details.id = "slide-monitor-note";
    enable.addEventListener("change", sync);
    const sheet = node(
      document.body,
      "dialog",
      "",
      "editor-dialog slide-dialog",
    );
    sheet.id = "slide-setup-dialog";
    sheet.setAttribute("aria-labelledby", "slide-setup-title");
    const body = node(sheet, "div", "", "slide-sheet");
    const header = node(body, "div", "", "slide-crop-head");
    const heading = node(header, "h2", "Choose a source");
    heading.id = "slide-setup-title";
    button(header, "cancel", "Cancel", () => stop());
    sheet.addEventListener("cancel", (event) => {
      event.preventDefault();
      stop();
    });
    sheet.addEventListener("close", () => {
      if (!sheet.open && lease && !lease.active) stop();
    });
    const selection = node(body, "div", "", "slide-stack");
    const sourceLabel = node(selection, "label", "Source for this meeting");
    const source = node(sourceLabel, "select");
    source.id = "slide-origin";
    const choose = node(source, "option", "Choose a source…");
    choose.value = "";
    choose.disabled = true;
    for (const [value, title] of Object.entries({
      area: "Presentation area",
      tab: "Visible Teams tab",
      display: "Choose window or screen",
    }))
      node(source, "option", title).value = value;
    const explain = node(selection, "p", "", "slide-hint");
    const match = node(
      selection,
      "p",
      "Chrome provides a full frame for preview. Minutes saves only the area you approve in your local vault. Check for faces, chat, notifications and private details.",
      "slide-hint",
    );
    match.id = "slide-risks";
    const grant = consent(
      selection,
      "visual-consent",
      "I have permission to preview this source and save slides for this meeting.",
    );
    grant.setAttribute("aria-describedby", match.id);
    const preview = button(
      selection,
      "preview",
      "Preview source",
      previewSource,
      "primary",
    );
    const progress = node(body, "p", "", "slide-hint");
    progress.setAttribute("role", "status");
    const region = node(body, "div", "", "slide-stack");
    const editor = cropEditor(region, sync);
    const warning = node(
      region,
      "p",
      "Verify the area before each save. A rectangle cannot hide changes inside it.",
      "slide-hint",
    );
    const ongoing = consent(
      region,
      "ongoing",
      "Keep sharing after one save until Stop sharing or panel close.",
    );
    const automatic = consent(region, "auto-consent", autoLabel);
    const footer = node(region, "div", "", "slide-buttons");
    const approve = button(
      footer,
      "approve",
      "Use this area",
      authorize,
      "primary",
    );
    button(footer, "reselect", "Choose again", open);
    source.addEventListener("change", () => {
      grant.checked = false;
      grant.disabled = !source.value || !!lease?.busy;
      if (lease && source.value !== "area") lease.guide = null;
      describe();
      sync();
    });
    grant.addEventListener("change", sync);
    ongoing.addEventListener("change", sync);
    function describe() {
      explain.textContent = !source.value
        ? "Select the source again. For a window or screen, pick it in Chrome and draw a new box."
        : source.value === "display"
          ? "In Chrome, pick the exact window or screen. A screen may include other apps and alerts. Video only, through your first save unless you keep sharing."
          : source.value === "tab"
            ? "The whole visible Teams tab will be saved, including people and controls. Keep it active. Closing the panel stops sharing."
            : "Keep Teams active. After preview, select a slide, demo or whiteboard. Closing the panel stops sharing.";
    }
    function state() {
      const l = lease;
      return {
        active: !!l?.active,
        automatic: !!l?.monitor,
        recheck: recheck?.reason || "",
        busy: !!l?.busy,
        label: labels[l?.source] || "",
        source: l?.source || "",
        lastAt: l?.lastAt || 0,
        count: l?.count || 0,
        status: info.textContent,
      };
    }
    function sync() {
      const l = lease;
      preview.disabled =
        !l?.ready || !source.value || !grant.checked || !!l?.busy;
      const rect = editor.get();
      approve.disabled = !l?.width || !rect || !!l?.busy;
      const eligible =
        !!detector &&
        !!rect &&
        l?.source !== "tab" &&
        (!l?.display || ongoing.checked) &&
        (rect.width < l.width || rect.height < l.height);
      automatic.parentElement.hidden = !eligible;
      if (!eligible) automatic.checked = false;
      automatic.disabled = ongoing.disabled = !!l?.busy;
      start.disabled = !enable.checked || !!l?.busy;
      start.hidden = !enable.checked;
    }
    function paint() {
      const l = lease;
      setup.textContent = l?.active
        ? "Change source"
        : recheck
          ? "Check crop"
          : "Choose source";
      setup.className = l?.active
        ? "button button-quiet"
        : "button button-primary";
      setup.setAttribute("data-icon", l?.active ? "presentation" : "camera");
      end.hidden = !l?.active;
      autoControls.hidden = !l?.eligible || !!l.monitor;
      pauseButton.hidden = !l?.monitor;
      details.textContent = l?.note || "";
      info.classList.toggle("slide-warning", !!recheck);
      info.textContent = l?.active
        ? labels[l.source] +
          " · " +
          (l.busy ? "Saving…" : l.monitor ? "Monitoring" : "Ready") +
          " · " +
          l.crop.width +
          " × " +
          l.crop.height +
          " px" +
          (l.once
            ? " · Shares through first save"
            : " · Stops on panel close") +
          (l.lastAt
            ? " · " +
              l.count +
              " saved, last " +
              new Date(l.lastAt).toLocaleTimeString()
            : "")
        : l
          ? "Checking source…"
          : recheck
            ? recheck.reason +
              " Slide sharing stopped. Preview and approve the area again."
            : "Sharing is off. Preview an area before saving it.";
      sync();
      changed?.(state());
    }
    function forgetGuide() {
      if (!recheck?.guide) return;
      clearTimeout(recheck.expiry);
      recheck.guide = null;
    }
    root.addEventListener("pagehide", forgetGuide);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") forgetGuide();
    });
    function stop(reason = "") {
      const l = lease;
      if (!l) {
        if (recheck) {
          forgetGuide();
          recheck = null;
          paint();
        }
        return;
      }
      lease = null;
      // The optional normalized hint is panel-local and single-use. Never
      // retain a frame, stream, permission, approved crop or detector.
      recheck =
        (reason === sizeChanged || reason === layoutChanged) &&
        l.source &&
        same(l.ctx, context())
          ? {
              reason,
              ctx: l.ctx,
              choose: l.source !== "area",
              guide: areaGuide(l),
              expiry: 0,
            }
          : null;
      if (recheck?.guide) recheck.expiry = setTimeout(forgetGuide, 180000);
      l.guide = null;
      clearTimeout(l.heartbeat);
      clearTimeout(l.deadline);
      clearTimeout(l.nextSample);
      l.monitor?.clear();
      grant.checked = ongoing.checked = false;
      enable.checked = automatic.checked = false;
      l.controller.abort();
      try {
        Promise.resolve(onStop?.({ ...l.ctx, callTag: l.callTag })).catch(
          () => {},
        );
      } catch {}
      editor.clear();
      if (sheet.open) sheet.close();
      paint();
      if (reason) notify(recheck ? info.textContent : reason, true);
    }
    function refresh() {
      if (recheck && !same(recheck.ctx, context())) stop();
      if (lease && !same(lease.ctx, context()))
        stop("Meeting changed. Choose the source again.");
    }
    function current(l) {
      l.signal.throwIfAborted();
      if (l !== lease || !same(l.ctx, context())) throw fault(notReady);
      l.display?.check();
    }
    async function check(l) {
      current(l);
      const [tag] = await within(
        Promise.all([
          validate({ ...l.ctx, callTag: l.callTag }),
          l.watch.check(),
        ]),
        l.signal,
      );
      current(l);
      if (typeof tag !== "string" || !tag || (l.callTag && tag !== l.callTag))
        throw fault(changedSource);
      l.callTag = tag;
      l.verified = performance.now();
    }
    function fail(l, e, fallback = noTab) {
      if (lease === l) stop(failure(e, fallback));
    }
    async function pulse(l) {
      try {
        await check(l);
        if (!l.ready) {
          l.ready = true;
          progress.textContent = "";
          sync();
        }
        l.heartbeat = setTimeout(() => pulse(l), 3000);
      } catch (e) {
        fail(l, e);
      }
    }
    function open() {
      const prior = recheck && { ...recheck };
      stop();
      const now = context();
      const reviewing = prior && same(prior.ctx, now);
      if (!now?.sessionId || !Number.isInteger(now.tabId)) {
        notify(notReady, true);
        return;
      }
      const controller = new AbortController();
      const ctx = Object.freeze({
        sessionId: now.sessionId,
        tabId: now.tabId,
        projectId: now.projectId,
      });
      const l = (lease = /** @type {any} */ ({
        ctx,
        controller,
        signal: controller.signal,
        reviewing: !!reviewing,
        guide: reviewing ? prior.guide : null,
        count: 0,
        autoCount: 0,
        autoBytes: 0,
        pressure: 0,
      }));
      try {
        l.revoke = (reason) => {
          if (lease === l) stop(reason);
        };
        l.watch = watchMeeting(ctx, l.signal, l.revoke);
        l.deadline = setTimeout(
          () => l.revoke("Slide setup expired. Choose the source again."),
          180000,
        );
        choose.hidden = !(reviewing && prior.choose);
        source.value = choose.hidden ? "area" : "";
        heading.textContent = reviewing ? "Check the crop" : "Choose a source";
        enable.checked = automatic.checked = false;
        source.disabled = grant.checked = ongoing.checked = false;
        grant.disabled = !source.value;
        selection.hidden = false;
        region.hidden = true;
        progress.textContent = "Checking the meeting…";
        describe();
        paint();
        sheet.showModal();
        source.focus();
        void pulse(l);
      } catch (e) {
        fail(l, e);
      }
    }

    // Serial acquisition, with a margin below Chrome's 2 captures/second.
    async function frame(l) {
      if (!l.display) {
        const delay = 560 - (performance.now() - lastRequest);
        if (delay > 0)
          await within(new Promise((r) => setTimeout(r, delay)), l.signal);
      }
      await check(l);
      current(l);
      const at = Date.now();
      let input;
      if (l.display) input = l.display.video;
      else {
        lastRequest = performance.now();
        const data = await within(l.watch.visible(), l.signal);
        await check(l);
        input = png(data, l);
      }
      const work = createImageBitmap(input);
      let bitmap;
      try {
        bitmap = await within(work, l.signal);
        await check(l);
        checkFrame(bitmap.width, bitmap.height, l);
        return { bitmap, at };
      } catch (e) {
        if (bitmap) bitmap.close();
        else
          work.then(
            (image) => image.close(),
            () => {},
          );
        throw e;
      }
    }
    async function previewSource() {
      const l = lease;
      if (
        !l ||
        !source.value ||
        !grant.checked ||
        !l.ready ||
        l.busy ||
        l.width ||
        !sheet.open
      )
        return;
      try {
        current(l);
        if (performance.now() - l.verified > 5000) throw fault(busySource);
        l.busy = source.disabled = grant.disabled = true;
        l.source = source.value;
        progress.textContent =
          l.source === "display"
            ? "Waiting for Chrome’s picker…"
            : "Preparing preview…";
        sync();
        if (l.source === "display") {
          l.display = await chooseDisplay(l.signal, l.revoke);
          l.source = l.display.source;
          current(l);
        }
        const { bitmap } = await frame(l);
        try {
          current(l);
          l.width = bitmap.width;
          l.height = bitmap.height;
          const tab = l.source === "tab";
          const previous =
            l.source === "area" &&
            l.guide &&
            l.guide.documentId === l.watch.documentId
              ? scaleGuide(l.guide, l.width, l.height)
              : null;
          l.guide = null;
          editor.show(bitmap, tab, l.reviewing, previous);
          heading.textContent = tab
            ? "Check the full tab"
            : l.display
              ? "Select a " + labels[l.source].toLowerCase() + " area"
              : l.reviewing
                ? "Check the crop"
                : "Select an area";
          approve.textContent = tab ? "Use visible tab" : "Use this area";
          ongoing.parentElement.hidden = !l.display;
          selection.hidden = true;
          region.hidden = false;
          warning.textContent =
            "Check for sensitive content before each save. " +
            (l.display
              ? "This " +
                labels[l.source].toLowerCase() +
                " is streaming. Sharing ends after one save unless you keep it on."
              : "Keep Teams active. Closing the panel ends approval.");
          progress.textContent = labels[l.source] + " · Verify what to keep";
          l.busy = false;
          sync();
          sheet.scrollTop = 0;
          region.querySelector("select").focus({ preventScroll: true });
        } finally {
          bitmap.close();
        }
      } catch (e) {
        fail(l, e);
      }
    }
    async function authorize() {
      const l = lease;
      if (!l || !l.width || l.active || l.busy || !sheet.open || !grant.checked)
        return;
      const rect = editor.get();
      if (
        !rect ||
        (l.source === "tab" &&
          (rect.width !== l.width || rect.height !== l.height))
      )
        return;
      try {
        l.busy = true;
        sync();
        await check(l);
        current(l);
        if (JSON.stringify(editor.get()) !== JSON.stringify(rect))
          throw fault(changedSource);
        l.crop = Object.freeze({
          ...rect,
          sourceWidth: l.width,
          sourceHeight: l.height,
        });
        l.once = !!l.display && !ongoing.checked;
        l.eligible =
          !!detector &&
          !l.once &&
          l.source !== "tab" &&
          (rect.width < l.width || rect.height < l.height);
        const auto = l.eligible && automatic.checked;
        l.busy = false;
        l.active = true;
        clearTimeout(l.deadline);
        editor.clear();
        sheet.close();
        if (auto) startMonitoring(true);
        else {
          paint();
          notify("Source ready. Use Save slide to keep a still.");
        }
      } catch (e) {
        fail(l, e);
      }
    }

    function report(l, note) {
      if (l !== lease || l.note === note) return;
      l.note = note;
      details.textContent = note;
    }
    function pause(
      message = "Monitoring paused. Manual slide saves are still available.",
    ) {
      const l = lease;
      if (!l?.monitor) return;
      // There is no implicit restart. If media is still live or a request is
      // pending, revoke the writer grant as well as the sampling timer.
      if (l.display || l.sampling) {
        stop();
        notify(
          "Monitoring and sharing stopped. Choose the source to start again.",
        );
        return;
      }
      clearTimeout(l.nextSample);
      l.monitor.clear();
      l.monitor = null;
      enable.checked = false;
      report(l, message);
      paint();
    }
    function startMonitoring(fromSetup) {
      const l = lease;
      if (
        !l?.active ||
        !l.eligible ||
        l.busy ||
        l.monitor ||
        (fromSetup !== true && !enable.checked)
      )
        return;
      l.monitor = detector.create();
      l.pressure = 0;
      enable.checked = false;
      report(
        l,
        "Waiting for a stable slide. Use Save slide for small or brief changes.",
      );
      paint();
      schedule(l);
    }
    function schedule(l) {
      if (l !== lease || !l.monitor) return;
      const delay = detector.interval * 2 ** l.pressure;
      const due = performance.now() + delay;
      l.nextSample = setTimeout(async () => {
        if (l !== lease || !l.monitor) return;
        if (!l.busy) {
          const health = /** @type {any} */ (globalThis).MinutesCaptureHealth;
          if (health?.limited()) {
            health.skippedVisual();
            pause(
              "Skipped a visual check to protect caption saving. Monitoring paused. Manual saves are available.",
            );
            return;
          }
          if (performance.now() - due > 900) {
            health?.skippedVisual();
            l.pressure++;
            report(
              l,
              "Skipped a delayed check. Waiting for the panel to catch up.",
            );
          } else {
            // Single slot. A manual request during analysis adopts the
            // current frame instead of competing for another screenshot.
            l.sampling = true;
            l.sampleWork = take(l, true);
            await l.sampleWork;
            l.sampling = false;
            l.sampleWork = null;
          }
        }
        if (l !== lease || !l.monitor) return;
        if (l.pressure >= 3)
          pause(
            "Monitoring paused after slow checks. Manual saves are available.",
          );
        else if (l.autoCount >= 120 || l.autoBytes >= 64 * 1024 * 1024) {
          l.eligible = false;
          pause(
            "Automatic slide limit reached. Review the gallery before saving more.",
          );
        } else schedule(l);
      }, delay);
    }
    async function save() {
      const l = lease;
      if (!l) {
        open();
        return false;
      }
      if (!l.active || l.busy) {
        notify("Finish the current slide action first.");
        return false;
      }
      if (l.sampling) {
        l.force = l.busy = true;
        paint();
        return l.sampleWork;
      }
      l.busy = true;
      paint();
      return take(l, false);
    }
    async function take(l, automatic) {
      let writing = false,
        signature;
      const began = performance.now();
      try {
        const { bitmap, at } = await frame(l);
        let encoded;
        try {
          current(l);
          if (l.monitor) {
            signature = sample(detector, bitmap, l.crop);
            if (l.force) automatic = false;
            if (automatic) {
              if (performance.now() - began > 750) {
                l.pressure++;
                report(
                  l,
                  "Skipped a slow sample. Checking less often to protect captions.",
                );
                return false;
              }
              const result = l.monitor.inspect(signature, at);
              if (result !== "save") {
                l.pressure = Math.max(0, l.pressure - 1);
                report(
                  l,
                  {
                    settling: "Waiting for a stable change.",
                    repeat:
                      "No distinct change. Use Save slide for small edits.",
                    revisit:
                      "Recent slide skipped. Use Save slide to keep another copy.",
                    cooldown:
                      "Waiting between saves. Use Save slide to override.",
                  }[result],
                );
                return false;
              }
              l.busy = true;
              paint();
            }
          }
          encoded = await within(
            encodeCrop(bitmap, l.crop, l.signal),
            l.signal,
            12000,
          );
        } finally {
          bitmap.close();
        }
        const bytes = Math.ceil(
          (encoded.image.length + encoded.thumbnail.length) * 0.75,
        );
        if (automatic && l.autoBytes + bytes > 64 * 1024 * 1024) {
          l.autoBytes = 64 * 1024 * 1024;
          return false;
        }
        await check(l);
        current(l);
        writing = true;
        const saved = await within(
          persist(
            {
              ...l.ctx,
              callTag: l.callTag,
              source: l.source,
              crop: l.crop,
              image: encoded.image,
              thumbnail: encoded.thumbnail,
              at,
              auto: automatic,
            },
            l.signal,
            encoded.blank,
          ),
          l.signal,
          15000,
        );
        current(l);
        if (saved === false || saved?.ok === false) throw fault(saveProblem);
        if (l.monitor && signature) {
          l.monitor.commit(signature, at);
          report(l, "Saved locally. Waiting for the next stable change.");
        }
        if (automatic) {
          l.autoCount++;
          l.autoBytes += bytes;
          l.pressure =
            performance.now() - began > 1100
              ? l.pressure + 1
              : Math.max(0, l.pressure - 1);
        }
        l.count++;
        l.lastAt = at;
        if (l.once) stop();
        return true;
      } catch (e) {
        fail(l, e, writing ? saveProblem : noTab);
        return false;
      } finally {
        if (l === lease && l.busy) {
          l.busy = l.force = false;
          paint();
        }
      }
    }
    paint();
    return Object.freeze({ open, save, stop, pause, refresh, state });
  }
  root.MinutesSlideCapture = Object.freeze({ mount });
})(/** @type {any} */ (self));
