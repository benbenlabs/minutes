/* Minutes Teams capture — source-identity based and Trusted Types safe. */
(() => {
  "use strict";
  if (
    typeof chrome === "undefined" ||
    !chrome.runtime?.id ||
    !(/** @type {any} */ (self).MinutesSession)
  )
    return;

  const S = /** @type {any} */ (self).MinutesSession;
  const Theme = /** @type {any} */ (self).MinutesTheme;
  const CaptureChannel = /** @type {any} */ (self).MinutesCaptureChannel;
  const adapter = CaptureChannel.teams(S);
  const reportDelivery = /** @type {any} */ (
    self
  ).MinutesCaptureDelivery.createReporter();
  const captureRequests = CaptureChannel.createClient({
    send: (message) => chrome.runtime.sendMessage(message),
    id: () => crypto.randomUUID(),
    trusted: (sender) =>
      CaptureChannel.isWorkerSender(sender, chrome.runtime.id),
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: (timer) => window.clearTimeout(timer),
  });
  const isTop = window === window.top;
  const documentToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const manifest = chrome.runtime.getManifest();
  // Legacy DOM IDs avoid remounting duplicate Byline-era UI after an upgrade.
  // Dismissals are read from both key generations and written to the v2 key.
  const dismissedKey = "minutes:v3:dismissed-overlays";
  const legacyDismissedKey = "byline:v2:dismissed-overlays";
  // Don't retain detached Teams rows (and their speech) in an iterable list.
  // A row's next sighting checks which privacy/consent boundaries it crossed.
  let suppressionEpoch = 0;
  let deliveryEpoch = 0;
  const resumeSuppressedRows = new WeakSet();
  const resumeSuppressedSources = new Set();
  const AUTO_CAPTION_ATTEMPT_LIMIT = 3;
  const AUTO_CAPTION_RETRY_MS = 2_500;
  // A healthy save is acknowledged within tens of milliseconds. Only a caption
  // still awaiting its reply after this long is reported as unconfirmed, so a
  // heartbeat built while a save is in flight does not raise a false alarm.
  const PENDING_REPORT_GRACE_MS = 1_000;
  const AUTO_CAPTION_SHORTCUT_WAIT_MS = 1_500;
  const AUTO_CAPTION_MENU_WAIT_MS = 2_500;
  const AUTO_CAPTION_SUBMENU_WAIT_MS = 4_000;
  const AUTO_CAPTION_SURFACE_WAIT_MS = 8_000;
  // Teams' visible English labels, in the order they are tried. The newer web
  // client says "Turn on live captions"; older builds say "Show live captions".
  const MORE_CONTROL_NAMES = ["More", "More actions", "More options"];
  const CAPTION_SUBMENU_NAMES = [
    "Language and speech",
    "Captions and transcripts",
    "Accessibility",
  ];
  const CAPTION_TOGGLE_NAMES = [
    "Turn on live captions",
    "Turn off live captions",
    "Show live captions",
    "Hide live captions",
    "Live captions",
    "Captions",
  ];
  const CAPTION_TOGGLE_SELECTOR =
    "[role='menuitemcheckbox'],[role='menuitem'],button";
  const CAPTION_SUBMENU_SELECTOR =
    "[role='menuitem'],[role='menuitemcheckbox']";
  const CAPTION_NAME_EXCLUSIONS = [
    "setting",
    "style",
    "translat",
    "transcript",
    "spoken",
  ];
  // Privacy-safe outcome codes for diagnostics: never a label or menu text.
  const AUTO_CAPTION_REASONS = Object.freeze([
    "none",
    "shortcut",
    "menu",
    "more-not-found",
    "submenu-not-found",
    "caption-item-not-found",
    "surface-not-observed",
    "unexpected",
  ]);
  let rowStates = new WeakMap();
  // Keep only a weak node marker across an End or New capture boundary.
  // The previous call's text is discarded with rowStates, never compared,
  // copied or re-read as new speech simply because Teams kept its old rows.
  const observedIn = new WeakMap();
  let callMarker = {};
  const retiredSessions = new Set();
  let rowSequence = 0;
  let scrapeCycle = 0;
  let scrapeTimer = 0;
  let heartbeatTimer = 0;
  let scrapeInterval = 0;
  const changedRows = new Set();
  const hiddenChanges = new Set();
  let orderChanged = false;
  let reconcileRequested = false;
  let rendererChanged = false;
  let scanTimer = 0;
  let scan = null;
  let countTimer = 0;
  let lastTextCount = null;
  let lastCountAt = 0;
  // Only track simple additions between diagnostic samples. A removal,
  // replacement or burst invalidates the shortcut, never the capture queue.
  let addedCountRows = null;
  // Yield between batches even when Teams exposes the entire meeting at once.
  const SCAN_BATCH = 80;
  // Only the fallback sweep of previously saved, unmodified rows is paced
  // this slowly. New captions, corrections and hidden edits bypass it.
  const SCAN_DELAY_MS = 1_000;
  const pendingObservations = new Map();
  // Charge UTF-16 code units as well as slots (oversized rows stay recoverable).
  // Reject admission, never evict accepted evidence to make space.
  const QUEUE_LIMIT = 4096;
  const TEXT_LIMIT = 8 * 1024 * 1024;
  const sizeOf = (message) =>
    message ? message.text.length + message.rawSpeakerLabel.length : 0;
  let queuedChars = 0;
  let fullSince = 0;
  let fullSerial = 0;
  let retryVisible = false;
  let beatAt = 0;
  let peakAck = 0;
  // Past generations cannot be replayed into a new capture. Preserve their
  // unconfirmed evidence separately until a verified ACK or explicit recovery.
  const retainedObservations = new Map();
  const releasedRecoveryCounts = new Map();
  let exportedRecovery = [];
  let recoveryExportBusy = false;
  let recoveryRequested = false;
  const unconfirmedCount = () =>
    pendingObservations.size + retainedObservations.size;
  let flushingObservations = false;
  let finishReceipt = null;
  let closingUntil = 0;
  let deliveryFailures = 0;
  let retryAfter = 0;
  let identity = null;
  let overlaySessionId = null;
  let vaultBlocked = null;
  let vaultPreparing = false;
  let vaultRevision = 0;
  let captureState = {
    captureStatus: "waiting",
    saveStatus: "saved",
    count: 0,
    livePhase: "",
    delivery: null,
    revision: 0,
    durableRevision: 0,
    limited: false,
    captureAllowed: false,
    needsConsent: true,
    healthState: "waiting",
    lastCaptionAt: null,
    lastSavedAt: null,
    autoEnableCaptions: false,
    appearance: "system",
  };
  let activeCaptureSource = false;
  let storageReadFailure = false;
  let connectionState = "connected";
  let pendingTransportFailure = false;
  let recoveryDownloadNotice = "";
  let panelOpenFailure = false;
  let previousStatus = "waiting";
  let autoCaptionState = "disabled";
  let autoCaptionAttempts = 0;
  let autoCaptionTimer = 0;
  let autoCaptionEpoch = 0;
  let autoCaptionReason = "none";

  // Teams changes its page many times a second and keeps every caption of the
  // meeting in it. Anything that looks at the whole page therefore runs in a
  // "page pass": at most one per PAGE_PASS_MS, sharing one set of counts.
  const PAGE_PASS_MS = 250;
  let pagePassTimer = 0;
  let lastPagePassAt = Number.NEGATIVE_INFINITY;
  let inPagePass = false;
  let passCounts = null;
  // A pass started by a worker message, not by a page change, may reuse the
  // counts of the last look if it was under PAGE_PASS_MS ago: the worker sends
  // state with every saved caption. A page change always schedules a fresh look.
  let passMayReuseCounts = false;
  let recentCounts = null;
  let recentCountsAt = Number.NEGATIVE_INFINITY;

  // A timer heartbeat runs after the mutation observer has processed the
  // preceding turn. Reuse only selector membership on a large elected page.
  // Never cache styles, caption nodes, text, title values or the call check.
  const controlSelectors = [
    S.SELECTORS.captionsRenderer,
    S.SELECTORS.captionPanel,
    S.SELECTORS.callControls,
  ];
  const controlOrTitle = [...controlSelectors, S.SELECTORS.title].join(",");
  let controlSnapshot = null;

  function heartbeatControls() {
    if (!(lastTextCount > SCAN_BATCH)) return null;
    if (controlSnapshot) return controlSnapshot;
    const lists = new Map();
    let size = 0;
    for (const selector of controlSelectors) {
      const matches = document.querySelectorAll(selector);
      size += matches.length;
      lists.set(selector, matches);
    }
    const title = isTop ? document.querySelector(S.SELECTORS.title) : null;
    const current = { lists, title };
    if (size <= SCAN_BATCH) controlSnapshot = current;
    return current;
  }

  function cancelTextCount() {
    controlSnapshot = null;
    window.clearTimeout(countTimer);
    countTimer = 0;
    lastTextCount = null;
    addedCountRows = null;
  }

  // Only the elected, approved collector with a currently visible renderer
  // may reuse a diagnostic count. A growing list need not restart a scan of
  // every old row. Check the added rows with this heartbeat's visibility rules
  // without extending the eight-second deadline for a full visibility sample.
  function sampleTextCount(visible) {
    if (addedCountRows && countTimer) return lastTextCount ?? 0;
    const age = Date.now() - lastCountAt;
    if (addedCountRows && lastTextCount !== null && age >= 0 && age < 8_000) {
      let added = 0;
      for (const row of addedCountRows) {
        const texts = row.querySelectorAll(S.SELECTORS.captionText);
        if (
          row.isConnected === false ||
          row.matches(S.SELECTORS.captionText) ||
          texts.length !== 1
        ) {
          addedCountRows = null;
          break;
        }
        if (visible(texts[0])) added++;
      }
      if (addedCountRows) {
        addedCountRows.clear();
        lastTextCount += added;
        return lastTextCount;
      }
    }

    // querySelectorAll already returns a static snapshot. Acquire it only
    // when needed and yield between batches of a large visibility sample.
    const nodes = document.querySelectorAll(S.SELECTORS.captionText);
    if (nodes.length <= SCAN_BATCH) {
      cancelTextCount();
      return Array.from(nodes).filter(visible).length;
    }
    if (!countTimer) {
      addedCountRows = new Set();
      if (lastTextCount !== null)
        lastTextCount = Math.min(nodes.length, lastTextCount);
      let index = 0;
      let count = 0;
      const sample = (checkNode = S.visibilityChecker()) => {
        const end = Math.min(index + SCAN_BATCH, nodes.length);
        for (; index < end; index++) {
          const node = nodes[index];
          if (node.isConnected !== false && checkNode(node)) count++;
        }
        if (index < nodes.length) countTimer = window.setTimeout(sample, 25);
        else {
          lastTextCount = count;
          lastCountAt = Date.now();
          countTimer = 0;
        }
      };
      sample(visible);
      if (lastTextCount === null) return count;
    }
    return Math.min(nodes.length, lastTextCount || 0);
  }

  // Keep only the current call control. No title, participant or meeting URL
  // is needed to revoke cloud consent when Teams swaps calls in place.
  let callAnchor = null,
    callEpoch = 0;
  // Keep no references to detached transcripts. When the call handle disappears
  // hold new reads until the worker has checked the next heartbeat. The old
  // delivery queue keeps its original identity and can still drain.
  let knownTray = null;
  let callCheck = 0;
  let checkedEpoch = 0;
  function currentCallControl() {
    return Boolean(
      callAnchor?.isConnected &&
      callAnchor.getRootNode() === document &&
      callAnchor.matches(S.SELECTORS.callControls),
    );
  }

  function anchorState() {
    if (!currentCallControl()) {
      const prior = callEpoch;
      callAnchor =
        document.querySelector(
          "button[data-tid='hangup-main-btn'], #hangup-button",
        ) || document.querySelector(S.SELECTORS.callControls);
      if (callAnchor) {
        callEpoch++;
        if (prior && identity) callCheck = callEpoch;
      }
    }
    const root = document.querySelector(S.SELECTORS.captionsRenderer);
    const changed = Boolean(root && knownTray && !knownTray.has(root));
    if (root && (!knownTray || (!callCheck && changed)))
      knownTray = new WeakSet([root]);
    return {
      // This weak witness stays in the page. A reply only checks the tray
      // present at send time, even if the control is still the same.
      tray: callCheck && root ? new WeakSet([root]) : null,
      state: {
        callEpoch: callAnchor ? callEpoch : 0,
        ...(callCheck && callAnchor && changed && callEpoch > checkedEpoch
          ? { replacedCallSurface: true }
          : {}),
      },
    };
  }
  // All renderer roots failed this pass's visibility check. Legacy captions
  // outside them can still signal a new call. CSS visibility can be overridden
  // by a child, unlike the other reasons a root fails the check.
  function countFallbackText(nodes, visible, exact) {
    let count = 0;
    let overridableRoot = null;
    for (let i = 0; i < nodes.length;) {
      const node = nodes[i++];
      if (visible(node)) {
        if (!exact) return 1;
        count++;
        continue;
      }
      if (overridableRoot?.contains(node)) continue;
      const root = node.closest(S.SELECTORS.captionsRenderer);
      if (!root) continue;
      const { visibility } = window.getComputedStyle(root);
      if (visibility === "hidden" || visibility === "collapse") {
        overridableRoot = root;
        continue;
      }
      // The static selector result is in document order. Find the end of
      // this hidden subtree without styling every retained caption row.
      let end = nodes.length;
      while (i < end) {
        const mid = Math.floor((i + end) / 2);
        if (root.contains(nodes[mid])) i = mid + 1;
        else end = mid;
      }
    }
    return count;
  }

  function countSelectors(exact = false, elected = false, controls = null) {
    // One checker for all four selectors: their matches share ancestors.
    const visible = S.visibilityChecker();
    const countVisible = (selector) => {
      if (!exact) {
        const first = document.querySelector(selector);
        if (!first) return 0;
        if (visible(first)) return 1;
      }
      if (exact && selector === S.SELECTORS.captionText) {
        if (elected && captionRootCount) return sampleTextCount(visible);
        cancelTextCount();
      }
      const matches =
        controls?.lists.get(selector) ?? document.querySelectorAll(selector);
      if (
        selector === S.SELECTORS.captionText &&
        !captionRootCount &&
        matches.length > SCAN_BATCH
      )
        return countFallbackText(matches, visible, exact);
      const nodes = Array.from(matches);
      return exact ? nodes.filter(visible).length : Number(nodes.some(visible));
    };
    const captionRootCount = countVisible(S.SELECTORS.captionsRenderer);
    // Only live frame election and diagnostics need the full visible count.
    // The chip, caption auto-start and ended-tab probes only need presence.
    const captionTextCount =
      !exact && captionRootCount ? 0 : countVisible(S.SELECTORS.captionText);
    const captionPanelCount = countVisible(S.SELECTORS.captionPanel);
    const callControlCount = countVisible(S.SELECTORS.callControls);
    const counts = {
      captionRootCount,
      captionTextCount,
      captionPanelCount,
      callControlCount,
    };
    return {
      ...counts,
      captionControlState: adapter.detect(counts).captionControlState,
    };
  }

  // Teams also hosts chats. Only read a title when the top frame itself
  // shows call controls or captions in this sample.
  function meetingDetails(exact, elected = false, controls = null) {
    const counts = countSelectors(exact, elected, controls);
    if (!isTop || counts.captionControlState === "unknown") return counts;
    return { ...counts, title: detectTitle(controls) };
  }

  function detectTitle(controls) {
    const selected = controls
      ? controls.title
      : document.querySelector(S.SELECTORS.title);
    const fromNode = S.normalizeWhitespace(
      selected && (selected.innerText || selected.textContent),
    );
    if (fromNode) return S.sanitizeTitle(fromNode);
    const raw = S.normalizeWhitespace(document.title);
    const fromDocumentTitle = S.titleFromTeamsDocument(raw);
    if (fromDocumentTitle !== S.DEFAULT_TITLE) return fromDocumentTitle;
    return `Teams meeting · ${new Date().toLocaleDateString()}`;
  }

  function clearAutoCaptionTimer() {
    if (!autoCaptionTimer) return;
    window.clearTimeout(autoCaptionTimer);
    autoCaptionTimer = 0;
  }

  function resetAutoCaptionActivation() {
    autoCaptionEpoch += 1;
    clearAutoCaptionTimer();
    autoCaptionAttempts = 0;
    autoCaptionReason = "none";
    autoCaptionState = captureState.autoEnableCaptions ? "idle" : "disabled";
  }

  function controlName(element) {
    return S.normalizeWhitespace(
      element?.getAttribute?.("aria-label") ||
        element?.getAttribute?.("title") ||
        element?.innerText ||
        element?.textContent,
    );
  }

  function visibleControl(element) {
    if (!S.isVisibleSourceNode(element) || element.hasAttribute?.("disabled"))
      return false;
    const style = window.getComputedStyle?.(element);
    if (
      style &&
      (style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse")
    )
      return false;
    const rectangles = element.getClientRects?.();
    return !rectangles || rectangles.length > 0;
  }

  // Teams writes the shortcut after the label, in parentheses or in a sibling
  // span that textContent joins without a space: strip any trailing chord.
  const SHORTCUT_SUFFIX =
    /[\s(]*(?:(?:ctrl|control|alt|option|shift|cmd|command|meta|win|⌘|⌥|⇧)\s*\+\s*)+[a-z0-9]+\)?\s*$/iu;

  function comparableControlName(element) {
    return controlName(element)
      .replace(SHORTCUT_SUFFIX, "")
      .trim()
      .toLocaleLowerCase();
  }

  // Exact names win in the order given; "contains" is a last resort that skips
  // settings, styling, translation, transcript and spoken-language items.
  function findNamedControl(selector, names, { contains = "" } = {}) {
    const named = Array.from(document.querySelectorAll(selector))
      .filter(visibleControl)
      .map((element) => [element, comparableControlName(element)]);
    for (const name of Array.isArray(names) ? names : [names]) {
      const expected = S.normalizeWhitespace(name).toLocaleLowerCase();
      const match = named.find(([, actual]) => actual === expected);
      if (match) return match[0];
    }
    if (!contains) return null;
    const match = named.find(
      ([, actual]) =>
        actual.includes(contains) &&
        !CAPTION_NAME_EXCLUSIONS.some((word) => actual.includes(word)),
    );
    return match ? match[0] : null;
  }

  function findCaptionToggle() {
    return findNamedControl(CAPTION_TOGGLE_SELECTOR, CAPTION_TOGGLE_NAMES, {
      contains: "live captions",
    });
  }

  function findCaptionSubmenu() {
    return findNamedControl(CAPTION_SUBMENU_SELECTOR, CAPTION_SUBMENU_NAMES, {
      contains: "language and speech",
    });
  }

  function captionToggleIsOn(element) {
    return (
      /^(?:turn off|hide)\b/u.test(comparableControlName(element)) ||
      element.getAttribute?.("aria-checked") === "true" ||
      element.getAttribute?.("aria-pressed") === "true"
    );
  }

  function visibleMenus() {
    return Array.from(document.querySelectorAll("[role='menu']")).filter(
      visibleControl,
    );
  }

  // Synthetic events are untrusted; Teams may ignore them, and the unit harness
  // has no event constructors, so every dispatch is guarded and best-effort.
  function dispatchSynthetic(target, Constructor, type, init) {
    if (
      typeof Constructor !== "function" ||
      typeof target?.dispatchEvent !== "function"
    )
      return false;
    try {
      target.dispatchEvent(
        new Constructor(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          ...init,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  const pointerConstructor = () =>
    typeof PointerEvent === "function"
      ? PointerEvent
      : typeof MouseEvent === "function"
        ? MouseEvent
        : null;
  const keyboardConstructor = () =>
    typeof KeyboardEvent === "function" ? KeyboardEvent : null;

  function sendCaptionShortcut() {
    const target =
      Array.from(document.querySelectorAll(S.SELECTORS.callControls)).find(
        visibleControl,
      ) || document.body;
    const init = {
      key: "C",
      code: "KeyC",
      keyCode: 67,
      which: 67,
      altKey: true,
      shiftKey: true,
    };
    return (
      dispatchSynthetic(target, keyboardConstructor(), "keydown", init) &&
      dispatchSynthetic(target, keyboardConstructor(), "keyup", init)
    );
  }

  async function openSubmenu(item, cancelled) {
    for (const type of [
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
    ])
      dispatchSynthetic(item, pointerConstructor(), type, {});
    item.click?.();
    const opened = await waitForValue(findCaptionToggle, 600, cancelled);
    if (opened || cancelled()) return opened;
    item.focus?.();
    for (const key of ["ArrowRight", "Enter"]) {
      const init = { key, code: key };
      dispatchSynthetic(item, keyboardConstructor(), "keydown", init);
      dispatchSynthetic(item, keyboardConstructor(), "keyup", init);
    }
    return waitForValue(
      findCaptionToggle,
      AUTO_CAPTION_SUBMENU_WAIT_MS - 600,
      cancelled,
    );
  }

  // Never leave a Teams menu open behind the meeting. Escape goes to the menu
  // itself, never to the focused element, which could be the chat composer.
  async function closeOpenMenus(moreButton) {
    if (!visibleMenus().length) return false;
    const init = { key: "Escape", code: "Escape", keyCode: 27, which: 27 };
    for (const menu of visibleMenus()) {
      dispatchSynthetic(menu, keyboardConstructor(), "keydown", init);
      dispatchSynthetic(menu, keyboardConstructor(), "keyup", init);
    }
    await waitForValue(() => (visibleMenus().length ? null : true), 300);
    if (
      visibleMenus().length &&
      moreButton?.getAttribute?.("aria-expanded") === "true"
    )
      moreButton.click?.();
    return true;
  }

  const captionFailure = (reason, message) =>
    Object.assign(new Error(message), { reason });

  function waitForValue(read, timeoutMs, cancelled = () => false) {
    const startedAt = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        if (cancelled()) {
          resolve(null);
          return;
        }
        const value = read();
        if (value || Date.now() - startedAt >= timeoutMs) {
          resolve(value || null);
          return;
        }
        window.setTimeout(check, 100);
      };
      check();
    });
  }

  /** Counts for the running page pass, or fresh ones outside a pass. */
  function currentCounts() {
    if (!inPagePass) return countSelectors();
    if (passCounts) return passCounts;
    const now = Date.now();
    if (
      passMayReuseCounts &&
      recentCounts &&
      now - recentCountsAt < PAGE_PASS_MS
    )
      return (passCounts = recentCounts);
    recentCounts = passCounts = countSelectors();
    recentCountsAt = now;
    return passCounts;
  }

  /**
   * Counts for drawing the chip. The chip is redrawn after every saved caption
   * and every transport event, none of which change the page, so outside a
   * pass it uses the last look if that was under PAGE_PASS_MS ago.
   */
  function overlayCounts() {
    if (inPagePass) return currentCounts();
    const now = Date.now();
    if (recentCounts && now - recentCountsAt < PAGE_PASS_MS)
      return recentCounts;
    recentCounts = countSelectors();
    recentCountsAt = now;
    return recentCounts;
  }

  function runPass(mayReuseCounts) {
    inPagePass = true;
    passCounts = null;
    passMayReuseCounts = mayReuseCounts;
    try {
      updateOverlay();
      maybeAutoEnableCaptions();
    } finally {
      inPagePass = false;
      passCounts = null;
    }
  }

  /** Refreshes the chip and the caption auto-start from one look at the page. */
  function pagePass() {
    if (pagePassTimer) window.clearTimeout(pagePassTimer);
    pagePassTimer = 0;
    lastPagePassAt = Date.now();
    runPass(false);
  }

  /**
   * The same refresh after a worker message. It shows at once but leaves the
   * page-change schedule alone, so a pending fresh look still happens.
   */
  function statePass() {
    runPass(true);
  }

  /** Page changes ask for a pass; the first runs at once, the rest wait. */
  function requestPagePass() {
    if (pagePassTimer) return;
    const wait = PAGE_PASS_MS - (Date.now() - lastPagePassAt);
    if (wait <= 0) {
      pagePass();
      return;
    }
    pagePassTimer = window.setTimeout(pagePass, wait);
  }

  function captionSurfacePresent() {
    const counts = currentCounts();
    return (
      counts.captionRootCount > 0 ||
      counts.captionTextCount > 0 ||
      counts.captionPanelCount > 0
    );
  }

  function autoCaptionEligible() {
    if (
      vaultBlocked ||
      vaultPreparing ||
      connectionState !== "connected" ||
      !runtimeAvailable() ||
      storageReadFailure ||
      !isTop ||
      !identity?.sessionId ||
      !captureState.autoEnableCaptions ||
      !captureState.captureAllowed ||
      captureState.captureStatus === "paused" ||
      captureState.captureStatus === "ended"
    )
      return false;
    const counts = currentCounts();
    return counts.callControlCount > 0 && !captionSurfacePresent();
  }

  async function attemptAutoEnableCaptions() {
    autoCaptionTimer = 0;
    if (!autoCaptionEligible()) {
      if (autoCaptionState === "scheduled") autoCaptionState = "idle";
      return;
    }
    const epoch = autoCaptionEpoch;
    const cancelled = () =>
      connectionState !== "connected" ||
      !runtimeAvailable() ||
      storageReadFailure ||
      epoch !== autoCaptionEpoch ||
      !captureState.autoEnableCaptions ||
      !captureState.captureAllowed ||
      ["paused", "ended"].includes(captureState.captureStatus);
    if (autoCaptionAttempts >= AUTO_CAPTION_ATTEMPT_LIMIT) {
      autoCaptionState = "failed";
      updateOverlay();
      return;
    }

    autoCaptionAttempts += 1;
    autoCaptionState = "attempting";
    autoCaptionReason = "none";
    updateOverlay();
    let more = null;
    let menuOpened = false;
    let retry = true;
    try {
      // A menu left open by an earlier attempt or by the user must not be
      // clicked through twice: close it before looking for anything.
      await closeOpenMenus(null);
      if (cancelled()) return;
      // Quietest first: Teams' own shortcut, with nothing visible on screen.
      // It is sent once per meeting and only while no caption surface exists,
      // so it cannot turn captions off.
      if (autoCaptionAttempts === 1 && sendCaptionShortcut()) {
        const viaShortcut = await waitForValue(
          captionSurfacePresent,
          AUTO_CAPTION_SHORTCUT_WAIT_MS,
          cancelled,
        );
        if (cancelled()) return;
        if (viaShortcut) {
          autoCaptionReason = "shortcut";
          autoCaptionState = "succeeded";
          return;
        }
      }
      let toggle = findCaptionToggle();
      if (!toggle) {
        let submenu = findCaptionSubmenu();
        if (!submenu) {
          more = findNamedControl("button,[role='button']", MORE_CONTROL_NAMES);
          if (!more)
            throw captionFailure(
              "more-not-found",
              "Teams More control was not found",
            );
          more.click();
          menuOpened = true;
          await waitForValue(
            () => findCaptionToggle() || findCaptionSubmenu(),
            AUTO_CAPTION_MENU_WAIT_MS,
            cancelled,
          );
          if (cancelled()) return;
          toggle = findCaptionToggle();
          if (!toggle) submenu = findCaptionSubmenu();
          if (!toggle && !submenu)
            throw captionFailure(
              "submenu-not-found",
              "Teams language menu was not found",
            );
        }
        if (!toggle) {
          menuOpened = true;
          toggle = await openSubmenu(submenu, cancelled);
          if (cancelled()) return;
          if (!toggle) {
            // One more bounded level, such as a "Captions" submenu inside it.
            const nested = findNamedControl("[aria-haspopup]", [], {
              contains: "caption",
            });
            if (nested) toggle = await openSubmenu(nested, cancelled);
            if (cancelled()) return;
          }
          if (!toggle)
            throw captionFailure(
              "caption-item-not-found",
              "Teams live-caption control was not found",
            );
        }
      }
      if (captionToggleIsOn(toggle)) {
        if (captionSurfacePresent()) {
          autoCaptionState = "observed-on";
          return;
        }
        // Teams says captions are on but renders no surface: reopening the
        // menu cannot help, so this is reported once rather than retried.
        retry = false;
        throw captionFailure(
          "surface-not-observed",
          "Teams reports captions on without a live-caption surface",
        );
      }
      dispatchSynthetic(toggle, pointerConstructor(), "pointerdown", {});
      dispatchSynthetic(toggle, pointerConstructor(), "pointerup", {});
      toggle.click();
      const activated = await waitForValue(
        captionSurfacePresent,
        AUTO_CAPTION_SURFACE_WAIT_MS,
        cancelled,
      );
      if (cancelled()) return;
      if (!activated)
        throw captionFailure(
          "surface-not-observed",
          "Teams did not expose a live-caption surface",
        );
      autoCaptionReason = "menu";
      autoCaptionState = "succeeded";
    } catch (error) {
      if (cancelled()) return;
      autoCaptionReason = AUTO_CAPTION_REASONS.includes(error?.reason)
        ? error.reason
        : "unexpected";
      if (
        retry &&
        autoCaptionEligible() &&
        autoCaptionAttempts < AUTO_CAPTION_ATTEMPT_LIMIT
      ) {
        autoCaptionState = "scheduled";
        autoCaptionTimer = window.setTimeout(
          () => void attemptAutoEnableCaptions(),
          AUTO_CAPTION_RETRY_MS,
        );
      } else {
        autoCaptionState = "failed";
      }
    } finally {
      if (menuOpened) await closeOpenMenus(more);
      updateOverlay();
    }
  }

  function maybeAutoEnableCaptions() {
    if (!captureState.autoEnableCaptions) {
      clearAutoCaptionTimer();
      autoCaptionState = "disabled";
      return;
    }
    if (
      vaultBlocked ||
      vaultPreparing ||
      ["paused", "ended"].includes(captureState.captureStatus)
    )
      return;
    if (captionSurfacePresent()) {
      clearAutoCaptionTimer();
      if (["idle", "scheduled"].includes(autoCaptionState)) {
        autoCaptionState = "observed-on";
      }
      return;
    }
    if (!autoCaptionEligible()) return;
    if (
      [
        "scheduled",
        "attempting",
        "observed-on",
        "succeeded",
        "failed",
      ].includes(autoCaptionState)
    )
      return;
    autoCaptionState = "scheduled";
    autoCaptionTimer = window.setTimeout(
      () => void attemptAutoEnableCaptions(),
      1_000,
    );
    updateOverlay();
  }

  function envelope(type, data) {
    return {
      type,
      version: S.PROTOCOL_VERSION,
      ...data,
    };
  }

  const captionRowOf = (text) =>
    text.closest?.(S.SELECTORS.captionRow) || text.parentElement || text;

  // Only identity is needed to fence speech while paused. A transcript-sized
  // synchronous scrape at this boundary used to read every word several times.
  // Keep a short tail for comparison once capture is approved again. All
  // earlier rows rebase lazily through the regular, bounded sweep.
  function suppressPausedRows(retainedOnly = false) {
    if (vaultBlocked || vaultPreparing) {
      suppressVaultBoundaryRows();
      return [];
    }
    const held = new Set();
    for (const row of Array.from(
      document.querySelectorAll(S.SELECTORS.captionRow),
    ))
      held.add(row);
    for (const text of Array.from(
      document.querySelectorAll(S.SELECTORS.captionText),
    ))
      held.add(captionRowOf(text));
    if (retainedOnly && !Array.from(held).some((row) => observedIn.has(row)))
      return [];
    for (const row of held) {
      const stable = stableDomIdentity(row);
      resumeSuppressedRows.add(row);
      if (stable) resumeSuppressedSources.add(stable);
    }
    suppressionEpoch++;
    return Array.from(held).slice(-SCAN_BATCH);
  }

  function suppressVaultBoundaryRows() {
    // Keep only node identity at this boundary. Do not read caption text or
    // speaker labels while the vault is locked or a lock is being prepared.
    // Hidden rows count too: they can hold speech from the locked time and
    // would otherwise be saved when Teams shows the caption area again.
    for (const row of Array.from(
      document.querySelectorAll(S.SELECTORS.captionRow),
    )) {
      resumeSuppressedRows.add(row);
      rowStates.delete(row);
    }
    for (const text of Array.from(
      document.querySelectorAll(S.SELECTORS.captionText),
    )) {
      const row = captionRowOf(text);
      resumeSuppressedRows.add(row);
      rowStates.delete(row);
    }
    suppressionEpoch++;
  }

  function blockVault(state) {
    if (!vaultBlocked) suppressVaultBoundaryRows();
    vaultBlocked = state;
    vaultPreparing = false;
    cancelScrapes();
    activeCaptureSource = false;
    captureState.captureAllowed = false;
    captureState.count = 0;
    captureState.autoEnableCaptions = false;
    autoCaptionEpoch += 1;
    clearAutoCaptionTimer();
    rowStates = new WeakMap();
    resumeSuppressedSources.clear();
    // A normal coordinated lock has no pending captions. An unexpected locked
    // response must not destroy earlier unacknowledged speech; keep its explicit
    // recovery option, but collect no new caption text while locked.
    updateOverlay();
  }

  function applyVaultPhase(phase, revision) {
    if (
      !Number.isSafeInteger(revision) ||
      revision < vaultRevision ||
      !["preparing", "cancelled", "locked"].includes(phase)
    )
      return false;
    vaultRevision = revision;
    if (phase === "locked") {
      blockVault("vault-locked");
      return true;
    }
    const preparing = phase === "preparing";
    if (!preparing && !vaultPreparing) return true;
    if (vaultPreparing !== preparing) suppressVaultBoundaryRows();
    vaultPreparing = preparing;
    if (preparing) {
      cancelScrapes();
      autoCaptionEpoch += 1;
      clearAutoCaptionTimer();
    }
    updateOverlay();
    return true;
  }

  function applyState(data, pushed = false, acknowledged = null) {
    if (connectionState === "invalidated") return;
    if (data?.sessionId && typeof data.captureAllowed === "boolean")
      storageReadFailure = false;
    if (!data || typeof data !== "object") return;
    if (retiredSessions.has(data.sessionId)) return;
    // Late pre-lock responses must not undo a newer boundary. Heartbeats also
    // repair a missed cancellation notification after worker termination.
    if (
      Object.hasOwn(data, "lockRevision") &&
      (!applyVaultPhase(data.lockPhase, data.lockRevision) ||
        data.lockPhase === "locked")
    )
      return;
    // A worker may have announced a tentative save and then restarted.
    // A fresh reply may roll back only that unconfirmed part, never a receipt.
    const repaired =
      !pushed &&
      data.saveStatus === "saved" &&
      captureState.saveStatus !== "saved" &&
      Number.isSafeInteger(data.lastSavedRevision) &&
      data.lastSavedRevision >= captureState.durableRevision &&
      data.lastSavedRevision === data.revision;
    if (
      identity?.sessionId === data.sessionId &&
      (Number(data.generation) < identity.generation ||
        (Number(data.generation) === identity.generation &&
          Number(data.revision) < captureState.revision &&
          !repaired))
    )
      return;
    if (data.sessionId) {
      if (vaultBlocked) suppressVaultBoundaryRows();
      vaultBlocked = null;
      overlaySessionId = data.sessionId;
    }
    const previousAutoEnableCaptions = captureState.autoEnableCaptions;
    const { sessionChanged, generationChanged } = adapter.transition(
      identity,
      data,
    );
    if (sessionChanged) {
      retiredSessions.add(identity.sessionId);
      if (retiredSessions.size > 32)
        retiredSessions.delete(retiredSessions.values().next().value);
      callMarker = {};
    }
    if (sessionChanged || generationChanged) {
      resetDeliveryRetry();
      for (const [sourceId, observation] of pendingObservations)
        retainedObservations.set(sourceId, observation);
      pendingObservations.clear();
      closingUntil = 0;
      finishReceipt?.(true);
      fullSince = beatAt = peakAck = 0;
      retryVisible = false;
      rowStates = new WeakMap();
      cancelScrapes();
      resumeSuppressedSources.clear();
      // A manual restart can leave the previous tray on screen. Include
      // rows added while End had disconnected the observer, even if they
      // have never been scraped. A fresh tray still admits its first row.
      if (sessionChanged && captureState.captureStatus === "ended")
        suppressPausedRows(true);
      // Keep source IDs monotonic for this document. A lock changes capture
      // generation, not the transcript: restarting at row 1 could overwrite
      // an earlier saved turn when Teams retains only a small visible window.
    }
    if (data.sessionId && Number.isFinite(Number(data.generation))) {
      identity = {
        sessionId: data.sessionId,
        generation: Number(data.generation),
      };
    }
    const nextCaptureStatus = data.captureStatus || captureState.captureStatus;
    let resumeTail;
    if (
      captureState.captureStatus === "paused" &&
      nextCaptureStatus !== "paused" &&
      nextCaptureStatus !== "ended"
    ) {
      // This is the actual private boundary even if background timers or
      // capture:prepare-resume were delayed. Include hidden and empty rows.
      resumeTail = suppressPausedRows();
    }
    previousStatus = captureState.captureStatus;
    const previouslyAllowed = captureState.captureAllowed;
    const previousSaveStatus = captureState.saveStatus;
    const documentState =
      data.document && typeof data.document === "object" ? data.document : null;
    const nextRevision = Number(
      data.revision ?? documentState?.revision ?? captureState.revision,
    );
    const nextCount = Number(
      data.count ?? documentState?.captions?.length ?? captureState.count,
    );
    captureState = {
      ...captureState,
      durableRevision: Number.isSafeInteger(data.lastSavedRevision)
        ? data.lastSavedRevision
        : data.saveStatus === "saved" && Number.isSafeInteger(nextRevision)
          ? nextRevision
          : sessionChanged || generationChanged
            ? 0
            : captureState.durableRevision,
      limited: data.limited === true,
      revision: Number.isFinite(nextRevision)
        ? nextRevision
        : captureState.revision,
      captureStatus:
        data.captureStatus ||
        documentState?.captureStatus ||
        captureState.captureStatus,
      saveStatus:
        data.saveStatus || documentState?.saveStatus || captureState.saveStatus,
      livePhase: data.livePhase || "",
      count: Number.isFinite(nextCount)
        ? Math.max(0, nextCount)
        : captureState.count,
      delivery:
        data.delivery || (sessionChanged ? null : captureState.delivery),
      captureAllowed:
        typeof data.captureAllowed === "boolean"
          ? data.captureAllowed
          : captureState.captureAllowed,
      needsConsent:
        typeof data.needsConsent === "boolean"
          ? data.needsConsent
          : captureState.needsConsent,
      healthState: data.healthState || captureState.healthState,
      lastCaptionAt:
        data.lastCaptionAt ||
        (sessionChanged ? null : captureState.lastCaptionAt),
      lastSavedAt:
        data.lastSavedAt || (sessionChanged ? null : captureState.lastSavedAt),
      autoEnableCaptions:
        typeof data.autoEnableCaptions === "boolean"
          ? data.autoEnableCaptions
          : captureState.autoEnableCaptions,
    };
    if (
      sessionChanged ||
      generationChanged ||
      previousAutoEnableCaptions !== captureState.autoEnableCaptions
    ) {
      resetAutoCaptionActivation();
    }
    if (
      previousStatus !== captureState.captureStatus ||
      previouslyAllowed !== captureState.captureAllowed
    ) {
      autoCaptionEpoch += 1;
      clearAutoCaptionTimer();
      if (["scheduled", "attempting"].includes(autoCaptionState))
        autoCaptionState = "idle";
    }
    const wasActive = activeCaptureSource;
    if (typeof data.active === "boolean") activeCaptureSource = data.active;
    if (!previouslyAllowed && captureState.captureAllowed) deliveryEpoch++;
    if (captureState.captureStatus === "ended" && previousStatus !== "ended") {
      stopCaptionWatch();
      // End releases the transcript bookkeeping. Delivery and recovery queues
      // remain independently owned until acknowledged or explicitly exported.
      rowStates = new WeakMap();
      resumeSuppressedSources.clear();
    } else if (
      previousStatus === "ended" &&
      captureState.captureStatus !== "ended"
    ) {
      startCaptionWatch();
    }
    if (!canScrape()) cancelScrapes();
    else if (
      sessionChanged ||
      generationChanged ||
      !wasActive ||
      !previouslyAllowed ||
      previousStatus === "paused" ||
      previousStatus === "ended"
    ) {
      resetDeliveryRetry();
      if (pendingObservations.size) void flushObservations();
      if (resumeTail?.length) readRows(resumeTail);
      requestScrape();
    }
    // A completed worker save (including the user's Retry action) can unblock
    // delivery immediately. An ordinary healthy heartbeat proves no such thing.
    if (
      pushed &&
      deliveryFailures &&
      previousSaveStatus !== "saved" &&
      captureState.saveStatus === "saved"
    ) {
      resetDeliveryRetry();
      void flushObservations();
    }
    // A successful last reply is still in the queue here. The awaiting
    // flush removes that exact item and refreshes the chip in its finally.
    // Avoid one stale display pass. Pushes, corrections and pending work
    // still refresh immediately, as does automatic caption activation.
    if (
      acknowledged &&
      pendingObservations.size === 1 &&
      pendingObservations.get(acknowledged.sourceTurnId) === acknowledged &&
      captureState.captureStatus === "capturing" &&
      captureState.saveStatus === "saved" &&
      !captureState.autoEnableCaptions &&
      autoCaptionState === "disabled" &&
      !pendingTransportFailure &&
      !finishReceipt
    )
      return;
    // A state change shows on the chip at once, from a recent page count.
    statePass();
  }

  function runtimeAvailable() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function connectionFailed(error) {
    if (connectionState === "invalidated") return;
    connectionState = adapter.issue(runtimeAvailable(), error);
    const invalidated = connectionState === "invalidated";
    autoCaptionEpoch += 1;
    clearAutoCaptionTimer();
    if (["scheduled", "attempting"].includes(autoCaptionState))
      autoCaptionState = "idle";
    if (invalidated) {
      captureRequests.close();
      // An old isolated world cannot reconnect after extension reload. Keep
      // unacknowledged observations for explicit local recovery, never clear
      // them or continue pretending that newly observed speech can be saved.
      window.clearInterval(heartbeatTimer);
      stopCaptionWatch();
      cancelScrapes();
    }
    updateOverlay();
  }

  async function sendMessage(message) {
    if (connectionState === "invalidated") return null;
    if (!runtimeAvailable()) {
      connectionFailed(null);
      return null;
    }
    try {
      const response =
        message.type === "openPanel"
          ? await chrome.runtime.sendMessage({ type: "openPanel" })
          : await captureRequests.request(message);
      if (connectionState === "invalidated") return null;
      if (!response || typeof response.ok !== "boolean") {
        if (message.type === "capture:observation")
          pendingTransportFailure = true;
        connectionFailed(null);
        return null;
      }
      connectionState = "connected";
      if (response.code === "capture-delivery-unavailable") {
        connectionFailed(new Error(response.message));
        return response;
      }
      if (message.type === "capture:observation" && !response.ok)
        pendingTransportFailure = true;
      if (
        message.sessionId &&
        identity &&
        (message.sessionId !== identity.sessionId ||
          Number(message.generation) !== identity.generation)
      ) {
        // The return heartbeat can create the next call. Its identity push may
        // arrive first, without the per-frame election. Accept that reply only
        // for the already installed identity. applyState still checks revisions,
        // retired calls and lock boundaries. Never elect a frame by broadcast.
        if (
          message.type === "capture:heartbeat" &&
          response.ok &&
          response.data?.sessionId === identity.sessionId &&
          response.data.generation === identity.generation &&
          typeof response.data.active === "boolean"
        )
          applyState(response.data);
        return response;
      }
      if (response?.ok && response.data)
        applyState(
          response.data,
          false,
          message.type === "capture:observation" ? message : null,
        );
      if (
        !response?.ok &&
        ["stale-generation", "stale-session"].includes(response?.code)
      ) {
        await hello();
      }
      if (!response?.ok && response?.code === "storage-write-failed") {
        captureState.saveStatus = "error";
        updateOverlay();
      }
      if (
        !response?.ok &&
        [
          "vault-locked",
          "vault-setup-required",
          "vault-migration-pending",
          "vault-lock-state-failed",
        ].includes(response.code)
      )
        blockVault(response.code);
      if (!response?.ok && response.code === "vault-lock-pending") {
        applyVaultPhase("preparing", response.lockRevision);
      }
      if (
        !response?.ok &&
        ["storage-corrupt", "storage-read-failed"].includes(response?.code)
      ) {
        storageReadFailure = true;
        captureState.saveStatus = "error";
        autoCaptionEpoch += 1;
        clearAutoCaptionTimer();
        if (["scheduled", "attempting"].includes(autoCaptionState))
          autoCaptionState = "idle";
        updateOverlay();
      }
      return response;
    } catch (error) {
      if (
        message.type === "capture:observation" &&
        error?.code === "payload-too-large"
      )
        return { ok: false, code: error.code };
      if (message.type === "capture:observation")
        pendingTransportFailure = true;
      connectionFailed(error);
      return null;
    }
  }

  async function openPanel() {
    const response = await sendMessage({ type: "openPanel" });
    panelOpenFailure = !response?.ok;
    updateOverlay();
  }

  async function hello() {
    try {
      const response = await sendMessage(
        envelope("capture:hello", {
          ...anchorState().state,
          ...meetingDetails(true),
          autoCaptionState,
          autoCaptionReason,
          autoCaptionAttempts,
          deliveryReport: deliveryReport(),
        }),
      );
      return response;
    } catch (error) {
      connectionFailed(error);
      return null;
    }
  }

  function stableDomIdentity(row) {
    const attributes = [
      "data-message-id",
      "data-item-id",
      "data-cid",
      "data-caption-id",
    ];
    for (const attribute of attributes) {
      const value = S.normalizeWhitespace(row.getAttribute?.(attribute));
      if (value) return `dom-${attribute}-${value.slice(0, 160)}`;
    }
    return "";
  }

  function createRowRecord(row, rawSpeakerLabel, text) {
    if (observedIn.has(row) && observedIn.get(row) !== callMarker)
      resumeSuppressedRows.add(row);
    observedIn.set(row, callMarker);
    const stable = stableDomIdentity(row);
    const suppressedAtResume =
      resumeSuppressedRows.has(row) ||
      Boolean(stable && resumeSuppressedSources.has(stable));
    // Teams' data-* ids can identify recycled layout slots, not speech turns.
    // Keep them internal for Pause handling; never use them as transcript keys.
    // A replacement node is uncertain evidence: preserve it as a new turn.
    const sourceTurnId = `row-${documentToken}-${++rowSequence}`;
    const record = {
      sourceTurnId,
      rawSpeakerLabel,
      lastText: text,
      lastSeenCycle: scrapeCycle,
      pendingResetText: "",
      pendingResetCount: 0,
      stableSourceKey: stable,
      suppressionEpoch,
      deliveryEpoch,
      suppressUntilReplacement:
        captureState.captureStatus === "paused" || suppressedAtResume,
      sent: false,
    };
    rowStates.set(row, record);
    return record;
  }

  function confirmedReset(record, rawSpeakerLabel, text) {
    // Identifying a speaker later does not make their private words public.
    if (
      !record.suppressUntilReplacement &&
      record.rawSpeakerLabel !== rawSpeakerLabel
    )
      return true;
    if (
      !adapter.replaced(
        record.lastText,
        text,
        record.suppressUntilReplacement,
      ) ||
      (record.suppressUntilReplacement &&
        record.privateOrigin &&
        !adapter.replaced(record.privateOrigin, text, true))
    ) {
      record.pendingResetText = "";
      record.pendingResetCount = 0;
      if (record.suppressUntilReplacement) {
        // A row may be cut to a fragment before a different fragment returns.
        // Compare with both the boundary and latest wording for this weak key.
        record.privateOrigin ||= record.lastText;
        record.lastText = text;
        record.rawSpeakerLabel = rawSpeakerLabel;
      }
      return false;
    }
    if (record.pendingResetText === text) record.pendingResetCount += 1;
    else {
      record.pendingResetText = text;
      record.pendingResetCount = 1;
    }
    return record.pendingResetCount >= 2;
  }

  function queueObservation(record, rawSpeakerLabel, text) {
    if (vaultBlocked || vaultPreparing) return false;
    if (connectionState === "invalidated") return false;
    if (!identity || !activeCaptureSource || !captureState.captureAllowed)
      return false;
    if (
      captureState.captureStatus === "paused" ||
      captureState.captureStatus === "ended"
    )
      return false;
    if (record.suppressUntilReplacement) return false;
    const previous =
      pendingObservations.get(record.sourceTurnId) ||
      retainedObservations.get(record.sourceTurnId);
    const nextSize =
      queuedChars - sizeOf(previous) + text.length + rawSpeakerLabel.length;
    if (
      (!previous && unconfirmedCount() >= QUEUE_LIMIT) ||
      nextSize > TEXT_LIMIT
    ) {
      fullSince ||= Date.now();
      fullSerial++;
      retryVisible = true;
      return false;
    }
    queuedChars = nextSize;
    const message = envelope("capture:observation", {
      sessionId: identity.sessionId,
      generation: identity.generation,
      // Observations remain valid after an uncommitted worker revision is lost.
      expectedRevision: captureState.durableRevision,
      sourceTurnId: record.sourceTurnId,
      rawSpeakerLabel,
      text,
      at: previous?.at ?? Date.now(),
      updatedAt: Date.now(),
    });
    pendingObservations.set(record.sourceTurnId, message);
    // A later correction of this exact source supersedes its previous version.
    // Source IDs never repeat across meeting or lock generations.
    retainedObservations.delete(record.sourceTurnId);
    recoveryDownloadNotice = "";
    void flushObservations();
    return true;
  }

  function resetDeliveryRetry() {
    deliveryFailures = 0;
    retryAfter = 0;
  }

  async function flushObservations(explicit = false) {
    if (
      flushingObservations ||
      !canDeliver() ||
      (!explicit && Date.now() < retryAfter)
    )
      return;
    flushingObservations = true;
    try {
      while (pendingObservations.size && canDeliver()) {
        const [sourceId, message] = pendingObservations.entries().next().value;
        // A permanent size failure must neither silently truncate the live
        // caption nor trap every later turn behind an impossible retry.
        const sentAt = Date.now();
        const response =
          message.text.length > 12_000 || message.rawSpeakerLabel.length > 240
            ? { ok: false, code: "payload-too-large" }
            : await sendMessage(message);
        if (
          message.sessionId === identity?.sessionId &&
          message.generation === identity?.generation
        )
          peakAck = Math.max(peakAck, Date.now() - sentAt);
        if (response?.code === "payload-too-large") {
          if (pendingObservations.get(sourceId) === message) {
            retainedObservations.set(sourceId, { ...message, oversized: true });
            pendingObservations.delete(sourceId);
          }
          continue;
        }
        if (!response?.ok) {
          // Keep the first retry responsive. On a prolonged failure coalesce
          // edits by source and let the next heartbeat or edit retry after the
          // delay. Never carry a late failure into a replacement generation.
          if (!pendingObservations.has(sourceId)) continue;
          deliveryFailures = Math.min(6, deliveryFailures + 1);
          if (deliveryFailures >= 2)
            retryAfter = Date.now() + 500 * 2 ** (deliveryFailures - 2);
          break;
        }
        resetDeliveryRetry();
        // A correction can arrive while this version is in flight. Keep that
        // newer version, and retain failed rows even after Teams removes them.
        if (pendingObservations.get(sourceId) === message) {
          queuedChars -= sizeOf(message);
          pendingObservations.delete(sourceId);
        }
        if (retainedObservations.get(sourceId) === message) {
          queuedChars -= sizeOf(message);
          retainedObservations.delete(sourceId);
        }
      }
    } finally {
      flushingObservations = false;
      finishReceipt?.();
      if (!pendingObservations.size) {
        pendingTransportFailure = false;
        resetDeliveryRetry();
      }
      if (!unconfirmedCount()) recoveryDownloadNotice = "";
      updateOverlay();
    }
  }

  function canScrape() {
    return (
      !callCheck &&
      (!callAnchor || currentCallControl()) &&
      !vaultPreparing &&
      (!closingUntil || Date.now() > closingUntil) &&
      canDeliver()
    );
  }

  function canDeliver() {
    return adapter.authorized(
      identity,
      captureState,
      activeCaptureSource,
      vaultBlocked,
      connectionState === "invalidated",
    );
  }

  function acceptRows(rows) {
    for (const item of rows) {
      let record = rowStates.get(item.row);
      if (record && record.suppressionEpoch !== suppressionEpoch) {
        record.suppressionEpoch = suppressionEpoch;
        record.suppressUntilReplacement = true;
        record.privateOrigin = "";
        // Older, hidden or previously detached rows may have changed while
        // private. Their first sighting is never proof of fresh speech.
        record.lastText = item.text;
        record.rawSpeakerLabel = item.rawSpeakerLabel;
        record.pendingResetText = "";
        record.pendingResetCount = 0;
      }
      if (record && record.deliveryEpoch !== deliveryEpoch) {
        record.deliveryEpoch = deliveryEpoch;
        record.sent = false;
      }
      // A node that left the visible list and came back may be a recycled slot
      // carrying a different sentence. The same-row checks below would let it
      // rewrite the earlier turn, so it starts a new one. The same speaker
      // with the same or continued words is instead the same turn returning
      // (Teams hid and re-showed the caption area): it keeps its identity, so
      // it is not saved twice. A row held back by Pause or a lock is never
      // released here; confirmedReset below decides that as for any other row.
      const returned =
        record &&
        (scrapeCycle - record.lastSeenCycle > 2 ||
          record.hiddenPasses >= 2 ||
          (record.detachedAt && Date.now() - record.detachedAt >= 2_000));
      const disappeared =
        returned &&
        !record.suppressUntilReplacement &&
        (record.rawSpeakerLabel !== item.rawSpeakerLabel ||
          !item.text.startsWith(record.lastText));
      if (!record || disappeared) {
        if (disappeared) {
          resumeSuppressedRows.delete(item.row);
          if (record.stableSourceKey)
            resumeSuppressedSources.delete(record.stableSourceKey);
        }
        record = createRowRecord(item.row, item.rawSpeakerLabel, item.text);
        record.sent = queueObservation(record, item.rawSpeakerLabel, item.text);
        continue;
      }

      record.lastSeenCycle = scrapeCycle;
      record.hiddenPasses = 0;
      record.detachedAt = null;
      if (adapter.classify(record, item) === "duplicate") continue;
      if (confirmedReset(record, item.rawSpeakerLabel, item.text)) {
        resumeSuppressedRows.delete(item.row);
        if (record.stableSourceKey)
          resumeSuppressedSources.delete(record.stableSourceKey);
        record = createRowRecord(item.row, item.rawSpeakerLabel, item.text);
        record.sent = queueObservation(record, item.rawSpeakerLabel, item.text);
        continue;
      }
      // Keep the previous turn intact until the suspected reset is confirmed.
      // Advancing lastText here would erase the evidence on the next scrape.
      if (record.pendingResetCount > 0) requestRow(item.row);
      if (record.suppressUntilReplacement || record.pendingResetCount > 0)
        continue;
      if (
        !record.sent ||
        record.lastText !== item.text ||
        record.rawSpeakerLabel !== item.rawSpeakerLabel
      ) {
        record.lastText = item.text;
        record.rawSpeakerLabel = item.rawSpeakerLabel;
        record.sent = queueObservation(record, item.rawSpeakerLabel, item.text);
      }
    }
  }

  function cancelSweep() {
    window.clearTimeout(scanTimer);
    cancelTextCount();
    scanTimer = 0;
    scan = null;
  }

  function cancelScrapes() {
    cancelSweep();
    window.clearTimeout(scrapeTimer);
    scrapeTimer = 0;
    changedRows.clear();
    hiddenChanges.clear();
    orderChanged = false;
    rendererChanged = false;
    reconcileRequested = false;
  }

  /** Re-check membership at read time: Teams can move or replace the wrapper
   * between the mutation and the batch. Never read a look-alike outside it. */
  function readRows(rows, trackChanges = false) {
    const visible = S.visibilityChecker();
    const scopes = new Map();
    const textOnly = new Map();
    const selected = [];
    const deferred = new Set();
    for (const row of rows) {
      if (row.isConnected === false) continue;
      const scope = row.closest?.(S.SELECTORS.captionsRenderer) || document;
      if (!scopes.has(scope)) {
        const outside =
          scope === document &&
          document.querySelector(S.SELECTORS.captionsRenderer);
        scopes.set(scope, outside ? null : visible(scope));
      }
      if (scopes.get(scope) === null) continue;
      if (row.matches?.(S.SELECTORS.captionRow) === false) {
        // Match the full snapshot's boundary. A wrapper with any recognized
        // row (including a hidden one) must ignore stray sibling text.
        if (!textOnly.has(scope))
          textOnly.set(scope, !scope.querySelector(S.SELECTORS.captionRow));
        if (!textOnly.get(scope)) continue;
      }
      if (trackChanges) deferred.add(row);
      if (scopes.get(scope)) selected.push(row);
    }
    const found = adapter.readRows(selected, visible);
    for (const item of found) {
      deferred.delete(item.row);
      hiddenChanges.delete(item.row);
    }
    // A row edited while hidden must be revisited before later additions
    // instead of waiting for its turn in a long background sweep.
    for (const row of deferred) {
      if (!row.querySelector(S.SELECTORS.captionText)) continue;
      hiddenChanges.add(row);
      const record = rowStates.get(row);
      if (record) record.hiddenPasses = (record.hiddenPasses || 0) + 1;
    }
    acceptRows(found);
  }

  function scanBatch() {
    scanTimer = 0;
    if (!canScrape()) return cancelScrapes();
    const batch = [];
    for (const row of scan) {
      scan.delete(row);
      if (!changedRows.has(row) && !hiddenChanges.has(row)) batch.push(row);
      if (batch.length === SCAN_BATCH) break;
    }
    readRows(batch);
    if (scan?.size)
      scanTimer = window.setTimeout(
        scanBatch,
        captureState.limited ? SCAN_DELAY_MS * 5 : SCAN_DELAY_MS,
      );
    else scan = null;
  }

  // Reconcile the document at most once per interval. This covers CSS-only
  // visibility changes and renderer replacements even with no useful mutation.
  // A row only ages on a complete pass, never because some other row changed.
  function reconcile() {
    if (scan) return;
    scrapeCycle++;
    const roots = Array.from(
      document.querySelectorAll(S.SELECTORS.captionsRenderer),
    );
    const rows = new Set();
    const visible = S.visibilityChecker();
    for (const scope of roots.length ? roots : [document]) {
      if (!visible(scope)) continue;
      const found = scope.querySelectorAll(S.SELECTORS.captionRow);
      // Older Teams uses only text containers. Give each parent the same
      // bounded scan and incremental edit path as a recognized caption row.
      const entries = found.length
        ? found
        : Array.from(
            scope.querySelectorAll(S.SELECTORS.captionText),
            captionRowOf,
          );
      for (const row of Array.from(entries)) {
        if (!rowStates.has(row)) {
          changedRows.add(row);
          orderChanged = true;
        } else if (!changedRows.has(row)) rows.add(row);
      }
    }
    if (rows.size) {
      scan = rows;
      scanTimer = window.setTimeout(scanBatch, 0);
    }
  }

  function pageOrder(a, b) {
    const order = a.compareDocumentPosition?.(b);
    return order & 1 ? 0 : order & 4 ? -1 : order & 2 ? 1 : 0;
  }

  function scheduleScrape(continuation = false) {
    if (scrapeTimer || !canScrape()) return;
    scrapeTimer = window.setTimeout(
      () => {
        scrapeTimer = 0;
        if (!canScrape()) return cancelScrapes();
        const refresh = reconcileRequested;
        reconcileRequested = false;
        if (refresh && !scan) {
          reconcile();
          rendererChanged = false;
        }
        if (
          !continuation &&
          (changedRows.size || refresh) &&
          hiddenChanges.size
        ) {
          for (const row of hiddenChanges) changedRows.add(row);
          hiddenChanges.clear();
          orderChanged = true;
        }
        if (orderChanged && changedRows.size > 1) {
          const ordered = [...changedRows].sort(pageOrder);
          changedRows.clear();
          for (const row of ordered) changedRows.add(row);
        }
        orderChanged = false;
        if (changedRows.size) {
          const rows = [];
          for (const row of changedRows) {
            changedRows.delete(row);
            scan?.delete(row);
            rows.push(row);
            if (rows.length === SCAN_BATCH) break;
          }
          if (changedRows.size) scheduleScrape(true);
          readRows(rows, true);
        }
      },
      continuation ? 12 : 120,
    );
  }

  function requestScrape(periodic = false) {
    if (!canScrape()) return;
    // The current sweep already owns these rows. Changes and hidden
    // edits have their own paths and still run before the next sweep.
    if (
      periodic &&
      scan?.size > SCAN_BATCH &&
      !changedRows.size &&
      !hiddenChanges.size
    )
      return;
    reconcileRequested = true;
    scheduleScrape();
  }

  function requestRow(row) {
    if (!canScrape()) return;
    if (!changedRows.has(row)) orderChanged = true;
    changedRows.add(row);
    scheduleScrape();
  }

  async function heartbeat() {
    if (connectionState === "invalidated") return;
    try {
      const now = Date.now();
      const { state: anchor, tray: probedTray } = anchorState();
      const pendingCheck = callCheck;
      const observe = canScrape() && Boolean(identity);
      const healthSample = observe
        ? adapter.health(
            now,
            beatAt,
            pendingObservations,
            peakAck,
            deliveryFailures,
            fullSince,
          )
        : undefined;
      const serial = fullSerial;
      beatAt = observe ? now : 0;
      peakAck = 0;
      // A slow write must not hold the heartbeat behind a full queue.
      if (
        pendingObservations.size ||
        finishReceipt ||
        pendingTransportFailure ||
        deliveryFailures ||
        recoveryDownloadNotice
      )
        void flushObservations();
      const controls = observe ? heartbeatControls() : null;
      const result = await sendMessage(
        envelope("capture:heartbeat", {
          ...(healthSample ? { healthSample } : {}),
          ...anchor,
          ...meetingDetails(
            !vaultBlocked &&
              !vaultPreparing &&
              captureState.captureStatus !== "ended" &&
              captureState.captureStatus !== "paused",
            observe,
            controls,
          ),
          autoCaptionState,
          autoCaptionReason,
          autoCaptionAttempts,
          deliveryReport: deliveryReport(),
          ...(identity
            ? {
                sessionId: identity.sessionId,
                generation: identity.generation,
                expectedRevision: captureState.revision,
              }
            : {}),
        }),
      );
      if (
        result?.ok &&
        result.data?.sessionId === identity?.sessionId &&
        result.data?.generation === identity?.generation &&
        ((anchor.callEpoch === callEpoch && currentCallControl()) ||
          (!callAnchor &&
            !anchor.callEpoch &&
            pendingCheck &&
            knownTray?.has(
              document.querySelector(S.SELECTORS.captionsRenderer),
            ))) &&
        pendingCheck === callCheck
      ) {
        const root =
          callCheck && document.querySelector(S.SELECTORS.captionsRenderer);
        if (
          callCheck &&
          anchor.callEpoch &&
          (probedTray ? !probedTray.has(root) : root)
        ) {
          // The worker may already have accepted the new control with the old
          // tray. Require a fresh check of the pair before releasing captions.
          callCheck = ++callEpoch;
        } else {
          checkedEpoch = callEpoch;
          if (callCheck) {
            knownTray = root ? new WeakSet([root]) : null;
            callCheck = 0;
            if (canScrape()) requestScrape();
          }
        }
      }
      if (result?.ok && healthSample?.full && serial === fullSerial) {
        fullSince = 0;
        updateOverlay();
      }
      if (
        retryVisible &&
        canScrape() &&
        unconfirmedCount() < QUEUE_LIMIT / 2 &&
        queuedChars < TEXT_LIMIT / 2
      ) {
        retryVisible = false;
        requestScrape();
      }
    } catch (error) {
      connectionFailed(error);
    }
  }

  function deliveryReport() {
    return adapter.recovery(
      reportDelivery,
      pendingObservations,
      retainedObservations,
      releasedRecoveryCounts,
      Date.now(),
      PENDING_REPORT_GRACE_MS,
    );
  }

  const captionNoun = (count) => (count === 1 ? "caption" : "captions");

  function dismissedSessions() {
    const dismissed = new Set();
    for (const key of [legacyDismissedKey, dismissedKey]) {
      try {
        const value = JSON.parse(sessionStorage.getItem(key) || "[]");
        if (Array.isArray(value)) value.forEach((id) => dismissed.add(id));
      } catch {
        // A damaged or unavailable list only means the overlay can show again.
      }
    }
    return dismissed;
  }

  function dismissOverlay() {
    recoveryRequested = false;
    if (overlaySessionId || vaultBlocked) {
      const dismissed = dismissedSessions();
      dismissed.add(overlaySessionId || documentToken);
      sessionStorage.setItem(
        dismissedKey,
        JSON.stringify([...dismissed].slice(-20)),
      );
    }
    document.getElementById("byline-status-host")?.remove();
  }

  function overlayStatusText() {
    if (retainedObservations.size)
      return `${retainedObservations.size} earlier unconfirmed · recovery needed`;
    if (connectionState === "invalidated")
      return pendingObservations.size
        ? `Disconnected · ${pendingObservations.size} unconfirmed`
        : "Extension disconnected · refresh Teams";
    if (connectionState === "retrying") return "Connection lost · retrying";
    if (vaultBlocked)
      return vaultBlocked === "vault-lock-state-failed"
        ? "Vault needs attention · check panel"
        : vaultBlocked === "vault-setup-required"
          ? "Set up Minutes to capture"
          : "Vault locked · unlock to capture";
    if (vaultPreparing) return "Pausing · finishing caption saves";
    if (storageReadFailure) return "Storage needs attention";
    if (!captureState.captureAllowed) return "Review before capture";
    if (captureState.saveStatus === "error") return "Not saved";
    if (fullSince || retryVisible) return "Queue full · possible caption gap";
    if (pendingTransportFailure && pendingObservations.size)
      return `${pendingObservations.size} unconfirmed · retrying`;
    // When an iframe is waiting for delivery, the exact count and recovery
    // instruction take precedence over a general capacity warning.
    if (captureState.delivery?.state === "unconfirmed")
      return `${captureState.delivery.count} ${captionNoun(captureState.delivery.count)} awaiting save · keep Teams open`;
    if (captureState.delivery?.state === "unavailable")
      return "Caption delivery needs attention";
    if (
      captureState.limited &&
      !["paused", "ended"].includes(captureState.captureStatus)
    )
      return pendingObservations.size
        ? "Limited · " + pendingObservations.size + " awaiting save"
        : "Limited · check capture health";
    if (pendingObservations.size) return "Saving captions…";
    if (captureState.delivery?.state === "settling") return "Saving captions…";
    if (captureState.healthState === "selector-warning")
      return "Captions need attention";
    if (
      captureState.healthState === "captions-off" &&
      ["scheduled", "attempting"].includes(autoCaptionState)
    )
      return "Turning captions on…";
    if (
      captureState.healthState === "captions-off" &&
      autoCaptionState === "failed"
    )
      return "Captions are off · Alt+Shift+C";
    if (captureState.healthState === "captions-off") return "Captions are off";
    if (captureState.healthState === "meeting-unavailable")
      return "Meeting unavailable";
    if (captureState.captureStatus === "capturing")
      return `Capturing · ${captureState.count}`;
    if (captureState.captureStatus === "paused")
      return `Paused · ${captureState.count}`;
    if (captureState.captureStatus === "ended")
      return `Ended · ${captureState.count}`;
    return "Waiting for captions";
  }

  function recoveryGuidance() {
    if (recoveryDownloadNotice) return recoveryDownloadNotice;
    if ([...retainedObservations.values()].some((item) => item.oversized))
      return "A caption was too large to save live. Save pending JSON to keep the full text, check the file, then clear exported recovery. This recovery file is unencrypted. Keep it private.";
    if (retainedObservations.size)
      return "Earlier captions were not confirmed before capture changed. Save pending JSON, check the file, then clear exported recovery. They are kept separate from new meetings. Recovery JSON is unencrypted; keep it private.";
    if (vaultBlocked && pendingObservations.size)
      return "Keep this Teams tab open. Earlier unconfirmed captions remain in memory; unlock to retry or save pending JSON before closing. Recovery JSON is unencrypted; keep it private.";
    if (connectionState === "invalidated")
      return pendingObservations.size
        ? "Capture stopped. Save pending JSON before refreshing or closing Teams. This partial recovery may include captions already saved; review before combining."
        : "Save any pending JSON offered here and check saved meetings from Chrome’s toolbar before refreshing Teams. Refreshing may interrupt your call.";
    if (
      connectionState === "retrying" ||
      (pendingTransportFailure && pendingObservations.size)
    )
      return "Keep this Teams tab open. Pending captions remain in memory while Minutes retries the connection.";
    if (panelOpenFailure)
      return "Open Minutes from Chrome’s toolbar to review your meeting.";
    if (captureState.delivery?.state === "unconfirmed") {
      const count = captureState.delivery.count;
      return count === 1
        ? "Minutes could not confirm that 1 caption was saved. Captions already in the transcript are safe. Keep Teams open. If a Save pending JSON button is showing in Teams, use it to keep a copy before you close or refresh Teams. If no button is showing, that caption cannot be recovered and the meeting receipt records the gap."
        : `Minutes could not confirm that ${count} captions were saved. Captions already in the transcript are safe. Keep Teams open. If a Save pending JSON button is showing in Teams, use it to keep a copy before you close or refresh Teams. If no button is showing, those captions cannot be recovered and the meeting receipt records the gap.`;
    }
    if (captureState.delivery?.state === "unavailable")
      return "Caption delivery status could not be verified. Keep Teams open and check Minutes.";
    return "";
  }

  async function downloadPendingCaptions() {
    if (!unconfirmedCount() || recoveryExportBusy) return;
    recoveryExportBusy = true;
    try {
      const retainedSnapshot = [...retainedObservations];
      const groups = new Map();
      for (const item of [
        ...retainedObservations.values(),
        ...pendingObservations.values(),
      ]) {
        const group = JSON.stringify([item.sessionId, item.generation]);
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(item);
      }
      const documents = [];
      for (const [group, observations] of groups) {
        const recovered = S.createDocument({
          seed: `pending-recovery:${documentToken}:${group}`,
          title: `Pending caption recovery ${documents.length + 1}`,
          now: observations.reduce(
            (first, item) => Math.min(first, item.at),
            Date.now(),
          ),
        });
        for (const item of observations) {
          const result = S.applyObservation(recovered, item);
          if (result.changed) {
            // The live source limit doesn't apply to an explicit local export.
            const turn = recovered.captions[result.index];
            turn.text = item.text;
            turn.rawSpeakerLabel = item.rawSpeakerLabel;
          }
        }
        S.commandSession(recovered, "end", Date.now());
        recovered.saveStatus = "error";
        recovered.meetingBrief.overview =
          "Partial recovery of captions whose save was not confirmed. Some may already exist in the original meeting. Each capture generation is kept separate. Review before combining; this is not a full meeting backup.";
        const serialized = S.toLosslessJson(recovered);
        const digest = new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(serialized),
          ),
        );
        documents.push({
          checksum: `sha256:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
          document: JSON.parse(serialized),
        });
      }
      const collection = JSON.stringify(
        {
          format: "minutes-archive",
          formatVersion: 1,
          exportedAt: new Date().toISOString(),
          extensionVersion: manifest.version,
          documentCount: documents.length,
          documents,
        },
        null,
        2,
      );
      const url = URL.createObjectURL(
        new Blob([collection], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "minutes-pending-recovery.json";
      link.click();
      exportedRecovery = retainedSnapshot;
      const confirmed = document
        .getElementById("byline-status-host")
        ?.shadowRoot?.getElementById("byline-overlay-recovery-confirmed");
      if (confirmed)
        /** @type {HTMLInputElement} */ (confirmed).checked = false;
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      recoveryDownloadNotice =
        "Download requested. Check the JSON file before clearing exported recovery or closing Teams. Pending captions are still held here. This partial recovery is unencrypted; keep it private.";
    } catch {
      recoveryDownloadNotice =
        "Recovery download could not start. Keep this Teams tab open; pending captions remain in memory. Do not refresh or close it yet.";
    } finally {
      recoveryExportBusy = false;
    }
    updateOverlay();
  }

  function clearExportedRecovery() {
    const exact = exportedRecovery.filter(
      ([sourceId, message]) => retainedObservations.get(sourceId) === message,
    );
    const confirmed = document
      .getElementById("byline-status-host")
      ?.shadowRoot?.getElementById("byline-overlay-recovery-confirmed");
    if (
      !exact.length ||
      !(/** @type {HTMLInputElement} */ (confirmed)?.checked)
    )
      return;
    for (const [sourceId, message] of exact) {
      const key = JSON.stringify([message.sessionId, message.generation]);
      if (!releasedRecoveryCounts.has(key))
        releasedRecoveryCounts.set(key, {
          sessionId: message.sessionId,
          generation: message.generation,
          count: 0,
        });
      releasedRecoveryCounts.get(key).count++;
      queuedChars -= sizeOf(message);
      retainedObservations.delete(sourceId);
    }
    exportedRecovery = [];
    recoveryDownloadNotice = unconfirmedCount()
      ? "Exported older recovery cleared. Other unconfirmed captions are still retained."
      : "";
    updateOverlay();
  }

  function canShowOverlay() {
    // Normal UI is top-frame only. If an elected iframe loses the runtime,
    // its private queue can only be rescued from that frame, never via Teams
    // page storage or a page-readable cross-frame transcript message.
    return (
      isTop ||
      ((recoveryRequested ||
        connectionState !== "connected" ||
        pendingTransportFailure ||
        vaultBlocked ||
        retainedObservations.size > 0) &&
        unconfirmedCount() > 0)
    );
  }

  // updateOverlay is the sole caller and checks eligibility and dismissal
  // before entering here. Don't reparse session storage for every paint.
  function mountOverlay() {
    const existing = document.getElementById("byline-status-host");
    if (existing?.shadowRoot) return existing.shadowRoot;

    const host = document.createElement("div");
    host.id = "byline-status-host";
    host.style.cssText = `position:fixed;right:16px;${isTop ? "bottom" : "top"}:16px;z-index:2147483646;`;
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial}*{box-sizing:border-box}[hidden]{display:none!important}
      ${Theme?.css("host") || ""}
      .chip{display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:max-content;max-width:min(480px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;padding:8px;background:var(--surface,#292929);color:var(--fg,#fff);border:1px solid var(--border,#525252);border-radius:4px;box-shadow:var(--shadow-16,0 0 2px #0000003d,0 8px 16px #00000047);font:600 14px/20px var(--font-body,"Segoe UI",system-ui,sans-serif)}
      .brand{padding:0 4px;font-size:14px;font-weight:600}
      .status{min-width:0;color:var(--muted,#d6d6d6);overflow-wrap:anywhere}
      .status[data-save="error"],.status[data-connection="invalidated"],.status[data-connection="retrying"]{color:var(--error,#ffb4ab)}
      .help{flex-basis:100%;margin:0;padding:4px;background:var(--surface,#292929);line-height:1.5;font-weight:400}
      .action{min-width:36px;min-height:36px;padding:0 12px;border:1px solid var(--border,#666);border-radius:4px;background:var(--surface,#292929);color:var(--fg,#fff);font:600 14px/20px var(--font-body,"Segoe UI",system-ui,sans-serif);cursor:pointer}.action:hover{background:var(--surface-hover,#3d3d3d);border-color:var(--border-hover,#757575)}
      .action.primary{background:var(--accent,#4f52b2);color:var(--accent-fg,#fff);border-color:transparent}.action.primary:hover{background:var(--accent-hover,#5b5fc7)}
      .action:focus-visible{outline:2px solid var(--focus,#fff);outline-offset:0}.dismiss{min-width:36px;padding:0 8px}
      @media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
      @media(forced-colors:active){.chip,.action{forced-color-adjust:auto;border:1px solid ButtonText}.action:focus-visible{outline:2px solid Highlight}}
    `;
    const chip = document.createElement("div");
    chip.className = "chip";
    chip.setAttribute("role", "group");
    chip.setAttribute("aria-label", "Minutes capture controls");
    const brand = document.createElement("span");
    brand.className = "brand";
    brand.textContent = `Minutes ${manifest.version}`;
    const status = document.createElement("span");
    status.className = "status";
    status.id = "byline-overlay-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-atomic", "true");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "action primary";
    open.id = "byline-overlay-open";
    open.textContent = "Open";
    open.addEventListener("click", () => {
      void openPanel();
    });
    const command = document.createElement("button");
    command.type = "button";
    command.className = "action";
    command.id = "byline-overlay-command";
    command.addEventListener("click", () => {
      if (connectionState !== "connected") return;
      if (!identity || captureState.captureStatus === "ended") return;
      if (storageReadFailure || !captureState.captureAllowed) {
        void openPanel();
        return;
      }
      const next = captureState.captureStatus === "paused" ? "resume" : "pause";
      void sendMessage(
        envelope("session:command", {
          sessionId: identity.sessionId,
          generation: identity.generation,
          expectedRevision: captureState.revision,
          command: next,
        }),
      );
    });
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "action dismiss";
    dismiss.id = "byline-overlay-dismiss";
    dismiss.textContent = "Hide";
    dismiss.setAttribute("aria-label", "Hide Minutes for this meeting");
    dismiss.addEventListener("click", dismissOverlay);
    const rescue = document.createElement("button");
    rescue.type = "button";
    rescue.className = "action primary";
    rescue.id = "byline-overlay-rescue";
    rescue.textContent = "Save pending JSON";
    rescue.addEventListener("click", downloadPendingCaptions);
    const clearRecovery = document.createElement("button");
    clearRecovery.type = "button";
    clearRecovery.className = "action";
    clearRecovery.id = "byline-overlay-clear-recovery";
    clearRecovery.textContent = "Clear exported recovery";
    clearRecovery.addEventListener("click", clearExportedRecovery);
    const recoveryConfirmation = document.createElement("label");
    recoveryConfirmation.className = "help";
    recoveryConfirmation.id = "byline-overlay-recovery-confirmation";
    const recoveryConfirmed = document.createElement("input");
    recoveryConfirmed.type = "checkbox";
    recoveryConfirmed.id = "byline-overlay-recovery-confirmed";
    recoveryConfirmed.addEventListener("change", updateOverlay);
    recoveryConfirmation.append(
      recoveryConfirmed,
      document.createTextNode(
        " I checked the downloaded file. Clear only exported older captions from this tab's memory; this cannot be undone here.",
      ),
    );
    const help = document.createElement("p");
    help.className = "help";
    help.id = "byline-overlay-help";
    chip.append(
      brand,
      status,
      open,
      command,
      rescue,
      clearRecovery,
      recoveryConfirmation,
      dismiss,
      help,
    );
    shadow.append(style, chip);
    (document.body || document.documentElement).append(host);
    return shadow;
  }

  function updateOverlay() {
    if (!canShowOverlay()) {
      // Recovery belongs to the frame that owns its private queue. Once that
      // queue is saved, remove its temporary chip; normal UI stays top-only.
      if (!isTop) document.getElementById("byline-status-host")?.remove?.();
      return;
    }
    if (
      (!identity?.sessionId && !vaultBlocked) ||
      (!recoveryRequested &&
        !captureState.livePhase &&
        dismissedSessions().has(overlaySessionId || documentToken))
    )
      return;
    const shouldShow =
      retainedObservations.size > 0 ||
      connectionState !== "connected" ||
      captureState.count > 0 ||
      captureState.captureStatus === "paused" ||
      captureState.captureStatus === "ended" ||
      overlayCounts().captionRootCount > 0 ||
      overlayCounts().callControlCount > 0;
    if (!shouldShow) return;
    const shadow = mountOverlay();
    // Write only what changed: an unchanged write still makes Teams' page
    // restyle, and this runs for the whole meeting.
    const assign = (target, key, value) => {
      if (target && target[key] !== value) target[key] = value;
    };
    const theme = Theme?.normalize(captureState.appearance) || "system";
    if (shadow && shadow.host.getAttribute?.("data-sm-theme") !== theme)
      shadow.host.setAttribute("data-sm-theme", theme);
    const status = shadow?.getElementById("byline-overlay-status");
    const command = shadow?.getElementById("byline-overlay-command");
    const open = shadow?.getElementById("byline-overlay-open");
    const rescue = /** @type {HTMLButtonElement} */ (
      shadow?.getElementById("byline-overlay-rescue")
    );
    const clearRecovery = /** @type {HTMLButtonElement} */ (
      shadow?.getElementById("byline-overlay-clear-recovery")
    );
    const help = shadow?.getElementById("byline-overlay-help");
    if (status) {
      const dismiss = shadow?.getElementById("byline-overlay-dismiss");
      assign(dismiss, "hidden", !!captureState.livePhase);
      const nextText =
        (captureState.livePhase
          ? "Cloud audio · " + captureState.livePhase + " · "
          : "") + overlayStatusText();
      if (status.textContent !== nextText) status.textContent = nextText;
      assign(status.dataset, "save", captureState.saveStatus);
      assign(status.dataset, "health", captureState.healthState);
      assign(
        status.dataset,
        "connection",
        connectionState === "invalidated"
          ? "invalidated"
          : pendingTransportFailure && pendingObservations.size
            ? "retrying"
            : connectionState,
      );
    }
    assign(open, "hidden", connectionState === "invalidated");
    assign(
      rescue,
      "hidden",
      !(
        unconfirmedCount() &&
        (connectionState !== "connected" ||
          pendingTransportFailure ||
          storageReadFailure ||
          vaultBlocked ||
          retainedObservations.size ||
          captureState.saveStatus === "error")
      ),
    );
    assign(rescue, "disabled", recoveryExportBusy);
    assign(
      clearRecovery,
      "hidden",
      !exportedRecovery.some(
        ([sourceId, message]) => retainedObservations.get(sourceId) === message,
      ),
    );
    const recoveryConfirmation = shadow?.getElementById(
      "byline-overlay-recovery-confirmation",
    );
    const recoveryConfirmed = /** @type {HTMLInputElement} */ (
      shadow?.getElementById("byline-overlay-recovery-confirmed")
    );
    assign(recoveryConfirmation, "hidden", Boolean(clearRecovery?.hidden));
    assign(
      clearRecovery,
      "disabled",
      !recoveryConfirmed?.checked || recoveryExportBusy,
    );
    if (help) {
      const guidance = recoveryGuidance();
      assign(help, "textContent", guidance);
      assign(help, "hidden", !guidance);
    }
    if (command) {
      assign(
        command,
        "hidden",
        Boolean(vaultBlocked || vaultPreparing) ||
          connectionState !== "connected" ||
          captureState.captureStatus === "ended",
      );
      assign(
        command,
        "textContent",
        storageReadFailure
          ? "Review"
          : !captureState.captureAllowed
            ? "Start"
            : captureState.captureStatus === "paused"
              ? "Resume"
              : "Pause",
      );
    }
  }

  // Cancel the short DOM debounce on an explicit End. Only read dirty rows
  // from this frame. A full renderer sweep here would grow with call length.
  function prepareEnd(message, respond) {
    if (
      !canScrape() ||
      !identity ||
      finishReceipt ||
      message.sessionId !== identity.sessionId ||
      message.generation !== identity.generation ||
      !Number.isSafeInteger(message.expires) ||
      message.expires < Date.now() ||
      message.expires > Date.now() + 650
    ) {
      respond(null);
      return false;
    }
    closingUntil = message.expires;
    const rows = [];
    for (const row of changedRows) {
      rows.push(row);
      if (rows.length >= SCAN_BATCH) break;
    }
    // Snapshot unresolved observations before clearing timer bookkeeping.
    // Later save receipts can also clear the sets while scraping is paused.
    const unresolved =
      changedRows.size > rows.length ||
      rendererChanged ||
      hiddenChanges.size > 0;
    cancelScrapes();
    if (rows.length) readRows(rows.sort(pageOrder), true);
    // A suspected recycled slot needs a second observation. End cannot
    // safely publish a guess, or promise that an unconfirmed reset was saved.
    const partial =
      unresolved ||
      hiddenChanges.size > 0 ||
      rows.some((row) => rowStates.get(row)?.pendingResetCount > 0);
    const closingSession = identity.sessionId;
    const closingGeneration = identity.generation;
    const finish = (retired = false) => {
      if (finishReceipt !== finish) return;
      finishReceipt = null;
      if (
        retired ||
        identity?.sessionId !== closingSession ||
        identity?.generation !== closingGeneration ||
        !canDeliver()
      ) {
        respond(null);
        return;
      }
      respond({
        sessionId: closingSession,
        generation: closingGeneration,
        revision: captureState.durableRevision,
        complete:
          !partial &&
          !fullSince &&
          !pendingObservations.size &&
          !deliveryFailures &&
          !Array.from(retainedObservations.values()).some(
            (v) =>
              v.sessionId === closingSession &&
              v.generation === closingGeneration,
          ),
      });
    };
    finishReceipt = finish;
    if (pendingObservations.size && !flushingObservations)
      void flushObservations(true);
    if (!flushingObservations) finish();
    return finishReceipt !== null;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === CaptureChannel.PULL)
      return captureRequests.receive(message, sender, sendResponse);
    if (sender?.id !== chrome.runtime.id || sender.tab) return;
    if (
      message?.version === S.PROTOCOL_VERSION &&
      message.type === "capture:prepare-end"
    )
      return prepareEnd(message, sendResponse);
    if (message?.version === 2 && message.type === "vault:show-recovery") {
      if (unconfirmedCount()) {
        recoveryRequested = true;
        updateOverlay();
      }
      sendResponse({ available: unconfirmedCount() > 0 });
      return;
    }
    if (message?.version === 2 && message.type === "vault:prepare-lock") {
      if (!applyVaultPhase("preparing", message.lockRevision)) return;
      sendResponse({
        nonce: message.nonce,
        pendingCount: unconfirmedCount(),
      });
      void flushObservations(true);
      return false;
    }
    if (message?.version === 2 && message.type === "vault:cancel-lock") {
      applyVaultPhase("cancelled", message.lockRevision);
      return;
    }
    if (message?.version === 2 && message.type === "vault:locked") {
      applyVaultPhase("locked", message.lockRevision);
      return;
    }
    if (
      message?.type === "appearance:changed" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      captureState.appearance = message.appearance;
      updateOverlay();
      return;
    }
    if (
      message?.type === "capture:prepare-resume" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      // An already paused collector will fence the authoritative transition.
      // A late frame that missed Pause must still hold its current rows.
      if (captureState.captureStatus !== "paused") suppressPausedRows();
      return;
    }
    if (
      message?.type === "capture:state" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      applyState(message.data, true);
      sendResponse({
        stateApplied: true,
        sessionId: identity?.sessionId,
        generation: identity?.generation,
      });
      return false;
    }
  });

  const captionNodes = [
    S.SELECTORS.captionsRenderer,
    S.SELECTORS.captionRow,
    S.SELECTORS.captionText,
  ].join(",");
  const callNodes = [S.SELECTORS.captionPanel, S.SELECTORS.callControls].join(
    ",",
  );
  const isPrivateInterval = () =>
    vaultBlocked || vaultPreparing || captureState.captureStatus === "paused";

  function rememberDetachedCaptions(element) {
    for (const row of Array.from(
      element.querySelectorAll(S.SELECTORS.captionRow),
    ))
      rowChanged(row);
    for (const text of Array.from(
      element.querySelectorAll(S.SELECTORS.captionText),
    ))
      rowChanged(captionRowOf(text));
  }

  function rowChanged(row) {
    // A reused slot can be edited and detached during a private interval.
    // Discard its old comparison text. On return its first observation must
    // be the new suppressed baseline, not proof of a post-Resume replacement.
    if (isPrivateInterval()) {
      rowStates.delete(row);
      resumeSuppressedRows.add(row);
      if (!vaultBlocked && !vaultPreparing) {
        const stable = stableDomIdentity(row);
        if (stable) resumeSuppressedSources.add(stable);
      }
      return;
    }
    if (row.isConnected === false) {
      changedRows.delete(row);
      hiddenChanges.delete(row);
      scan?.delete(row);
      const record = rowStates.get(row);
      if (record) record.detachedAt ??= Date.now();
      return;
    }
    requestRow(row);
  }

  // The observer never reads text or computed styles. Updates to Teams clocks,
  // chat and unrelated controls must not wake the transcript scanner.
  const observer = new MutationObserver((changes) => {
    if (callAnchor && !currentCallControl()) {
      callAnchor = null;
      callCheck = callEpoch;
      cancelScrapes();
      if (captureState.livePhase)
        void chrome.runtime
          .sendMessage(envelope("capture:control-lost", { callEpoch }))
          .catch(() => {});
    }
    if (captureState.captureStatus === "ended") return;
    for (const change of changes) {
      if (change.type === "attributes") {
        controlSnapshot = null;
        continue;
      }
      const target =
        change.target.nodeType === 1
          ? /** @type {Element} */ (change.target)
          : change.target.parentElement;
      const row = target?.closest(S.SELECTORS.captionRow);
      if (row) {
        // Word edits usually replace a text node. An element change may
        // instead add or remove a caption text container inside this row.
        if (
          (addedCountRows || controlSnapshot) &&
          (Array.from(change.addedNodes).some((n) => n.nodeType === 1) ||
            Array.from(change.removedNodes).some((n) => n.nodeType === 1))
        ) {
          addedCountRows = null;
          controlSnapshot = null;
        }
        rowChanged(row);
        continue;
      }
      const edited = target?.closest(S.SELECTORS.captionText);
      if (edited?.parentElement) rowChanged(edited.parentElement);
      else {
        const label = target?.closest(S.SELECTORS.author);
        if (label?.parentElement?.querySelector(S.SELECTORS.captionText))
          rowChanged(label.parentElement);
      }
      for (const node of [
        ...Array.from(change.addedNodes),
        ...Array.from(change.removedNodes),
      ]) {
        if (node.nodeType !== 1) continue;
        const element = /** @type {Element} */ (node);
        const isRow = element.matches(S.SELECTORS.captionRow);
        // Ordinary appends need only a check inside the added row. Discard
        // on removal, movement, bulk replacement or a control inside a row.
        if (
          controlSnapshot &&
          (!isRow ||
            change.removedNodes.length ||
            change.addedNodes.length > SCAN_BATCH ||
            element.matches(controlOrTitle) ||
            element.querySelector(controlOrTitle))
        )
          controlSnapshot = null;
        if (isRow) {
          if (addedCountRows) {
            if (change.removedNodes.length || addedCountRows.size >= SCAN_BATCH)
              addedCountRows = null;
            else addedCountRows.add(element);
          }
          rowChanged(element);
        } else if (
          element.matches(captionNodes) ||
          element.querySelector(captionNodes)
        ) {
          addedCountRows = null;
          if (
            element.matches(S.SELECTORS.captionsRenderer) ||
            element.querySelector(S.SELECTORS.captionsRenderer)
          ) {
            // A renderer may be added and removed entirely during Pause.
            // Remember private sources by identity before the DOM loses them.
            if (isPrivateInterval()) rememberDetachedCaptions(element);
            // A replacement renderer invalidates the old incremental sweep.
            cancelSweep();
            rendererChanged = canScrape();
            requestScrape();
            requestPagePass();
          } else {
            if (element.matches(S.SELECTORS.captionText)) {
              // Removed nodes can lose their parent before observer delivery.
              // The mutation's target still identifies the old turn.
              if (target) rowChanged(target);
              if (element.parentElement && element.parentElement !== target)
                rowChanged(captionRowOf(element));
            }
            const rows = element.querySelectorAll(S.SELECTORS.captionRow);
            for (const row of Array.from(rows)) rowChanged(row);
            if (!rows.length || isPrivateInterval())
              for (const text of Array.from(
                element.querySelectorAll(S.SELECTORS.captionText),
              ))
                rowChanged(captionRowOf(text));
          }
        } else if (
          element.matches(callNodes) ||
          element.querySelector(callNodes)
        ) {
          requestPagePass();
        }
      }
    }
  });
  // End leaves the presence heartbeat responsible for the next meeting.
  // Pause and lock still need identity-only observation of replaced nodes.
  function startCaptionWatch() {
    if (scrapeInterval) return;
    // Observe the document so replacing the document element also clears
    // control membership. These are all attributes in controlOrTitle.
    observer.observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["data-tid", "role", "id"],
    });
    scrapeInterval = window.setInterval(() => requestScrape(true), 1_000);
  }

  function stopCaptionWatch() {
    controlSnapshot = null;
    observer.disconnect();
    window.clearInterval(scrapeInterval);
    scrapeInterval = 0;
    window.clearTimeout(pagePassTimer);
    pagePassTimer = 0;
  }

  void hello().then(() => heartbeat());
  heartbeatTimer = window.setInterval(heartbeat, 2_000);
  startCaptionWatch();
})();
