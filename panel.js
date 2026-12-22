(async () => {
  "use strict";
  const privateRequest = (message) =>
    /** @type {any} */ (self).MinutesRequestChannel.request(message);
  // Only the optional handoff from a first-run sample uses this fragment.
  // Remove it before reading the vault so reload, navigation or a later
  // unlock cannot reopen an editor or reuse an unrecognized choice.
  const sampleFormat =
    !location.search && location.hash.startsWith("#starter=")
      ? location.hash.slice(9)
      : "";
  if (location.hash.startsWith("#starter="))
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );
  let initialVault;
  try {
    initialVault = await privateRequest({
      type: "vault:status",
      version: 2,
    });
  } catch {
    /* The vault screen retains a read-only retry path. */
  }
  if (!initialVault?.ok || initialVault.data.state !== "unlocked") {
    location.replace(chrome.runtime.getURL("vault.html"));
    return;
  }
  let vaultPreparing = false;
  let vaultLeaving = false;
  let headerTimer = null;
  let vaultRevision = Number(initialVault.data.lockRevision) || 0;
  let vaultCheckTimer = null;
  let vaultInterrupted = false;
  let vaultRestoring = false;
  let interruptedDialog = null;
  let interruptedOriginalsOnly = false;
  let interruptedFocus = null;
  let interruptedSelection = [];
  let heldSnapshot = null;
  let heldCopyAttempt = null;
  let panelChannel = null;
  let panelChannelReady = false;
  const pendingNoteReceipts = new Set();
  let aiConnections = null;
  let aiGeneration = null;
  // Instruction drafts and selected turns never cross meeting boundaries.
  // They stay in this panel only. Consent is never carried forward.
  const parkedPrompts = new Map();
  let promptOwner = "";
  let livePanel = null;
  let slides = null;
  let projects = null;
  let bookmark = null;
  let bookmarking = false;
  const ui = (id) => /** @type {any} */ (document.getElementById(id));
  const S = /** @type {any} */ (self).MinutesSession;
  const PanelState = /** @type {any} */ (self).MinutesPanelState;
  const SpeakerIcons = /** @type {any} */ (self).MinutesSpeakerIcons;
  const COLORS = ["spk-0", "spk-1", "spk-2", "spk-3", "spk-4", "spk-5"];
  /** @type {Record<string, any>} */
  const elements = Object.fromEntries(
    [
      "brand",
      "ai-invite",
      "ai-invite-connect",
      "ai-invite-dismiss",
      "brief-empty",
      "open-settings",
      "settings-back",
      "title",
      "status",
      "clock",
      "save",
      "health-meta",
      "connection-notice",
      "delivery-notice",
      "delivery-message",
      "delivery-recovery",
      "delivery-feedback",
      "last-caption",
      "last-save",
      "pause",
      "end",
      "onboarding",
      "onboarding-title",
      "onboarding-copy",
      "auto-enable-captions",
      "future-auto-captions",
      "start-capture",
      "archive-banner",
      "action-error",
      "action-error-message",
      "action-error-dismiss",
      "recovery-banner",
      "recovery-message",
      "recovery-retry",
      "recovery-restore",
      "recovery-export",
      "recovery-export-help",
      "archive-banner-copy",
      "return-live",
      "search",
      "search-result",
      "speaker-filter",
      "speaker-filter-name",
      "clear-speaker-filter",
      "copy",
      "md",
      "json",
      "receipt",
      "receipt-assurance",
      "receipt-delivery",
      "receipt-grid",
      "receipt-details",
      "receipt-open",
      "receipt-export",
      "health-timeline-card",
      "health-timeline-count",
      "health-timeline-list",
      "brief-card",
      "brief-stats",
      "brief-overview",
      "brief-save",
      "brief-draft-status",
      "brief-sections",
      "brief-add",
      "brief-track",
      "brief-read-transcript",
      "ai-assistant",
      "ai-status-line",
      "ai-status-text",
      "ai-status-connect",
      "ai-templates",
      "ai-scope",
      "ai-scope-text",
      "ai-scope-clear",
      "ask-ai-selected",
      "ai-custom-wrap",
      "ai-custom",
      "ai-workspace",
      "ai-close",
      "ai-model",
      "ai-model-block",
      "ai-connect-oauth",
      "ai-preview",
      "selection-bar",
      "selection-count",
      "add-selected",
      "correct-selected",
      "assign-selected",
      "clear-selection",
      "transcript-window",
      "transcript-window-status",
      "load-more-turns",
      "transcript-tools",
      "transcript-scroll",
      "transcript",
      "transcript-end",
      "empty",
      "empty-title",
      "empty-copy",
      "empty-diagnostics",
      "no-results",
      "clear-search",
      "jump-live",
      "assignment-form",
      "assignment-count",
      "assignment-speaker",
      "assignment-new-name",
      "assignment-cancel",
      "people-list",
      "glossary-form",
      "glossary-term",
      "glossary-replacement",
      "glossary-list",
      "new-meeting",
      "storage-usage",
      "capture-preferences",
      "preferences-form",
      "preferences-auto-captions",
      "preferences-draft-status",
      "preferences-save",
      "appearance",
      "appearance-status",
      "archive-search",
      "archive-sort",
      "archive-status",
      "archive-speaker",
      "archive-date",
      "archive-content",
      "archive-filter-count",
      "archive-reset-filters",
      "archive-result",
      "archive-selection-bar",
      "archive-selection-count",
      "combine-meetings",
      "clear-meeting-selection",
      "export-all",
      "encrypted-backup",
      "backup-job-status",
      "cancel-backup-job",
      "restore-backup",
      "restore-file",
      "restore-error",
      "retained-originals",
      "originals-dialog",
      "originals-source",
      "originals-download-scope",
      "originals-status",
      "originals-preview",
      "originals-description",
      "originals-meeting",
      "originals-meeting-info",
      "originals-previous",
      "originals-next",
      "originals-restore",
      "originals-export",
      "originals-refresh",
      "meetings-list",
      "diagnostics",
      "copy-diagnostics",
      "diagnostics-output",
      "annotation-dialog",
      "annotation-form",
      "annotation-dialog-title",
      "annotation-id",
      "annotation-kind",
      "annotation-text",
      "correction-dialog",
      "correction-form",
      "correction-original",
      "correction-text",
      "correction-reset",
      "rename-dialog",
      "rename-form",
      "rename-title",
      "rename-raw-title",
      "ai-output",
      "ai-copy",
      "import-dialog",
      "import-preview",
      "import-confirm",
      "import-recovery",
      "import-recovery-status",
      "backup-unlock-dialog",
      "backup-unlock-form",
      "backup-method",
      "backup-use-key",
      "backup-credential",
      "backup-unlock-heading",
      "backup-unlock-help",
      "backup-credential-label",
      "backup-show",
      "backup-error",
      "backup-progress",
      "backup-unlock",
      "toast",
      "action-announcer",
      "capture-announcer",
    ].map((id) => [id, document.getElementById(id)]),
  );

  let activeTabId = null;
  let activeSessionId = null;
  let viewedSessionId = null;
  let archiveViewPinned = false;
  let appearanceSaving = false;
  function renderAppearance() {
    if (!appearanceSaving)
      elements.appearance.value =
        document.documentElement.dataset.smTheme || "system";
  }
  document.addEventListener("minutes:appearance", renderAppearance);
  renderAppearance();
  elements.appearance.addEventListener("change", async () => {
    const appearance = elements.appearance.value;
    appearanceSaving = true;
    elements.appearance.disabled = true;
    elements["appearance-status"].textContent = "Saving appearance…";
    try {
      const response = await request("appearance:update", { appearance });
      if (!response.ok)
        throw new Error(response.message || "Appearance could not be saved.");
      document.documentElement.dataset.smTheme = response.data.appearance;
      elements["appearance-status"].textContent =
        "Appearance saved. Capture settings were not changed.";
    } catch {
      elements["appearance-status"].textContent =
        "Appearance was not confirmed saved. Choose a theme to retry.";
    } finally {
      appearanceSaving = false;
      elements.appearance.disabled = false;
      renderAppearance();
    }
  });
  let transcript = null;
  let deliveryFeedbackSessionId = null;
  const viewRequests = PanelState.createRequestGate();
  const indexRequests = PanelState.createRequestGate();
  const activationRequests = PanelState.createRequestGate();
  let pendingArchiveRead = null;
  const identityDrafts = PanelState.createDraftStore();
  const peopleCards = new Map();
  let peopleSessionId = null;
  let meetings = [];
  const meetingCards = new Map();
  let libraryLabelId = 0;
  let noteCollection = false;
  const meetingIndex = PanelState.createIndexRefresh(readIndex);
  const refreshIndex = meetingIndex.refresh;
  const archiveFilter = PanelState.createArchiveFilter(S);
  meetingIndex.setHidden(document.hidden);
  document.addEventListener("visibilitychange", () => {
    meetingIndex.setHidden(document.hidden);
  });
  const archiveRequests = PanelState.createRequestGate();
  let settings = {
    schemaVersion: 2,
    disclosureAcceptedAt: null,
    captureMode: "ask",
    autoEnableCaptions: false,
    appearance: "system",
    aiModel: null,
    aiInviteDismissedAt: null,
  };
  let activeCapture = null;
  let captureConnection = null;
  const captureHealthPanel = /** @type {any} */ (
    globalThis
  ).MinutesCaptureHealth?.mount(downloadBlob);
  let diagnostics = null;
  let storageBytes = 0;
  let readRecovery = null;
  let libraryUnavailable = false;
  let archiveUnavailableCount = 0;
  let archiveSearchFailed = false;
  let archiveSearchPaused = false;
  let archiveSearchPending = false;
  let resumeSearchFor = null;
  let query = "";
  let filterSpeakerId = null;
  let currentView = "transcript";
  let focusedCall = null;
  let archiveQuery = "";
  let archiveMatchIds = null;
  let archiveSearchTimer = 0;
  let pendingImport = null;
  let pendingEvidence = null;
  let importRecovery = null;
  let importRecoveryAttempt = 0;
  let restoredEvidenceCount = 0;
  let encryptedImport = false;
  let backupReader = null;
  let nativeExportAttempt = null;
  let nativeExportOperationId = null;
  let pendingImportReader = null;
  let backupAttempt = 0;
  let backupUnlockAttempt = 0;
  let backupBusy = false;
  let originalsAttempt = 0;
  let originalsPage = null;
  let restoredImportCount = 0;
  let restoredImportConflicts = 0;
  const importCancel = /** @type {HTMLButtonElement} */ (
    elements["import-dialog"].querySelector("[data-close-dialog]")
  );
  let stopAfterMeeting = false;
  let editingTurnId = null;
  let editingMeetingId = null;
  let editingMeetingRevision = null;
  let editingMeetingDocument = null;
  let editingMeetingTitle = "";
  let stickToLive = true;
  const TRANSCRIPT_PAGE_SIZE = 300;
  const turnView = PanelState.createTurnView(S.createTextResolver);
  let range = PanelState.turnRange(0, TRANSCRIPT_PAGE_SIZE, null, false);
  let transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
  let transcriptWindowEnd = null;
  let toastTimer = 0;
  let waitingForCaptionId = "";
  let lastAnnouncedStatusKey = "";
  const selectedTurnIds = new Set();
  const selectedMeetingIds = new Set();
  let selectionAnchorTurnId = null;
  let renderedTurnIds = [];
  const turnElements = new Map();
  const paintedRows = new WeakMap();
  const speakerIndexes = new WeakMap();
  const speakerStats = new WeakMap();
  let capturedItem = null;
  let followFrame = null;
  let followedTop = null;
  const drafts = PanelState.createDraftStore();
  const savingDrafts = new Set();
  const vaultStatusRequests = PanelState.createRequestGate();
  const disclosures = PanelState.createDisclosureGate();

  function hasMeetingDrafts() {
    return (
      hasBookmarkDraft() ||
      drafts.hasDrafts() ||
      aiConnections?.hasDrafts() ||
      aiGeneration?.hasDrafts() ||
      parkedPrompts.size > 0 ||
      slides?.hasDrafts() ||
      projects?.hasDrafts() ||
      identityDrafts.hasDrafts() ||
      savingDrafts.size > 0 ||
      [
        "glossary-term",
        "glossary-replacement",
        "assignment-new-name",
        "ai-custom",
      ].some((id) => elements[id]?.value?.trim())
    );
  }
  function hasUnsavedVaultEdits() {
    return (
      vaultInterrupted ||
      transcriptImport?.isDirty() ||
      noteComposer?.isDirty() ||
      experience?.dirty() ||
      hasMeetingDrafts() ||
      backupBusy ||
      Boolean(document.querySelector("dialog[open]"))
    );
  }
  for (const link of Array.from(
    document.querySelectorAll('a[href="vault.html"]'),
  ))
    link.addEventListener("click", (event) => {
      if (!hasUnsavedVaultEdits()) return;
      event.preventDefault();
      announce(
        !ui("agenda-pending").hidden
          ? "Save or cancel your agenda filter in a linked note, or discard unsaved filters in Settings."
          : "Save or cancel unfinished edits before opening the vault controls.",
        true,
      );
    });
  const workspace = document.getElementById("workspace");
  const interruption = document.getElementById("vault-interruption");
  const interruptionStatus = document.getElementById(
    "vault-interruption-status",
  );
  document.getElementById("vault-loading").hidden = true;
  workspace.hidden = false;
  const vaultWarning = document.getElementById("vault-copy-warning");
  let vaultWarnings = {};
  function updateVaultWarning(state) {
    vaultWarnings = { ...vaultWarnings, ...state };
    const notices = [];
    if (vaultWarnings.plaintextCopiesRemain)
      notices.push("Unencrypted setup copies remain.");
    if (vaultWarnings.setupBackupRetained)
      notices.push(
        "Encrypted setup backup retained; deleted imported meetings may still be in that snapshot.",
      );
    if (vaultWarnings.maintenancePending)
      notices.push("Cleanup of older encrypted copies is pending.");
    if (vaultWarnings.recoveryCopiesRemain)
      notices.push(
        "Interrupted-write evidence retained. Review your latest meetings.",
      );
    vaultWarning.hidden = !notices.length;
    document.getElementById("vault-copy-warning-text").textContent =
      notices.join(" ");
  }
  updateVaultWarning(initialVault.data);

  // Store only typography preferences. Meeting choices and approvals never
  // belong to this key, and failure here must not prevent local capture.
  function applyReadingPreferences() {
    const size = ui("reading-size").value;
    document.documentElement.style.setProperty("--reading-size", size + "px");
    document.documentElement.classList.toggle(
      "compact-reading",
      ui("compact-density").checked,
    );
  }
  try {
    const reading = JSON.parse(localStorage.getItem("minutes:reading") || "{}");
    if (["15", "16", "17"].includes(reading?.size))
      ui("reading-size").value = reading.size;
    ui("compact-density").checked = reading?.compact === true;
  } catch {
    /* Default to comfortable spacing and 16 px. */
  }
  applyReadingPreferences();
  for (const id of ["reading-size", "compact-density"])
    ui(id).addEventListener("change", () => {
      applyReadingPreferences();
      try {
        localStorage.setItem(
          "minutes:reading",
          JSON.stringify({
            size: ui("reading-size").value,
            compact: ui("compact-density").checked,
          }),
        );
      } catch {
        announce("Reading preferences apply to this panel only.", true);
      }
    });
  const canUsePanel = () =>
    !vaultInterrupted &&
    !vaultPreparing &&
    !workspace.hidden &&
    !workspace.inert;
  const excerpt = mountExcerpt();
  const largeInput = /** @type {any} */ (self).MinutesLargeInput.install(
    canUsePanel,
  );
  let importTarget = null;
  // File previews never persist in the vault. Treat each new unencrypted
  // download as a disclosure, even for an independent local source file.
  const videoTools = {
    open(context = /** @type {any} */ ({})) {
      const ready = () => canUsePanel() && (!context.ready || context.ready());
      const recording = (list) =>
        list.some((item) => item.captureStatus === "capturing");
      let seen = meetings;
      let occupied = false;
      const busy = () => {
        // Summary updates replace the index. Don't scan it on every frame.
        if (seen !== meetings) {
          seen = meetings;
          occupied = recording(meetings);
        }
        return !!(
          occupied ||
          (activeCapture?.captureAllowed &&
            activeCapture.captureStatus !== "ended")
        );
      };
      return /** @type {any} */ (self).MinutesClipVideo.open({
        ...context,
        ready,
        busy,
        download: downloadBlob,
        verifyListen() {
          return panelChannelReady && this.verify(true, true);
        },
        async verify(making, listening = false) {
          if (!ready()) return false;
          const response = await requestDisclosure("session:get", {
            tabId: -1,
            includeDocument: false,
          });
          if (
            !ready() ||
            !response?.ok ||
            response.data?.recovery ||
            !Array.isArray(response.data?.meetings)
          )
            return false;
          // A waiting or paused session in another tab can start collecting
          // without a new session. Require an idle library on every hold.
          if (listening) {
            if (!panelChannelReady) return false;
            if (
              response.data.meetings.some(
                (item) => item?.captureStatus !== "ended",
              )
            )
              return "capture";
          }
          if (making) {
            seen = meetings;
            occupied = recording(response.data.meetings);
            if (busy()) return false;
          }
          return !context.verify || (await context.verify());
        },
      });
    },
    mute() {
      /** @type {any} */ (self).MinutesClipVideo.mute();
    },
    clear() {
      /** @type {any} */ (self).MinutesClipVideo.clear();
    },
  };
  const compose = {
    videoTools,
    canUse: canUsePanel,
    request,
    onImported: async ({ id, count, manual = false, linked = false }) => {
      const fresh = disclosures.capture();
      const origin = importTarget;
      importTarget = null;
      if (!fresh() || !canUsePanel()) return;
      const fallback = linked
        ? "Note saved and linked to the project."
        : manual
          ? "Note saved. Find it in the Library."
          : "Transcript saved. Find it in the Library.";
      try {
        // Saving a file must never take a user away from a live call or editor.
        if (
          origin &&
          origin.view === currentView &&
          origin.session === viewedSessionId &&
          origin.tab === activeTabId &&
          !hasMeetingDrafts() &&
          !readRecovery &&
          (!transcript || transcript.captureStatus === "ended") &&
          !pendingArchiveRead &&
          (!activeSessionId ||
            !activeCapture?.captureAllowed ||
            activeSessionId === viewedSessionId) &&
          (await loadSession(id))
        ) {
          if (!fresh() || !canUsePanel()) return;
          if (transcript?.id === id) {
            setView(manual ? "brief" : "transcript");
            if (manual) {
              elements["brief-overview"].focus({ preventScroll: true });
              announce(
                linked ? fallback : "Note saved in the Library.",
                false,
                false,
              );
              return;
            }
            announce(
              "Imported " +
                count +
                (count === 1 ? " turn." : " turns.") +
                " Saved in this vault.",
            );
            return;
          }
        }
        if (fresh() && canUsePanel()) await refreshIndex();
      } catch {
        // A confirmed write must never turn into a retry because navigation failed.
      }
      if (fresh() && canUsePanel()) announce(fallback);
    },
  };
  const transcriptImport = /** @type {any} */ (
    self
  ).MinutesTranscriptImport.mount(compose);
  const subtitleExport = /** @type {any} */ (self).MinutesSubtitleExport.mount({
    videoTools,
    current: () => transcript,
    canUse: canUsePanel,
    request: requestDisclosure,
    announce,
    download: downloadBlob,
  });
  const noteComposer = /** @type {any} */ (self).MinutesNoteComposer.mount(
    compose,
  );
  const draftShelf = /** @type {any} */ (self).MinutesNoteComposer.mountDrafts({
    drafts,
    saving: savingDrafts,
    canUse: canUsePanel,
    announce,
    current: () => transcript,
    // A cached card can be filtered out, or its ID can have been reused.
    // Only cards actually present in this list may replace a shelf entry.
    visibleCard(source) {
      const entry = meetingCards.get(source.id);
      return entry &&
        entry.startedAt === source.startedAt &&
        entry.card.parentElement === elements["meetings-list"]
        ? entry
        : null;
    },
    copy(initial) {
      importTarget = {
        view: currentView,
        session: viewedSessionId,
        tab: activeTabId,
      };
      noteComposer.open(initial);
    },
    async resume(key, draft) {
      const fresh = disclosures.capture();
      if (
        !(await loadSession(draft.source.id)) ||
        !fresh() ||
        !canUsePanel() ||
        !transcript ||
        PanelState.briefKey(transcript) !== key ||
        drafts.snapshot(key) !== draft ||
        currentView !== "meetings"
      )
        return false;
      setView("brief");
      elements["brief-overview"].focus();
      return !elements["brief-card"].hidden;
    },
    refresh() {
      renderBriefDraft();
      draftShelf.render();
      if (currentView === "transcript" && !transcript && !readRecovery)
        renderHomeRecent();
    },
  });
  function editBrief(value) {
    drafts.edit(
      PanelState.briefKey(transcript),
      value,
      PanelState.briefSource(transcript),
    );
  }
  let starterRequest = null,
    personalOutlines = [];
  function starterList(show = false) {
    const quick = ui("home-quick"),
      picker = ui("home-starters");
    if (picker.hidden === !show) return;
    const styles = /** @type {any} */ (self).MinutesPersonalStyleUI;
    const select = ui("home-own");
    personalOutlines = show
      ? styles.items().filter((item) => item.outline)
      : [];
    select.replaceChildren();
    starterRequest = null;
    ui("home-use-outline").removeAttribute("aria-busy");
    ui("home-own-row").hidden = !personalOutlines.length;
    for (const item of personalOutlines) {
      const opt = document.createElement("option");
      opt.textContent = item.name;
      opt.dir = "auto";
      opt.value = item.id;
      select.append(opt);
    }
    select.title = select.selectedOptions[0]?.textContent || "";
    quick.setAttribute("aria-expanded", String(show));
    picker.hidden = !show;
  }
  function mountStarters() {
    const quick = ui("home-quick"),
      picker = ui("home-starters"),
      group = ui("home-starter-list");
    const ready = () =>
      canUsePanel() &&
      !transcript &&
      !readRecovery &&
      currentView === "transcript" &&
      !ui("home").hidden &&
      !document.querySelector("dialog[open]");
    const samples = /** @type {any} */ (self).MinutesPersonalStyleUI
      .quickOutlines;
    const order = [
      "personal",
      "study",
      "freelance",
      "recap",
      "team",
      "client",
      "interview",
      "one-on-one",
      "podcast",
    ];
    function withOutline(source) {
      starterList();
      quick.focus({ preventScroll: true });
      importTarget = {
        view: currentView,
        session: viewedSessionId,
        tab: activeTabId,
      };
      noteComposer.open(null, source);
    }
    const select = ui("home-own"),
      use = ui("home-use-outline");
    function cancelChoice() {
      starterRequest = null;
      use.removeAttribute("aria-busy");
    }
    select.addEventListener("change", () => {
      cancelChoice();
      select.title = select.selectedOptions[0]?.textContent || "";
    });
    use.addEventListener("blur", cancelChoice);
    use.addEventListener("click", async () => {
      if (starterRequest || !ready() || picker.hidden) return;
      const item = personalOutlines.find((p) => p.id === select.value);
      if (!item) return;
      const requestToken = (starterRequest = {});
      use.setAttribute("aria-busy", "true");
      // Local settings can change in another window. Do not substitute a
      // renamed, replaced or unrelated outline for the one just selected.
      let choice;
      try {
        choice = await /** @type {any} */ (
          self
        ).MinutesExperience.starterOutline("", item.id);
      } catch {
        // A failed read gets the same explicit retry as an outdated choice.
      }
      if (requestToken !== starterRequest) return;
      starterRequest = null;
      use.removeAttribute("aria-busy");
      if (!ready() || picker.hidden || select.value !== item.id) return;
      if (
        !choice ||
        choice.builtIn ||
        choice.id !== item.id ||
        choice.name !== item.name ||
        choice.outline !== item.outline
      ) {
        starterList();
        quick.focus();
        announce(
          "Couldn’t verify this outline. Open the list to choose again.",
          true,
        );
        return;
      }
      withOutline(choice);
    });
    for (const key of order) {
      const source = samples[key];
      if (!source) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.outline = key;
      b.className = "button button-quiet";
      b.textContent = source.name;
      b.setAttribute("aria-haspopup", "dialog");
      b.title = source.outline.split("\n").join(" · ");
      b.addEventListener("click", () => {
        if (!ready() || picker.hidden) return;
        withOutline(source);
      });
      group.append(b);
    }
    quick.addEventListener("click", () => {
      if (!ready()) return;
      starterList(picker.hidden);
      if (!picker.hidden) {
        (personalOutlines.length
          ? select
          : group.querySelector("button")
        )?.focus({ preventScroll: true });
        picker.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    });
    ui("home").addEventListener("keydown", (e) => {
      if (
        picker.hidden ||
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.isComposing
      )
        return;
      e.preventDefault();
      starterList();
      quick.focus();
    });
  }
  mountStarters();
  for (const id of [
    "home-import",
    "meetings-import",
    "home-note",
    "meetings-note",
    "brief-new-note",
  ]) {
    ui(id).addEventListener("click", () => {
      if (!canUsePanel()) return;
      importTarget = {
        view: currentView,
        session: viewedSessionId,
        tab: activeTabId,
      };
      starterList();
      if (id.endsWith("-note")) noteComposer.open();
      else transcriptImport.open();
    });
  }
  const experience = /** @type {any} */ (self).MinutesExperience.mount({
    videoTools,
    openAITools() {
      if (ui("note-ai-show").hidden || !canUsePanel()) return;
      noteAIExpanded = true;
      showNoteAI(true);
    },
    view: setView,
    library: openLibrary,
    current: () => transcript,
    recheckProject: () => projects?.refresh(true),
    agendaGuide: (binding) => projects?.agendaGuide(binding),
    closeOutline() {
      if (!ui("brief-outline-picker").hidden) briefOutlines.clear();
      if (!ui("home-starters").hidden && personalOutlines.length) {
        const inside = ui("home-starters").contains(document.activeElement);
        starterList();
        if (inside && canUsePanel()) {
          ui("home-quick").focus();
          announce("Outlines updated. Open the list to choose again.");
        }
      }
    },
    backup: () => openBackupChoices(),
    work: () => projects?.openWork(),
    request,
    blocked: () =>
      vaultInterrupted || vaultPreparing || workspace.hidden || workspace.inert,
  });
  const header = /** @type {HTMLElement} */ (
    document.querySelector(".app-header")
  );
  new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty(
      "--call-height",
      Math.ceil(entry.borderBoxSize[0].blockSize) + "px",
    );
    followAfterReflow();
  }).observe(header);
  new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty(
      "--nav-height",
      Math.ceil(entry.borderBoxSize[0].blockSize) + "px",
    );
    followAfterReflow();
  }).observe(document.querySelector(".view-tabs"));

  function captureChoices(prefix) {
    const mode = /** @type {HTMLInputElement|null} */ (
      document.querySelector(`input[name="${prefix}capture-mode"]:checked`)
    );
    return JSON.stringify({
      captureMode: mode?.value === "auto" ? "auto" : "ask",
      autoEnableCaptions: Boolean(
        elements[prefix ? "preferences-auto-captions" : "future-auto-captions"]
          .checked,
      ),
      ...(!prefix && {
        captionsForCall: elements["auto-enable-captions"].checked,
      }),
    });
  }

  function savedCaptureChoices(firstRun = false) {
    return JSON.stringify({
      captureMode: settings.captureMode === "auto" ? "auto" : "ask",
      autoEnableCaptions: Boolean(settings.autoEnableCaptions),
      captionsForCall: firstRun || Boolean(settings.autoEnableCaptions),
    });
  }

  let briefSessionKey = null;
  const briefLimits = new Map();

  function briefSelection() {
    const area = elements["brief-overview"];
    const words = area.value.slice(area.selectionStart, area.selectionEnd);
    return words.trim() ? words : "";
  }

  const multipleNoteLines = (text) => /[\n\u2028\u2029]/u.test(text.trim());

  function renderBriefSelection() {
    const words = briefSelection();
    const selected = Boolean(words);
    const reuse = ui("brief-reuse");
    const offer = multipleNoteLines(words);
    if (reuse.hidden === offer) reuse.hidden = !offer;
    const track = elements["brief-track"];
    const count = selected
      ? /** @type {any} */ (self).MinutesContinuity.noteLines(words).length
      : 0;
    if (track.dataset.count !== String(count)) {
      track.dataset.count = String(count);
      track.textContent = count
        ? "Track " + count + " actions"
        : "Track action";
      track.title = count
        ? "Review one proposed action per line"
        : "Review the selected words as a project action";
    }
    const add = elements["brief-add"];
    if (add.dataset.selection === String(selected)) return;
    add.dataset.selection = String(selected);
    elements["brief-track"].hidden = !selected;
    add.textContent = selected
      ? "Add selection"
      : isManualNote(transcript)
        ? "Add item"
        : "Add to brief";
    add.title = selected
      ? "Review the selected text as a new item. Your notes stay unchanged."
      : "Add a highlight, bookmark, decision, question or action";
  }

  function renderBriefDraft() {
    const area = elements["brief-overview"];
    const key = transcript && PanelState.briefKey(transcript);
    const changed = briefSessionKey !== key;
    if (changed) {
      largeInput.clear();
      briefOutlines.clear();
      briefSessionKey = key;
      briefLimits.clear();
      ui("brief-filter").value = "";
      elements["brief-sections"].replaceChildren();
    }
    if (!transcript) {
      area.value = "";
      return;
    }
    const value = drafts.value(key, transcript.meetingBrief?.overview || "");
    // Never reset the caret/selection during a live update.
    const replaced = area.value !== value;
    briefOutlines.sync(replaced);
    if (replaced) area.value = value;
    if (changed) {
      area.setSelectionRange(0, 0);
      area.scrollTop = 0;
    }
    renderBriefSelection();
    const saving = savingDrafts.has(key);
    aiGeneration?.checkSource();
    ui("brief-outline").disabled = saving;
    ui("brief-agenda").disabled = saving;
    ui("brief-reuse").disabled = saving;
    const draft = drafts.snapshot(key);
    const unsaved = Boolean(draft);
    const conflict = !saving && PanelState.briefConflict(draft, transcript);
    if (
      elements.save.hasAttribute("data-draft") !== (unsaved && !saving) ||
      saving ||
      elements.save.textContent === "Saving…"
    )
      saveIndicator();
    elements["brief-save"].disabled = saving || !unsaved;
    const status = elements["brief-draft-status"];
    const note = isManualNote(transcript);
    const label = conflict
      ? "Review changes"
      : note
        ? "Save changes"
        : "Save overview";
    if (conflict)
      elements["brief-save"].setAttribute("aria-haspopup", "dialog");
    else elements["brief-save"].removeAttribute("aria-haspopup");
    if (elements["brief-save"].textContent !== label)
      elements["brief-save"].textContent = label;
    status.classList.toggle("brief-unsaved", unsaved && !saving);
    status.textContent = saving
      ? note
        ? "Saving…"
        : "Saving overview…"
      : conflict
        ? "Notes changed in another window."
        : unsaved
          ? "Unsaved. Save before closing."
          : note
            ? "Saved locally."
            : value
              ? "Overview saved locally."
              : "No notes saved yet.";
  }

  function clearTurnSelection() {
    excerpt.clear();
    selectedTurnIds.clear();
    selectionAnchorTurnId = null;
  }

  function resetTranscriptWindow() {
    closeTurnLocator();
    query = "";
    filterSpeakerId = null;
    elements.search.value = "";
    turnView.clear();
    archiveFilter.clear();
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    transcriptWindowEnd = null;
    stickToLive = true;
    if (followFrame !== null) cancelAnimationFrame(followFrame);
    followFrame = null;
    ui("toggle-selection").setAttribute("aria-pressed", "false");
    elements.transcript.classList.remove("selecting");
    followedTop = null;
    capturedItem = null;
    turnElements.clear();
    elements.transcript.replaceChildren();
  }

  function protocol(type, data) {
    return { type, version: S.PROTOCOL_VERSION, ...data };
  }

  function dismissSuccess() {
    if (
      !elements.toast.classList.contains("visible") ||
      elements.toast.dataset.error === "true"
    )
      return;
    clearTimeout(toastTimer);
    waitingForCaptionId = "";
    elements.toast.classList.remove("visible");
  }
  // A confirmation belongs to the action just taken. Keep actual errors
  // visible, even if a fresh caption arrives before they have been read.
  document.addEventListener("pointerdown", dismissSuccess, true);
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.isComposing &&
        !event.repeat &&
        ["Enter", "Escape", "Tab", " "].includes(event.key)
      )
        dismissSuccess();
    },
    true,
  );
  function showToast(message, isError) {
    waitingForCaptionId = "";
    elements.toast.dataset.error = String(!!isError);
    window.clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.add("visible");
    elements.toast.style.borderColor = isError ? "var(--error)" : "";
    toastTimer = window.setTimeout(() => {
      waitingForCaptionId = "";
      elements.toast.classList.remove("visible");
    }, 3200);
  }

  function announce(message, isError, showVisual = true) {
    if (showVisual) showToast(message, isError);
    else {
      window.clearTimeout(toastTimer);
      elements.toast.classList.remove("visible");
    }
    elements["action-announcer"].textContent = "";
    window.requestAnimationFrame(() => {
      elements["action-announcer"].textContent = message;
    });
  }

  function renderRecovery() {
    const damaged = meetings.filter((meeting) => meeting.storageIssue);
    const migrationFailed =
      readRecovery?.code === "migration-verification-failed";
    elements["recovery-export"].hidden = !migrationFailed;
    elements["recovery-export-help"].hidden = !migrationFailed;
    // A global initialization failure also blocks ordinary restore. Per-record
    // damage with a readable library can still restore a verified separate copy.
    elements["recovery-restore"].hidden =
      libraryUnavailable && !readRecovery?.sessionId;
    elements["recovery-banner"].hidden = !readRecovery && !damaged.length;
    elements["recovery-message"].textContent =
      readRecovery?.message ||
      `${damaged.length} meeting${damaged.length === 1 ? " needs" : "s need"} recovery. Healthy meetings remain available. Keep this browser profile and do not clear extension data or reinstall. Retry reading, or restore a verified backup as a separate copy.`;
  }

  function showRecovery(issue) {
    const changed =
      readRecovery?.message !== issue.message ||
      readRecovery?.sessionId !== issue.sessionId;
    readRecovery = issue;
    renderRecovery();
    if (changed)
      announce(
        "Local meeting storage needs attention. Recovery options are available above the transcript.",
        true,
        false,
      );
  }

  async function readSession(data, isCurrent = () => true) {
    try {
      const response = await request("session:get", data, true);
      if (!isCurrent()) return null;
      libraryUnavailable = false;
      return response;
    } catch (error) {
      if (!isCurrent()) return null;
      libraryUnavailable = true;
      showRecovery({
        code: error.code || "extension-unavailable",
        message:
          error.message ||
          "Minutes could not read your meetings. Keep this panel open and retry.",
        sessionId: data.sessionId,
      });
      renderMeetings();
      return null;
    }
  }

  async function request(type, data, quiet) {
    if (vaultInterrupted && !(vaultRestoring && type === "session:get"))
      throw Object.assign(
        new Error("Unlock and return to your held edits before continuing."),
        { code: "vault-recovery-required" },
      );
    if (vaultPreparing)
      throw Object.assign(
        new Error(
          "The vault is preparing to lock. Finish or cancel the lock first.",
        ),
        { code: "vault-lock-pending" },
      );
    let response;
    try {
      response = await privateRequest(protocol(type, data || {}));
    } catch {
      // A rejected transport does not prove the worker failed to commit the
      // action. Do not retry mutations automatically or report fake success.
      response = null;
    }
    const unconfirmedResponse = !response;
    if (unconfirmedResponse) {
      response = {
        ok: false,
        code: "extension-unavailable",
        message:
          type === "session:get" ||
          type === "archive:search" ||
          type === "migration:export" ||
          type === "archive:export-json" ||
          type === "archive:export-encrypted" ||
          type === "archive:evidence:list" ||
          type === "archive:evidence:preview" ||
          type === "archive:source:list" ||
          type === "archive:source:preview" ||
          type === "archive:evidence:export"
            ? "Minutes could not read your meetings. Keep this panel open and try again. Do not clear extension data."
            : type === "archive:import" ||
                type === "archive:evidence:restore" ||
                type === "archive:source:restore"
              ? "Minutes could not confirm this import. Keep this preview open to retry its saved result."
              : [
                    "archive:evidence:begin",
                    "archive:evidence:chunk",
                    "archive:evidence:chunks",
                    "archive:evidence:commit",
                    "archive:source:begin",
                    "archive:source:chunks",
                    "archive:source:commit",
                  ].includes(type)
                ? "The original-backup save is unconfirmed. Keep this preview and source file; retry checks already-saved pieces."
                : "Minutes could not confirm the action completed. Check the meeting before retrying. Keep this panel open to preserve unsaved edits.",
      };
      if (!quiet) {
        elements["action-error-message"].textContent = response.message;
        elements["action-error"].hidden = false;
        elements["action-error"].scrollIntoView({ block: "nearest" });
      }
    }
    if (!response?.ok) {
      if (
        [
          "vault-locked",
          "vault-setup-required",
          "vault-migration-pending",
          "vault-lock-state-failed",
        ].includes(response?.code)
      )
        clearLockedPanel();
      if (!quiet)
        announce(
          response?.message || "Minutes could not complete that action.",
          true,
          !unconfirmedResponse && response?.code !== "storage-write-failed",
        );
      const error = /** @type {Error & {code?: string}} */ (
        new Error(response?.message || "Request failed")
      );
      error.code = response?.code;
      throw error;
    }
    return response;
  }

  function assertDisclosure(isCurrent = disclosures.capture()) {
    if (!isCurrent() || vaultInterrupted || vaultPreparing)
      throw new Error(
        "Download not requested; no new copy was started. Vault access changed while preparing it. Return to your work and try again.",
      );
  }

  async function requestDisclosure(type, data = {}) {
    const isCurrent = disclosures.capture();
    const response = await request(type, data, true);
    assertDisclosure(isCurrent);
    return response;
  }

  function speakerToken(id) {
    let hash = 0;
    const value = String(id || "unknown");
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) | 0;
    }
    return COLORS[Math.abs(hash) % COLORS.length];
  }

  function updateSpeakerIcon(avatar, kind) {
    const definition = SpeakerIcons.getSpeakerIcon(kind);
    // Preserve the keyed row and glyph on ordinary caption/revision updates.
    if (avatar.dataset.icon === definition.name) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [attribute, value] of Object.entries({
      viewBox: "0 0 24 24",
      width: "20",
      height: "20",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
      focusable: "false",
    }))
      svg.setAttribute(attribute, value);
    for (const [tag, attributes] of definition.nodes) {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [attribute, value] of Object.entries(attributes)) {
        node.setAttribute(attribute, String(value));
      }
      svg.append(node);
    }
    avatar.replaceChildren(svg);
    avatar.dataset.icon = definition.name;
  }

  function speakerFor(turn) {
    // Speaker updates replace the array, including on a full snapshot.
    const speakers = transcript.speakers;
    let index = speakerIndexes.get(speakers);
    if (!index) {
      index = new Map(speakers.map((speaker) => [speaker.id, speaker]));
      speakerIndexes.set(speakers, index);
    }
    return (
      index.get(turn.speakerId) || {
        id: turn.speakerId || "unknown",
        kind: "unknown",
        displayName: turn.rawSpeakerLabel || "Unknown speaker",
        rawLabels: [turn.rawSpeakerLabel || "Unknown speaker"],
      }
    );
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB stored locally";
    if (bytes < 1024 * 1024)
      return `${Math.max(1, Math.round(bytes / 1024))} KB stored locally`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB stored locally`;
  }

  function localIsoDate(value) {
    const date = new Date(value);
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function formatWhen(value, emptyLabel) {
    if (!Number.isFinite(value)) return emptyLabel;
    const milliseconds = Math.max(0, Date.now() - Number(value));
    if (milliseconds < 5_000) return "just now";
    if (milliseconds < 60_000)
      return `${Math.floor(milliseconds / 1_000)}s ago`;
    if (milliseconds < 3_600_000)
      return `${Math.floor(milliseconds / 60_000)}m ago`;
    return new Date(value).toLocaleString([], {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function connectionIdentity() {
    return {
      tabId: activeTabId,
      sessionId: activeSessionId,
      generation: activeCapture?.generation,
    };
  }

  function acceptConnection(connection) {
    captureConnection = PanelState.newestCaptureConnection(
      captureConnection,
      connection,
      connectionIdentity(),
    );
    // A fresh healthy receipt can resume the user's query once. Never poll
    // the worker or keep retrying while another call is still under pressure.
    if (
      resumeSearchFor &&
      resumeSearchFor === activeSessionId &&
      captureConnection?.sessionId === activeSessionId &&
      captureConnection.monitor?.limited === false &&
      currentView === "meetings" &&
      !vaultPreparing &&
      !vaultInterrupted &&
      !document.hidden
    ) {
      resumeSearchFor = null;
      void runArchiveSearch(true);
    }
  }

  function connectionUnconfirmed() {
    return Boolean(
      transcript &&
      transcript.id === activeSessionId &&
      transcript.captureStatus !== "ended" &&
      activeCapture?.captureAllowed &&
      (!panelChannelReady ||
        !PanelState.captureConnectionFresh(
          captureConnection,
          connectionIdentity(),
          Date.now(),
        )),
    );
  }

  function deliveryWarning() {
    return transcript?.id === activeSessionId
      ? PanelState.captureDeliveryWarning(
          captureConnection,
          connectionIdentity(),
        )
      : null;
  }

  // A note is a presentation distinction only, never a permission check.
  function isManualNote(item) {
    return S.isManualNote(item);
  }

  function healthStatus() {
    if (!transcript && readRecovery)
      return { label: "Needs recovery", token: "interrupted" };
    if (!transcript) return { label: "Waiting", token: "waiting" };
    if (
      !activeCapture?.captureAllowed &&
      transcript.captureStatus !== "ended"
    ) {
      return { label: "Not started", token: "interrupted" };
    }
    if (transcript.captureStatus === "paused") {
      return { label: "Paused", token: "paused" };
    }
    if (transcript.captureStatus === "ended") {
      return {
        label: isManualNote(transcript) ? "Note" : "Ended",
        token: "ended",
      };
    }
    if (transcript.id !== activeSessionId)
      return { label: "Saved meeting", token: "interrupted" };
    if (connectionUnconfirmed())
      return { label: "Not hearing from Teams", token: "interrupted" };
    if (deliveryWarning())
      return { label: "Captions awaiting save", token: "interrupted" };
    const monitor = captureConnection?.monitor;
    if (monitor?.primaryLost || transcript.saveStatus === "error")
      return { label: "Interrupted", token: "interrupted" };
    if (monitor?.limited) return { label: "Limited", token: "interrupted" };
    if (monitor?.reason)
      return { label: "Saving behind", token: "interrupted" };
    const state = transcript.captureHealth?.currentState;
    if (state === "captions-off") {
      return { label: "Captions off", token: "interrupted" };
    }
    if (state === "selector-warning") {
      return { label: "Captions not found", token: "interrupted" };
    }
    if (state === "meeting-unavailable") {
      return { label: "Meeting unavailable", token: "interrupted" };
    }
    if (transcript.captureStatus === "capturing") {
      return { label: "Capturing", token: "capturing" };
    }
    return { label: "Waiting for captions", token: "waiting" };
  }

  function elapsedTime() {
    if (!transcript) return 0;
    const end =
      transcript.captureStatus === "ended"
        ? transcript.endedAt || transcript.updatedAt
        : Date.now();
    return Math.max(0, end - transcript.startedAt);
  }

  // Both locations use the same textarea and draft store. A live save, a
  // keyboard shortcut and a switch to Brief all operate on the same text.
  const pairedWidth = window.matchMedia("(min-width: 760px)");
  const pairedPane = ui("paired-notes");
  const briefEditor = /** @type {HTMLElement} */ (
    document.querySelector("#brief-card .brief-editor")
  );
  const editorHome = briefEditor.parentElement;
  const pairedButton = ui("show-notes");
  let pairedSession = null;
  function syncPairedNotes() {
    // A caption or status update can see a new viewport before the media
    // query's change event. Follow the active editor before moving its node.
    if (
      !pairedWidth.matches &&
      !pairedPane.hidden &&
      currentView === "transcript" &&
      pairedSession &&
      pairedSession === transcript?.id &&
      pairedPane.contains(document.activeElement) &&
      !vaultInterrupted &&
      !vaultPreparing
    ) {
      pairedSession = null;
      focusFullBrief();
      return;
    }
    const allowed = Boolean(
      pairedWidth.matches &&
      transcript &&
      !isManualNote(transcript) &&
      !waitingForConsent() &&
      (transcript.captions.length ||
        transcript.captureStatus === "ended" ||
        (transcript.id === activeSessionId && activeCapture?.captureAllowed)),
    );
    if (!allowed || pairedSession !== transcript?.id) pairedSession = null;
    const open = Boolean(pairedSession && currentView === "transcript");
    if (pairedButton.hidden === allowed) {
      pairedButton.hidden = !allowed;
      ui("brief-alongside").hidden = !allowed;
    }
    if (open === !pairedPane.hidden) return;
    if (!open) briefOutlines.clear();
    // Reparenting can reset textarea scroll and selection on some versions of
    // Chrome. Never restore a selection into a different meeting's editor.
    const area = elements["brief-overview"];
    const scroll = area.scrollTop;
    const start = area.selectionStart,
      end = area.selectionEnd,
      direction = area.selectionDirection;
    if (open) {
      pairedPane.append(briefEditor);
      ui("brief-entry-label").textContent = "Your notes";
    } else editorHome.prepend(briefEditor);
    if (transcript && PanelState.briefKey(transcript) === briefSessionKey) {
      area.setSelectionRange(start, end, direction);
      area.scrollTop = scroll;
    }
    pairedPane.hidden = !open;
    if (open) void projects?.readGuide();
    pairedButton.setAttribute("aria-expanded", String(open));
    pairedButton.textContent = open ? "Hide notes" : "Write alongside";
    pairedButton.dataset.icon = open ? "panel-right-close" : "panel-right";
    ui("view-transcript").classList.toggle("paired", open);
  }
  function showPairedNotes() {
    if (
      !transcript ||
      vaultInterrupted ||
      vaultPreparing ||
      !pairedWidth.matches
    )
      return;
    pairedSession = transcript.id;
    if (currentView !== "transcript") setView("transcript");
    syncPairedNotes();
    if (!pairedPane.hidden)
      elements["brief-overview"].focus({ preventScroll: true });
  }
  function closePairedNotes() {
    pairedSession = null;
    syncPairedNotes();
    pairedButton.focus({ preventScroll: true });
    pairedButton.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  function focusFullBrief() {
    setView("brief");
    elements["brief-overview"].focus({ preventScroll: true });
  }
  pairedButton.addEventListener("click", () =>
    pairedPane.hidden ? showPairedNotes() : closePairedNotes(),
  );
  ui("go-brief").addEventListener("click", focusFullBrief);
  ui("close-notes").addEventListener("click", closePairedNotes);
  ui("brief-alongside").addEventListener("click", showPairedNotes);
  pairedWidth.addEventListener("change", () => {
    if (!vaultInterrupted && !vaultPreparing) syncPairedNotes();
  });

  // Keep the same destinations available through Find tools. The short menu
  // avoids sending first-time writers into empty speaker and slide screens.
  function refreshNavigation(idle, note) {
    const mode = idle ? "home" : note ? "note" : "meeting";
    if (workspace.dataset.mode === mode) return;
    workspace.dataset.mode = mode;
    const start = ui("transcript-tab");
    const brief = ui("brief-tab");
    start.textContent = start.title = idle
      ? "Home"
      : note
        ? "Details"
        : "Transcript";
    start.dataset.icon = idle
      ? "house"
      : note
        ? "file-text"
        : "message-square-text";
    brief.textContent = brief.title = note || idle ? "Notes" : "Brief";
  }

  let transcriptEndVisible = false;
  function renderJumpToLive() {
    elements["jump-live"].hidden =
      currentView !== "transcript" ||
      stickToLive ||
      transcript?.captureStatus !== "capturing" ||
      (transcriptEndVisible &&
        !range.after &&
        !query.trim() &&
        !filterSpeakerId);
  }
  // An editor or a panel resize can pin the reader while the last row is
  // still visible. Offer Jump only once there is a real distance to cover.
  new IntersectionObserver((entries) => {
    transcriptEndVisible = entries.at(-1).isIntersecting;
    renderJumpToLive();
  }).observe(ui("transcript-end"));

  function saveIndicator() {
    const save = transcript?.saveStatus || "saved";
    const key = transcript && PanelState.briefKey(transcript);
    const draft = key && drafts.snapshot(key);
    const changed = save === "saved" && draft && !savingDrafts.has(key);
    const label =
      save === "error"
        ? "Not saved — retry"
        : save === "saving" || (key && savingDrafts.has(key))
          ? "Saving…"
          : changed
            ? "Unsaved note"
            : "Saved locally";
    const button = elements.save;
    button.dataset.save = save;
    button.toggleAttribute("data-draft", Boolean(changed));
    button.toggleAttribute(
      "data-note-busy",
      save === "saved" && label === "Saving…",
    );
    if (button.textContent !== label) button.textContent = label;
    button.disabled = save !== "error" && !changed;
    button.hidden =
      !transcript ||
      (isManualNote(transcript) && currentView === "brief" && save === "saved");
    button.title =
      save === "error"
        ? "Retry saving this meeting locally"
        : changed
          ? isManualNote(transcript)
            ? "Open the unsaved draft"
            : "The transcript is saved locally. Open your unsaved note."
          : "";
    return label;
  }

  const focusCall = ui("focus-call");
  function setCallFocus(on) {
    if (on === Boolean(focusedCall)) return;
    focusedCall = on
      ? {
          session: transcript.id,
          started: transcript.startedAt,
          tab: activeTabId,
          generation: activeCapture.generation,
        }
      : null;
    workspace.classList.toggle("call-focus", on);
    focusCall.textContent = on ? "Exit focus" : "Focus";
    focusCall.title = on
      ? "Show navigation (Esc)"
      : "Hide navigation for more reading room";
  }
  function toggleCallFocus() {
    if (
      !canUsePanel() ||
      focusCall.hidden ||
      !transcript ||
      currentView !== "transcript" ||
      transcript.id !== activeSessionId ||
      transcript.id !== activeCapture?.sessionId ||
      !activeCapture.captureAllowed ||
      transcript.captureStatus === "ended"
    )
      return;
    setCallFocus(!focusedCall);
    // Changing sticky header height must not detach a following reader
    // from live words, or move a reader who is studying an older passage.
    followAfterReflow();
  }
  // Chrome adjusts sticky offsets during a resize. Its resulting scroll can
  // arrive before the new header size is observable. Mark just this frame as
  // a follow so we don't interpret a reflow as an intentional scroll back.
  function followAfterReflow() {
    if (
      followFrame === null &&
      stickToLive &&
      transcript?.captions.length &&
      transcript.captureStatus !== "ended" &&
      currentView === "transcript" &&
      !filterSpeakerId &&
      !query.trim() &&
      !document.hidden
    )
      followFrame = requestAnimationFrame(followLive);
  }
  window.addEventListener("resize", followAfterReflow);
  focusCall.addEventListener("focus", followAfterReflow);
  focusCall.title = "Hide navigation for more reading room";
  focusCall.addEventListener("click", toggleCallFocus);
  document.addEventListener("keydown", (event) => {
    if (
      !focusedCall ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      document.querySelector("dialog[open]") ||
      (event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable]"))
    )
      return;
    event.preventDefault();
    toggleCallFocus();
  });

  function renderHeader() {
    if (vaultLeaving) return;
    for (const check of pendingNoteReceipts) check();
    renderJumpToLive();
    const manifest = chrome.runtime.getManifest();
    if (!elements.brand.title)
      elements.brand.title = "Minutes " + manifest.version;
    const idle = !transcript && !readRecovery;
    refreshNavigation(idle, isManualNote(transcript));
    const home = ui("minutes-home");
    const destination = activeSessionId ? "meeting" : "home";
    if (home.dataset.target !== destination) {
      home.dataset.target = destination;
      home.title =
        destination === "home" ? "Back to Home" : "Return to current meeting";
      home.setAttribute(
        "aria-label",
        destination === "home"
          ? "Minutes home"
          : "Minutes · Return to current meeting",
      );
    }
    syncPairedNotes();
    header.classList.toggle("manual-note", Boolean(isManualNote(transcript)));
    if (header.classList.contains("out-of-call") !== idle)
      header.classList.toggle("out-of-call", idle);
    experience.sync();
    const title =
      transcript?.title || (idle ? "Your notes" : "Meeting unavailable");
    if (elements.title.textContent !== title) {
      elements.title.textContent = title;
      elements.title.title = title;
    }
    const capture = healthStatus();
    const status = transcript?.captureStatus || "waiting";
    elements.status.textContent = capture.label;
    elements.status.dataset.status = capture.token;
    elements["connection-notice"].hidden = !connectionUnconfirmed();
    const delivery = deliveryWarning();
    elements["delivery-notice"].hidden = !delivery;
    if (!delivery || deliveryFeedbackSessionId !== transcript?.id) {
      elements["delivery-feedback"].textContent = "";
      elements["delivery-feedback"].hidden = true;
      deliveryFeedbackSessionId = null;
    }
    elements["delivery-message"].textContent =
      delivery?.state === "unconfirmed"
        ? `${delivery.count} ${delivery.count === 1 ? "caption" : "captions"} awaiting confirmation. Keep Teams open and save pending JSON before refreshing.`
        : "Caption delivery status could not be verified. Keep Teams open and preserve any pending recovery copies.";
    const originTurn = status === "ended" ? transcript?.captions[0] : null;
    const fileStart =
      S.isImportedTurn(originTurn) &&
      !transcript?.captureHealth?.timeline?.length;
    elements.clock.textContent =
      fileStart && S.isUntimedImport(originTurn)
        ? "Untimed"
        : (fileStart ? "Source span " : "Session ") +
          S.formatClock(elapsedTime());
    elements.clock.hidden = !transcript || isManualNote(transcript);
    const save = transcript?.saveStatus || "saved";
    const saveLabel = saveIndicator();
    elements["health-meta"].hidden = !transcript || isManualNote(transcript);
    const unconfirmed = connectionUnconfirmed();
    const announcedStatusKey = `${capture.label}|${saveLabel}|${unconfirmed}|${delivery?.state}|${delivery?.count}`;
    if (announcedStatusKey !== lastAnnouncedStatusKey) {
      lastAnnouncedStatusKey = announcedStatusKey;
      const saveMessage =
        save === "error"
          ? "Not saved. Retry is available."
          : saveLabel === "Saving…"
            ? "Saving locally."
            : saveLabel + ".";
      elements["capture-announcer"].textContent = transcript
        ? `Minutes status: ${capture.label}.${unconfirmed && capture.label !== "Not hearing from Teams" ? " Capture connection is not confirmed." : ""} ${saveMessage}${delivery ? " " + elements["delivery-message"].textContent : ""}`
        : readRecovery
          ? "Minutes status: Meeting could not be loaded. Recovery is available."
          : "Minutes status: No meeting in this tab.";
    }
    elements["last-caption"].textContent = transcript
      ? `Last caption ${formatWhen(transcript.captureHealth?.lastCaptionAt, "not observed")}`
      : "No caption observed";
    elements["last-save"].textContent = transcript
      ? `Last save ${formatWhen(transcript.captureHealth?.lastSavedAt, "not completed")}`
      : "No save yet";
    captureHealthPanel?.paint(
      isManualNote(transcript) ? null : transcript,
      captureConnection,
      activeSessionId,
      unconfirmed,
      activeCapture?.captureAllowed,
      manifest.version,
    );

    const viewingActive = Boolean(
      transcript && transcript.id === activeSessionId,
    );
    renderMeetingLauncher();
    subtitleExport.refresh();
    const inCall =
      viewingActive && status !== "ended" && !!activeCapture?.captureAllowed;
    const elsewhere =
      !viewingActive &&
      activeSessionId &&
      activeCapture?.sessionId === activeSessionId &&
      activeCapture.captureAllowed &&
      activeCapture.captureStatus !== "ended";
    header.classList.toggle("in-call", Boolean(inCall || elsewhere));
    header.classList.toggle("is-setup", waitingForConsent());
    const canFocus =
      inCall &&
      currentView === "transcript" &&
      activeCapture?.sessionId === transcript.id;
    if (focusCall.hidden === canFocus) focusCall.hidden = !canFocus;
    if (
      focusedCall &&
      (!canFocus ||
        focusedCall.session !== transcript.id ||
        focusedCall.started !== transcript.startedAt ||
        focusedCall.tab !== activeTabId ||
        focusedCall.generation !== activeCapture.generation)
    )
      setCallFocus(false);
    ui("quick-bookmark").hidden = !inCall;
    ui("quick-action").hidden = !inCall;
    ui("save-slide").hidden = !slides || !inCall || status === "paused";
    if (bookmark && (!inCall || bookmark.sessionId !== transcript?.id))
      hideBookmark();
    else if (bookmark) refreshBookmarkChoice();
    ui("call-elsewhere").hidden = !elsewhere;
    if (elsewhere) {
      const target = meetings.find((m) => m.id === activeSessionId);
      const paused = activeCapture.captureStatus === "paused";
      ui("audio-current").hidden = !activeCapture.livePhase;
      ui("call-target").textContent =
        (paused ? "Paused · " : "Active · ") +
        (target?.title || "Teams") +
        " · tab " +
        activeTabId +
        (activeCapture.livePhase
          ? " · AI audio " + activeCapture.livePhase
          : "");
      ui("pause-current").textContent = paused
        ? "Resume captions"
        : "Pause all";
    }
    elements["archive-banner"].hidden =
      viewingActive ||
      !transcript ||
      (isManualNote(transcript) && !activeSessionId) ||
      !["transcript", "brief", "people", "slides"].includes(currentView);
    // Returning to a nonexistent live session would replace the chosen archive
    // with an empty screen. Keep archive navigation useful without changing it.
    elements["return-live"].textContent = activeSessionId
      ? "Return to current meeting"
      : "All meetings";
    elements["archive-banner-copy"].textContent =
      captureConnection?.captureStatus &&
      captureConnection.captureStatus !== "ended" &&
      PanelState.captureConnectionFresh(
        captureConnection,
        connectionIdentity(),
        Date.now(),
      )
        ? "You’re viewing an archive while a live capture is active."
        : isManualNote(transcript)
          ? "Saved note"
          : "You’re viewing an archived meeting.";
    elements.pause.hidden = !inCall;
    elements.pause.textContent =
      status === "paused" ? "Resume captions" : "Pause all";
    elements.pause.title =
      status === "paused"
        ? "Resume Teams captions only. Restart AI audio and slides separately."
        : "Pause Teams captions, AI audio and slide capture.";
    if (
      elements.pause.dataset.icon !== (status === "paused" ? "play" : "pause")
    )
      elements.pause.dataset.icon = status === "paused" ? "play" : "pause";
    elements.end.disabled = elements.end.hidden = !inCall;
    const empty = !transcript?.captions?.length;
    elements.copy.disabled = empty;
    elements.md.disabled = empty;
    elements.json.disabled = empty;
  }

  elements["delivery-recovery"].addEventListener("click", async () => {
    if (!transcript || !deliveryWarning()) return;
    const sessionId = transcript.id;
    elements["delivery-recovery"].disabled = true;
    deliveryFeedbackSessionId = sessionId;
    elements["delivery-feedback"].hidden = false;
    elements["delivery-feedback"].textContent =
      "Looking for recovery controls in Teams…";
    try {
      const result = await request(
        "capture:show-recovery",
        { sessionId },
        true,
      );
      if (transcript?.id === sessionId && deliveryWarning())
        elements["delivery-feedback"].textContent = result.data.availableCount
          ? "Recovery controls are shown in this meeting's Teams caption frames. Keep Teams open."
          : "No pending recovery controls responded. Keep existing recovery files; refreshing cannot recover a closed caption frame.";
    } catch (error) {
      if (transcript?.id === sessionId && deliveryWarning())
        elements["delivery-feedback"].textContent =
          error.message ||
          "Recovery controls could not be confirmed. Keep Teams open and retry.";
    } finally {
      elements["delivery-recovery"].disabled = false;
    }
  });

  /**
   * One-time, dismissible offer to connect AI, shown after the first capture
   * consent and only while nothing is connected. Nothing is preselected and
   * capture never waits for it.
   */
  function renderAIInvite() {
    elements["ai-invite"].hidden = !(
      transcript &&
      settings.disclosureAcceptedAt &&
      !settings.aiInviteDismissedAt &&
      aiStatus.connected === false &&
      !waitingForConsent()
    );
  }

  function showCaptureHints(firstRun, choices) {
    const automatic = firstRun && choices.captureMode === "auto";
    ui("setup-caption-help").hidden = choices.captionsForCall;
    ui("setup-manual-captions").hidden = choices.autoEnableCaptions;
    ui("setup-auto-warning").hidden = !automatic;
    const description = ["consent-reminder"];
    if (firstRun) description.push("setup-preferences-help");
    if (automatic) description.push("setup-auto-warning");
    elements["start-capture"].setAttribute(
      "aria-describedby",
      description.join(" "),
    );
  }
  function showCaptureMode() {
    const speech = ui("setup-mode").value;
    const vendor =
      ui("setup-provider").value === "gemini" ? "Google Gemini" : "OpenAI";
    const copy =
      speech === "primary" || speech === "enhanced"
        ? "Start saves local captions if available. Only a separate approval for this call sends tab audio and selected terms to " +
          vendor +
          "."
        : !settings.disclosureAcceptedAt
          ? "Teams captions mode never records audio, adds a bot or uploads your transcript. Teams controls caption language."
          : "Capture is off. Check your choices before you start.";
    if (elements["onboarding-copy"].textContent !== copy)
      elements["onboarding-copy"].textContent = copy;
  }
  function renderOnboarding() {
    const needsStart = waitingForConsent();
    elements.onboarding.hidden = !needsStart || currentView !== "transcript";
    renderAIInvite();
    if (!needsStart) return;
    const firstRun = !settings.disclosureAcceptedAt;
    ui("first-preferences").hidden = !firstRun;
    ui("setup-preferences-help").hidden = !firstRun;
    ui("setup-target").textContent = "Local vault unlocked";
    ui("setup-target").title = "Teams tab " + (activeTabId ?? "unavailable");
    elements["onboarding-title"].textContent = firstRun
      ? "How should we take notes?"
      : "Ready to capture";
    showCaptureMode();
    const choices = JSON.parse(
      drafts.value(`consent:${transcript.id}`, savedCaptureChoices(firstRun)),
    );
    const requestedMode = choices.captureMode;
    const option = document.querySelector(
      `input[name="capture-mode"][value="${requestedMode}"]`,
    );
    if (option) /** @type {HTMLInputElement} */ (option).checked = true;
    elements["auto-enable-captions"].checked = choices.captionsForCall;
    elements["future-auto-captions"].checked = choices.autoEnableCaptions;
    showCaptureHints(firstRun, choices);
    const saving = savingDrafts.has(`consent:${transcript.id}`);
    elements["start-capture"].disabled = saving;
    elements["auto-enable-captions"].disabled = saving;
    ui("first-preferences").disabled = saving;
  }

  function renderPreferences() {
    const choices = JSON.parse(
      drafts.value("preferences", savedCaptureChoices()),
    );
    const requestedMode = choices.captureMode;
    const option = document.querySelector(
      `input[name="preferences-capture-mode"][value="${requestedMode}"]`,
    );
    if (option) /** @type {HTMLInputElement} */ (option).checked = true;
    elements["preferences-auto-captions"].checked = choices.autoEnableCaptions;
    const saving = savingDrafts.has("preferences");
    elements["preferences-save"].disabled = saving;
    elements["preferences-draft-status"].textContent = saving
      ? "Saving preferences…"
      : drafts.snapshot("preferences")
        ? "Unsaved changes — save to apply."
        : "Preferences saved locally.";
  }

  function waitingForConsent() {
    return Boolean(
      transcript &&
      transcript.id === activeSessionId &&
      transcript.captureStatus !== "ended" &&
      !activeCapture?.captureAllowed,
    );
  }

  function renderEmptyGuidance() {
    if (readRecovery && !transcript) {
      elements["empty-title"].textContent = "Meeting could not be loaded";
      elements["empty-copy"].textContent =
        "Use the recovery options above. Existing meeting data has not been replaced with an empty capture.";
      elements["empty-diagnostics"].hidden = true;
      return;
    }
    const captureStatus = transcript?.captureStatus;
    const healthState = transcript?.captureHealth?.currentState;
    const viewingActive = Boolean(
      transcript && transcript.id === activeSessionId,
    );
    let title = "Waiting for captions";
    let copy =
      "Turn on captions in Teams. In English, choose More, Language and speech, then Turn on live captions. Check for a saved line here.";
    let showDiagnostics = false;

    if (viewingActive && !activeCapture?.captureAllowed) {
      title = "Start when you’re ready";
      copy =
        "Review the settings and choose Start this capture. Teams captions stay local. Sharing audio requires separate approval.";
    } else if (captureStatus === "paused") {
      title = "Capture is paused";
      copy =
        "Wait for private words to leave the Teams caption tray before resuming. Check the first new line.";
    } else if (isManualNote(transcript)) {
      title = "Written note";
      copy =
        "Created " +
        new Date(transcript.startedAt).toLocaleString() +
        ". Open your note to write, add highlights or track actions.";
    } else if (captureStatus === "ended") {
      title = "No turns were captured";
      copy =
        "This meeting ended before Minutes observed a complete Teams caption turn.";
    } else if (livePanel?.primary()) {
      title = "AI Primary · waiting for a saved turn";
      copy =
        "AI can transcribe tab playback without Teams captions. Speaker labels may be unknown. Interim text can change.";
    } else if (healthState === "captions-off") {
      title = "Turn on Teams captions";
      copy = activeCapture?.autoEnableCaptions
        ? "Minutes tries the Teams shortcut and looks for English menus. If captions stay off, turn them on in Teams yourself or press Alt+Shift+C there. Check for a saved line here."
        : "Turn on captions in Teams. In English, choose More, Language and speech, then Turn on live captions. Check for a saved line here.";
    } else if (healthState === "selector-warning") {
      title = "Captions need attention";
      copy =
        "Teams reports captions are on, but Minutes cannot find a current caption row. Keep the meeting open and copy a privacy-safe diagnostic.";
      showDiagnostics = true;
    } else if (healthState === "meeting-unavailable") {
      title = "Meeting controls are unavailable";
      copy =
        "Keep this panel open while Teams reconnects. Minutes will archive only after both meeting controls and caption surfaces remain absent.";
      showDiagnostics = true;
    } else if (captureStatus === "capturing") {
      title = "Listening for the first complete turn";
      copy =
        "Minutes is connected. A named turn will appear after Teams publishes a complete caption row.";
    }

    elements["empty-title"].textContent = title;
    elements["empty-copy"].textContent = copy;
    elements["empty-diagnostics"].hidden = !showDiagnostics;
  }

  function definition(term, value) {
    const wrap = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    wrap.append(dt, dd);
    return wrap;
  }

  function renderReceipt() {
    const ended = transcript?.captureStatus === "ended";
    const timeline = elements["health-timeline-card"];
    if (ended) {
      if (timeline.parentElement !== elements["receipt-details"])
        elements["receipt-details"].append(timeline);
    } else placeBriefTimeline();
    elements.receipt.hidden = !ended || isManualNote(transcript);
    if (elements.receipt.hidden) return;
    const receipt = S.meetingReceipt(transcript);
    const storageError = transcript.saveStatus === "error";
    const stats = /** @type {any} */ (self).MinutesLiveAssistant.reviewStats(
      transcript,
    );
    const count = (kind) =>
      transcript.annotations.filter((a) => a.kind === kind).length;
    const quantity = (n, label) => n + " " + label + (n === 1 ? "" : "s");
    const imported = transcript.captions.reduce(
      (n, t) => n + Number(S.isImportedTurn(t)),
      0,
    );
    const fileOnly = imported > 0 && imported === receipt.turnCount;
    const mixed = imported > 0 && !fileOnly;
    const untimed = fileOnly && transcript.captions.every(S.isUntimedImport);
    const saving = transcript.saveStatus === "saving";
    const uncertain = Boolean(
      receipt.interruptionCount ||
      receipt.unconfirmedCaptionCount ||
      transcript.recoverySnapshots?.length ||
      !transcript.captureHealth?.timeline?.length ||
      !receipt.turnCount,
    );
    const regular = receipt.turnCount - stats.ai - imported;
    const actions = count("action"),
      decisions = count("decision");
    const groups = [
      untimed
        ? "Untimed text"
        : fileOnly
          ? "Source span " + S.formatClock(receipt.durationMs)
          : S.formatClock(receipt.durationMs) + " session",
      regular > 0
        ? quantity(regular, stats.ai || mixed ? "caption" : "turn")
        : null,
      imported ? quantity(imported, "imported turn") : null,
      stats.ai ? quantity(stats.ai, "AI turn") : null,
      !receipt.turnCount ? "No turns saved" : null,
      actions ? quantity(actions, "action") : null,
      decisions ? quantity(decisions, "decision") : null,
    ];
    ui("review-coverage").textContent = groups.filter(Boolean).join(" · ");
    const issues = [
      stats.unknown
        ? quantity(stats.unknown, "unverified speaker label")
        : null,
      stats.terms
        ? quantity(stats.terms, "turn") + " with terms to check"
        : null,
      stats.measurements
        ? quantity(stats.measurements, "turn") + " with numbers"
        : null,
    ].filter(Boolean);
    ui("review-issues").hidden = !issues.length;
    ui("review-issues").textContent = issues.join(" · ");
    ui("review-text").disabled = !receipt.turnCount;
    ui("review-text").textContent = issues.length
      ? "Review issues"
      : "Check wording";
    ui("review-text").hidden = !receipt.turnCount;
    ui("review-recap").disabled = !receipt.turnCount || storageError || saving;
    if (storageError) elements["receipt-details"].open = true;
    elements.receipt.querySelector("h2").textContent = storageError
      ? "Meeting ended — storage needs attention"
      : saving
        ? "Saving meeting…"
        : transcript.recoverySnapshots?.length
          ? "Recovered snapshot saved"
          : fileOnly
            ? "Transcript imported"
            : receipt.unconfirmedCaptionCount
              ? "Meeting archived — captions need review"
              : receipt.interruptionCount
                ? "Meeting archived — check coverage"
                : "Meeting archived";
    elements["receipt-assurance"].textContent = storageError
      ? "Export a backup now"
      : saving
        ? "Awaiting confirmation"
        : !receipt.turnCount && !receipt.unconfirmedCaptionCount
          ? "Check capture history"
          : receipt.assurance;
    elements["receipt-assurance"].dataset.attention = String(
      storageError || saving || uncertain || mixed,
    );
    ui("receipt-explanation").textContent = fileOnly
      ? "The start time came from your entry. " +
        (untimed
          ? "All lines share that time. Duration is unknown."
          : "Offsets come from the imported transcript.") +
        " Keep your original separately."
      : "Session time includes waiting and pauses. It does not measure how much speech was captured." +
        (mixed ? " Some passages come from imported transcripts." : "");
    const audio = livePanel?.coverage();
    ui("receipt-audio").hidden = !audio;
    ui("receipt-audio").textContent = audio || "";
    elements["receipt-delivery"].hidden = !receipt.unconfirmedCaptionCount;
    elements["receipt-delivery"].textContent = receipt.unconfirmedCaptionCount
      ? "Some observed speech lacked save confirmation. Saved turns are unchanged. Check any pending recovery copies before relying on this transcript."
      : "";
    elements["receipt-grid"].replaceChildren(
      fileOnly
        ? definition(
            "Source span",
            untimed ? "Unknown" : S.formatClock(receipt.durationMs),
          )
        : definition("Session time", S.formatClock(receipt.durationMs)),
      definition(
        fileOnly ? "Imported" : "Captured",
        `${receipt.turnCount} turn${receipt.turnCount === 1 ? "" : "s"}`,
      ),
      definition("Speakers", `${receipt.speakerCount} observed`),
      definition(
        "Durable save",
        formatWhen(receipt.lastSavedAt, "Not completed"),
      ),
      definition(
        "Capture gaps",
        fileOnly ? "Unknown" : String(receipt.interruptionCount),
      ),
      definition(
        "Replay warnings",
        fileOnly ? "Unknown" : String(receipt.replayWarningCount),
      ),
      ...(receipt.unconfirmedCaptionCount
        ? [
            definition(
              "Not confirmed saved",
              String(receipt.unconfirmedCaptionCount),
            ),
          ]
        : []),
    );
  }

  const HEALTH_EVENT_LABELS = {
    waiting: "Waiting for captions",
    "captions-active": "Captions observed",
    "captions-off": "Captions off",
    "selector-warning": "Captions not found",
    "meeting-unavailable": "Meeting or capture coverage unconfirmed",
    paused: "Capture paused",
    ended: "Capture ended",
    "storage-error": "Save failed",
  };

  // The internal status words never reach the Library unlabelled.
  const CAPTURE_STATUS_LABELS = {
    waiting: "Waiting",
    capturing: "Capturing",
    paused: "Paused",
    ended: "Archived",
  };

  let signalDetailSequence = 0;

  // A "capture gap" is any stretch where Minutes could not save captions. The
  // count never claims speech was lost, and never that all speech was saved.
  function meetingSignal(meeting) {
    const gaps = Number(meeting.interruptionCount) || 0;
    const notSaved = meeting.saveStatus === "error";
    const briefs = Number(meeting.annotationCount) || 0;
    return {
      text: [
        notSaved ? "Not saved" : "",
        gaps ? `${gaps} capture gap${gaps === 1 ? "" : "s"}` : "",
        briefs
          ? `${briefs} brief item${briefs === 1 ? "" : "s"}`
          : meeting.hasBrief && !isManualNote(meeting)
            ? "Brief overview"
            : "",
      ]
        .filter(Boolean)
        .join(" · "),
      help: gaps ? "What is a capture gap?" : notSaved ? "Why not saved?" : "",
      explanation: [
        gaps
          ? `Minutes could not save captions ${gaps === 1 ? "once" : `${gaps} times`} during this meeting: captions were off, captions could not be found, the meeting was unavailable, or a save failed. Minutes cannot tell what was said during a gap. Open the meeting and check its capture timeline to see when.`
          : "",
        notSaved
          ? "The latest version of this meeting is not yet written to this browser. Open it and choose Not saved — retry, or export a backup."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    };
  }

  function placeBriefTimeline() {
    const card = elements["brief-card"];
    const timeline = elements["health-timeline-card"];
    if (healthStatus().token === "interrupted") {
      if (card.previousElementSibling !== timeline) card.before(timeline);
    } else if (card.nextElementSibling !== timeline) card.after(timeline);
  }

  function renderHealthTimeline() {
    const card = elements["health-timeline-card"];
    if (transcript?.captureStatus !== "ended") placeBriefTimeline();
    const list = elements["health-timeline-list"];
    const events = Array.isArray(transcript?.captureHealth?.timeline)
      ? transcript.captureHealth.timeline
      : [];
    const hasReviewableEvidence = Boolean(
      transcript?.captions?.length ||
      transcript?.captureStatus === "ended" ||
      transcript?.saveStatus === "error",
    );
    card.hidden =
      !transcript ||
      !events.length ||
      waitingForConsent() ||
      !hasReviewableEvidence;
    list.replaceChildren();
    if (card.hidden) {
      elements["health-timeline-count"].textContent = "";
      return;
    }

    elements["health-timeline-count"].textContent =
      `${events.length} change${events.length === 1 ? "" : "s"}`;
    const meetingEnd =
      transcript.captureStatus === "ended"
        ? transcript.endedAt || transcript.updatedAt
        : Date.now();
    events.forEach((event, index) => {
      const start = Math.max(transcript.startedAt, Number(event.at) || 0);
      const nextAt = Number(events[index + 1]?.at);
      const end = Number.isFinite(nextAt)
        ? Math.max(start, nextAt)
        : Math.max(start, meetingEnd);
      const item = document.createElement("li");
      item.className = "health-event";
      item.dataset.state = event.state;
      if (index === events.length - 1)
        item.setAttribute("aria-current", "true");

      const marker = document.createElement("span");
      marker.className = "health-event-marker";
      marker.setAttribute("aria-hidden", "true");
      const copy = document.createElement("div");
      const label = document.createElement("strong");
      label.textContent =
        HEALTH_EVENT_LABELS[event.state] || "Capture state changed";
      const timing = document.createElement("span");
      timing.className = "health-event-time";
      const offset = S.formatClock(Math.max(0, start - transcript.startedAt));
      timing.textContent =
        event.state === "ended"
          ? `At ${offset}`
          : `${offset}–${S.formatClock(Math.max(0, end - transcript.startedAt))} · ${S.formatClock(Math.max(0, end - start))}`;
      copy.append(label, timing);
      item.append(marker, copy);
      list.append(item);
    });

    if (
      transcript.captureStatus === "ended" &&
      (S.interruptionCount(transcript) > 0 ||
        transcript.saveStatus === "error") &&
      card.dataset.autoOpened !== transcript.id
    ) {
      card.open = true;
      card.dataset.autoOpened = transcript.id;
    }
  }

  const ANNOTATION_LABELS = {
    highlight: "Highlights",
    bookmark: "Bookmarks",
    decision: "Decisions",
    question: "Open questions",
    action: "Action items",
  };

  const BRIEF_ICONS = {
    highlight: "lightbulb",
    bookmark: "bookmark",
    decision: "badge-check",
    question: "message-circle-question",
    action: "list-checks",
  };
  const BRIEF_PREVIEW_SIZE = 3;

  function filterBriefItems() {
    const filter = ui("brief-filter").value;
    for (const section of elements["brief-sections"].children) {
      section.hidden = Boolean(filter && section.dataset.kind !== filter);
      // With only one type its heading has moved alongside the Add action.
      const heading = section.querySelector("h3");
      if (heading)
        heading.hidden = !!filter && section.dataset.kind !== "action";
    }
  }

  // A linked turn can still be revised while the user is taking notes.
  function refreshBriefSources() {
    let positions;
    const sources =
      elements["brief-sections"].querySelectorAll(".brief-source");
    for (const source of sources) {
      const id = source.dataset.sourceId;
      let turn = transcript.captions[source.dataset.position];
      if (turn?.id !== id) {
        positions ??= new Map(transcript.captions.map((t, i) => [t.id, i]));
        const position = positions.get(id);
        if (position === undefined) {
          source.remove();
          continue;
        }
        source.dataset.position = position;
        turn = transcript.captions[position];
      }
      const text =
        S.displayName(transcript, turn) +
        " · " +
        turnView.resolve(transcript, turn);
      if (source.textContent !== text) source.textContent = text;
    }
  }

  function renderBrief(summaryOnly = false) {
    // A live meeting can have notes before its first complete turn.
    const available = Boolean(
      transcript &&
      (transcript.captions.length ||
        transcript.annotations.length ||
        transcript.meetingBrief?.overview ||
        transcript.captureStatus === "ended" ||
        (transcript.id === activeSessionId && activeCapture?.captureAllowed)),
    );
    const wasEmpty = elements["brief-card"].hidden;
    elements["brief-card"].hidden = !available;
    elements["brief-empty"].hidden = available;
    // The draft preview requires a saved document. Keep held work reachable
    // if a different tab becomes active with no document of its own.
    showNoteAI(available);
    if (!available) return renderBriefDraft();
    if (!summaryOnly || wasEmpty) void projects?.readGuide();
    const people = transcript.speakers.length;
    const turns = transcript.captions.length;
    const note = isManualNote(transcript);
    elements["brief-read-transcript"].hidden = note;
    ui("brief-title").textContent = note ? "Written note" : "Meeting Brief";
    ui("brief-entry-label").textContent = note ? "Notes" : "Your notes";
    elements["brief-card"].classList.toggle("manual-note", Boolean(note));
    elements["brief-stats"].textContent = note
      ? "Written note · " + new Date(transcript.startedAt).toLocaleDateString()
      : `${people} observed speaker${people === 1 ? "" : "s"} · ${turns} turn${turns === 1 ? "" : "s"}`;
    if (summaryOnly && !wasEmpty) return refreshBriefSources();
    renderBriefDraft();
    const sections = elements["brief-sections"];
    const active = document.activeElement;
    const focusedAction = active?.matches(".action-check input")
      ? active.closest(".brief-item")?.getAttribute("data-note-id")
      : null;
    let nextFocus;
    const filter = ui("brief-filter");
    const previous = filter.value;
    const total = transcript.annotations.length;
    const choices = [new Option(`All items (${total})`, "")];
    const groups = [];
    for (const [kind, heading] of Object.entries(ANNOTATION_LABELS)) {
      const annotations = transcript.annotations.filter((a) => a.kind === kind);
      if (!annotations.length) continue;
      // A completed action should not push an open commitment out of view.
      annotations.reverse().sort((a, b) => {
        if (kind === "action" && a.done !== b.done) return a.done ? 1 : -1;
        return b.updatedAt - a.updatedAt;
      });
      choices.push(new Option(`${heading} (${annotations.length})`, kind));
      const section = document.createElement("section");
      section.className = "brief-section";
      section.dataset.kind = kind;
      section.setAttribute("aria-label", heading);
      const title = document.createElement("h3");
      title.dataset.icon = BRIEF_ICONS[kind];
      title.textContent = heading;
      const count = document.createElement("span");
      count.textContent =
        kind === "action"
          ? `${annotations.filter((a) => !a.done).length} open of ${annotations.length}`
          : String(annotations.length);
      title.append(count);
      const list = document.createElement("ul");
      list.className = "brief-list";
      const limit = briefLimits.get(kind) || BRIEF_PREVIEW_SIZE;
      for (const annotation of annotations.slice(0, limit)) {
        const item = document.createElement("li");
        item.className = "brief-item";
        item.dataset.noteId = annotation.id;
        let copy;
        if (kind === "action") {
          const actionLabel = document.createElement("label");
          actionLabel.className = "action-check";
          const check = document.createElement("input");
          check.type = "checkbox";
          check.checked = annotation.done;
          if (annotation.id === focusedAction) nextFocus = check;
          check.setAttribute(
            "aria-label",
            `${annotation.done ? "Reopen" : "Complete"} ${annotation.text}`,
          );
          check.addEventListener("change", () =>
            updateDocument("annotation:upsert", {
              annotationId: annotation.id,
              kind: annotation.kind,
              text: annotation.text,
              turnIds: annotation.turnIds,
              done: check.checked,
            }),
          );
          copy = document.createElement("span");
          copy.textContent = annotation.text;
          actionLabel.append(check, copy);
          copy = actionLabel;
        } else {
          copy = document.createElement("p");
          copy.textContent = annotation.text;
        }
        const actions = document.createElement("div");
        actions.className = "brief-item-actions";
        item.append(copy);
        if (
          annotation.text.length > 260 ||
          annotation.text.split("\n", 6).length > 5
        ) {
          const expand = document.createElement("button");
          expand.type = "button";
          expand.className = "text-button";
          expand.setAttribute("aria-expanded", "false");
          expand.textContent = "Read more";
          item.classList.add("brief-collapsed");
          expand.addEventListener("click", () => {
            const closed = item.classList.toggle("brief-collapsed");
            expand.setAttribute("aria-expanded", String(!closed));
            expand.textContent = closed ? "Read more" : "Show less";
          });
          actions.append(expand);
        }
        if (annotation.turnIds.length) {
          // A bookmark's label often holds only a clock. Show the linked
          // wording separately, without changing the saved item or its ID.
          if (kind === "bookmark") {
            const context = document.createElement("p");
            context.className = "brief-source";
            context.dataset.sourceId = annotation.turnIds[0];
            item.append(context);
          }
          const jump = document.createElement("button");
          jump.type = "button";
          jump.className = "text-button";
          jump.dataset.icon = "link2";
          jump.textContent = "Jump";
          jump.title = "Read the linked turn in the transcript";
          jump.addEventListener("click", () =>
            jumpToTurn(annotation.turnIds[0]),
          );
          actions.append(jump);
        } else if (kind === "bookmark") {
          const info = document.createElement("small");
          info.className = "brief-unlinked";
          info.textContent = "No linked remark";
          item.append(info);
        }
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "text-button";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => openAnnotationDialog(annotation));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "text-button danger";
        remove.textContent = "Remove";
        remove.addEventListener("click", () =>
          updateDocument("annotation:remove", {
            annotationId: annotation.id,
          }),
        );
        actions.append(edit, remove);
        item.append(actions);
        list.append(item);
      }
      section.append(title, list);
      if (annotations.length > BRIEF_PREVIEW_SIZE) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "text-button brief-more";
        const remaining = Math.max(0, annotations.length - limit);
        const next = Math.min(remaining, 12);
        more.textContent = remaining ? `Show ${next} more` : "Show fewer";
        if (focusedAction && kind === "action") nextFocus ??= more;
        more.setAttribute(
          "aria-label",
          `${more.textContent} ${heading.toLowerCase()}`,
        );
        more.addEventListener("click", () => {
          briefLimits.set(kind, remaining ? limit + next : BRIEF_PREVIEW_SIZE);
          renderBrief();
          const group = sections.querySelector(`[data-kind="${kind}"]`);
          const target = remaining
            ? group.querySelectorAll("li")[limit]
            : group;
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "nearest" });
        });
        section.append(more);
      }
      groups.push(section);
    }
    sections.replaceChildren(...groups);
    filter.replaceChildren(...choices);
    filter.hidden = groups.length < 2;
    filter.value =
      !filter.hidden && groups.some((group) => group.dataset.kind === previous)
        ? previous
        : "";
    const title = ui("brief-items-title");
    title.hidden = !filter.hidden;
    if (groups.length === 1) {
      const heading = groups[0].querySelector("h3");
      title.dataset.icon = heading.dataset.icon;
      title.replaceChildren(...Array.from(heading.childNodes));
      heading.remove();
    } else {
      delete title.dataset.icon;
      title.textContent = "Highlights";
    }
    ui("brief-help").hidden = Boolean(total);
    filterBriefItems();
    refreshBriefSources();
    if (nextFocus && !nextFocus.closest("[hidden]")) nextFocus.focus();
  }

  function createTurnElement(turn) {
    const item = document.createElement("li");
    item.className = "turn";
    item.dataset.turnId = turn.id;

    const select = document.createElement("input");
    select.type = "checkbox";
    select.className = "turn-select";
    select.addEventListener("click", (event) => {
      let affectedIds = [turn.id];
      if (event.shiftKey && selectionAnchorTurnId) {
        const anchorIndex = renderedTurnIds.indexOf(selectionAnchorTurnId);
        const currentIndex = renderedTurnIds.indexOf(turn.id);
        if (anchorIndex >= 0 && currentIndex >= 0) {
          const first = Math.min(anchorIndex, currentIndex);
          const last = Math.max(anchorIndex, currentIndex);
          affectedIds = renderedTurnIds.slice(first, last + 1);
        }
      }
      for (const id of affectedIds) {
        if (select.checked) selectedTurnIds.add(id);
        else selectedTurnIds.delete(id);
        const affected = turnElements.get(id)?.querySelector(".turn-select");
        if (affected) affected.checked = select.checked;
      }
      selectionAnchorTurnId = turn.id;
      renderSelection();
    });

    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");

    const body = document.createElement("div");
    body.className = "turn-body";
    const head = document.createElement("div");
    head.className = "turn-head";
    const name = document.createElement("span");
    name.className = "speaker-name";
    name.dir = "auto";
    const time = document.createElement("time");
    time.className = "turn-time";
    const ambiguous = document.createElement("span");
    ambiguous.className = "ambiguous-pill";
    ambiguous.textContent = "Needs attribution";
    const captured = document.createElement("span");
    captured.className = "turn-captured";
    captured.textContent = "Captured";
    captured.setAttribute("aria-hidden", "true");
    captured.hidden = true;
    const text = document.createElement("p");
    text.className = "turn-text";
    text.dir = "auto";
    const badges = document.createElement("div");
    badges.className = "turn-badges";
    const original = document.createElement("details");
    original.className = "turn-original";
    const originalSummary = document.createElement("summary");
    originalSummary.textContent = "Corrected · show original caption";
    const originalText = document.createElement("p");
    originalText.dir = "auto";
    original.append(originalSummary, originalText);
    head.append(name, time, ambiguous, captured);
    body.append(head, text, badges, original);
    item.append(select, avatar, body);
    turnElements.set(turn.id, item);
    return item;
  }

  function renderTurnBadges(item, turnId) {
    const badges = item.querySelector(".turn-badges");
    badges.replaceChildren();
    for (const annotation of turnView.annotations(transcript, turnId)) {
      const badge = document.createElement("span");
      badge.className = "turn-badge";
      badge.textContent =
        annotation.kind === "question"
          ? "Question"
          : annotation.kind[0].toUpperCase() + annotation.kind.slice(1);
      badges.append(badge);
    }
    badges.hidden = badges.childElementCount === 0;
  }

  function updateTurnElement(item, turn, grouped, origin, speaker) {
    const token = speakerToken(speaker.id);
    const resolved = turnView.resolve(transcript, turn);
    item.classList.toggle("grouped", grouped);
    item.setAttribute(
      "aria-label",
      `${speaker.displayName} at ${S.formatClock(turn.at - origin)}: ${resolved}${item === capturedItem ? " · captured" : ""}`,
    );
    const select = item.querySelector(".turn-select");
    select.checked = selectedTurnIds.has(turn.id);
    item.dataset.selected = String(select.checked);
    select.setAttribute("aria-label", `Select turn by ${speaker.displayName}`);
    select.title = "Shift-click another visible turn to select a range";
    const avatar = item.querySelector(".avatar");
    avatar.className = `avatar ${token}`;
    updateSpeakerIcon(avatar, speaker.kind);
    const name = item.querySelector(".speaker-name");
    name.textContent = speaker.displayName;
    name.style.color = `var(--${token})`;
    const time = item.querySelector(".turn-time");
    time.textContent = S.formatClock(turn.at - origin);
    time.dateTime = new Date(turn.at).toISOString();
    item.querySelector(".turn-text").textContent = resolved;
    livePanel?.decorate(item, turn.id);
    slides?.decorate(item, turn.id);
    item.querySelector(".ambiguous-pill").hidden = speaker.kind === "person";
    item.querySelector(".ambiguous-pill").textContent =
      speaker.kind === "unknown"
        ? "Needs attribution"
        : S.SPEAKER_KIND_LABELS[speaker.kind];
    renderTurnBadges(item, turn.id);
    const original = item.querySelector(".turn-original");
    original.hidden =
      resolved === turn.text || resolved === S.normalizeWhitespace(turn.text);
    original.querySelector("p").textContent = turn.text;
  }

  // Saving and saved change only the latest row's indicator. Never mark an
  // older row as captured while the user is reading a pinned window.
  function renderCapturedMarker() {
    const lastId = transcript?.captions.at(-1)?.id;
    const current =
      stickToLive &&
      !query.trim() &&
      !filterSpeakerId &&
      transcript?.captureStatus === "capturing" &&
      transcript.saveStatus === "saved"
        ? turnElements.get(lastId) || null
        : null;
    if (current === capturedItem) return;
    if (capturedItem) {
      capturedItem.querySelector(".turn-captured").hidden = true;
      capturedItem.setAttribute(
        "aria-label",
        capturedItem.getAttribute("aria-label").replace(/ · captured$/, ""),
      );
    }
    capturedItem = current;
    if (current) {
      current.querySelector(".turn-captured").hidden = false;
      current.setAttribute(
        "aria-label",
        `${current.getAttribute("aria-label")} · captured`,
      );
    }
  }

  function followLive() {
    followFrame = null;
    if (
      !stickToLive ||
      !transcript ||
      transcript.captureStatus === "ended" ||
      query.trim() ||
      filterSpeakerId ||
      currentView !== "transcript" ||
      vaultInterrupted ||
      vaultPreparing
    )
      return;
    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: "instant",
    });
    followedTop = window.scrollY;
  }

  function renderTranscript(incremental = false) {
    // A delayed caption toggle can resolve before the start request. Never
    // let a stale setup message imply that saved captions haven't arrived.
    if (
      waitingForCaptionId &&
      (transcript?.id !== waitingForCaptionId || transcript?.captions?.length)
    )
      dismissSuccess();
    if (currentView !== "transcript") return;
    const captions = transcript?.captions || [];
    const filtered = Boolean(query.trim() || filterSpeakerId);
    const matches = transcript
      ? turnView.select(transcript, query, filterSpeakerId)
      : captions;
    const liveTail =
      !!transcript &&
      transcript.captureStatus !== "ended" &&
      !filtered &&
      stickToLive;
    range = PanelState.turnRange(
      matches.length,
      transcriptVisibleLimit,
      transcriptWindowEnd,
      liveTail,
    );
    const { start: startIndex, end: endIndex } = range;
    if (liveTail || transcriptWindowEnd != null) transcriptWindowEnd = endIndex;
    const visible = matches.slice(startIndex, endIndex);
    renderedTurnIds = visible.map((turn) => turn.id);
    const origin = transcript?.startedAt || captions[0]?.at || Date.now();
    const visibleIds = new Set(renderedTurnIds);
    for (const [id, child] of turnElements) {
      if (!visibleIds.has(id)) {
        turnElements.delete(id);
        child.remove();
      }
    }
    let next = elements.transcript.firstElementChild;
    visible.forEach((turn, index) => {
      const previous = visible[index - 1];
      const grouped = Boolean(
        previous && previous.speakerId === turn.speakerId,
      );
      const item = turnElements.get(turn.id) || createTurnElement(turn);
      const painted = paintedRows.get(item);
      const speaker = speakerFor(turn);
      // A sparse update replaces the changed turn object. The adjacent row
      // may also need new grouping, including at a moving page boundary.
      if (
        !incremental ||
        painted?.turn !== turn ||
        painted.grouped !== grouped ||
        painted.speaker !== speaker
      ) {
        updateTurnElement(item, turn, grouped, origin, speaker);
        paintedRows.set(item, { turn, speaker, grouped });
      }
      // Re-appending stable rows loses keyboard focus and text selection.
      if (item !== next) elements.transcript.insertBefore(item, next);
      next = item.nextElementSibling;
    });
    renderCapturedMarker();

    const hasCaptions = captions.length > 0;
    elements["speaker-filter"].hidden = !filterSpeakerId;
    elements["speaker-filter-name"].textContent = filterSpeakerId
      ? `Speaker: ${transcript?.speakers.find((speaker) => speaker.id === filterSpeakerId)?.displayName || "Unavailable speaker"}`
      : "";
    elements.search.setAttribute(
      "aria-describedby",
      filterSpeakerId ? "speaker-filter-name search-result" : "search-result",
    );
    const awaitingConsent = waitingForConsent() && !hasCaptions;
    renderEmptyGuidance();
    const idle = !transcript && !readRecovery;
    ui("home").hidden = !idle;
    if (!idle) starterList();
    if (idle) renderHomeRecent();
    else clearHomeRecent();
    elements["transcript-tools"].hidden =
      awaitingConsent || idle || isManualNote(transcript);
    ui("open-note").hidden = !isManualNote(transcript);
    elements["transcript-scroll"].hidden = awaitingConsent || idle;
    elements.empty.hidden = hasCaptions || awaitingConsent;
    elements["no-results"].hidden =
      !hasCaptions || matches.length > 0 || !filtered;
    elements.transcript.hidden = !visible.length;
    elements["search-result"].textContent = filtered
      ? `${matches.length} of ${captions.length} turn${captions.length === 1 ? "" : "s"}`
      : `${captions.length} turn${captions.length === 1 ? "" : "s"}`;
    elements["transcript-window"].hidden = !range.before && !range.after;
    ui("turns-top").hidden = elements["transcript-window"].hidden;
    if (elements["transcript-window"].hidden && !ui("turn-locator").hidden)
      closeTurnLocator();
    const expand = range.capacity === TRANSCRIPT_PAGE_SIZE;
    ui("turns-continue").hidden = !range.after;
    if (range.before || range.after) {
      elements["transcript-window-status"].textContent =
        `${startIndex + 1}–${endIndex} of ${matches.length} matching turns shown`;
      const more = elements["load-more-turns"];
      more.hidden = !expand;
      const before = range.before > 0;
      if (expand)
        more.textContent = before
          ? `Load ${Math.min(TRANSCRIPT_PAGE_SIZE, range.before)} earlier`
          : `Show ${Math.min(TRANSCRIPT_PAGE_SIZE, range.after)} more`;
      ui("first-turns").hidden =
        range.before <= (expand ? TRANSCRIPT_PAGE_SIZE : range.capacity);
      ui("earlier-turns").hidden = !before || expand;
      ui("later-turns").hidden = !range.after || (expand && !before);
      ui("last-turns").hidden =
        range.after <=
        (expand && !before ? TRANSCRIPT_PAGE_SIZE : range.capacity);
      ui("turns-continue").textContent =
        `Next ${Math.min(range.after, range.capacity)} turns`;
    }
    renderJumpToLive();
    // Follow the newest turn only while the window is anchored to it. An ended
    // meeting opened from the Library starts at its first turn; scrolling to the
    // end of that first page a frame later would undo setView's scroll to top.
    if (followFrame !== null) cancelAnimationFrame(followFrame);
    followFrame = null;
    if (liveTail && visible.length) {
      // Sparse changes are already inside an animation frame. Following a
      // frame later lets each new batch push the bottom away from the scroll
      // position before the browser reports our previous scroll.
      if (incremental) followLive();
      else followFrame = requestAnimationFrame(followLive);
    }
    if (!incremental) renderSelection();
  }

  function mountExcerpt() {
    const dialog = ui("excerpt-dialog"),
      names = ui("excerpt-names"),
      times = ui("excerpt-times"),
      field = ui("excerpt-text"),
      copy = ui("excerpt-copy"),
      save = ui("excerpt-save"),
      status = ui("excerpt-status");
    const attempts = PanelState.createRequestGate();
    let snapshot = null,
      owner = "",
      original = "",
      rejected = false,
      busy = false;

    function clear() {
      if (!snapshot) return;
      attempts.invalidate();
      snapshot = null;
      owner = original = field.value = "";
      rejected = busy = names.checked = times.checked = false;
      ui("excerpt-no-names").hidden = ui("excerpt-no-times").hidden = true;
      ui("excerpt-count").textContent = status.textContent = "";
      if (dialog.open) dialog.close();
    }
    function current() {
      return (
        dialog.open &&
        canUsePanel() &&
        currentView === "transcript" &&
        transcript &&
        owner === PanelState.briefKey(transcript) &&
        snapshot?.matches(selectedTurnIds)
      );
    }
    function update(message = "") {
      if (!snapshot) return;
      // Reformatting a hand-edited preview could put a removed name back.
      const edited = rejected || field.value !== original;
      names.disabled = busy || edited || !snapshot.hasNames;
      times.disabled = busy || edited || !snapshot.hasTimes;
      field.readOnly = busy || !original;
      copy.disabled =
        rejected ||
        !original ||
        !field.value.trim() ||
        field.value.length > field.maxLength;
      save.disabled = busy || copy.disabled;
      copy.setAttribute("aria-disabled", String(busy || copy.disabled));
      const hint =
        message ||
        (edited
          ? "Undo your edits to change names or times. Closing discards your edits."
          : "Edit out names or details in the text. Your transcript stays unchanged.");
      if (status.textContent !== hint) status.textContent = hint;
    }
    function format() {
      if (busy || rejected || field.value !== original || !snapshot) return;
      const result = snapshot.format(names.checked, times.checked);
      field.value = result.text || "";
      original = field.value;
      field.setSelectionRange(0, 0);
      field.scrollTop = 0;
      update(result.error);
    }
    ui("copy-selected").addEventListener("click", () => {
      if (
        !canUsePanel() ||
        currentView !== "transcript" ||
        document.querySelector("dialog[open]")
      )
        return;
      clear();
      const captions = transcript?.captions || [];
      const origin = transcript?.startedAt || captions[0]?.at;
      const prepared = PanelState.prepareExcerpt(
        captions,
        selectedTurnIds,
        (turn) => {
          // Plain text imports share an artificial start. Never advertise it
          // as the time a remark was spoken, even in a combined archive.
          const untimed = S.isUntimedImport(turn);
          return {
            text: turnView.resolve(transcript, turn),
            name:
              turn.speakerId || turn.rawSpeakerLabel
                ? speakerFor(turn).displayName
                : "",
            time:
              !untimed && Number.isFinite(turn.at - origin)
                ? S.formatClock(turn.at - origin)
                : "",
          };
        },
        field.maxLength,
      );
      if (prepared.error) return announce(prepared.error, true);
      snapshot = prepared;
      owner = PanelState.briefKey(transcript);
      ui("excerpt-no-names").hidden = snapshot.hasNames;
      ui("excerpt-no-times").hidden = snapshot.hasTimes;
      ui("excerpt-count").textContent =
        "Plain text · " +
        snapshot.count +
        (snapshot.count === 1 ? " selected turn" : " selected turns") +
        (snapshot.gaps ? " · […] marks skipped turns" : "");
      format();
      openDialog(dialog);
    });
    names.addEventListener("change", format);
    times.addEventListener("change", format);
    // A rejected replacement may have been a redaction. Keep the selection
    // for a retry, but never offer the unchanged text as a successful edit.
    field.addEventListener("minutes:paste-rejected", () => {
      rejected = true;
      update("Edit the preview or reopen it before copying or saving.");
    });
    field.addEventListener("input", () => {
      rejected = false;
      update();
    });
    ui("excerpt-close").addEventListener("click", clear);
    dialog.addEventListener("close", () => {
      if (!dialog.open) clear();
    });
    save.addEventListener("click", (event) => {
      if (!event.isTrusted || save.disabled || !current()) return;
      try {
        downloadBlob(field.value, "excerpt.txt", "text/plain;charset=utf-8");
        update("Download requested. Check your downloads for excerpt.txt.");
      } catch {
        update("Couldn’t start the download. Try again or copy the text.");
      }
    });
    copy.addEventListener("click", async (event) => {
      if (!event.isTrusted || busy || copy.disabled || !current()) return;
      const fresh = attempts.begin();
      busy = true;
      update("Copying…");
      try {
        // A denied clipboard write must not trigger a hidden fallback. Keep the
        // reviewed text selected for a manual copy, only in this same preview.
        await navigator.clipboard.writeText(field.value);
      } catch {
        if (!fresh() || !current()) return;
        busy = false;
        update(
          "Clipboard unavailable. Press Ctrl+C or ⌘C to copy the selected text.",
        );
        field.focus();
        field.select();
        return;
      }
      if (!fresh() || !current()) return;
      busy = false;
      update("Copied to your clipboard. Closing discards this preview.");
    });
    return {
      clear,
      reconcile() {
        if (snapshot && !current()) clear();
      },
    };
  }

  function renderSelection() {
    if (selectedTurnIds.size) {
      const validIds = new Set(
        (transcript?.captions || []).map((turn) => turn.id),
      );
      for (const id of selectedTurnIds)
        if (!validIds.has(id)) selectedTurnIds.delete(id);
    }
    excerpt.reconcile();
    for (const [id, item] of turnElements)
      item.dataset.selected = String(selectedTurnIds.has(id));
    const count = selectedTurnIds.size;
    elements["selection-bar"].hidden = count === 0;
    elements.transcript.classList.toggle("with-selection", count > 0);
    elements["selection-count"].textContent =
      `${count} turn${count === 1 ? "" : "s"} selected`;
    elements["correct-selected"].disabled = count !== 1;
    elements["assignment-form"].hidden = count === 0;
    elements["assignment-count"].textContent =
      `${count} selected turn${count === 1 ? "" : "s"}`;
    const people = (transcript?.speakers || []).filter(
      (speaker) => speaker.kind === "person",
    );
    const selected = elements["assignment-speaker"].value;
    elements["assignment-speaker"].replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = people.length
      ? "Choose a person"
      : "No resolved people yet";
    elements["assignment-speaker"].append(placeholder);
    people.forEach((speaker) => {
      const option = document.createElement("option");
      option.value = speaker.id;
      option.textContent = speaker.displayName;
      elements["assignment-speaker"].append(option);
    });
    if (people.some((speaker) => speaker.id === selected))
      elements["assignment-speaker"].value = selected;
  }

  function countTurn(stats, turn, direction) {
    const current = stats.get(turn.speakerId) || { turns: 0, words: 0 };
    current.turns += direction;
    current.words +=
      direction * S.wordCount(turnView.resolve(transcript, turn));
    stats.set(turn.speakerId, current);
  }

  function statsBySpeaker() {
    if (!transcript) return new Map();
    let stats = speakerStats.get(transcript);
    if (!stats) {
      stats = new Map();
      for (const turn of transcript.captions) countTurn(stats, turn, 1);
      speakerStats.set(transcript, stats);
    }
    return stats;
  }

  function makeLabelList(labels) {
    const list = document.createElement("ul");
    list.className = "raw-labels";
    labels.forEach((label) => {
      const item = document.createElement("li");
      item.textContent = label;
      list.append(item);
    });
    return list;
  }

  const peopleSearch = ui("people-search");
  const unknownFilter = ui("people-unknown");
  function filterPeople() {
    const query = peopleSearch.value.trim().toLocaleLowerCase();
    const unknownOnly = unknownFilter.getAttribute("aria-pressed") === "true";
    let matches = 0;
    let edits = 0;
    for (const { card, matchesQuery } of peopleCards.values()) {
      const match =
        (!unknownOnly || card.dataset.kind === "unknown") &&
        (!query || matchesQuery(query));
      // A filter must never strand the save or discard controls for a draft.
      const pending = card.hasAttribute("data-pending");
      if (match) matches++;
      else if (pending) edits++;
      card.hidden = !match && !pending;
    }
    const result = matches
      ? `${matches} of ${peopleCards.size} shown`
      : "No matching speakers";
    const feedback =
      query || unknownOnly
        ? result + (edits ? " · Unsaved edits also shown" : "")
        : "";
    if (ui("people-results").textContent !== feedback)
      ui("people-results").textContent = feedback;
  }
  peopleSearch.addEventListener("input", filterPeople);
  unknownFilter.addEventListener("click", () => {
    unknownFilter.setAttribute(
      "aria-pressed",
      String(unknownFilter.getAttribute("aria-pressed") !== "true"),
    );
    filterPeople();
  });

  function renderPeople(metricsOnly = false) {
    const sessionId = transcript?.id || null;
    if (peopleSessionId !== sessionId) {
      elements["people-list"].replaceChildren();
      peopleCards.clear();
      peopleSessionId = sessionId;
      peopleSearch.value = "";
      unknownFilter.setAttribute("aria-pressed", "false");
    }
    const speakers = transcript?.speakers || [];
    if (!metricsOnly) {
      const ids = new Set(speakers.map((speaker) => speaker.id));
      for (const [id, entry] of peopleCards) {
        if (!ids.has(id)) {
          entry.card.remove();
          peopleCards.delete(id);
        }
      }
      const unknown = speakers.filter((s) => s.kind === "unknown").length;
      unknownFilter.hidden = !unknown;
      unknownFilter.textContent = `${unknown} unknown`;
      if (!unknown) unknownFilter.setAttribute("aria-pressed", "false");
      ui("people-tools").hidden = !speakers.length;
      ui("people-note").hidden = !speakers.length;
    }
    const stats = statsBySpeaker();
    const turnCount = transcript?.captions.length || 0;
    const countText = `${speakers.length} speaker${speakers.length === 1 ? "" : "s"} · ${turnCount} turn${turnCount === 1 ? "" : "s"}`;
    if (ui("people-count").textContent !== countText)
      ui("people-count").textContent = countText;
    const unassigned = stats.get(undefined)?.turns || 0;
    const notice = ui("people-unassigned");
    notice.hidden = !unassigned || !speakers.length;
    if (!notice.hidden) {
      const message = `${unassigned} turn${unassigned === 1 ? " has" : "s have"} no speaker. Select those turns in Transcript and choose Assign speaker.`;
      if (notice.textContent !== message) notice.textContent = message;
    }
    const personWordTotal = speakers
      .filter((speaker) => speaker.kind === "person")
      .reduce(
        (total, speaker) => total + (stats.get(speaker.id)?.words || 0),
        0,
      );
    if (!speakers.length) {
      elements["people-list"].replaceChildren();
      const empty = document.createElement("div");
      empty.className = "empty-state compact";
      const heading = document.createElement("h2");
      heading.textContent = turnCount ? "No speaker labels" : "No speakers yet";
      const copy = document.createElement("p");
      copy.textContent = turnCount
        ? "Select turns in Transcript and choose Assign speaker to add a name."
        : "Speakers appear here when a transcript includes names.";
      empty.append(heading, copy);
      elements["people-list"].append(empty);
      return;
    }
    elements["people-list"].querySelector(".empty-state")?.remove();

    const labelledSpeakers = metricsOnly
      ? 0
      : speakers.filter((s) => s.rawLabels.length).length;
    speakers.forEach((speaker) => {
      const metric = stats.get(speaker.id) || { turns: 0, words: 0 };
      const existing = peopleCards.get(speaker.id);
      if (existing) {
        existing.update(
          speaker,
          metric,
          personWordTotal,
          labelledSpeakers,
          metricsOnly,
        );
        return;
      }
      const draftKey = JSON.stringify([sessionId, speaker.id]);
      const card = document.createElement("article");
      card.className = "person-card";
      const avatar = document.createElement("span");
      avatar.className = `avatar ${speakerToken(speaker.id)}`;
      avatar.setAttribute("aria-hidden", "true");
      const saved = document.createElement("p");
      saved.className = "person-saved";
      const name = document.createElement("bdi");
      name.className = "person-name";
      name.dir = "auto";
      const kind = document.createElement("span");
      kind.className = "person-kind";
      saved.append("Saved as ", name, " · ", kind);
      const activity = document.createElement("div");
      activity.className = "person-activity";
      const meta = document.createElement("span");
      meta.className = "person-meta";
      const share = document.createElement("span");
      share.className = "person-share";
      share.title = "Word share counts only speakers marked Person.";
      share.setAttribute("aria-describedby", "people-note");
      const bar = document.createElement("span");
      bar.className = "person-meter";
      bar.setAttribute("aria-hidden", "true");
      activity.append(meta, bar, share);
      const originals = document.createElement("div");
      originals.className = "person-originals";
      const labelsHeading = document.createElement("span");
      const labels = makeLabelList([]);
      originals.append(labelsHeading, labels);

      const form = document.createElement("form");
      form.className = "identity-form";
      const displayLabel = document.createElement("label");
      displayLabel.className = "person-display";
      displayLabel.dataset.icon = "pen-line";
      const displayCaption = document.createElement("span");
      displayCaption.className = "sr-only";
      displayCaption.textContent = "Display name";
      const displayInput = document.createElement("input");
      displayInput.name = "displayName";
      displayInput.autocomplete = "off";
      displayInput.dir = "auto";
      displayInput.title = "Edit display name";
      displayInput.value = speaker.displayName;
      let exactDisplayName = speaker.displayName;
      displayInput.required = true;
      displayInput.placeholder = "Person, room, or team name";
      displayLabel.append(displayCaption, displayInput);
      const kindLabel = document.createElement("label");
      kindLabel.className = "person-source";
      const kindCaption = document.createElement("span");
      kindCaption.className = "sr-only";
      kindCaption.textContent = "Speaker source";
      const kindSelect = document.createElement("select");
      kindSelect.name = "kind";
      kindSelect.title = "Speaker source";
      kindSelect.setAttribute("aria-describedby", "people-note");
      S.SPEAKER_KINDS.forEach((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = S.SPEAKER_KIND_LABELS[value];
        option.selected = value === speaker.kind;
        kindSelect.append(option);
      });
      kindLabel.append(kindCaption, kindSelect);

      const mergeDetails = document.createElement("details");
      mergeDetails.className = "identity-merge";
      const mergeHeading = document.createElement("summary");
      mergeHeading.textContent = "Merge labels";
      const mergeHelp = document.createElement("p");
      mergeHelp.className = "person-meta";
      mergeHelp.textContent =
        "Select only labels for this same speaker. Saving will assign every turn with a selected label to this name.";
      const mergeOptions = document.createElement("div");
      mergeOptions.className = "merge-options";
      mergeDetails.append(mergeHeading, mergeHelp, mergeOptions);
      const actions = document.createElement("div");
      actions.className = "form-actions";
      const save = document.createElement("button");
      save.type = "submit";
      save.className = "button button-primary";
      save.textContent = "Save identity";
      const discard = document.createElement("button");
      discard.type = "button";
      discard.className = "button button-quiet identity-discard";
      discard.textContent = "Discard edits";
      const draftStatus = document.createElement("p");
      draftStatus.className = "person-meta identity-draft-status";
      draftStatus.setAttribute("role", "status");
      let reverting = false;
      const renderDraftControls = () => {
        const pending = Boolean(identityDrafts.snapshot(draftKey));
        card.toggleAttribute("data-pending", pending);
        actions.hidden = !pending && !save.disabled;
        discard.hidden = !pending;
        discard.disabled = save.disabled;
        const text = reverting
          ? "Checking the current saved identity…"
          : save.disabled
            ? "Saving identity…"
            : pending
              ? "Unsaved changes · This meeting only"
              : "";
        if (draftStatus.textContent !== text) draftStatus.textContent = text;
      };
      discard.addEventListener("click", async () => {
        if (save.disabled || transcript?.id !== sessionId) return;
        const expected = identityDrafts.snapshot(draftKey);
        if (!expected) return;
        reverting = true;
        save.disabled = true;
        renderDraftControls();
        try {
          // Reconcile the saved version before discarding; an earlier unknown
          // save result must not be represented as an undo of a durable write.
          const latest = await fetchDocument(sessionId);
          if (transcript?.id !== sessionId) return;
          if (!identityDrafts.discard(draftKey, expected)) {
            announce(
              "Newer identity edits were kept. Review them before discarding.",
              true,
            );
            return;
          }
          // Refresh saved values without changing the reader's turn selection,
          // or replacing a newer revision delivered while this read was pending.
          transcript = PanelState.newestDocument(transcript, latest);
          renderAll();
          if (currentView === "people" && displayInput.isConnected)
            (card.hidden ? peopleSearch : displayInput).focus();
          announce(
            "Identity form reset to the current saved values. Other drafts are unchanged.",
          );
        } catch {
          announce(
            "Could not check the saved identity. Your edits are still here; try again.",
            true,
          );
        } finally {
          reverting = false;
          save.disabled = false;
          renderDraftControls();
        }
      });
      const filter = document.createElement("button");
      filter.type = "button";
      filter.className = "text-button person-turns";
      filter.addEventListener("click", () => {
        filterSpeakerId = filterSpeakerId === speaker.id ? null : speaker.id;
        transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
        transcriptWindowEnd = null;
        stickToLive = false;
        setView("transcript");
        elements.search.focus({ preventScroll: true });
      });
      actions.append(save, discard);
      const controls = document.createElement("div");
      controls.className = "person-controls";
      controls.append(kindLabel, mergeDetails);
      form.append(
        avatar,
        displayLabel,
        activity,
        controls,
        saved,
        originals,
        draftStatus,
        actions,
        filter,
      );
      const readForm = () => ({
        displayName: PanelState.singleLineEditValue(
          displayInput.value,
          exactDisplayName,
        ),
        kind: kindSelect.value,
        rawLabels: new FormData(form).getAll("rawLabel").map(String),
      });
      const showMergeCount = (count) => {
        const title = count ? `Merge labels (${count})` : "Merge labels";
        if (mergeHeading.textContent !== title)
          mergeHeading.textContent = title;
      };
      const editDraft = () => {
        const values = readForm();
        identityDrafts.edit(draftKey, JSON.stringify(values));
        showMergeCount(values.rawLabels.length);
        renderDraftControls();
      };
      form.addEventListener("input", editDraft);
      form.addEventListener("change", editDraft);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (save.disabled || transcript?.id !== sessionId) return;
        if (!displayInput.value.trim()) {
          announce("Enter a display name.", true);
          displayInput.focus();
          return;
        }
        editDraft();
        const submitted = identityDrafts.snapshot(draftKey);
        const data = readForm();
        if (data.rawLabels.length) {
          // Merging every label can remove the source row and strand its draft.
          const selected = new Set(data.rawLabels);
          const pendingSource = transcript.speakers.find(
            (other) =>
              other.id !== speaker.id &&
              other.rawLabels.length &&
              other.rawLabels.every((label) => selected.has(label)) &&
              identityDrafts.snapshot(JSON.stringify([sessionId, other.id])),
          );
          if (pendingSource) {
            announce(
              "Save or discard the other speaker’s edits before merging these labels.",
              true,
            );
            peopleCards.get(pendingSource.id)?.displayInput.focus();
            return;
          }
        }
        const returnFocus = document.activeElement === save;
        save.disabled = true;
        renderDraftControls();
        try {
          const response = await request("speaker:merge-labels", {
            sessionId,
            expectedRevision: transcript.revision,
            expectedStartedAt: transcript.startedAt,
            speakerId: speaker.id,
            ...data,
          });
          identityDrafts.accept(draftKey, submitted);
          if (!identityDrafts.snapshot(draftKey)) mergeDetails.open = false;
          if (transcript?.id === sessionId)
            applyDocument(response.data.document);
          if (
            returnFocus &&
            currentView === "people" &&
            displayInput.isConnected &&
            document.activeElement === document.body
          )
            (card.hidden ? peopleSearch : displayInput).focus();
          announce("Speaker identity saved.");
        } catch (error) {
          if (
            error.code === "revision-conflict" &&
            transcript?.id === sessionId
          ) {
            await loadSession(sessionId);
            announce(
              "New captions arrived. Your edits are kept; select Save identity again.",
              true,
            );
          }
        } finally {
          save.disabled = false;
          renderDraftControls();
        }
      });

      card.append(form);
      // Build choices for an open merge or a restored selection only. A large
      // import can contain hundreds of labels, each available to other rows.
      const syncMergeOptions = (selected) => {
        const available = new Set(
          transcript.speakers
            .filter((other) => other.id !== speaker.id)
            .flatMap((other) => other.rawLabels),
        );
        const inputs = new Map();
        const options = mergeOptions.querySelectorAll("input");
        for (const input of Array.from(options)) {
          if (!available.has(input.value)) input.parentElement.remove();
          else inputs.set(input.value, input);
        }
        const checked = new Set(selected);
        for (const label of available) {
          let checkbox = inputs.get(label);
          if (!checkbox) {
            const optionLabel = document.createElement("label");
            optionLabel.className = "merge-option";
            checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.name = "rawLabel";
            checkbox.value = label;
            optionLabel.append(checkbox, document.createTextNode(label));
            mergeOptions.append(optionLabel);
          }
          checkbox.checked = checked.has(label);
        }
      };
      mergeHeading.addEventListener("click", () => {
        if (!mergeDetails.open && transcript?.id === sessionId)
          syncMergeOptions(readForm().rawLabels);
      });
      let searchText = "";
      const update = (
        current,
        currentMetric,
        total,
        labelCount,
        countsOnly = false,
      ) => {
        const { turns, words } = currentMetric;
        const totals = `${turns} turn${turns === 1 ? "" : "s"} · ${words} word${words === 1 ? "" : "s"}`;
        if (meta.textContent !== totals) meta.textContent = totals;
        const percent = total ? Math.round((words / total) * 100) : 0;
        const portion =
          current.kind === "person" ? `${percent}% of words` : "Not counted";
        if (share.textContent !== portion) {
          share.textContent = portion;
          bar.hidden = current.kind !== "person";
          bar.style.setProperty("--share", `${percent}%`);
        }
        if (countsOnly) return;
        card.dataset.kind = current.kind;
        card.setAttribute("aria-label", current.displayName);
        updateSpeakerIcon(avatar, current.kind);
        name.textContent = current.displayName;
        kind.textContent = S.SPEAKER_KIND_LABELS[current.kind];
        searchText = [
          current.displayName,
          kind.textContent,
          ...current.rawLabels,
        ]
          .join("\n")
          .toLocaleLowerCase();
        const draft = JSON.parse(
          identityDrafts.value(
            draftKey,
            JSON.stringify({
              displayName: current.displayName,
              kind: current.kind,
              rawLabels: [],
            }),
          ),
        );
        exactDisplayName = draft.displayName;
        if (displayInput.value !== draft.displayName)
          displayInput.value = draft.displayName;
        if (kindSelect.value !== draft.kind) kindSelect.value = draft.kind;
        const raw = makeLabelList(current.rawLabels);
        labels.replaceChildren(...Array.from(raw.childNodes));
        const labelLength = current.rawLabels.length;
        originals.hidden = !labelLength;
        labelsHeading.textContent =
          labelLength === 1 ? "Original label" : "Original labels";
        originals.classList.toggle(
          "same-name",
          labelLength === 1 && current.rawLabels[0] === current.displayName,
        );
        saved.classList.toggle("long-name", current.displayName.length > 18);
        mergeDetails.hidden = labelCount <= (labelLength ? 1 : 0);
        if (mergeDetails.open || draft.rawLabels.length) {
          syncMergeOptions(draft.rawLabels);
          showMergeCount(readForm().rawLabels.length);
        } else {
          mergeOptions.replaceChildren();
          showMergeCount(0);
        }
        filter.textContent =
          filterSpeakerId === current.id
            ? "Clear transcript filter"
            : "Show turns";
        renderDraftControls();
      };
      peopleCards.set(speaker.id, {
        card,
        displayInput,
        update,
        matchesQuery: (query) => searchText.includes(query),
      });
      update(speaker, metric, personWordTotal, labelledSpeakers);
      elements["people-list"].append(card);
    });
    if (!metricsOnly) filterPeople();
  }

  function renderGlossary() {
    elements["glossary-list"].replaceChildren();
    for (const entry of transcript?.glossary || []) {
      const item = document.createElement("div");
      item.className = "glossary-item";
      const copy = document.createElement("p");
      copy.textContent = `${entry.term} → ${entry.replacement}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "text-button danger";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove glossary entry ${entry.term}`);
      remove.addEventListener("click", () =>
        updateDocument("glossary:remove", { glossaryId: entry.id }),
      );
      item.append(copy, remove);
      elements["glossary-list"].append(item);
    }
    elements["glossary-form"].querySelector("button").disabled = !transcript;
  }

  // Only the lightweight index is available here. A combined archive can
  // span unrelated dates, so its elapsed time would be misleading.
  function meetingDuration(meeting) {
    if (
      meeting.provenance?.kind === "combined" ||
      !Number.isFinite(meeting.startedAt) ||
      !Number.isFinite(meeting.endedAt)
    )
      return "";
    const minutes = Math.floor((meeting.endedAt - meeting.startedAt) / 60_000);
    if (minutes < 1) return "";
    if (minutes < 60) return `${minutes} min`;
    const remainder = minutes % 60;
    return `${Math.floor(minutes / 60)} hr${remainder ? ` ${remainder} min` : ""}`;
  }

  function matchesMeetingContent(meeting, filter) {
    if (filter === "all") return true;
    if (meeting.storageIssue) return false;
    if (filter === "transcript") return meeting.captionCount > 0;
    if (filter === "notes") return isManualNote(meeting);
    if (filter === "brief")
      return (
        meeting.hasBrief || meeting.annotationCount > 0 || isManualNote(meeting)
      );
    if (filter === "combined") return meeting.provenance?.kind === "combined";
    if (filter === "empty")
      return (
        meeting.captureStatus === "ended" &&
        meeting.captionCount === 0 &&
        !isManualNote(meeting)
      );
    return true;
  }

  // Use only titles and counts already in the vault index. Opening Home
  // must neither read old transcripts nor keep a second cache of their text.
  let recentSignature = "";
  function clearHomeRecent() {
    if (!recentSignature) return;
    recentSignature = "";
    ui("home-recent").hidden = true;
    ui("home-recent-items").replaceChildren();
  }

  async function openFromLibrary(id, draftKey = "") {
    if (!(await loadSession(id)) || transcript?.id !== id || !canUsePanel())
      return false;
    const note =
      isManualNote(transcript) ||
      (!!draftKey &&
        PanelState.briefKey(transcript) === draftKey &&
        !!drafts.snapshot(draftKey));
    setView(note ? "brief" : "transcript");
    const target = note ? elements["brief-overview"] : elements.search;
    (target.closest("[hidden]") ? ui("transcript-tab") : target).focus({
      preventScroll: true,
    });
    return true;
  }

  function renderHomeRecent() {
    if (libraryUnavailable || vaultInterrupted || vaultPreparing) {
      clearHomeRecent();
      return;
    }
    const recent = PanelState.sortMeetingSummaries(
      meetings.filter(
        (m) =>
          m.captureStatus === "ended" &&
          !m.storageIssue &&
          m.saveStatus === "saved" &&
          (m.captionCount || m.hasBrief || isManualNote(m)),
      ),
      "newest",
    ).slice(0, 2);
    if (!recent.length) {
      clearHomeRecent();
      return;
    }
    // Check just the two displayed items. The signature and DOM contain
    // only draft status, never the text or a copy of the editor snapshot.
    const draftKeys = recent.map((meeting) => {
      const key = PanelState.briefKey(meeting);
      return drafts.snapshot(key)?.source ? key : "";
    });
    const signature = JSON.stringify(
      recent.map((m, index) => [
        m.id,
        m.revision,
        m.title,
        m.startedAt,
        draftKeys[index],
      ]),
    );
    if (signature === recentSignature) return;
    recentSignature = signature;
    const list = ui("home-recent-items");
    const date = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const buttons = recent.map((m, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.recentId = m.id;
      button.dataset.icon = isManualNote(m)
        ? "notebook-pen"
        : "message-square-text";
      const text = document.createElement("span");
      const title = document.createElement("bdi");
      title.textContent = m.title;
      title.title = m.title;
      const meta = document.createElement("small");
      meta.textContent =
        (isManualNote(m) ? "Written note" : "Meeting") +
        " · " +
        date.format(PanelState.meetingActivityAt(m));
      text.append(title, meta);
      const draftKey = draftKeys[index];
      if (draftKey) {
        const notice = document.createElement("small");
        notice.className = "home-draft-state";
        notice.textContent = "Unsaved edits · Only in this window";
        text.append(notice);
      }
      button.append(text);
      button.addEventListener(
        "click",
        () => void openFromLibrary(m.id, draftKey),
      );
      return button;
    });
    list.replaceChildren(...buttons);
    ui("home-recent").hidden = false;
  }

  function renderMeetings() {
    // These controls live outside the archive view and must reflect errors
    // and diagnostics even when the cards themselves are not being rendered.
    elements["diagnostics-output"].textContent = diagnostics
      ? JSON.stringify(diagnostics, null, 2)
      : "Open the active Teams meeting to collect selector diagnostics.";
    elements["copy-diagnostics"].disabled = !diagnostics;
    renderRecovery();
    if (currentView === "transcript" && !transcript && !readRecovery)
      renderHomeRecent();
    if (currentView !== "meetings") return;
    // The private viewed-document stream can be newer than an index read that
    // started before its delta. Derive its summary without another storage read.
    if (transcript) {
      const meeting = meetings.find((item) => item.id === transcript.id);
      if (
        meeting &&
        meeting.startedAt === transcript.startedAt &&
        !meeting.storageIssue &&
        meeting.revision <= transcript.revision
      ) {
        Object.assign(meeting, {
          title: transcript.title,
          revision: transcript.revision,
          captureStatus: transcript.captureStatus,
          saveStatus: transcript.saveStatus,
          updatedAt: transcript.updatedAt,
          endedAt: transcript.endedAt,
          captionCount: transcript.captions.length,
          speakerNames: transcript.speakers
            .map((speaker) => S.normalizeWhitespace(speaker.displayName))
            .filter(Boolean),
          interruptionCount: S.interruptionCount(transcript),
          annotationCount: transcript.annotations?.length || 0,
          hasBrief: Boolean(transcript.meetingBrief?.overview),
        });
        if (
          !archiveSearchFailed &&
          archiveQuery &&
          archiveMatchIds instanceof Set
        ) {
          if (archiveFilter.test(transcript, archiveQuery))
            archiveMatchIds.add(meeting.id);
          else archiveMatchIds.delete(meeting.id);
        }
      }
    }
    elements["storage-usage"].textContent = libraryUnavailable
      ? "Local storage could not be read · retry above"
      : formatBytes(storageBytes);
    const list = elements["meetings-list"];
    const focused = document.activeElement;
    const focusedInList = list.contains(focused);
    const visibleCards = [];
    const selectedSpeaker = elements["archive-speaker"].value;
    const meetingById = new Map(
      meetings.map((meeting) => [meeting.id, meeting]),
    );
    for (const id of meetingCards.keys()) {
      if (!meetingById.has(id)) meetingCards.delete(id);
    }
    for (const sessionId of selectedMeetingIds) {
      if (
        meetingById.get(sessionId)?.captureStatus !== "ended" ||
        meetingById.get(sessionId)?.storageIssue
      ) {
        selectedMeetingIds.delete(sessionId);
      }
    }
    const speakerNames = [
      ...new Set(meetings.flatMap((meeting) => meeting.speakerNames || [])),
    ].sort((a, b) => a.localeCompare(b));
    if (
      JSON.stringify(
        Array.from(
          elements["archive-speaker"].options,
          (option) => option.value,
        ),
      ) !== JSON.stringify(["", ...speakerNames])
    ) {
      elements["archive-speaker"].replaceChildren();
      const everySpeaker = document.createElement("option");
      everySpeaker.value = "";
      everySpeaker.textContent = "Every speaker";
      elements["archive-speaker"].append(everySpeaker);
      for (const speakerName of speakerNames) {
        const option = document.createElement("option");
        option.value = speakerName;
        option.textContent = speakerName;
        elements["archive-speaker"].append(option);
      }
      if (speakerNames.includes(selectedSpeaker)) {
        elements["archive-speaker"].value = selectedSpeaker;
      }
    }

    const statusFilter = elements["archive-status"].value;
    for (const raw of ui("archive-shortcuts").children) {
      const on = String(raw.dataset.filter === statusFilter);
      if (raw.getAttribute("aria-pressed") !== on)
        raw.setAttribute("aria-pressed", on);
    }
    const dateFilter = elements["archive-date"].value;
    const speakerFilter = elements["archive-speaker"].value;
    const contentFilter = elements["archive-content"].value;
    const writing = contentFilter === "notes";
    if (!writing || transcript) noteCollection = false;
    reflectLibrary();
    const noteAction = ui("meetings-note");
    noteAction.classList.toggle("button-primary", writing);
    noteAction.classList.toggle("button-quiet", !writing);
    elements["new-meeting"].classList.toggle("button-primary", !writing);
    elements["new-meeting"].classList.toggle("button-quiet", writing);
    const clearContent = ui("archive-clear-content");
    clearContent.hidden = contentFilter === "all";
    if (!clearContent.hidden) {
      const label = elements["archive-content"].selectedOptions[0].textContent;
      if (clearContent.textContent !== label) {
        clearContent.textContent = label;
        clearContent.setAttribute("aria-label", "Clear filter · " + label);
      }
    }
    const filterCount = [
      statusFilter !== "all",
      Boolean(speakerFilter),
      Boolean(dateFilter),
      contentFilter !== "all",
    ].filter(Boolean).length;
    elements["archive-filter-count"].textContent = filterCount
      ? `(${filterCount} active)`
      : "";
    let visibleMeetings = meetings.filter((meeting) => {
      if (!matchesMeetingContent(meeting, contentFilter)) return false;
      if (
        archiveQuery &&
        archiveMatchIds instanceof Set &&
        !archiveMatchIds.has(meeting.id)
      ) {
        return false;
      }
      if (
        speakerFilter &&
        !(meeting.speakerNames || []).includes(speakerFilter)
      ) {
        return false;
      }
      if (dateFilter) {
        const localDate = localIsoDate(meeting.startedAt);
        if (localDate !== dateFilter) return false;
      }
      if (statusFilter === "ended" && meeting.captureStatus !== "ended") {
        return false;
      }
      if (statusFilter === "active" && meeting.captureStatus === "ended") {
        return false;
      }
      if (
        statusFilter === "attention" &&
        meeting.saveStatus !== "error" &&
        !meeting.interruptionCount
      ) {
        return false;
      }
      return true;
    });
    const sort = elements["archive-sort"].value;
    const sortLabel = ui("archive-sort-label");
    const order = elements["archive-sort"].selectedOptions[0].label;
    if (sortLabel.textContent !== order) sortLabel.textContent = order;
    visibleMeetings = PanelState.sortMeetingSummaries(visibleMeetings, sort);
    const notesOnly = contentFilter === "notes";
    const withNotes = notesOnly || meetings.some(isManualNote);
    const unit =
      notesOnly || (withNotes && meetings.every(isManualNote))
        ? "note"
        : withNotes
          ? "item"
          : "meeting";
    const total = notesOnly
      ? meetings.reduce((n, m) => n + Number(!!isManualNote(m)), 0)
      : meetings.length;
    let resultText = archiveQuery
      ? `${visibleMeetings.length} ${unit}${visibleMeetings.length === 1 ? "" : "s"} match “${archiveQuery}”`
      : `${visibleMeetings.length} of ${total} ${unit}${total === 1 ? "" : "s"}`;
    if (libraryUnavailable)
      resultText = "Meeting list could not be refreshed. Retry above.";
    else if (archiveSearchPending) resultText = "Searching notes and meetings…";
    else if (archiveSearchPaused)
      resultText = "Search paused to keep capture responsive.";
    else if (archiveSearchFailed)
      resultText = "Search stopped before all meetings could be checked.";
    else if (archiveQuery && archiveUnavailableCount)
      resultText += ` · Search incomplete: ${archiveUnavailableCount} meeting${archiveUnavailableCount === 1 ? "" : "s"} could not be read`;
    ui("archive-retry").hidden =
      !archiveSearchFailed || archiveSearchPending || libraryUnavailable;
    if (elements["archive-result"].textContent !== resultText)
      elements["archive-result"].textContent = resultText;
    renderMeetingSelection();

    if (!visibleMeetings.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state compact";
      const heading = document.createElement("h2");
      heading.textContent =
        notesOnly && !total
          ? "No written notes yet"
          : meetings.length
            ? "No matches"
            : "Your library is empty";
      const copy = document.createElement("p");
      copy.textContent =
        notesOnly && !total
          ? "Choose New note to write your first one."
          : meetings.length
            ? "Clear a search or filter to see more."
            : "Write a note or import a transcript. Finished meetings also appear here.";
      if (libraryUnavailable || archiveSearchFailed) {
        heading.textContent = "The Library could not be checked";
        copy.textContent =
          "Your search is still here. Retry or clear the search to browse your meetings.";
        if (libraryUnavailable)
          copy.textContent =
            "Keep this browser profile and retry loading your library.";
        else if (archiveSearchPaused) {
          heading.textContent = "Your search is still here";
          copy.textContent =
            "Retry when captions catch up, or clear the search to browse your meetings.";
        }
      }
      empty.append(heading, copy);
      visibleCards.push(empty);
    }
    const dateFormat = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    visibleMeetings.forEach((meeting) => {
      const combinedSourceIds =
        meeting.provenance?.kind === "combined"
          ? [...new Set(meeting.provenance.sourceSessionIds || [])]
          : [];
      const existingCombinedSourceIds = combinedSourceIds.filter((id) =>
        meetingById.has(id),
      );
      const structure = JSON.stringify([
        meeting.startedAt,
        isManualNote(meeting),
        meeting.storageIssue || null,
        combinedSourceIds,
        existingCombinedSourceIds.map((id) => [
          id,
          meetingById.get(id)?.captionCount,
          meetingById.get(id)?.startedAt,
        ]),
      ]);
      const previous = meetingCards.get(meeting.id);
      if (previous?.structure === structure && previous.update) {
        previous.update(meeting);
        visibleCards.push(previous.card);
        return;
      }
      const card = document.createElement("article");
      card.className = "meeting-card";
      card.dataset.sessionId = meeting.id;
      card.dataset.active = String(meeting.id === activeSessionId);
      card.dataset.selected = String(selectedMeetingIds.has(meeting.id));
      const heading = document.createElement("div");
      heading.className = "meeting-heading";
      const selectLabel = document.createElement("label");
      selectLabel.className = "meeting-select";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = selectedMeetingIds.has(meeting.id);
      checkbox.setAttribute(
        "aria-label",
        `${checkbox.checked ? "Deselect" : "Select"} ${meeting.title} for combining`,
      );
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedMeetingIds.add(meeting.id);
        else selectedMeetingIds.delete(meeting.id);
        card.dataset.selected = String(checkbox.checked);
        checkbox.setAttribute(
          "aria-label",
          `${checkbox.checked ? "Deselect" : "Select"} ${meeting.title} for combining`,
        );
        renderMeetingSelection();
      });
      selectLabel.append(checkbox);
      heading.append(selectLabel);
      selectLabel.hidden =
        meeting.captureStatus !== "ended" || Boolean(meeting.storageIssue);
      checkbox.disabled = selectLabel.hidden;
      const titleWrap = document.createElement("div");
      titleWrap.className = "meeting-info";
      const name = document.createElement("p");
      name.className = "meeting-name";
      name.dir = "auto";
      name.id = "library-title-" + ++libraryLabelId;
      card.setAttribute("aria-labelledby", name.id);
      name.textContent = meeting.title;
      const meta = document.createElement("p");
      meta.className = "meeting-meta-line";
      titleWrap.append(name, meta);
      if (meeting.storageIssue) {
        card.classList.add("meeting-recovery");
        meta.textContent = "Needs recovery · stored evidence kept";
        const help = document.createElement("p");
        help.className = "meeting-signal";
        help.textContent =
          "This meeting cannot be safely opened, exported, or combined yet. Restore a verified backup as a copy; nothing here will be overwritten.";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "text-button";
        retry.textContent = "Retry opening";
        retry.setAttribute("aria-describedby", name.id);
        retry.addEventListener("click", async () => {
          if (
            !(await openFromLibrary(meeting.id)) &&
            currentView === "meetings"
          )
            elements["recovery-banner"].scrollIntoView({ block: "start" });
        });
        heading.append(titleWrap);
        card.append(heading, help, retry);
        meetingCards.set(meeting.id, {
          card,
          structure,
          update(next) {
            meeting = next;
            if (name.textContent !== meeting.title)
              name.textContent = meeting.title;
            card.dataset.active = String(meeting.id === activeSessionId);
          },
        });
        visibleCards.push(card);
        return;
      }
      const when = document.createElement("span");
      const activity = document.createElement("span");
      meta.append(when, activity);
      const context = document.createElement("p");
      context.className = "meeting-context";
      const duration = document.createElement("span");
      duration.dataset.icon = "clock3";
      const voices = document.createElement("span");
      voices.dataset.icon = "users";
      context.append(duration, voices);
      titleWrap.append(context);
      if (combinedSourceIds.length) {
        const provenance = document.createElement("p");
        provenance.className = "meeting-provenance";
        provenance.textContent = `Combined from ${combinedSourceIds.length} meeting${combinedSourceIds.length === 1 ? "" : "s"} · originals ${existingCombinedSourceIds.length ? "kept" : "removed"}`;
        titleWrap.append(provenance);
      }
      const signal = document.createElement("p");
      signal.className = "meeting-signal";
      const signalText = document.createElement("span");
      signalText.className = "meeting-signal-text";
      // A button, not <details>: the card's only <summary> is its More menu.
      const signalHelp = document.createElement("button");
      signalHelp.type = "button";
      signalHelp.className = "text-button meeting-signal-help";
      signalHelp.setAttribute("aria-expanded", "false");
      const signalDetail = document.createElement("p");
      signalDetail.className = "meeting-signal-detail";
      signalDetail.id = `meeting-signal-detail-${++signalDetailSequence}`;
      signalDetail.hidden = true;
      signalHelp.setAttribute("aria-controls", signalDetail.id);
      signalHelp.addEventListener("click", () => {
        const open = signalDetail.hidden;
        signalDetail.hidden = !open;
        signalHelp.setAttribute("aria-expanded", String(open));
      });
      signal.append(signalText, signalHelp);
      titleWrap.append(signal, signalDetail);
      // Re-rendering keeps an open explanation open; only its words refresh.
      const applySignal = () => {
        const parts = meetingSignal(meeting);
        card.dataset.attention = String(Boolean(parts.help));
        if (signalText.textContent !== parts.text)
          signalText.textContent = parts.text;
        if (signalHelp.textContent !== parts.help)
          signalHelp.textContent = parts.help;
        signalHelp.hidden = !parts.help;
        if (signalDetail.textContent !== parts.explanation)
          signalDetail.textContent = parts.explanation;
        if (!parts.help) {
          signalDetail.hidden = true;
          signalHelp.setAttribute("aria-expanded", "false");
        }
        signal.hidden = !parts.text;
      };
      heading.append(titleWrap);
      const actions = document.createElement("div");
      actions.className = "meeting-actions";
      const action = (label, handler, className) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `text-button${className ? ` ${className}` : ""}`;
        button.setAttribute("aria-describedby", name.id);
        if (label === "Open") button.dataset.icon = "file-text";
        if (label === "Copy") {
          button.dataset.icon = "copy";
          button.title = "Copy as Markdown";
          const caption = document.createElement("span");
          caption.className = "library-action-label";
          caption.textContent = label;
          button.append(caption);
        } else button.textContent = label;
        button.addEventListener("click", async (event) => {
          try {
            await handler(event);
          } catch (error) {
            announce(
              error.message ||
                "That meeting could not be read. Retry or restore a verified backup.",
              true,
            );
          }
        });
        return button;
      };
      const open = action("Open", () => openFromLibrary(meeting.id));
      actions.append(
        open,
        action("Rename", () => openRenameDialog(meeting.id, meeting.startedAt)),
        action("Copy", async () => {
          const document = await fetchDocument(meeting.id, meeting.startedAt);
          const copied = await copyText(S.toMarkdown(document));
          announce(
            copied
              ? isManualNote(meeting)
                ? "Note copied as Markdown."
                : "Meeting copied as Markdown."
              : "Copy failed. Use the Markdown download instead.",
            !copied,
          );
        }),
        action("Markdown", async () =>
          downloadDocument(
            await fetchDocument(meeting.id, meeting.startedAt),
            "md",
          ),
        ),
        action("JSON", async () =>
          downloadDocument(
            await fetchDocument(meeting.id, meeting.startedAt),
            "json",
          ),
        ),
        ...(existingCombinedSourceIds.length
          ? [
              action(
                "Delete originals…",
                async () => {
                  if (draftShelf.blocksRemoval(existingCombinedSourceIds))
                    return;
                  if (
                    existingCombinedSourceIds.includes(viewedSessionId) &&
                    holdMeetingEdits(null)
                  )
                    return;
                  const originalTurns = existingCombinedSourceIds.reduce(
                    (total, id) =>
                      total + (Number(meetingById.get(id)?.captionCount) || 0),
                    0,
                  );
                  if (
                    !confirm(
                      `Permanently delete ${existingCombinedSourceIds.length} original meeting${existingCombinedSourceIds.length === 1 ? "" : "s"} (${originalTurns} turns) used to create “${meeting.title}”? The ${meeting.captionCount}-turn combined archive will be kept. This cannot be undone.`,
                    )
                  )
                    return;
                  let deleted = 0;
                  try {
                    for (const sessionId of existingCombinedSourceIds) {
                      await request("session:delete", {
                        sessionId,
                        expectedStartedAt:
                          meetingById.get(sessionId)?.startedAt,
                      });
                      selectedMeetingIds.delete(sessionId);
                      deleted += 1;
                    }
                    if (existingCombinedSourceIds.includes(viewedSessionId)) {
                      await loadSession(meeting.id);
                    } else {
                      await refreshIndex();
                    }
                    announce(
                      `${deleted} original meeting${deleted === 1 ? "" : "s"} deleted. The combined ${meeting.captionCount}-turn archive was kept.`,
                    );
                  } catch {
                    await refreshIndex();
                    announce(
                      `${deleted} of ${existingCombinedSourceIds.length} originals deleted before cleanup stopped. The combined archive is safe.`,
                      true,
                    );
                  }
                },
                "danger",
              ),
            ]
          : []),
        action(
          "Delete",
          async () => {
            if (draftShelf.blocksRemoval([meeting.id])) return;
            if (viewedSessionId === meeting.id && holdMeetingEdits(null))
              return;
            if (
              !confirm(
                `Permanently delete “${meeting.title}”? This cannot be undone.`,
              )
            )
              return;
            try {
              await request("session:delete", {
                sessionId: meeting.id,
                expectedStartedAt: meeting.startedAt,
              });
              if (viewedSessionId === meeting.id) await loadActive();
              else await refreshIndex();
              announce("Meeting deleted.");
            } catch {
              // request() already reported the actionable error.
            }
          },
          "danger",
        ),
      );
      const more = document.createElement("details");
      more.className = "meeting-more";
      const summary = document.createElement("summary");
      const moreLabel = document.createElement("span");
      moreLabel.className = "library-action-label";
      moreLabel.textContent = "More";
      summary.append(moreLabel);
      summary.dataset.icon = "ellipsis";
      summary.title = "More actions";
      summary.setAttribute("aria-label", `More actions for ${meeting.title}`);
      const secondary = document.createElement("div");
      secondary.className = "meeting-secondary-actions";
      for (const button of Array.from(actions.children)) {
        if (!["Open", "Copy"].includes(button.textContent))
          secondary.append(button);
      }
      more.append(summary, secondary);
      actions.append(more);
      card.append(heading, actions);
      const update = (next) => {
        meeting = next; // Every existing action reads current metadata.
        card.dataset.active = String(meeting.id === activeSessionId);
        card.dataset.selected = String(selectedMeetingIds.has(meeting.id));
        if (name.textContent !== meeting.title)
          name.textContent = meeting.title;
        const start = new Date(meeting.startedAt);
        const currentDate = Number.isFinite(start.getTime())
          ? dateFormat.format(start)
          : "Date unavailable";
        if (when.textContent !== currentDate) when.textContent = currentDate;
        const metaText = isManualNote(meeting)
          ? "Written note"
          : `${meeting.captionCount} turn${meeting.captionCount === 1 ? "" : "s"} · ${CAPTURE_STATUS_LABELS[meeting.captureStatus] || meeting.captureStatus}`;
        if (activity.textContent !== metaText) activity.textContent = metaText;
        const elapsed = meetingDuration(meeting);
        if (duration.textContent !== elapsed) duration.textContent = elapsed;
        const names = meeting.speakerNames || [];
        const speakers =
          names.slice(0, 2).join(", ") +
          (names.length > 2 ? ` +${names.length - 2}` : "");
        if (voices.textContent !== speakers) {
          voices.textContent = speakers;
          voices.title = speakers;
        }
        context.hidden = !speakers && !elapsed;
        selectLabel.hidden = meeting.captureStatus !== "ended";
        checkbox.disabled = selectLabel.hidden;
        checkbox.checked = selectedMeetingIds.has(meeting.id);
        checkbox.setAttribute(
          "aria-label",
          `${checkbox.checked ? "Deselect" : "Select"} ${meeting.title} for combining`,
        );
        summary.setAttribute("aria-label", `More actions for ${meeting.title}`);
        applySignal();
      };
      update(meeting);
      if (previous?.card.querySelector("details[open]")) more.open = true;
      meetingCards.set(meeting.id, {
        card,
        structure,
        update,
        open,
        name,
        manual: isManualNote(meeting),
        startedAt: meeting.startedAt,
      });
      visibleCards.push(card);
    });
    // Do not detach unchanged cards: that closes menus and drops keyboard focus.
    const visibleSet = new Set(visibleCards);
    for (const child of Array.from(list.children)) {
      if (!visibleSet.has(child)) child.remove();
    }
    visibleCards.forEach((card, index) => {
      if (list.children[index] !== card)
        list.insertBefore(card, list.children[index] || null);
    });
    draftShelf.render();
    if (
      focusedInList &&
      focused instanceof HTMLElement &&
      document.activeElement !== focused
    ) {
      if (focused.isConnected && list.contains(focused))
        focused.focus({ preventScroll: true });
      else elements["archive-search"].focus({ preventScroll: true });
    }
  }

  function renderMeetingSelection() {
    const count = selectedMeetingIds.size;
    elements["archive-selection-bar"].hidden = count === 0;
    elements["archive-selection-count"].textContent =
      `${count} meeting${count === 1 ? "" : "s"} selected`;
    elements["combine-meetings"].disabled = count < 2;
    elements["combine-meetings"].textContent =
      count < 2 ? "Select one more" : `Combine ${count} meetings`;
  }

  function renderAll() {
    if (vaultLeaving) return;
    cancelPendingPaint();
    syncPrompt();
    renderHeader();
    renderOnboarding();
    renderPreferences();
    renderReceipt();
    // The overview is a persistent form. On a snapshot or meeting switch,
    // bind it to the selected meeting (including any held draft) without
    // rebuilding hidden annotations on live caption updates.
    if (currentView !== "brief") renderBriefDraft();
    renderVisibleDocument();
    renderMeetings();
    syncPanelChannel();
    livePanel?.refresh();
    slides?.refresh();
    projects?.refresh();
  }

  function renderVisibleDocument() {
    if (currentView === "transcript") {
      renderTranscript();
      if (transcript?.captureStatus === "ended") renderHealthTimeline();
    } else if (currentView === "people") {
      renderSelection();
      renderPeople();
      renderGlossary();
    } else if (currentView === "brief") {
      renderBrief();
      if (transcript?.captureStatus !== "ended") renderHealthTimeline();
    }
  }

  function syncPanelChannel() {
    if (vaultPreparing || vaultInterrupted) panelChannel?.pause();
    else
      panelChannel?.watch({
        sessionId: viewedSessionId,
        tabId: activeTabId,
        noteDelta: true,
      });
  }

  function applyDocument(document, navigate = false, keepSelection = false) {
    const changedSession =
      transcript?.id !== document?.id ||
      transcript?.startedAt !== document?.startedAt;
    // Ordinary save replies update only their still-viewed meeting. Creating a
    // new capture or combined archive is an explicit navigation instead.
    if (changedSession && !navigate) return;
    if (
      !changedSession &&
      document?.revision < PanelState.captureRevision(transcript)
    )
      return;
    if (navigate) viewRequests.invalidate();
    transcript = document || null;
    if (changedSession) {
      resetTranscriptWindow();
    }
    viewedSessionId = document?.id || null;
    if (changedSession || !keepSelection) clearTurnSelection();
    renderAll();
  }

  async function activeTab() {
    const tabs = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    return tabs[0]?.id ?? null;
  }

  function hasPinnedEditor() {
    return (
      hasBookmarkDraft() ||
      elements["annotation-dialog"].open ||
      !!slides?.hasDrafts() ||
      !!projects?.reviewDirty()
    );
  }

  function holdMeetingEdits(nextId) {
    if (vaultRestoring || transcript?.id === nextId || !hasPinnedEditor())
      return false;
    announce(
      hasBookmarkDraft()
        ? "Save or discard your note about this moment before switching."
        : elements["annotation-dialog"].open
          ? "Finish editing this Brief item before changing meetings."
          : projects?.reviewDirty()
            ? "Save or discard your meeting review before switching."
            : "Save or discard the unfinished slide edits before changing meetings.",
      true,
    );
    return true;
  }

  async function loadActive() {
    activationRequests.invalidate();
    const isCurrent = viewRequests.begin();
    meetingIndex.reset();
    indexRequests.invalidate();
    const tabId = await activeTab();
    if (!isCurrent()) return false;
    activeTabId = tabId;
    const response = await readSession({ tabId }, isCurrent);
    if (!isCurrent()) return false;
    if (!response) {
      renderAll();
      return false;
    }
    if (holdMeetingEdits(response.data.document?.id)) {
      // Keep edits attached to the prior document when Chrome changes tabs.
      // A different tab must never inherit a source or an active command.
      void slides?.stop();
      slides?.suspend();
      archiveViewPinned = true;
      activeSessionId = response.data.activeSessionId || null;
      activeCapture = response.data.capture || null;
      acceptConnection(response.data.connection);
      renderHeader();
      syncPanelChannel();
      return false;
    }
    readRecovery = response.data.recovery || null;
    const changedSession =
      transcript?.id !== response.data.document?.id ||
      transcript?.startedAt !== response.data.document?.startedAt;
    transcript = PanelState.newestDocument(transcript, response.data.document);
    if (changedSession) resetTranscriptWindow();
    activeSessionId = transcript?.id || readRecovery?.sessionId || null;
    viewedSessionId = transcript?.id || null;
    archiveViewPinned = false;
    meetings = response.data.meetings || [];
    diagnostics = response.data.diagnostics;
    storageBytes = Number(response.data.storageBytes) || 0;
    settings = response.data.settings || settings;
    activeCapture = response.data.capture || null;
    acceptConnection(response.data.connection);
    clearTurnSelection();
    renderAll();
    return !readRecovery;
  }

  async function readIndex() {
    if (vaultInterrupted || vaultPreparing) return false;
    const latestRequest = indexRequests.begin();
    const tabId = activeTabId;
    const isCurrent = () => latestRequest() && tabId === activeTabId;
    const response = await readSession(
      { tabId, includeDocument: false },
      isCurrent,
    );
    if (!response || !isCurrent()) return false;
    const previousActiveSessionId = activeSessionId;
    activeSessionId = response.data.activeSessionId || null;
    meetings = response.data.meetings || [];
    diagnostics = response.data.diagnostics;
    storageBytes = Number(response.data.storageBytes) || 0;
    settings = response.data.settings || settings;
    activeCapture = response.data.capture || null;
    acceptConnection(response.data.connection);
    renderMeetings();
    if (transcript?.id !== activeSessionId) renderHeader();
    if (previousActiveSessionId !== activeSessionId) {
      renderHeader();
      renderOnboarding();
      renderTranscript();
    }
    return true;
  }

  async function loadSession(sessionId, target = null) {
    if ((target && !target.valid()) || holdMeetingEdits(sessionId))
      return false;
    const isCurrent = viewRequests.begin();
    const previousPinned = archiveViewPinned;
    const pendingRead = { isCurrent, previousPinned };
    pendingArchiveRead = pendingRead;
    // Honor the archive choice immediately, even before its read completes.
    archiveViewPinned = sessionId !== activeSessionId;
    const response = await readSession(
      { sessionId, tabId: activeTabId },
      () => isCurrent() && (!target || target.valid()),
    );
    if (pendingArchiveRead === pendingRead) pendingArchiveRead = null;
    if (!isCurrent()) return false;
    // A project selection can change without leaving Projects. Discard its
    // stale read before it can change even the hidden editor underneath.
    if (
      !response ||
      (target && !target.valid()) ||
      holdMeetingEdits(sessionId)
    ) {
      archiveViewPinned = previousPinned;
      return false;
    }
    meetings = response.data.meetings || meetings;
    if (
      target &&
      response.data.document &&
      (response.data.document.id !== sessionId ||
        response.data.document.startedAt !== target.startedAt)
    ) {
      archiveViewPinned = previousPinned;
      if (!vaultInterrupted)
        announce(
          "This project item changed. Open the project again to check it.",
          true,
        );
      return false;
    }
    if (response.data.recovery) {
      archiveViewPinned = previousPinned;
      showRecovery(response.data.recovery);
      renderMeetings();
      return false;
    }
    if (!response.data.document) {
      archiveViewPinned = previousPinned;
      announce(
        "That meeting is no longer available. Refresh the Library to check the current list.",
        true,
      );
      renderMeetings();
      return false;
    }
    readRecovery = null;
    const changedSession =
      transcript?.id !== response.data.document?.id ||
      transcript?.startedAt !== response.data.document?.startedAt;
    transcript = PanelState.newestDocument(transcript, response.data.document);
    if (changedSession) resetTranscriptWindow();
    viewedSessionId = transcript?.id || null;
    archiveViewPinned = Boolean(
      viewedSessionId && viewedSessionId !== activeSessionId,
    );
    if (archiveViewPinned && activeSessionId) void refreshIndex();
    meetings = response.data.meetings || meetings;
    storageBytes = Number(response.data.storageBytes) || storageBytes;
    settings = response.data.settings || settings;
    clearTurnSelection();
    renderAll();
    return true;
  }

  async function fetchDocument(sessionId, expectedStartedAt = undefined) {
    const isCurrent = disclosures.capture();
    const response = await readSession({
      sessionId,
      tabId: activeTabId,
    });
    assertDisclosure(isCurrent);
    if (!response)
      throw new Error(
        "The export was stopped because local storage could not be read. No partial backup was downloaded.",
      );
    if (response.data.recovery) {
      meetings = response.data.meetings || meetings;
      showRecovery(response.data.recovery);
      renderMeetings();
      throw new Error(
        "The backup or export was stopped because a meeting needs recovery. No partial backup was downloaded.",
      );
    }
    if (!response.data.document) throw new Error("Meeting not found");
    if (
      expectedStartedAt !== undefined &&
      response.data.document.startedAt !== expectedStartedAt
    )
      throw new Error("The saved item changed. Check the list and try again.");
    return response.data.document;
  }

  /** The view the Settings screen's Back control returns to. */
  let lastMainView = "transcript";

  function setView(view, { refresh = true } = {}) {
    if (
      ![
        "transcript",
        "brief",
        "people",
        "meetings",
        "settings",
        "slides",
        "projects",
        "review",
      ].includes(view)
    )
      return;
    const changedView = currentView !== view;
    if (changedView) {
      excerpt.clear();
      largeInput.clear();
      briefOutlines.clear();
      starterList();
      dismissSuccess();
    }
    if (changedView && currentView === "slides") slides?.suspend();
    if (changedView && currentView === "review") projects?.stopPreview();
    if (changedView) {
      if (pendingArchiveRead?.isCurrent())
        archiveViewPinned = pendingArchiveRead.previousPinned;
      pendingArchiveRead = null;
      viewRequests.invalidate();
    }
    currentView = view;
    workspace.dataset.currentView = view;
    if (view !== "meetings") {
      meetingIndex.stopNotices();
      archiveFilter.clear();
    }
    if (view !== "settings") lastMainView = view;
    document.querySelectorAll("[data-view-panel]").forEach((rawPanel) => {
      const panel = /** @type {HTMLElement} */ (rawPanel);
      panel.hidden = panel.dataset.viewPanel !== view;
    });
    // The segmented control and the header gear both carry data-view.
    document.querySelectorAll("button[data-view]").forEach((rawTab) => {
      const tab = /** @type {HTMLElement} */ (rawTab);
      if (tab.dataset.view === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    if (refresh && (view === "meetings" || view === "settings"))
      void refreshIndex();
    if (view === "settings") {
      void aiConnections?.refresh();
      void refreshShortcuts();
    }
    // Apply changes received while this view was hidden before moving focus.
    if (view === "meetings") renderMeetings();
    else renderVisibleDocument();
    if (
      view === "brief" &&
      (!elements["ai-assistant"].hidden || !ui("note-ai-show").hidden)
    )
      void aiConnections?.refresh();
    renderHeader();
    renderOnboarding();
    slides?.refresh();
    if (changedView && (view !== "transcript" || followFrame === null))
      window.scrollTo({ top: 0 });
  }

  async function copyText(value) {
    const isCurrent = disclosures.capture();
    if (!isCurrent() || vaultInterrupted || vaultPreparing) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // A failed native clipboard request may settle after lock/unlock. Never
      // create the plaintext DOM fallback from that older authorization.
      if (!isCurrent() || vaultInterrupted || vaultPreparing) return false;
      let input = /** @type {HTMLTextAreaElement|null} */ (null);
      const previousFocus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      try {
        input = document.createElement("textarea");
        input.value = value;
        input.setAttribute("readonly", "");
        input.style.cssText =
          "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
        document.body.append(input);
        input.focus();
        input.select();
        input.setSelectionRange(0, input.value.length);
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        input?.remove();
        previousFocus?.focus({ preventScroll: true });
      }
    }
  }

  function supportDiagnosticReport() {
    if (!diagnostics) return null;
    const health = diagnostics.captureHealth || {};
    return {
      format: "minutes-support-diagnostics",
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      extensionVersion: String(diagnostics.version || "unknown"),
      browser: navigator.userAgent,
      capture: {
        saveStatus: String(diagnostics.saveStatus || "unknown"),
        captureStatus: String(diagnostics.captureStatus || "unknown"),
        captureAllowed: Boolean(diagnostics.captureAllowed),
        currentState: String(health.currentState || "unknown"),
        lastCaptionAt: Number(health.lastCaptionAt) || null,
        lastSavedAt: Number(health.lastSavedAt) || null,
        lastSavedRevision: Number(health.lastSavedRevision) || 0,
        interruptionCount: Number(health.interruptionCount) || 0,
      },
      frames: Array.isArray(diagnostics.frames)
        ? diagnostics.frames.map((frame) => ({
            host: String(frame.host || "unknown"),
            frameId: Number(frame.frameId) || 0,
            isTop: Boolean(frame.isTop),
            active: Boolean(frame.active),
            captionRootCount: Number(frame.captionRootCount) || 0,
            captionTextCount: Number(frame.captionTextCount) || 0,
            captionPanelCount: Number(frame.captionPanelCount) || 0,
            callControlCount: Number(frame.callControlCount) || 0,
            captionControlState: String(frame.captionControlState || "unknown"),
            autoCaptionState: String(frame.autoCaptionState || "unknown"),
            autoCaptionReason: String(frame.autoCaptionReason || "unknown"),
            autoCaptionAttempts: Number(frame.autoCaptionAttempts) || 0,
            lastHeartbeatAt: Number(frame.lastHeartbeatAt) || null,
          }))
        : [],
      replaySuspicions: Array.isArray(diagnostics.replaySuspicions)
        ? diagnostics.replaySuspicions.map((item) => ({
            originalStart: Number(item.originalStart) || 0,
            repeatedStart: Number(item.repeatedStart) || 0,
            length: Number(item.length) || 0,
          }))
        : [],
    };
  }

  function safeFilename(document, extension) {
    return S.exportFilename(document, extension);
  }

  function downloadDocument(document, type) {
    assertDisclosure();
    const json = type === "json";
    const blob = new Blob(
      [json ? S.toLosslessJson(document) : S.toMarkdown(document)],
      {
        type: json ? "application/json" : "text/markdown",
      },
    );
    const link = documentElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = safeFilename(document, json ? "json" : "md");
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
    announce(`${json ? "JSON" : "Markdown"} exported.`);
  }

  function downloadBlob(value, filename, type) {
    assertDisclosure();
    const blob = new Blob([value], { type });
    const link = documentElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
  }

  function documentElement(tag) {
    return window.document.createElement(tag);
  }

  // The direct command response may overtake an earlier turn correction on
  // the private subscription. Only the ordered stream (or a full baseline)
  // can advance the viewed document. Never paint an edit from a reply.
  function awaitVisibleNote(edit) {
    const caughtUp = () =>
      transcript?.id !== edit.sessionId ||
      transcript?.startedAt !== edit.startedAt ||
      transcript.revision >= edit.revision ||
      vaultInterrupted ||
      vaultPreparing;
    if (caughtUp()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const check = () => {
        if (!caughtUp()) return;
        pendingNoteReceipts.delete(check);
        clearTimeout(timer);
        resolve(true);
      };
      const timer = window.setTimeout(() => {
        pendingNoteReceipts.delete(check);
        resolve(caughtUp());
      }, 2000);
      pendingNoteReceipts.add(check);
    });
  }

  function receiveNoteEdit(edit) {
    const applied = PanelState.applyNoteEdit(transcript, edit);
    if (!applied) {
      // A gap or a different baseline cannot be reconstructed from a note.
      // The new subscription buffers subsequent changes until the read lands.
      panelChannel?.pause();
      syncPanelChannel();
      return false;
    }
    if (!applied.changed) return true;
    for (const id of applied.affected) {
      const row = turnElements.get(id);
      if (row) renderTurnBadges(row, id);
    }
    renderHeader();
    renderCapturedMarker();
    if (
      applied.affected.length &&
      currentView === "transcript" &&
      query.trim()
    ) {
      // The same text search also matches notes on a turn.
      renderTranscript(true);
      renderSelection();
    }
    if (
      currentView === "brief" &&
      (!edit.meetingBrief || elements["brief-card"].hidden)
    )
      renderBrief();
    else renderBriefDraft();
    if (currentView === "meetings") renderMeetings();
    if (transcript.captureStatus === "ended") renderReceipt();
    livePanel?.refresh({ noteEdit: edit });
    slides?.refresh({ noteEdit: edit });
    projects?.refresh();
    return true;
  }

  async function updateDocument(operation, data, successMessage) {
    if (!transcript) return null;
    const sessionId = transcript.id;
    try {
      const response = await request("session:update", {
        sessionId,
        expectedRevision: transcript.revision,
        expectedStartedAt: transcript.startedAt,
        operation,
        noteDelta:
          panelChannelReady &&
          (operation === "brief:update" || operation.startsWith("annotation:")),
        ...(data || {}),
      });
      if (response.data.noteEdit) {
        const edit = response.data.noteEdit;
        if (
          edit.sessionId !== sessionId ||
          edit.revision !== response.revision ||
          edit.captureHealth?.lastSavedRevision !== response.revision
        )
          return announce(
            "Could not confirm this change. Check the meeting before trying again.",
            true,
          );
        if (
          !vaultInterrupted &&
          !vaultPreparing &&
          transcript?.id === sessionId
        ) {
          if (!(await awaitVisibleNote(edit))) {
            panelChannel?.pause();
            syncPanelChannel();
            announce(
              "The change was saved. Check the refreshed meeting before trying again.",
              true,
            );
            return null;
          }
          if (
            successMessage &&
            !vaultInterrupted &&
            transcript?.id === sessionId
          )
            announce(successMessage);
        }
        // Callers need the acknowledged text, even if a concurrent edit
        // committed after this one. They check it against the current view.
        return {
          id: sessionId,
          revision: response.revision,
          saveStatus: "saved",
          annotations: edit.annotation ? [edit.annotation] : [],
        };
      }
      // A slow save must not navigate away from an archive opened meanwhile.
      if (transcript?.id === sessionId)
        applyDocument(
          response.data.document,
          false,
          operation.startsWith("annotation:"),
        );
      if (successMessage) announce(successMessage);
      return response.data.document;
    } catch (error) {
      if (error.code === "revision-conflict" && transcript?.id === sessionId)
        await loadSession(sessionId);
      return null;
    }
  }

  function openDialog(dialog) {
    if (vaultInterrupted) {
      interruptedDialog = dialog;
      return;
    }
    if (dialog.open) return;
    dialog.showModal();
  }
  function finishEditor(dialog) {
    // An acknowledged save can finish after a key-loss notice hid this dialog.
    // Returning to held work must not reopen a completed import/editor.
    if (interruptedDialog === dialog) interruptedDialog = null;
    dialog.close();
  }

  function hasBookmarkDraft() {
    return Boolean(
      bookmark && (bookmark.saving || ui("bookmark-comment").value),
    );
  }

  function bookmarkAlert(message) {
    ui("bookmark-alert").textContent = message;
    ui("bookmark-alert").hidden = !message;
  }

  function sameBookmarkCall(target) {
    return (
      !vaultPreparing &&
      !vaultInterrupted &&
      !vaultLeaving &&
      target.vaultRevision === vaultRevision &&
      target.tabId === activeTabId &&
      target.sessionId === activeSessionId &&
      target.sessionId === transcript?.id &&
      target.startedAt === transcript.startedAt &&
      target.sessionId === activeCapture?.sessionId &&
      target.generation === activeCapture.generation &&
      activeCapture.captureAllowed &&
      transcript.captureStatus !== "ended"
    );
  }

  function matchesBookmark(current, note, pendingText = null) {
    return Boolean(
      current &&
      note &&
      current.id === note.id &&
      current.kind === note.kind &&
      current.done === note.done &&
      current.createdAt === note.createdAt &&
      current.turnIds.length === note.turnIds.length &&
      current.turnIds.every((id, i) => id === note.turnIds[i]) &&
      ((current.updatedAt === note.updatedAt && current.text === note.text) ||
        (pendingText && current.text === pendingText)),
    );
  }

  // Resolve only the two press-time identities. Late arrivals may shift
  // positions and Teams can still be growing either of the original rows.
  function bookmarkCues(target) {
    const cues = [];
    for (const { id, index, sourceTurnId, at } of target.pair) {
      let turn = transcript.captions[index];
      if (turn?.id !== id) turn = transcript.captions.find((t) => t.id === id);
      if (!turn || turn.sourceTurnId !== sourceTurnId || turn.at !== at)
        return null;
      cues.push({
        id,
        updatedAt: turn.updatedAt,
        speakerId: turn.speakerId,
        speaker: S.displayName(transcript, turn),
        text: turnView.resolve(transcript, turn),
      });
    }
    return cues;
  }

  function sameBookmarkCues(a, b) {
    return (
      a &&
      b &&
      a.every(
        (cue, i) =>
          cue.id === b[i].id &&
          cue.updatedAt === b[i].updatedAt &&
          cue.speakerId === b[i].speakerId &&
          cue.speaker === b[i].speaker &&
          cue.text === b[i].text,
      )
    );
  }

  function showBookmarkChoice(cues = null) {
    const toggle = ui("bookmark-choice");
    const previous = bookmark.pair?.[1].id === bookmark.annotation.turnIds[0];
    bookmark.preview = cues;
    toggle.hidden = !bookmark.pair;
    toggle.setAttribute("aria-expanded", String(Boolean(cues)));
    toggle.textContent = cues
      ? "Keep current"
      : previous
        ? "Original remark?"
        : "Previous remark?";
    ui("bookmark-options").hidden = !cues;
    const describe = (cue) => cue.speaker + " · " + cue.text;
    ui("bookmark-current").textContent = cues
      ? describe(cues[previous ? 1 : 0])
      : "";
    ui("bookmark-candidate").textContent = cues
      ? describe(cues[previous ? 0 : 1])
      : "";
    ui("bookmark-direction").textContent = previous ? "Original" : "Previous";
    ui("bookmark-apply").textContent = previous
      ? "Restore original"
      : "Use previous";
    if (cues) {
      for (const id of ["bookmark-linked", "bookmark-alternative"]) {
        const row = ui(id);
        row.scrollTop = 0;
        row.tabIndex = row.scrollHeight > row.clientHeight ? 0 : -1;
      }
    }
  }

  function dropBookmarkChoice() {
    if (!bookmark?.pair) return;
    bookmark.pair = null;
    showBookmarkChoice();
  }

  function refreshBookmarkChoice() {
    if (!bookmark?.pair) return;
    if (!sameBookmarkCall(bookmark) || transcript.captureStatus !== "capturing")
      return dropBookmarkChoice();
    if (bookmarking || bookmark.saving || bookmark.linking) return;
    if (bookmark.pendingText) return dropBookmarkChoice();
    if (!currentBookmark()) return dropBookmarkChoice();
    if (!bookmark.preview) return;
    const cues = bookmarkCues(bookmark);
    if (sameBookmarkCues(bookmark.preview, cues)) return;
    const focused = ui("bookmark-options").contains(document.activeElement);
    if (cues) showBookmarkChoice();
    else dropBookmarkChoice();
    bookmarkAlert(
      cues
        ? "A remark changed. Check both remarks again before switching."
        : "A remark is unavailable. Check this bookmark in Brief.",
    );
    if (focused) ui(cues ? "bookmark-choice" : "bookmark-dismiss").focus();
  }

  function renderBookmarkActions() {
    if (!bookmark) return;
    const input = ui("bookmark-comment");
    const busy = Boolean(bookmarking || bookmark.saving || bookmark.linking);
    const editing = hasBookmarkDraft();
    ui("bookmark-note").hidden = bookmark.saved && !editing;
    input.readOnly = Boolean(bookmarking);
    ui("bookmark-edit").disabled = busy || editing;
    ui("bookmark-undo").disabled = busy || editing;
    ui("bookmark-dismiss").disabled = Boolean(busy);
    ui("bookmark-dismiss").textContent = editing ? "Discard note" : "Dismiss";
    ui("bookmark-save").disabled = busy || !input.value.trim();
    ui("bookmark-save").textContent = bookmark.saving ? "Saving…" : "Save note";
    ui("bookmark-choice").disabled = busy;
    // Keep keyboard focus on the action while its acknowledgement is in flight.
    ui("bookmark-apply").setAttribute("aria-disabled", String(busy));
    refreshBookmarkChoice();
  }

  function hideBookmark() {
    // Key loss, tab changes and End can all happen between typing and saving.
    dropBookmarkChoice();
    if (hasBookmarkDraft()) return;
    bookmark = null;
    ui("bookmark-feedback").hidden = true;
    ui("bookmark-label").textContent = "";
    ui("bookmark-comment").value = "";
    bookmarkAlert("");
  }

  async function saveBookmark(flag = false, returnToNote = false) {
    if (
      bookmarking ||
      bookmark?.linking ||
      !transcript ||
      transcript.id !== activeSessionId ||
      activeCapture?.sessionId !== transcript.id ||
      !activeCapture?.captureAllowed ||
      transcript.captureStatus === "ended" ||
      vaultPreparing ||
      vaultInterrupted ||
      document.querySelector("dialog[open]")
    )
      return;
    if (hasBookmarkDraft()) {
      ui("bookmark-comment").focus();
      announce(
        "Save or discard this note before marking another moment.",
        true,
      );
      return;
    }
    const sessionId = transcript.id;
    const pin = {
      sessionId,
      startedAt: transcript.startedAt,
      tabId: activeTabId,
      generation: activeCapture.generation,
      vaultRevision,
    };
    const last = transcript.captions.at(-1);
    const previous = transcript.captions.at(-2);
    const origin = document.activeElement;
    const clock = S.formatClock(elapsedTime());
    const annotationId = crypto.randomUUID();
    // Don't attach a distant remark during a pause or stretch of silence.
    const pressed = Date.now();
    const recent = (turn) =>
      turn && pressed >= turn.at && pressed - turn.at <= 15000;
    const turnIds =
      transcript.captureStatus === "capturing" && recent(last) ? [last.id] : [];
    const pair =
      turnIds.length && recent(previous) && previous.id !== last.id
        ? [last, previous].map(({ id, sourceTurnId, at }, i) => ({
            id,
            sourceTurnId,
            at,
            index: transcript.captions.length - 1 - i,
          }))
        : null;
    const heading =
      (flag === true ? "Action to review · " : "Bookmark · ") + clock;
    bookmarking = true;
    renderBookmarkActions();
    try {
      const result = await updateDocument("annotation:upsert", {
        annotationId,
        kind: "bookmark",
        text: heading,
        turnIds,
      });
      if (!result || !sameBookmarkCall(pin)) return;
      const annotation = result.annotations.find((a) => a.id === annotationId);
      if (
        result.id !== sessionId ||
        result.saveStatus !== "saved" ||
        !matchesBookmark(annotation, {
          ...annotation,
          kind: "bookmark",
          text: heading,
          done: false,
          turnIds,
        }) ||
        !matchesBookmark(
          transcript.annotations.find((a) => a.id === annotationId),
          annotation,
        )
      )
        return announce(
          "Bookmark save unconfirmed. Check Brief and retry the meeting save.",
          true,
        );
      bookmark = {
        ...pin,
        pair,
        annotation,
        heading,
        saved: false,
        pendingText: null,
      };
      ui("bookmark-comment").value = "";
      bookmarkAlert("");
      showBookmarkChoice();
      ui("bookmark-feedback").hidden = false;
      ui("bookmark-label").textContent =
        (flag === true ? "Action flagged for review · " : "Bookmarked ") +
        clock +
        (turnIds.length ? "" : " · No recent remark linked");
      // Keyboard users can immediately type a note. Global shortcuts, mouse
      // clicks and a focus change while saving must leave attention in place.
      if (
        returnToNote &&
        document.activeElement === origin &&
        sessionId === activeSessionId &&
        transcript.captureStatus !== "ended" &&
        !document.hidden &&
        !document.querySelector("dialog[open]")
      ) {
        renderBookmarkActions();
        ui("bookmark-comment").focus();
      }
    } finally {
      bookmarking = false;
      renderBookmarkActions();
    }
  }
  function currentBookmark() {
    const note = bookmark?.annotation;
    if (
      !note ||
      transcript?.id !== bookmark.sessionId ||
      transcript.startedAt !== bookmark.startedAt
    )
      return null;
    const current = transcript.annotations.find((a) => a.id === note.id);
    // A failed write can leave the exact attempt in memory. It is safe to
    // resubmit that text, but never recreate a deletion or overwrite an edit.
    if (matchesBookmark(current, note, bookmark.pendingText)) return current;
    if (hasBookmarkDraft())
      bookmarkAlert(
        "This moment changed or was removed. Copy your note before checking Brief.",
      );
    else {
      hideBookmark();
      announce("This bookmark changed. Review it in Brief.", true);
    }
    return null;
  }

  function canReviewBookmark() {
    if (
      !bookmark?.pair ||
      bookmark.saving ||
      bookmark.linking ||
      bookmarking ||
      document.querySelector("dialog[open]")
    )
      return false;
    refreshBookmarkChoice();
    return Boolean(bookmark?.pair);
  }

  ui("bookmark-choice").addEventListener("click", () => {
    const closing = bookmark?.preview;
    if (!canReviewBookmark()) return;
    if (closing) return showBookmarkChoice();
    const cues = bookmarkCues(bookmark);
    if (!cues) {
      dropBookmarkChoice();
      return bookmarkAlert(
        "A remark is unavailable. Check this bookmark in Brief.",
      );
    }
    bookmarkAlert("");
    showBookmarkChoice(cues);
  });

  ui("bookmark-options").addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !canReviewBookmark()) return;
    event.preventDefault();
    showBookmarkChoice();
    ui("bookmark-choice").focus();
  });

  ui("bookmark-apply").addEventListener("click", async () => {
    // Compare the exact preview again in the click task. A stream update can
    // precede its paint. updateDocument then fences this revision at the worker.
    if (!canReviewBookmark() || !bookmark.preview) return;
    const target = bookmark;
    const preview = target.preview;
    const current = target.annotation;
    const previous = current.turnIds[0] === preview[0].id;
    const turnIds = [preview[previous ? 1 : 0].id];
    let returnFocus = false;
    target.linking = true;
    bookmarkAlert("");
    renderBookmarkActions();
    try {
      const result = await updateDocument("annotation:upsert", {
        annotationId: current.id,
        kind: current.kind,
        text: current.text,
        turnIds,
        done: current.done,
      });
      if (
        bookmark !== target ||
        target.sessionId !== transcript?.id ||
        target.startedAt !== transcript.startedAt
      )
        return;
      const saved = result?.annotations.find((a) => a.id === current.id);
      const visible = transcript.annotations.find((a) => a.id === current.id);
      if (
        result?.id !== target.sessionId ||
        result.saveStatus !== "saved" ||
        !matchesBookmark(saved, {
          ...current,
          turnIds,
          updatedAt: saved?.updatedAt,
        }) ||
        !matchesBookmark(visible, saved)
      ) {
        bookmarkAlert(
          "Link change unconfirmed. Check the bookmark in Brief before retrying.",
        );
        return;
      }
      target.annotation = saved;
      if (!target.pair || !sameBookmarkCall(target)) {
        bookmarkAlert("The link was saved. Check the bookmark in Brief.");
        return;
      }
      const changed = !sameBookmarkCues(preview, bookmarkCues(target));
      returnFocus = document.activeElement === ui("bookmark-apply");
      showBookmarkChoice();
      ui("bookmark-label").textContent =
        (previous
          ? "Previous remark linked · "
          : "Original remark restored · ") + target.heading;
      if (changed)
        bookmarkAlert(
          "A remark changed after the link was saved. Check both remarks again.",
        );
    } finally {
      target.linking = false;
      if (bookmark === target) {
        renderBookmarkActions();
        if (
          returnFocus &&
          target.pair &&
          !document.hidden &&
          !document.querySelector("dialog[open]")
        )
          ui(
            hasBookmarkDraft() ? "bookmark-comment" : "bookmark-choice",
          ).focus();
      }
    }
  });

  async function saveBookmarkNote() {
    const target = bookmark;
    const input = ui("bookmark-comment");
    const draft = input.value;
    if (
      !target ||
      target.saving ||
      target.linking ||
      bookmarking ||
      vaultPreparing ||
      vaultInterrupted ||
      !draft.trim()
    )
      return;
    const current = currentBookmark();
    if (!current) return;
    const text = target.heading + "\n" + draft;
    target.pendingText = text;
    target.saving = true;
    bookmarkAlert("");
    renderBookmarkActions();
    try {
      const saved = await updateDocument("annotation:upsert", {
        annotationId: current.id,
        kind: current.kind,
        text,
        turnIds: current.turnIds,
        done: current.done,
      });
      if (bookmark !== target || target.sessionId !== transcript?.id) return;
      const note = saved?.annotations.find((item) => item.id === current.id);
      if (!note || note.text !== text || saved.saveStatus !== "saved") {
        if (currentBookmark())
          bookmarkAlert(
            "Note save unconfirmed. Your text is still here. Check the meeting and retry.",
          );
        return;
      }
      // A newer deletion or different note can win before this reply reaches
      // the panel. Keep the draft when the current meeting disagrees.
      if (!matchesBookmark(currentBookmark(), note)) return;
      target.annotation = note;
      target.pendingText = null;
      target.saved = true;
      // A newer edit made during this save still belongs to this same moment.
      if (input.value === draft) input.value = "";
      ui("bookmark-label").textContent = input.value
        ? "Earlier note saved · New edits pending"
        : "Note saved · " + target.heading;
    } finally {
      target.saving = false;
      if (target === bookmark) {
        const returnFocus =
          document.activeElement === input ||
          document.activeElement === ui("bookmark-save");
        renderBookmarkActions();
        if (returnFocus && !hasBookmarkDraft() && !vaultInterrupted)
          ui("bookmark-edit").focus({ preventScroll: true });
      }
    }
  }

  ui("bookmark-comment").addEventListener("input", () => {
    bookmarkAlert("");
    renderBookmarkActions();
  });
  ui("bookmark-comment").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.repeat) return;
    event.preventDefault();
    void saveBookmarkNote();
  });
  ui("bookmark-save").addEventListener("click", () => void saveBookmarkNote());
  for (const id of ["quick-bookmark", "quick-action"]) {
    const action = ui(id);
    action.addEventListener(
      "click",
      (event) =>
        void saveBookmark(
          id === "quick-action",
          event.isTrusted &&
            event.detail === 0 &&
            document.activeElement === action,
        ),
    );
  }
  ui("bookmark-dismiss").addEventListener("click", () => {
    if (bookmarking || bookmark?.saving || bookmark?.linking) return;
    if (hasBookmarkDraft()) {
      ui("bookmark-comment").value = "";
      bookmarkAlert("");
      if (bookmark.saved)
        ui("bookmark-label").textContent = "Note saved · " + bookmark.heading;
      renderBookmarkActions();
      return;
    }
    hideBookmark();
  });
  ui("bookmark-edit").addEventListener("click", () => {
    if (hasBookmarkDraft() || bookmark?.linking) return;
    const note = currentBookmark();
    if (note) openAnnotationDialog(note, null);
  });
  ui("bookmark-undo").addEventListener("click", async () => {
    if (hasBookmarkDraft() || bookmarking || bookmark?.linking) return;
    const note = currentBookmark();
    if (!note) return;
    bookmarking = true;
    renderBookmarkActions();
    try {
      if (
        await updateDocument(
          "annotation:remove",
          { annotationId: note.id },
          "Bookmark removed.",
        )
      )
        hideBookmark();
    } finally {
      bookmarking = false;
      renderBookmarkActions();
    }
  });

  let annotationDraft = null;
  function assignmentLine(owner, due) {
    return [owner && "Owner · " + owner, due && "Due · " + due]
      .filter(Boolean)
      .join("   /   ");
  }

  // Actions remain plain text for historical readers. Only split an exact
  // final line written in the editor's format. Leave free-form notes intact.
  function actionFields(annotation) {
    const text = annotation?.text || "";
    const plain = { text, owner: "", due: "" };
    const index = text.lastIndexOf("\n");
    if (annotation?.kind !== "action" || index < 1 || text[index - 1] === "\r")
      return plain;
    const line = text.slice(index + 1);
    const parts = line.split("   /   ");
    const owner = parts[0]?.startsWith("Owner · ")
      ? parts.shift().slice("Owner · ".length).trim()
      : "";
    const due = parts[0]?.startsWith("Due · ")
      ? parts.shift().slice("Due · ".length).trim()
      : "";
    if (
      parts.length ||
      owner.length > 120 ||
      due.length > 80 ||
      assignmentLine(owner, due) !== line
    )
      return plain;
    return { text: text.slice(0, index), owner, due };
  }

  function sameBriefItem(current, expected) {
    return Boolean(
      current &&
      expected &&
      current.kind === expected.kind &&
      current.text === expected.text &&
      Boolean(current.done) === Boolean(expected.done) &&
      (current.turnIds || []).length === (expected.turnIds || []).length &&
      (current.turnIds || []).every((id, i) => id === expected.turnIds[i]),
    );
  }

  function showAssignmentFields() {
    // Keep existing fields visible when relabelling an action so those words
    // cannot be dropped just by changing the type.
    ui("action-assignment").hidden =
      elements["annotation-kind"].value !== "action" &&
      !ui("action-owner").value &&
      !ui("action-due").value;
  }
  elements["annotation-kind"].addEventListener("change", showAssignmentFields);
  elements["annotation-dialog"].addEventListener("close", () => {
    const dialog = elements["annotation-dialog"];
    if (!dialog.open && interruptedDialog !== dialog) annotationDraft = null;
  });
  function openAnnotationDialog(annotation, turnIds, selectedText = "") {
    if (!transcript || elements["annotation-dialog"].open) return;
    const fields = actionFields(annotation);
    ui("action-owner").value = fields.owner;
    ui("action-due").value = fields.due;
    ui("action-people").replaceChildren(
      ...(transcript?.speakers || [])
        .filter((s) => s.kind === "person")
        .map((s) => new Option(s.displayName, s.displayName)),
    );
    const linkedIds = turnIds || annotation?.turnIds || [];
    elements["annotation-id"].value = annotation?.id || "";
    elements["annotation-kind"].value = annotation?.kind || "highlight";
    showAssignmentFields();
    elements["annotation-dialog-title"].textContent = annotation
      ? "Edit Meeting Brief item"
      : "Add to Meeting Brief";
    if (annotation) {
      elements["annotation-text"].value = fields.text;
    } else if (selectedText) {
      elements["annotation-text"].value = selectedText;
    } else {
      const wanted = new Set(linkedIds);
      const words = new Map();
      for (const turn of transcript.captions) {
        if (words.size === wanted.size) break;
        if (wanted.has(turn.id))
          words.set(turn.id, turnView.resolve(transcript, turn));
      }
      elements["annotation-text"].value = linkedIds
        .map((turnId) => words.get(turnId))
        .filter(Boolean)
        .join(" ");
    }
    ui("annotation-save").disabled = false;
    ui("annotation-feedback").textContent = "";
    annotationDraft = {
      sessionId: transcript.id,
      // A save can reach storage even when its reply never reaches this tab.
      // Keep one identity for Create, Retry, and any typing during a save.
      id: annotation?.id || crypto.randomUUID(),
      pending: null,
      saving: false,
      original: annotation ? { ...annotation } : null,
      turnIds: [...linkedIds],
      initialText: elements["annotation-text"].value,
      owner: fields.owner,
      due: fields.due,
    };
    openDialog(elements["annotation-dialog"]);
    elements["annotation-kind"].focus();
  }

  function openCorrectionDialog() {
    if (selectedTurnIds.size !== 1) {
      announce("Select exactly one turn to correct.", true);
      return;
    }
    editingTurnId = [...selectedTurnIds][0];
    const turn = transcript?.captions.find((item) => item.id === editingTurnId);
    if (!turn) return;
    elements["correction-original"].textContent = turn.text;
    elements["correction-text"].value = S.resolvedText(transcript, turn);
    openDialog(elements["correction-dialog"]);
    elements["correction-text"].focus();
  }

  async function openRenameDialog(sessionId, expectedStartedAt = undefined) {
    const meetingDocument = await fetchDocument(sessionId, expectedStartedAt);
    editingMeetingId = meetingDocument.id;
    editingMeetingRevision = meetingDocument.revision;
    editingMeetingDocument = meetingDocument;
    editingMeetingTitle = meetingDocument.title;
    const note = isManualNote(meetingDocument);
    ui("rename-heading").textContent = note ? "Rename note" : "Rename meeting";
    ui("rename-label").textContent = note ? "Note title" : "Meeting title";
    elements["rename-title"].value = meetingDocument.title;
    elements["rename-raw-title"].textContent =
      meetingDocument.rawTitle &&
      meetingDocument.rawTitle !== meetingDocument.title
        ? `Original title retained as “${meetingDocument.rawTitle}”.`
        : "The original title will remain in the lossless backup.";
    openDialog(elements["rename-dialog"]);
    elements["rename-title"].focus();
  }

  function jumpToTurn(turnId) {
    query = "";
    filterSpeakerId = null;
    elements.search.value = "";
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    const targetIndex = transcript?.captions.findIndex(
      (turn) => turn.id === turnId,
    );
    transcriptWindowEnd =
      targetIndex != null && targetIndex >= 0
        ? Math.min(
            transcript.captions.length,
            targetIndex + Math.ceil(TRANSCRIPT_PAGE_SIZE / 2),
          )
        : null;
    stickToLive = false;
    setView("transcript");
    requestAnimationFrame(() => {
      const item = turnElements.get(turnId);
      item?.scrollIntoView({ block: "center", behavior: "instant" });
      item?.querySelector(".turn-select")?.focus({ preventScroll: true });
    });
  }

  function originalMeetingSelection() {
    const item = originalsPage?.documents.find(
      (item) =>
        String(item.documentIndex) === elements["originals-meeting"].value,
    );
    elements["originals-restore"].disabled = !item?.restorable;
    elements["originals-meeting-info"].textContent = item
      ? `${item.turnCount} turns · ${new Date(item.startedAt).toLocaleString()}.${item.titleTruncated ? " Title shortened for display only." : ""}${item.restorable ? "" : " Part of this meeting exceeds the safe restore size. Download the complete original for recovery."}`
      : "";
    return item;
  }

  function originalsLoading(message) {
    originalsPage = null;
    elements["originals-download-scope"].textContent = "";
    elements["originals-preview"].hidden = true;
    elements["originals-restore"].disabled = true;
    elements["originals-export"].disabled = true;
    elements["originals-status"].textContent = message;
  }

  function currentOriginalsAttempt(attempt) {
    return (
      attempt === originalsAttempt &&
      (elements["originals-dialog"].open ||
        interruptedDialog === elements["originals-dialog"])
    );
  }

  async function previewRetainedOriginal(offset = 0) {
    const selection = elements["originals-source"].value;
    const native = selection.startsWith("native:");
    const id = native ? selection.slice(7) : selection;
    if (!id) return;
    const attempt = ++originalsAttempt;
    originalsLoading("Verifying the complete original…");
    try {
      const response = await request(
        native ? "archive:source:preview" : "archive:evidence:preview",
        { id, offset },
        true,
      );
      if (!currentOriginalsAttempt(attempt)) return;
      originalsPage = { ...response.data, native };
      const documentCount = native
        ? originalsPage.documentCount
        : originalsPage.summary.documentCount;
      elements["originals-description"].textContent =
        (native
          ? `Native library · ${originalsPage.committedCount + originalsPage.committedSourceCount} nested originals and ${originalsPage.stagedCount + originalsPage.stagedSourceCount} unfinished uploads retained. Unfinished edits are not applied. `
          : originalsPage.summary.sourceFormat === "transcript-v2"
            ? `Transcript last updated ${new Date(originalsPage.documentUpdatedAt).toLocaleString()}; no export time was supplied. `
            : `Backup from ${new Date(originalsPage.exportedAt).toLocaleString()} · ${originalsPage.summary.editorCopyCount} unfinished editor copies retained. `) +
        (documentCount
          ? `Meetings ${offset + 1}–${offset + originalsPage.documents.length} of ${documentCount}.`
          : "No meeting copies in this original. Download it to recover its retained originals or unfinished upload pieces.");
      elements["originals-export"].textContent = native
        ? "Download encrypted library"
        : "Download encrypted original";
      elements["originals-download-scope"].textContent = native
        ? "Download includes this exact original, every saved meeting and the other retained originals in your current library. It is not a single-original file. Use a project backup for saved reviews, slides and task history."
        : "Download contains only this original, encrypted with your current vault passphrase or recovery key.";
      elements["originals-meeting"].replaceChildren(
        ...originalsPage.documents.map((item) => {
          const option = document.createElement("option");
          option.value = String(item.documentIndex);
          option.textContent = `${item.documentIndex + 1}. ${item.title || "Untitled meeting"}${item.titleTruncated ? "…" : ""}`;
          return option;
        }),
      );
      elements["originals-previous"].disabled = offset === 0;
      elements["originals-next"].disabled =
        offset + originalsPage.documents.length >= documentCount;
      elements["originals-preview"].hidden = false;
      elements["originals-export"].disabled = false;
      originalMeetingSelection();
      elements["originals-status"].textContent =
        "Original verified. Nothing has been restored.";
    } catch (error) {
      if (currentOriginalsAttempt(attempt))
        elements["originals-status"].textContent =
          `${error.message} Refresh originals to try again. Keep your vault and backup files.`;
    }
  }

  async function loadRetainedOriginals() {
    const attempt = ++originalsAttempt;
    const previousId = elements["originals-source"].value;
    originalsLoading("Reading retained originals…");
    elements["originals-source"].disabled = true;
    elements["originals-source"].replaceChildren();
    try {
      const response = await request("archive:evidence:list", {}, true);
      if (!currentOriginalsAttempt(attempt)) return;
      const backups = response.data.backups.map((item) => ({
        value: item.id,
        label: `${item.summary.documentCount} meetings · ${(item.byteLength / 1024 / 1024).toFixed(2)} MB · ${item.id.slice(0, 10)}`,
      }));
      let offset = 0,
        total = null,
        hasRetainedData = response.data.hasRetainedData;
      do {
        const page = await request("archive:source:list", { offset }, true);
        if (!currentOriginalsAttempt(attempt)) return;
        if (total !== null && total !== page.data.total)
          throw new Error(
            "The retained library changed while reading its list.",
          );
        total = page.data.total;
        hasRetainedData ||= total > 0;
        for (const item of page.data.sources)
          if (item.state === "committed")
            backups.push({
              value: `native:${item.id}`,
              label: `Native library · ${item.summary.documentCount} meetings · ${item.id.slice(0, 10)}`,
            });
        offset += 50;
      } while (offset < total);
      elements["originals-source"].replaceChildren(
        ...backups.map((item, index) => {
          const option = document.createElement("option");
          option.value = item.value;
          option.textContent = `${index + 1}. ${item.label}`;
          return option;
        }),
      );
      if (backups.some((item) => item.value === previousId))
        elements["originals-source"].value = previousId;
      elements["originals-source"].disabled = backups.length === 0;
      if (backups.length) await previewRetainedOriginal();
      else
        elements["originals-status"].textContent = hasRetainedData
          ? "No complete originals are available. Unfinished recovery data is still retained; use Encrypted backup in the Library to keep the available pieces."
          : "No retained originals yet. Importing a library backup keeps its complete original here.";
    } catch (error) {
      if (currentOriginalsAttempt(attempt))
        elements["originals-status"].textContent =
          `${error.message} Use Refresh originals to retry.`;
    }
  }

  async function downloadRetainedOriginal() {
    if (!originalsPage || backupBusy) return;
    const id = originalsPage.id;
    const native = originalsPage.native;
    const attempt = ++originalsAttempt;
    backupBusy = true;
    elements["originals-export"].disabled = true;
    elements["originals-status"].textContent = native
      ? "Preparing the encrypted library, including this exact original…"
      : "Preparing an encrypted copy of the exact original…";
    try {
      const response = native
        ? {
            data: await prepareNativeBackup(
              (message) => {
                if (currentOriginalsAttempt(attempt))
                  elements["originals-status"].textContent = message;
              },
              () =>
                currentOriginalsAttempt(attempt) &&
                elements["originals-dialog"].open,
            ),
          }
        : await requestDisclosure("archive:evidence:export", { id });
      if (!currentOriginalsAttempt(attempt)) return;
      if (vaultInterrupted || vaultPreparing) {
        elements["originals-status"].textContent =
          "Download not requested while the vault is locked or preparing to lock. Return to this original and try again.";
        return;
      }
      if (native) response.data.assertCurrent();
      downloadBlob(
        response.data.file,
        native
          ? response.data.filename
          : `minutes-original-${id.slice(0, 12)}-${localIsoDate(Date.now())}.json`,
        native ? "application/octet-stream" : "application/json",
      );
      elements["originals-status"].textContent =
        "Encrypted download requested. Verify the saved file. Keep the vault passphrase used today or this vault’s recovery key separately.";
    } catch (error) {
      if (currentOriginalsAttempt(attempt))
        elements["originals-status"].textContent =
          `${error.message} Nothing was removed. Try the download again.`;
    } finally {
      backupBusy = false;
      if (currentOriginalsAttempt(attempt))
        elements["originals-export"].disabled = false;
    }
  }

  function previewRetainedMeeting() {
    const item = originalMeetingSelection();
    if (!item?.restorable || !originalsPage || backupBusy) return;
    pendingImport = [
      {
        evidenceId: originalsPage.id,
        native: originalsPage.native === true,
        documentIndex: item.documentIndex,
        operationId: `import-${crypto.randomUUID()}`,
      },
    ];
    pendingEvidence = null;
    restoredEvidenceCount = 0;
    restoredImportCount = 0;
    restoredImportConflicts = 0;
    resetImportRecovery();
    const notice = document.createElement("p");
    notice.className = "legal-note";
    notice.textContent = `Restore meeting ${item.documentIndex + 1}: “${item.title || "Untitled meeting"}${item.titleTruncated ? "…" : ""}” (${item.turnCount} turns) from original ${originalsPage.id.slice(0, 10)}? This creates an inactive archive. Existing meetings and the complete original remain unchanged. Matching IDs are kept as separate copies. Unfinished edits are not applied.${originalsPage.native ? " Use Encrypted backup to keep this original and all saved meeting documents. Saved reviews, slides and task history need a project backup." : " Download the original for recovery in the review app."}`;
    elements["import-preview"].replaceChildren(notice);
    finishEditor(elements["originals-dialog"]);
    openDialog(elements["import-dialog"]);
  }

  async function prepareNativeBackup(onProgress, stillCurrent = () => true) {
    const isCurrent = disclosures.capture();
    const attempt = { cancelled: false, jobId: null };
    nativeExportAttempt = attempt;
    nativeExportOperationId ||= crypto.randomUUID();
    const check = () => {
      assertDisclosure(isCurrent);
      if (attempt.cancelled || !stillCurrent())
        throw new DOMException(
          "Backup cancelled. No new download was requested.",
          "AbortError",
        );
    };
    try {
      check();
      const started = await requestDisclosure("archive:library:start", {
        operationId: nativeExportOperationId,
      });
      attempt.jobId = started.data.jobId;
      check();
      for (;;) {
        const response = await requestDisclosure("archive:library:status", {
          jobId: attempt.jobId,
        });
        check();
        const state = response.data;
        if (state.state === "failed")
          throw Object.assign(new Error(state.error.message), {
            code: state.error.code,
          });
        if (state.state === "ready") {
          const result = await requestDisclosure("archive:library:download", {
            jobId: attempt.jobId,
          });
          check();
          return { ...result.data, assertCurrent: check };
        }
        if (!["preparing", "encrypting"].includes(state.state))
          throw new Error(
            "This backup is no longer available. Start a new backup.",
          );
        onProgress(
          state.state === "preparing"
            ? "Selecting the saved library snapshot…"
            : `${state.progress.documentsPrepared} of ${state.progress.totalDocuments} saved meetings encrypted; verifying originals and unfinished uploads…`,
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        check();
      }
    } finally {
      if (attempt.jobId) {
        await privateRequest(
          protocol("archive:library:cancel", { jobId: attempt.jobId }),
        ).catch(() => {});
        nativeExportOperationId = null;
      }
      if (nativeExportAttempt === attempt) nativeExportAttempt = null;
    }
  }

  async function exportEncryptedBackup() {
    if (backupBusy) return;
    if (hasUnsavedVaultEdits()) {
      announce(
        "Save or cancel unfinished edits before backing up your meetings.",
        true,
      );
      return;
    }
    backupBusy = true;
    elements["encrypted-backup"].disabled = true;
    elements["encrypted-backup"].textContent = "Preparing backup…";
    elements["cancel-backup-job"].hidden = false;
    elements["cancel-backup-job"].disabled = false;
    elements["backup-job-status"].textContent =
      "Preparing the encrypted library backup. Keep this panel open.";
    try {
      const result = await prepareNativeBackup((message) => {
        elements["backup-job-status"].textContent = message;
      });
      result.assertCurrent();
      downloadBlob(result.file, result.filename, "application/octet-stream");
      elements["backup-job-status"].textContent =
        "Encrypted download requested. When it finishes, choose Restore backup and select the file. Use the vault passphrase from the time of backup or that vault’s recovery key. Verify backup opens a preview without importing.";
      announce(
        `Encrypted download requested for ${result.progress.totalDocuments} meetings, ${result.progress.reviewOriginals + result.progress.libraryOriginals} retained originals, ${result.progress.unfinishedReviewUploads + result.progress.unfinishedLibraryUploads} unfinished uploads. Keep this vault’s current passphrase or recovery key separate from the file.`,
      );
    } catch (error) {
      elements["backup-job-status"].textContent =
        error.message ||
        "The backup was not prepared. Keep your vault and original files.";
      announce(
        error.message || "The encrypted backup could not be prepared.",
        true,
      );
    } finally {
      backupBusy = false;
      elements["encrypted-backup"].disabled = false;
      elements["encrypted-backup"].textContent = "Encrypted backup";
      elements["cancel-backup-job"].hidden = true;
    }
  }

  async function exportAllMeetings() {
    if (hasUnsavedVaultEdits()) {
      announce(
        "Save or cancel unfinished edits before backing up your meetings.",
        true,
      );
      return;
    }
    elements["export-all"].disabled = true;
    backupBusy = true;
    try {
      elements["archive-result"].textContent =
        "Verifying saved meetings and retained recovery data…";
      const response = await requestDisclosure("archive:export-json");
      const day = localIsoDate(Date.now());
      downloadBlob(
        response.data.text,
        `minutes-backup-${day}.json`,
        "application/json",
      );
      announce(
        `Unencrypted download requested: ${response.data.documentCount} meetings, ${response.data.reviewOriginalCount} retained originals, ${response.data.unfinishedUploadCount} unfinished uploads. This file contains readable private content; verify it before relying on it.`,
      );
    } catch (error) {
      announce(error.message || "The backup could not be prepared.", true);
    } finally {
      elements["export-all"].disabled = false;
      backupBusy = false;
      renderMeetings();
    }
  }

  function showRestoreError(message) {
    elements["restore-error"].textContent = message;
    elements["restore-error"].hidden = false;
    announce(message, true, false);
  }

  function setBackupReadPhase(phase) {
    elements["backup-progress"].textContent =
      {
        reading: "Reading and checking the selected file…",
        decrypting: "Verifying all encrypted meeting data…",
        validating: "Checking meeting contents and retained originals…",
        ready: "Preparing the verified preview…",
      }[phase] || "";
  }

  function disposePendingImportReader() {
    pendingImportReader?.dispose();
    pendingImportReader = null;
  }

  async function previewImport(file) {
    if (!file || elements["import-confirm"].disabled) return;
    cancelBackupVerification();
    disposePendingImportReader();
    const attempt = ++backupAttempt;
    backupUnlockAttempt = attempt;
    elements["restore-error"].textContent = "";
    elements["restore-error"].hidden = true;
    elements["backup-unlock-form"].reset();
    elements["backup-method"].disabled = false;
    elements["backup-credential"].type = "password";
    elements["backup-credential-label"].textContent = "Backup passphrase";
    elements["backup-error"].textContent = "";
    document.getElementById("backup-credentials").hidden = true;
    elements["backup-unlock"].disabled = true;
    elements["backup-unlock"].hidden = true;
    elements["backup-unlock-heading"].textContent = "Read backup";
    elements["backup-unlock-help"].textContent =
      "Checking stays on this device. Cancel stops the read; your original file and saved meetings remain unchanged.";
    setBackupReadPhase("reading");
    openDialog(elements["backup-unlock-dialog"]);
    elements["backup-unlock-dialog"]
      .querySelector("[data-close-dialog]")
      .focus();
    try {
      const reader = /** @type {any} */ (self).MinutesBackupClient.create(
        chrome.runtime.getURL("backup-worker.js"),
        (phase) => {
          if (backupReader === reader) setBackupReadPhase(phase);
        },
      );
      backupReader = reader;
      const preview = await reader.read(
        file,
        meetings.map((meeting) => meeting.id),
      );
      if (attempt !== backupAttempt) return;
      if (preview.encrypted) {
        encryptedImport = true;
        document.getElementById("backup-credentials").hidden = false;
        elements["backup-unlock"].hidden = false;
        elements["backup-unlock"].disabled = false;
        elements["backup-unlock-heading"].textContent = "Unlock backup";
        elements["backup-unlock-help"].textContent =
          "Use the passphrase from when this file was made, or that vault's recovery key. Changing your vault passphrase does not change older backups. Verify locally, then review the contents before importing.";
        elements["backup-progress"].textContent = "";
        elements["backup-credential"].focus();
        return;
      }
      showBackupPreview(preview, reader, attempt);
      elements["backup-unlock-dialog"].close();
    } catch (error) {
      if (attempt !== backupAttempt) return;
      pendingImport = null;
      pendingEvidence = null;
      elements["backup-unlock-dialog"].close();
      if (error.name !== "AbortError")
        showRestoreError(
          error.message ||
            "The backup could not be read. Keep the original file; nothing was imported.",
        );
    } finally {
      if (attempt === backupAttempt) elements["restore-file"].value = "";
    }
  }

  function showBackupPreview(preview, reader, attempt) {
    if (attempt !== backupAttempt) return;
    const {
      identities,
      evidenceCounts,
      olderDocuments,
      snapshots,
      formatVersion,
      hasReviewData,
    } = preview;
    const hasOriginal = Boolean(preview.sourceId);
    pendingImport = Array.from(
      { length: preview.documentCount },
      (_, documentIndex) => ({
        operationId: `import-${crypto.randomUUID()}`,
        evidenceId: preview.sourceId,
        native: preview.native === true,
        documentIndex,
      }),
    );
    pendingEvidence = preview.uploads;
    pendingImportReader = reader;
    backupReader = null;
    encryptedImport = false;
    restoredEvidenceCount = 0;
    restoredImportCount = 0;
    restoredImportConflicts = 0;
    resetImportRecovery();
    const counts = document.createElement("dl");
    counts.className = "receipt-grid";
    counts.append(
      definition("Meetings", String(preview.documentCount)),
      definition("Existing IDs", String(identities.existingCount)),
    );
    if (identities.repeatedCount)
      counts.append(
        definition("Repeated IDs in file", String(identities.repeatedCount)),
      );
    elements["import-preview"].replaceChildren(counts);
    if (evidenceCounts) {
      counts.append(
        definition(
          hasOriginal
            ? evidenceCounts.committedCount === 1
              ? "Original backup"
              : "Original backups"
            : "Retained originals",
          String(evidenceCounts.committedCount),
        ),
      );
      if (!hasOriginal || evidenceCounts.stagedCount)
        counts.append(
          definition("Unfinished uploads", String(evidenceCounts.stagedCount)),
        );
    }
    if (evidenceCounts && !hasOriginal) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent =
        "Original backup data is saved encrypted before meeting copies. Unfinished uploads retain only their available pieces; they are not complete originals. No unfinished edits are applied. This format needs a compatible extension or review-app version. Older versions cannot restore the whole collection. Keep this file and your original backups.";
      elements["import-preview"].append(notice);
    }
    if (hasOriginal) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent =
        "The complete original is saved encrypted before meeting copies. Encrypted backup includes it. Keep your source file until you have verified your restored meetings and recovery backup.";
      elements["import-preview"].append(notice);
    }
    if (preview.native) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent = `Native encrypted library verified. Checking the file doesn’t import meetings. ${preview.nativeCounts.originals} nested originals and ${preview.nativeCounts.unfinished} unfinished uploads remain inside the retained original. Unfinished edits are not applied. Keep this source file. Encrypted backup preserves the original. Saved reviews, slides and task history need a separate project backup.`;
      elements["import-preview"].append(notice);
    }
    if (hasOriginal && [3, 4].includes(formatVersion)) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent =
        "Nested originals are retained separately too. Unfinished uploads keep only their available pieces and are not promoted to complete backups. Nothing is applied to unfinished edits.";
      elements["import-preview"].append(notice);
    }
    const explanation = document.createElement("p");
    explanation.className = "legal-note";
    explanation.textContent = identities.copyCount
      ? "Conflicts will be imported as separately named copies. Nothing already stored will be overwritten or merged."
      : "Meetings will be added as local archives. Nothing already stored will be changed.";
    elements["import-preview"].append(explanation);
    if (identities.repeatedCount) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent =
        "This file contains multiple versions with the same ID. Every version is kept; later versions receive new IDs and an ‘imported copy’ title. Captions and saved review edits are not combined.";
      elements["import-preview"].append(notice);
    }
    if (hasReviewData) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent = hasOriginal
        ? "The complete review-app original, including version keys, suggestions and unfinished form text, will be retained encrypted before meeting copies are imported. Unfinished edits are not applied here. Backup all includes the retained original; keep your source file for recovery in the review app."
        : "This review-app backup can also contain website-only version keys, review suggestions and unfinished form text. Those details are not imported here. Keep the original backup to recover them in the review app. Saved meeting Briefs, annotations, corrections and terminology are imported with the captions.";
      elements["import-preview"].append(notice);
    }
    if (olderDocuments || snapshots) {
      const notice = document.createElement("p");
      notice.className = "legal-note";
      notice.textContent = [
        olderDocuments
          ? `${olderDocuments} older backup(s) lack review metadata. Empty fields will be added; missing capture history does not establish completeness.`
          : "",
        snapshots
          ? `${snapshots} in-progress snapshot(s) will become inactive archives ending at their last update. Restoring never resumes a call or adds caption events.`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      elements["import-preview"].append(notice);
    }
    openDialog(elements["import-dialog"]);
  }

  function cancelBackupVerification() {
    backupKey?.reset();
    backupReader?.dispose();
    backupReader = null;
    encryptedImport = false;
  }

  async function unlockBackup(event) {
    event.preventDefault();
    if (!encryptedImport || !backupReader || elements["backup-unlock"].disabled)
      return;
    const reader = backupReader;
    backupKey.cancel();
    const attempt = ++backupAttempt;
    backupUnlockAttempt = attempt;
    elements["backup-unlock"].disabled = true;
    elements["backup-error"].textContent = "";
    elements["backup-method"].disabled = true;
    setBackupReadPhase("decrypting");
    try {
      const preview = await reader.unlock(
        elements["backup-credential"].value,
        elements["backup-use-key"].checked ? "recovery" : "passphrase",
      );
      if (attempt !== backupAttempt) return;
      showBackupPreview(preview, reader, attempt);
      elements["backup-unlock-dialog"].close();
    } catch (error) {
      if (attempt === backupAttempt && error.name !== "AbortError")
        elements["backup-error"].textContent =
          error.code === "vault-unlock-failed" ||
          error.code === "library-file-invalid"
            ? "The backup could not be unlocked. Check the original vault’s key or passphrase from when you saved it. The file may also be incomplete, changed or unsupported. Keep the original file. Nothing was imported."
            : error.message ||
              "The backup could not be verified. Nothing was imported.";
    } finally {
      if (attempt === backupAttempt) {
        elements["backup-progress"].textContent = "";
        elements["backup-method"].disabled = false;
        elements["backup-unlock"].disabled = false;
      }
    }
  }

  function resetImportRecovery() {
    importRecovery = null;
    importRecoveryAttempt++;
    elements["import-recovery"].hidden = true;
    elements["import-recovery"].disabled = false;
    elements["import-recovery-status"].hidden = true;
    elements["import-recovery-status"].textContent = "";
    elements["import-confirm"].hidden = false;
    elements["import-confirm"].textContent = "Import copies";
    importCancel.textContent = "Cancel";
    elements["import-recovery"].textContent = "Download encrypted original";
  }

  async function downloadImportOriginal() {
    if (!importRecovery || backupBusy || !elements["import-dialog"].open)
      return;
    const item = importRecovery;
    const attempt = ++importRecoveryAttempt;
    const current = () =>
      importRecovery === item && attempt === importRecoveryAttempt;
    backupBusy = true;
    elements["import-recovery"].disabled = true;
    elements["import-recovery-status"].textContent = item.native
      ? "Preparing an encrypted library backup including the exact original…"
      : "Preparing an encrypted copy of the exact original…";
    try {
      const response = item.native
        ? {
            data: await prepareNativeBackup(
              (message) => {
                if (current())
                  elements["import-recovery-status"].textContent = message;
              },
              () => current() && elements["import-dialog"].open,
            ),
          }
        : await requestDisclosure("archive:evidence:export", {
            id: item.evidenceId,
          });
      // Close/new preview and a lock invalidate disclosure independently. Never
      // clear pending imports, change operation IDs, or start a late download.
      if (!current() || !elements["import-dialog"].open) return;
      if (item.native) response.data.assertCurrent();
      downloadBlob(
        response.data.file,
        item.native
          ? response.data.filename
          : `minutes-original-${item.evidenceId.slice(0, 12)}-${localIsoDate(Date.now())}.json`,
        item.native ? "application/octet-stream" : "application/json",
      );
      elements["import-recovery-status"].textContent =
        "Encrypted download requested. Verify the file. Keep the vault passphrase used today or this vault’s recovery key separately. Pending copies and saved meetings are unchanged.";
    } catch (error) {
      if (current())
        elements["import-recovery-status"].textContent =
          `${error.message} Nothing was removed. Try the download again.`;
    } finally {
      backupBusy = false;
      if (current()) elements["import-recovery"].disabled = false;
    }
  }

  function requestImportStop() {
    if (importCancel.disabled) return;
    stopAfterMeeting = true;
    importCancel.disabled = true;
    importCancel.textContent = "Stopping…";
  }

  async function importPendingBackup() {
    if (
      importRecovery ||
      (!pendingImport?.length && !pendingEvidence?.length) ||
      elements["import-confirm"].disabled
    )
      return;
    elements["import-confirm"].disabled = true;
    stopAfterMeeting = false;
    importCancel.disabled = true;
    importCancel.textContent = "Cancel";
    let notice = elements["import-preview"].querySelector(
      "[data-restore-progress]",
    );
    if (!notice) {
      notice = document.createElement("p");
      notice.className = "legal-note";
      notice.setAttribute("data-restore-progress", "");
      notice.setAttribute("role", "status");
      elements["import-preview"].append(notice);
    }
    const progress = (message) => {
      notice.textContent = `${message} Keep this panel open.${importCancel.disabled ? " Saving cannot be cancelled safely." : ""}`;
    };
    elements["import-confirm"].textContent = "Importing…";
    progress("Preparing the restore.");
    notice.scrollIntoView({ block: "nearest" });
    try {
      while (pendingEvidence?.length) {
        const upload = pendingEvidence[0];
        if (upload.kind === "native") {
          await request(
            "archive:source:begin",
            { descriptor: upload.descriptor },
            true,
          );
          const batchSize = /** @type {any} */ (self).MinutesReviewEvidence
            .MAX_BATCH_CHUNKS;
          let confirmed = 0;
          for (
            let payloadIndex = 0;
            payloadIndex < upload.descriptor.entries.length;
            payloadIndex++
          ) {
            const entry = upload.descriptor.entries[payloadIndex];
            for (let start = 0; start < entry.chunkCount; start += batchSize) {
              progress(
                `Saving native original: ${confirmed} of ${upload.chunkCount} pieces confirmed.`,
              );
              const chunks = await pendingImportReader.nativeChunks(
                payloadIndex,
                start,
              );
              await request(
                "archive:source:chunks",
                { id: upload.descriptor.id, payloadIndex, chunks },
                true,
              );
              confirmed += chunks.length;
            }
          }
          progress(
            "All native source pieces confirmed. Verifying the complete original before restoring meetings.",
          );
          await request(
            "archive:source:commit",
            { id: upload.descriptor.id },
            true,
          );
          pendingEvidence.shift();
          restoredEvidenceCount++;
          continue;
        }
        progress(
          `Checking original/upload record ${restoredEvidenceCount + 1}.`,
        );
        await request(
          "archive:evidence:begin",
          { descriptor: upload.descriptor },
          true,
        );
        const batchSize = /** @type {any} */ (self).MinutesReviewEvidence
          .MAX_BATCH_CHUNKS;
        let reportedStep = -1;
        for (let start = 0; start < upload.chunkCount; start += batchSize) {
          // Announce meaningful milestones, not every storage acknowledgement.
          const step = Math.floor((start * 10) / upload.chunkCount);
          if (step !== reportedStep) {
            reportedStep = step;
            progress(
              `Saving original/upload record ${restoredEvidenceCount + 1}: ${start} of ${upload.chunkCount} pieces confirmed.`,
            );
          }
          await request(
            "archive:evidence:chunks",
            {
              id: upload.descriptor.id,
              chunks: await pendingImportReader.chunks(
                upload.uploadIndex,
                start,
              ),
            },
            true,
          );
        }
        if (upload.state === "committed") {
          progress(
            `All ${upload.chunkCount} pieces confirmed. Verifying the complete original before restoring meetings.`,
          );
          await request(
            "archive:evidence:commit",
            { id: upload.descriptor.id },
            true,
          );
        }
        // Remove only confirmed immutable writes. Explicit retries reconcile
        // saved chunks; staged originals are never promoted automatically.
        pendingEvidence.shift();
        restoredEvidenceCount++;
      }
      disposePendingImportReader();
      while (pendingImport.length) {
        // Never interrupt an immutable upload or the current save. Only a
        // confirmed meeting boundary allows stopping without guessing whether
        // the worker committed an in-flight operation.
        importCancel.disabled = pendingImport.length === 1;
        importCancel.textContent = importCancel.disabled
          ? "Cancel"
          : "Stop after this meeting";
        const item = pendingImport[0];
        progress(
          `${restoredImportCount} meetings confirmed. Restoring and verifying the next meeting; ${pendingImport.length} awaiting confirmation.`,
        );
        const response = await request(
          item.native
            ? "archive:source:restore"
            : item.evidenceId
              ? "archive:evidence:restore"
              : "archive:import",
          item.evidenceId
            ? {
                id: item.evidenceId,
                documentIndex: item.documentIndex,
                operationId: item.operationId,
              }
            : item,
          true,
        );
        if (response.data.conflict) restoredImportConflicts += 1;
        // Remove only an acknowledged restore. A later failure must never make
        // the retry create another copy of a meeting already confirmed saved.
        // The remaining item's operation ID also survives a committed/lost reply.
        pendingImport.shift();
        restoredImportCount += 1;
        if (stopAfterMeeting && pendingImport.length) {
          notice.textContent = `Restore stopped. ${restoredImportCount} confirmed, ${pendingImport.length} remaining. Continue here to restore only the remaining meetings. Closing keeps confirmed meetings and saved originals. Reopening the backup creates new copies.`;
          elements["import-confirm"].textContent = "Resume remaining";
          await refreshIndex();
          return;
        }
      }
      pendingImport = null;
      pendingEvidence = null;
      finishEditor(elements["import-dialog"]);
      await refreshIndex();
      if (archiveQuery) await runArchiveSearch();
      announce(
        `${restoredImportCount} meeting${restoredImportCount === 1 ? "" : "s"} restored${restoredImportConflicts ? ` · ${restoredImportConflicts} kept as copies` : ""}.${restoredEvidenceCount ? ` ${restoredEvidenceCount} original/upload records retained; unfinished edits were not applied.` : ""}`,
      );
    } catch (error) {
      const remaining = pendingImport?.length || 0;
      let notice = elements["import-preview"].querySelector(
        "[data-restore-progress]",
      );
      if (!notice) {
        notice = document.createElement("p");
        notice.className = "legal-note";
        notice.setAttribute("data-restore-progress", "");
        notice.setAttribute("role", "status");
        elements["import-preview"].append(notice);
      }
      if (
        PanelState.canRecoverImportOriginal(
          error.code,
          pendingImport?.[0]?.evidenceId,
          pendingEvidence?.length || 0,
        )
      ) {
        importRecovery = pendingImport[0];
        notice.textContent = `${restoredImportCount} meeting${restoredImportCount === 1 ? "" : "s"} confirmed; ${remaining} not imported. ${error.message} Retrying will not change this size limit. Keep this preview open to retain the pending selection; closing it leaves the original and confirmed meetings saved.`;
        elements["import-confirm"].hidden = true;
        elements["import-recovery"].hidden = false;
        elements["import-recovery"].textContent = importRecovery.native
          ? "Download complete encrypted recovery backup"
          : "Download encrypted original";
        elements["import-recovery-status"].hidden = false;
        elements["import-recovery-status"].textContent = importRecovery.native
          ? "This downloads the whole saved library, including this original and confirmed meetings, using your current vault credentials. Pending copies are not imported."
          : "The download uses your current vault passphrase or recovery key.";
      } else {
        notice.textContent = `${restoredImportCount} meeting${restoredImportCount === 1 ? "" : "s"} confirmed; ${remaining} awaiting confirmation. ${restoredEvidenceCount} original/upload records confirmed; ${pendingEvidence?.length || 0} awaiting confirmation. ${error.message} Retry remaining checks for already-saved copies without importing them again. Keep the original backup.`;
        elements["import-confirm"].textContent = "Retry remaining";
      }
      // Refresh is read-only. A missing response may still have committed a copy;
      // keep the warning visible and leave any retry explicitly user-initiated.
      await refreshIndex();
    } finally {
      elements["import-confirm"].disabled = false;
      importCancel.disabled = false;
      importCancel.textContent =
        restoredImportCount || restoredEvidenceCount ? "Close" : "Cancel";
      if (
        importRecovery &&
        !vaultInterrupted &&
        elements["import-dialog"].open
      ) {
        elements["import-recovery"].scrollIntoView({ block: "nearest" });
        elements["import-recovery"].focus();
      } else if (
        elements["import-confirm"].textContent === "Resume remaining" &&
        !vaultInterrupted &&
        elements["import-dialog"].open
      ) {
        elements["import-confirm"].focus();
      } else if (elements["import-confirm"].textContent === "Retry remaining")
        elements["import-confirm"].scrollIntoView({ block: "nearest" });
    }
  }

  async function runArchiveSearch(retried = false) {
    window.clearTimeout(archiveSearchTimer);
    resumeSearchFor = null;
    archiveSearchPaused = false;
    ui("archive-retry").hidden = true;
    const isCurrent = archiveRequests.begin();
    const search = S.archiveSearchQuery(elements["archive-search"].value);
    archiveSearchPending = Boolean(search);
    archiveSearchFailed = false;
    archiveUnavailableCount = 0;
    if (!search) {
      archiveQuery = "";
      archiveFilter.clear();
      archiveMatchIds = null;
      renderMeetings();
      return;
    }
    elements["archive-result"].textContent = "Searching notes and meetings…";
    try {
      const response = await request("archive:search", { query: search }, true);
      if (!isCurrent()) return;
      archiveSearchPending = false;
      archiveQuery = search;
      archiveMatchIds = new Set(
        (response.data.matches || []).map((match) => match.id),
      );
      archiveUnavailableCount = response.data.unavailable?.length || 0;
      if (archiveUnavailableCount) {
        for (const issue of response.data.unavailable) {
          const meeting = meetings.find((item) => item.id === issue.sessionId);
          if (meeting) meeting.storageIssue = issue;
        }
      }
      renderMeetings();
    } catch (error) {
      if (!isCurrent()) return;
      archiveQuery = search;
      archiveSearchPending = false;
      archiveSearchFailed = true;
      archiveSearchPaused = error.code === "search-limited";
      if (
        archiveSearchPaused &&
        !retried &&
        captureConnection?.monitor?.limited
      )
        resumeSearchFor = activeSessionId;
      archiveMatchIds = new Set();
      renderMeetings();
    }
  }

  // State changes are synchronous and ordered, even when two packets share
  // a revision. Only the DOM work is batched. A full snapshot supersedes any
  // pending frame; hidden tabs need no frame until the browser shows them.
  let paintFrame = null;
  let pendingPaint = null;
  function cancelPendingPaint() {
    if (paintFrame !== null) cancelAnimationFrame(paintFrame);
    paintFrame = null;
    pendingPaint = null;
  }
  function paintChanges() {
    const changes = pendingPaint;
    pendingPaint = null;
    paintFrame = null;
    if (!changes || !transcript || vaultPreparing || vaultInterrupted) return;
    renderHeader();
    const ended = transcript.captureStatus === "ended";
    if (changes.status) renderOnboarding();
    if (changes.status || ended) renderReceipt();
    if (currentView === "transcript") {
      if (
        changes.turns ||
        changes.speakers ||
        changes.status ||
        !transcript.captions.length
      )
        renderTranscript(true);
      else renderCapturedMarker();
      if (ended && (changes.status || changes.health)) renderHealthTimeline();
    } else if (currentView === "people") {
      if (changes.speakers) renderSelection();
      if (changes.speakers || changes.turns) renderPeople(!changes.speakers);
    } else if (currentView === "brief") {
      if (changes.turns || changes.status || changes.speakers)
        renderBrief(true);
      if (!ended && (changes.status || changes.health)) renderHealthTimeline();
    } else if (currentView === "meetings" && changes.summary) renderMeetings();
  }

  function applyDelta(message) {
    if (message.sessionId !== viewedSessionId || !transcript) return;
    const delta = message.delta || {};
    if (!PanelState.canReceiveDelta(transcript, message)) return;
    if (delta.noteEdit) {
      receiveNoteEdit(delta.noteEdit);
      return;
    }
    // Consent may be granted in another panel. Its durable private update must
    // update capture controls too, without accepting or clearing local drafts.
    if (
      message.sessionId === activeSessionId &&
      delta.capture?.sessionId === activeSessionId
    ) {
      activeCapture = delta.capture;
      settings = delta.settings || settings;
      acceptConnection(message.connection);
      renderPreferences();
    }
    if (delta.replace) {
      if (transcript.id !== delta.replace.id) resetTranscriptWindow();
      transcript = delta.replace;
      renderAll();
    } else {
      const oldCount = transcript.captions.length;
      const oldStatus = transcript.captureStatus;
      const wasError = transcript.saveStatus === "error";
      const oldHealth = transcript.captureHealth;
      if (delta.documentPatch) Object.assign(transcript, delta.documentPatch);
      if (Array.isArray(delta.speakers) && delta.speakers.length) {
        const byId = new Map(
          transcript.speakers.map((speaker) => [speaker.id, speaker]),
        );
        delta.speakers.forEach((speaker) => byId.set(speaker.id, speaker));
        transcript.speakers = [...byId.values()];
      }
      if (Array.isArray(delta.turns) && delta.turns.length) {
        if (currentView !== "people") speakerStats.delete(transcript);
        const stats = speakerStats.get(transcript);
        const merged = PanelState.mergeTurns(
          transcript.captions,
          delta.turns,
          (previous, turn, index, inserted) => {
            turnView.update(transcript, index, inserted);
            archiveFilter.update(transcript, index);
            if (!stats) return;
            if (previous) countTurn(stats, previous, -1);
            countTurn(stats, turn, 1);
          },
          delta.insertion,
        );
        if (!merged) {
          // Re-subscribe before reading. The channel buffers changes until
          // the new baseline arrives. Do not guess the order of missing turns.
          panelChannel?.pause();
          syncPanelChannel();
          return;
        }
      }
      PanelState.advanceRevision(transcript, message.revision, delta);
      livePanel?.refresh(delta);
      slides?.refresh(delta);
      const changes = (pendingPaint ??= {});
      changes.turns ||= Boolean(delta.turns?.length);
      changes.speakers ||= Boolean(delta.speakers?.length);
      changes.status ||= oldStatus !== transcript.captureStatus;
      changes.health ||=
        oldHealth?.currentState !== transcript.captureHealth?.currentState ||
        oldHealth?.timeline?.length !==
          transcript.captureHealth?.timeline?.length;
      changes.summary ||=
        changes.status ||
        changes.health ||
        changes.speakers ||
        oldCount !== transcript.captions.length ||
        wasError !== (transcript.saveStatus === "error") ||
        Boolean(delta.documentPatch?.title || (archiveQuery && changes.turns));
      if (paintFrame === null) paintFrame = requestAnimationFrame(paintChanges);
    }
    if (delta.error)
      announce(
        delta.error.message,
        true,
        delta.error.code !== "storage-write-failed",
      );
  }

  ui("toggle-selection").addEventListener("click", () => {
    const selecting = elements.transcript.classList.toggle("selecting");
    ui("toggle-selection").setAttribute("aria-pressed", String(selecting));
  });
  elements.onboarding.addEventListener("change", (event) => {
    if (/** @type {HTMLElement} */ (event.target).closest(".setup-grid"))
      return;
    if (!transcript) return;
    const choices = captureChoices("");
    drafts.edit(`consent:${transcript.id}`, choices);
    showCaptureHints(!settings.disclosureAcceptedAt, JSON.parse(choices));
  });

  elements["start-capture"].addEventListener("click", async () => {
    if (!Number.isInteger(activeTabId) || !waitingForConsent()) return;
    const key = `consent:${transcript.id}`;
    const sessionId = transcript.id;
    const cloud = ui("setup-mode").value !== "standard";
    if (savingDrafts.has(key)) return;
    const submitted = drafts.snapshot(key);
    const choices = JSON.parse(captureChoices(""));
    savingDrafts.add(key);
    renderOnboarding();
    try {
      const response = await request("capture:consent", {
        tabId: activeTabId,
        sessionId,
        ...(settings.disclosureAcceptedAt
          ? { captionsForCall: choices.captionsForCall }
          : choices),
      });
      settings = response.data.settings || settings;
      drafts.accept(key, submitted);
      if (
        response.data.sessionId !== sessionId ||
        activeSessionId !== sessionId ||
        transcript?.id !== sessionId
      )
        return;
      activeCapture = response.data;
      renderOnboarding();
      renderHeader();
      renderTranscript();
      if (
        !transcript?.captions?.length &&
        !(
          elements.toast.classList.contains("visible") &&
          elements.toast.dataset.error === "true"
        )
      ) {
        showToast(
          activeCapture.autoEnableCaptions
            ? "Capture started. Turning Teams captions on…"
            : "Capture started. Keep Teams live captions on.",
        );
        waitingForCaptionId = sessionId;
      }
      if (cloud) void livePanel?.open();
    } catch {
      // request() already reported the actionable error.
    } finally {
      savingDrafts.delete(key);
      renderOnboarding();
    }
  });

  elements["preferences-form"].addEventListener("change", () => {
    drafts.edit("preferences", captureChoices("preferences-"));
    renderPreferences();
  });

  elements["preferences-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    if (savingDrafts.has("preferences")) return;
    const submitted = drafts.snapshot("preferences");
    const choices = JSON.parse(captureChoices("preferences-"));
    savingDrafts.add("preferences");
    renderPreferences();
    try {
      const response = await request("settings:update", {
        tabId: activeTabId,
        ...choices,
      });
      settings = response.data.settings || settings;
      drafts.accept("preferences", submitted);
      activeCapture = response.data.capture || activeCapture;
      renderPreferences();
      renderOnboarding();
      renderEmptyGuidance();
      showToast("Capture preferences saved.");
    } catch {
      // request() already reported the actionable error.
    } finally {
      savingDrafts.delete("preferences");
      renderPreferences();
    }
  });

  const briefOutlines = /** @type {any} */ (
    self
  ).MinutesNoteComposer.mountOutline({
    text: elements["brief-overview"],
    toggle: ui("brief-outline"),
    undo: ui("brief-outline-undo"),
    picker: ui("brief-outline-picker"),
    limit: 1_000_000,
    scope() {
      if (
        !transcript ||
        !canUsePanel() ||
        elements["brief-overview"].closest("[hidden], [inert]")
      )
        return null;
      const key = PanelState.briefKey(transcript);
      if (key !== briefSessionKey || savingDrafts.has(key)) return null;
      return key + ":" + transcript.meetingBrief?.updatedAt;
    },
    apply(next) {
      const key = PanelState.briefKey(transcript);
      const before = drafts.snapshot(key);
      const saved = transcript.meetingBrief?.overview;
      editBrief(next);
      const added = drafts.snapshot(key);
      renderBriefDraft();
      // Undo only this insertion. Starting from a saved Brief must leave it
      // clean again, and a parked draft keeps its original conflict baseline.
      return () => {
        if (
          drafts.snapshot(key) !== added ||
          transcript.meetingBrief?.overview !== saved
        )
          return false;
        if (before) editBrief(before.value);
        else drafts.discard(key, added);
        renderBriefDraft();
        return true;
      };
    },
  });
  ui("use-style-instruction").addEventListener("click", () => {
    const instruction = experience.currentInstruction();
    if (
      !instruction ||
      !transcript ||
      promptOwner !== JSON.stringify([transcript.id, transcript.startedAt])
    )
      return;
    if (!ui("ai-send-cancel").hidden)
      return announce(
        "Wait for the current request to finish before loading an instruction.",
        true,
      );
    const text = elements["ai-custom"];
    if (
      text.value &&
      text.value !== instruction &&
      !window.confirm("Replace your current draft instruction?")
    )
      return;
    // A previously approved preview must never look like the newly loaded
    // instruction. Hiding it revokes consent and preserves any edited draft.
    if (!elements["ai-workspace"].hidden) aiGeneration.hide();
    noteAIExpanded = true;
    showNoteAI(true);
    const radio = elements["ai-templates"].querySelector(
      'input[value="custom"]',
    );
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    text.value = instruction;
    text.dispatchEvent(new Event("input", { bubbles: true }));
    text.focus();
    announce(
      aiGeneration.hasDrafts()
        ? "Instruction loaded. Your earlier AI work is held. Review it before starting a new preview."
        : "Instruction loaded. Review the preview before sending.",
    );
  });
  elements["brief-overview"].addEventListener("input", () => {
    if (!transcript) return;
    const key = PanelState.briefKey(transcript);
    drafts.typeBrief(
      key,
      elements["brief-overview"].value,
      PanelState.briefSource(transcript),
      savingDrafts.has(key),
    );
    renderBriefDraft();
  });
  for (const event of ["select", "click", "keyup", "blur"])
    elements["brief-overview"].addEventListener(event, renderBriefSelection);
  elements["brief-overview"].addEventListener("keydown", (event) => {
    if (
      event.key !== "Enter" ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing ||
      event.repeat ||
      vaultInterrupted ||
      vaultPreparing
    )
      return;
    event.preventDefault();
    elements["brief-save"].click();
  });

  elements["brief-save"].addEventListener("click", async () => {
    if (!transcript) return;
    const key = PanelState.briefKey(transcript);
    const submitted = drafts.snapshot(key);
    if (!submitted || savingDrafts.has(key) || !canUsePanel()) return;
    if (PanelState.briefConflict(submitted, transcript)) {
      draftShelf.show(key, submitted, transcript);
      return;
    }
    savingDrafts.add(key);
    renderBriefDraft();
    try {
      const updated = await updateDocument(
        "brief:update",
        {
          overview: submitted.value,
          expectedStartedAt: submitted.source.startedAt,
          expectedOverviewAt: transcript.meetingBrief?.updatedAt,
        },
        "",
      );
      // Another writer can commit between the saved change and its private
      // receipt. Preserve our version for comparison in that case.
      const same = transcript && PanelState.briefKey(transcript) === key;
      if (
        updated &&
        (!same || transcript.meetingBrief?.overview === submitted.value)
      ) {
        drafts.accept(key, submitted);
        if (same && canUsePanel() && !isManualNote(transcript))
          announce("Meeting Brief saved.");
      }
    } finally {
      savingDrafts.delete(key);
      if (canUsePanel()) {
        renderBriefDraft();
        if (currentView === "meetings") draftShelf.render();
        if (currentView === "transcript" && !transcript && !readRecovery)
          renderHomeRecent();
      }
    }
  });

  ui("brief-filter").addEventListener("change", filterBriefItems);
  ui("brief-reuse").addEventListener("click", async () => {
    const button = ui("brief-reuse");
    const area = elements["brief-overview"];
    const text = briefSelection();
    if (!transcript || !multipleNoteLines(text)) return;
    const start = area.selectionStart;
    const key = briefSessionKey;
    const updated = transcript.meetingBrief?.updatedAt;
    const fresh = disclosures.capture();
    // My styles may need to load. Recheck the same range and record before
    // releasing any text to its editor, including in the paired notes pane.
    const current = () =>
      fresh() &&
      canUsePanel() &&
      !document.hidden &&
      !button.closest("[hidden], [inert]") &&
      !button.disabled &&
      !elements["brief-track"].disabled &&
      !document.querySelector("dialog[open]") &&
      transcript &&
      PanelState.briefKey(transcript) === key &&
      transcript.meetingBrief?.updatedAt === updated &&
      area.selectionStart === start &&
      briefSelection() === text;
    if (!current()) return;
    const limit = /** @type {any} */ (self).MinutesPersonalStyle.limits.outline;
    if (text.length > limit) {
      announce(
        "Select up to " +
          limit.toLocaleString() +
          " characters for an outline.",
        true,
      );
      area.focus();
      return;
    }
    const shown = await /** @type {any} */ (self).MinutesExperience.newStyle({
      selectedHeadings: () => (current() ? text : ""),
    });
    if (!shown && current() && document.activeElement === button)
      announce(
        "Couldn’t open My styles. Check your selection and try again.",
        true,
      );
  });
  elements["brief-track"].addEventListener("click", async () => {
    if (!transcript || !canUsePanel() || !projects) return;
    const text = briefSelection(),
      key = PanelState.briefKey(transcript);
    if (
      !text ||
      (text.trim().length > 2000 &&
        !(/** @type {any} */ (self).MinutesContinuity.noteLines(text).length))
    ) {
      announce("Select up to 25 lines, each up to 2,000 characters.", true);
      elements["brief-overview"].focus();
      return;
    }
    const fresh = disclosures.capture();
    const start = elements["brief-overview"].selectionStart;
    const current = () =>
      fresh() &&
      canUsePanel() &&
      transcript &&
      PanelState.briefKey(transcript) === key &&
      elements["brief-overview"].selectionStart === start &&
      briefSelection() === text;
    const button = elements["brief-track"];
    button.disabled = true;
    try {
      await projects.trackSelection(text.trim(), current);
    } catch {
      if (current())
        announce(
          "Could not load your projects. Select the words again to retry.",
          true,
        );
    } finally {
      button.disabled = false;
    }
  });
  elements["brief-add"].addEventListener("click", () => {
    const kind = ui("brief-filter").value;
    const selected = briefSelection();
    // Consume the text highlight before the modal makes the underlying
    // document inert. Later clicks should start with a clean note.
    if (selected && transcript && !elements["annotation-dialog"].open) {
      const notes = elements["brief-overview"];
      const end = notes.selectionEnd;
      // Chromium restores its last focused selection when opening a modal.
      notes.focus({ preventScroll: true });
      notes.setSelectionRange(end, end);
      elements["brief-add"].focus({ preventScroll: true });
      renderBriefSelection();
    }
    openAnnotationDialog(null, [], selected);
    if (kind && elements["annotation-dialog"].open) {
      elements["annotation-kind"].value = kind;
      showAssignmentFields();
    }
  });
  elements["add-selected"].addEventListener("click", () =>
    openAnnotationDialog(null, [...selectedTurnIds]),
  );
  elements["correct-selected"].addEventListener("click", openCorrectionDialog);
  // Keyboard focus scrolling must clear the sticky selection bar, whose height
  // varies with font, zoom and wrapping; panel.css adds it to scroll-padding.
  // A hidden bar reports 0.
  new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty(
      "--selection-bar-height",
      `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`,
    );
  }).observe(elements["selection-bar"]);

  elements["annotation-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    const draft = annotationDraft;
    if (!draft || draft.saving || !elements["annotation-dialog"].open) return;
    const { original, turnIds, id: annotationId } = draft;
    const findItem = () =>
      transcript?.annotations.find(
        (annotation) => annotation.id === annotationId,
      );
    const current = findItem();
    const field = elements["annotation-text"];
    const feedback = ui("annotation-feedback");
    const previousStillCurrent = original
      ? current?.updatedAt === original.updatedAt &&
        sameBriefItem(current, original)
      : !current;
    if (
      transcript?.id !== draft.sessionId ||
      (!previousStillCurrent && !sameBriefItem(current, draft.pending))
    ) {
      const error =
        "The meeting or Brief item changed. Copy your edits and reopen the original item to review it before saving.";
      feedback.textContent = error;
      field.setCustomValidity(error);
      field.reportValidity();
      field.setCustomValidity("");
      return;
    }
    const owner = ui("action-owner").value.trim();
    const due = ui("action-due").value.trim();
    const description = field.value;
    const assignment = assignmentLine(owner, due);
    const unchanged =
      original &&
      draft.initialText === description &&
      draft.owner === owner &&
      draft.due === due;
    const kind = elements["annotation-kind"].value;
    const item = {
      annotationId,
      kind,
      text: unchanged
        ? original.text
        : assignment
          ? description + "\n" + assignment
          : description,
      turnIds,
      done: kind === "action" && Boolean(current?.done),
    };
    draft.pending = item;
    draft.saving = true;
    ui("annotation-save").disabled = true;
    feedback.textContent = "Saving…";
    let updated;
    try {
      updated = await updateDocument("annotation:upsert", item);
    } finally {
      draft.saving = false;
      if (draft === annotationDraft) ui("annotation-save").disabled = false;
    }
    if (draft !== annotationDraft) return;
    if (!updated) {
      feedback.textContent =
        "Save unconfirmed. Keep this window open and retry.";
      return;
    }
    const saved = updated.annotations?.find((note) => note.id === annotationId);
    const latest = findItem();
    if (
      transcript?.id !== draft.sessionId ||
      !sameBriefItem(saved, item) ||
      !sameBriefItem(latest, saved) ||
      latest.updatedAt !== saved.updatedAt
    ) {
      feedback.textContent =
        "This item changed during saving. Copy your edits and check the latest version in Brief.";
      return;
    }
    if (bookmark?.annotation.id === annotationId) hideBookmark();
    if (
      description !== field.value ||
      kind !== elements["annotation-kind"].value ||
      owner !== ui("action-owner").value.trim() ||
      due !== ui("action-due").value.trim()
    ) {
      Object.assign(draft, {
        original: { ...saved },
        initialText: description,
        owner,
        due,
        pending: null,
      });
      feedback.textContent =
        "Earlier edit saved. Save your new changes when ready.";
      return;
    }
    const filter = ui("brief-filter");
    if (filter?.value && filter.value !== kind && currentView === "brief") {
      filter.value = kind;
      filterBriefItems();
    }
    finishEditor(elements["annotation-dialog"]);
    announce("Meeting Brief item saved.");
  });

  elements["correction-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!editingTurnId) return;
    const updated = await updateDocument(
      "correction:set",
      {
        turnId: editingTurnId,
        text: elements["correction-text"].value,
      },
      "Resolved text updated; original preserved.",
    );
    if (updated) {
      finishEditor(elements["correction-dialog"]);
      editingTurnId = null;
    }
  });

  elements["correction-reset"].addEventListener("click", async () => {
    if (!editingTurnId) return;
    const turn = transcript?.captions.find((item) => item.id === editingTurnId);
    if (!turn) return;
    const updated = await updateDocument(
      "correction:set",
      { turnId: editingTurnId, text: turn.text },
      "Correction removed; original caption restored.",
    );
    if (updated) {
      finishEditor(elements["correction-dialog"]);
      editingTurnId = null;
    }
  });

  elements["glossary-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    const updated = await updateDocument(
      "glossary:upsert",
      {
        term: elements["glossary-term"].value,
        replacement: elements["glossary-replacement"].value,
      },
      "Glossary replacement added.",
    );
    if (updated) {
      elements["glossary-term"].value = "";
      elements["glossary-replacement"].value = "";
    }
  });

  elements["rename-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!editingMeetingId || !Number.isFinite(editingMeetingRevision)) return;
    const sessionId = editingMeetingId;
    const button = /** @type {HTMLButtonElement} */ (
      elements["rename-form"].querySelector('button[type="submit"]')
    );
    if (button.disabled) return;
    button.disabled = true;
    try {
      const response = await request("session:update", {
        sessionId,
        expectedRevision: editingMeetingRevision,
        expectedStartedAt: editingMeetingDocument?.startedAt,
        operation: "rename",
        title: PanelState.singleLineEditValue(
          elements["rename-title"].value,
          editingMeetingTitle,
        ),
      });
      if (viewedSessionId === editingMeetingId) {
        applyDocument(response.data.document);
      }
      finishEditor(elements["rename-dialog"]);
      editingMeetingId = null;
      editingMeetingRevision = null;
      editingMeetingDocument = null;
      await refreshIndex();
      announce("Title updated. The original title is preserved.");
    } catch (error) {
      if (
        error.code === "revision-conflict" &&
        editingMeetingId === sessionId
      ) {
        try {
          const latest = await fetchDocument(sessionId);
          if (editingMeetingId !== sessionId) return;
          // A conflict is not permission to replace the user's unfinished
          // title. Refresh only the precondition; a second explicit save is
          // required after showing the latest durable value for review.
          editingMeetingRevision = latest.revision;
          editingMeetingDocument = latest;
          elements["rename-raw-title"].textContent =
            `This ${isManualNote(latest) ? "note" : "meeting"} changed. The latest saved title is “${latest.title}”. Your title is still here. Review it, then choose Save title again. The original title remains in the lossless backup.`;
          announce(
            "Your unfinished title was kept. Review the latest title before saving again.",
            true,
          );
        } catch {
          announce(
            "The latest meeting could not be read. Your unfinished title is still here; keep this panel open and retry.",
            true,
          );
        }
      }
    } finally {
      button.disabled = false;
    }
  });

  // A written note starts with the writer's tools. A connected model,
  // a held request or an existing preview must remain directly reachable.
  let noteAIExpanded = false;
  function showNoteAI(available) {
    const assistant = elements["ai-assistant"];
    const held = !!parkedPrompts.size || aiGeneration?.hasDrafts();
    const quiet = available && isManualNote(transcript) && !aiStatus.connected;
    const editing =
      quiet &&
      (held ||
        !!elements["ai-custom"].value ||
        !elements["ai-workspace"].hidden);
    if (editing) noteAIExpanded = true;
    const closed = quiet && !noteAIExpanded;
    ui("note-ai-show").hidden = !closed;
    ui("note-ai-hide").hidden = !quiet || closed;
    assistant.hidden = closed || (!available && !held);
  }
  ui("note-ai-show").addEventListener("click", () => {
    if (
      !canUsePanel() ||
      !isManualNote(transcript) ||
      currentView !== "brief" ||
      ui("note-ai-show").hidden
    )
      return;
    noteAIExpanded = true;
    showNoteAI(true);
    ui("ai-assistant-title").focus();
    void aiConnections?.refresh();
  });
  ui("note-ai-hide").addEventListener("click", () => {
    if (
      !canUsePanel() ||
      !isManualNote(transcript) ||
      currentView !== "brief" ||
      ui("note-ai-hide").hidden
    )
      return;
    noteAIExpanded = false;
    showNoteAI(true);
    if (!ui("note-ai-show").hidden) ui("note-ai-show").focus();
    else
      announce(
        "An instruction or preview is open. Finish it before hiding AI tools.",
      );
  });

  /** Last reported OpenRouter connection state; null until checked. */
  let aiStatus = { connected: null, granted: null };
  function aiModelName() {
    const option = elements["ai-model"].selectedOptions?.[0];
    return option && option.value ? option.textContent : "";
  }
  function renderAIStatus(state) {
    if (state) aiStatus = { ...aiStatus, ...state };
    renderAIInvite();
    const model = aiModelName();
    elements["ai-status-text"].textContent = state?.unknown
      ? "Connection not checked yet."
      : aiStatus.connected === null
        ? "Checking connection…"
        : aiStatus.connected && aiStatus.granted
          ? `Connected to OpenRouter${model ? ` · ${model}` : ""}`
          : aiStatus.connected
            ? "Connection saved · OpenRouter access not allowed"
            : "Not connected · copy still works";
    elements["ai-status-connect"].hidden = Boolean(
      aiStatus.connected && aiStatus.granted,
    );
    elements["ai-status-connect"].textContent = aiStatus.connected
      ? "Allow access"
      : "Connect";
    const ready = Boolean(aiStatus.connected && aiStatus.granted);
    elements["ai-model-block"].hidden = !ready;
    if (currentView === "brief" && isManualNote(transcript)) showNoteAI(true);
    // The picker is on the card, so list models as soon as the Brief is
    // open and the connection is usable (cached for 15 minutes).
    if (
      ready &&
      currentView === "brief" &&
      transcript &&
      !elements["ai-assistant"].hidden
    )
      void aiGeneration?.listModels();
  }
  aiConnections = /** @type {any} */ (
    self
  ).MinutesAIConnections.createConnectionUI({
    request: privateRequest,
    canUse: () => !vaultInterrupted && !vaultPreparing,
    onStatus: renderAIStatus,
  });
  elements["ai-status-connect"].addEventListener("click", () => {
    setView("settings");
    elements["ai-connect-oauth"].focus();
  });
  elements["ai-invite-connect"].addEventListener("click", () => {
    setView("settings");
    elements["ai-connect-oauth"].focus();
  });
  elements["ai-invite-dismiss"].addEventListener("click", async () => {
    elements["ai-invite-dismiss"].disabled = true;
    try {
      const response = await request("settings:ai-invite-dismiss", {}, true);
      if (response.ok) settings = response.data.settings || settings;
      else settings = { ...settings, aiInviteDismissedAt: Date.now() };
    } finally {
      elements["ai-invite-dismiss"].disabled = false;
      renderAIInvite();
    }
  });
  elements["ai-model"].addEventListener("change", () => renderAIStatus());

  function pendingOverview() {
    const key = PanelState.briefKey(transcript);
    return Boolean(savingDrafts.has(key) || drafts.snapshot(key));
  }

  aiGeneration = /** @type {any} */ (self).MinutesAIGeneration.createUI({
    request: privateRequest,
    copy: copyText,
    canUse: () => !vaultInterrupted && !vaultPreparing,
    sameScope: (entry) =>
      entry.context === JSON.stringify([aiScopeTurnIds, aiOptions()]),
    owns: (entry) =>
      !!transcript &&
      entry.id === transcript.id &&
      entry.startedAt === transcript.startedAt,
    stale: (entry) =>
      entry.initial.turns === 0 &&
      (pendingOverview() ||
        entry.overviewAt !== transcript.meetingBrief?.updatedAt ||
        !entry.text.endsWith("\n" + transcript.meetingBrief?.overview) ||
        (entry.initial.includeDetails && entry.title !== transcript.title)),
    append: (sessionId, text) => {
      if (
        transcript?.id !== sessionId ||
        savingDrafts.has(PanelState.briefKey(transcript))
      )
        return false;
      const key = PanelState.briefKey(transcript);
      const existing = drafts.value(
        key,
        transcript.meetingBrief?.overview || "",
      );
      editBrief(existing ? `${existing}\n\n${text}` : text);
      renderBriefDraft();
      return true;
    },
    showBrief: () => {
      setView("brief");
      elements["brief-overview"].focus();
      announce(
        isManualNote(transcript)
          ? "Suggestion added to your note draft. Review it and choose Save changes."
          : "Suggestion added to the Brief draft. Existing text was kept. Review it and choose Save overview.",
      );
    },
    onHide: () => {
      elements["ai-preview"].hidden = false;
      elements["ai-preview"].focus({ preventScroll: true });
    },
    connected: () => Boolean(aiStatus.connected && aiStatus.granted),
    preferredModel: () => settings.aiModel || null,
    onModelsLoaded: () => renderAIStatus(),
    onModelChange: (id) => {
      settings = { ...settings, aiModel: id || null };
      renderAIStatus();
      void request("settings:ai-model", { model: id || null }, true).catch(
        () => undefined,
      );
    },
  });

  /** The checked draft-type chip. */
  const aiTemplate = () =>
    /** @type {HTMLInputElement} */ (
      elements["ai-templates"].querySelector("input:checked")
    );
  elements["ai-templates"].addEventListener("change", () => {
    elements["ai-custom-wrap"].hidden = aiTemplate().value !== "custom";
  });
  /** Turn ids the next preview is limited to; null means the whole meeting. */
  let aiScopeTurnIds = null;
  const aiOptions = () => ({
    hideNames: !ui("ai-context-names").checked,
    includeDetails: ui("ai-context-details").checked,
    includeBrief: ui("ai-context-brief").checked,
  });
  function resetAIOptions(selected) {
    ui("ai-context-names").checked = true;
    for (const key of ["details", "brief"])
      ui("ai-context-" + key).checked = !selected;
    ui("ai-context").open = false;
  }
  function describeAIOptions() {
    const opts = aiOptions();
    const note = isManualNote(transcript);
    const imported =
      S.isImportedTurn(transcript?.captions[0]) &&
      transcript.provenance?.kind !== "combined";
    const labels = !note && !(imported && !transcript.speakers.length);
    ui("ai-context-names").parentElement.hidden = !labels;
    ui("ai-details-label").textContent = note
      ? "Note title and creation time"
      : imported
        ? "Title and entered start time"
        : "Meeting title and start time";
    ui("ai-brief-label").textContent = note
      ? "Saved note text"
      : "Saved Brief overview";
    ui("ai-context-help").textContent = labels
      ? "Uncheck speaker labels to number the speakers. Names inside remarks or other text stay visible. Read the preview before sharing."
      : "Names inside the text stay visible. Read the preview before sharing.";
    const context = [
      !labels ? "" : opts.hideNames ? "Numbered speakers" : "Speakers",
      opts.includeBrief ? (note ? "Saved note" : "Saved overview") : "",
      opts.includeDetails ? "title & time" : "",
    ].filter(Boolean);
    ui("ai-context-hint").textContent =
      context.join(" · ") || (note ? "No text selected" : "Text only");
  }
  function changedAIOptions() {
    describeAIOptions();
    if (!elements["ai-workspace"].hidden) {
      aiGeneration.hide();
      if (aiGeneration.hasDrafts())
        announce(
          "Your earlier AI draft is held. Review or discard it before creating a new one.",
        );
      else
        announce(
          "Sharing choices changed. Open a new preview to check the exact text.",
        );
    }
  }
  function syncPrompt() {
    const owner = transcript
      ? JSON.stringify([transcript.id, transcript.startedAt])
      : "";
    if (owner === promptOwner) return;
    if (promptOwner) {
      const text = elements["ai-custom"].value;
      if (text)
        parkedPrompts.set(promptOwner, {
          text,
          template: aiTemplate().value,
          scope: aiScopeTurnIds,
        });
      aiGeneration?.meetingChanged();
      elements["ai-preview"].hidden = false;
    }
    promptOwner = owner;
    noteAIExpanded = false;
    const previous = parkedPrompts.get(owner);
    parkedPrompts.delete(owner);
    elements["ai-custom"].value = previous?.text || "";
    const task = previous?.template || "summary";
    for (const chip of elements["ai-templates"].querySelectorAll("input"))
      chip.checked = chip.value === task;
    elements["ai-custom-wrap"].hidden = task !== "custom";
    aiScopeTurnIds = previous?.scope || null;
    resetAIOptions(!!aiScopeTurnIds);
    renderAIScope();
    ui("ai-held").hidden = parkedPrompts.size === 0;
    ui("ai-held-count").textContent =
      parkedPrompts.size === 1
        ? "One instruction is held for another meeting in this panel."
        : parkedPrompts.size +
          " instructions are held for other meetings in this panel.";
  }
  ui("ai-held-discard").addEventListener("click", () => {
    if (
      parkedPrompts.size &&
      window.confirm(
        "Discard all custom instructions held for other meetings in this panel? Saved styles and meeting notes stay unchanged.",
      )
    ) {
      parkedPrompts.clear();
      ui("ai-held").hidden = true;
    }
  });
  function renderAIScope() {
    const count = aiScopeTurnIds?.length || 0;
    elements["ai-scope"].hidden = count === 0;
    elements["ai-scope-text"].textContent = count
      ? `Transcript · ${count} selected turn${count === 1 ? "" : "s"}`
      : "";
    describeAIOptions();
  }
  ui("ai-context").addEventListener("change", changedAIOptions);
  elements["ai-scope-clear"].addEventListener("click", () => {
    aiScopeTurnIds = null;
    changedAIOptions();
    renderAIScope();
    elements["ai-preview"].focus();
  });
  function startAIPreview() {
    if (!transcript || !canUsePanel()) return;
    const template = aiTemplate();
    const label = template.parentElement.textContent.trim();
    const choices = aiOptions();
    const pending = pendingOverview();
    // Preserve access to edited previews and suggestions. The send guard
    // still verifies their owner, sharing choices and saved source.
    const held = aiGeneration.hasDrafts();
    if (!held && !transcript.captions.length && !aiScopeTurnIds) {
      const note = isManualNote(transcript);
      if (pending) {
        announce(
          note
            ? "Save your note changes before opening a preview."
            : "Save the overview before opening a preview.",
          true,
        );
        if (elements["brief-save"].disabled) elements["brief-overview"].focus();
        else elements["brief-save"].focus();
        return;
      }
      if (!transcript.meetingBrief?.overview?.trim()) {
        announce(
          note
            ? "Write and save some note text before opening a preview."
            : "Save an overview or wait for transcript text before opening a preview.",
          true,
        );
        elements["brief-overview"].focus();
        return;
      }
      if (!choices.includeBrief) {
        ui("ai-context").open = true;
        ui("ai-context-brief").focus();
        announce(
          note
            ? "Include Saved note text to preview this note."
            : "Include the saved overview to preview this meeting without turns.",
          true,
        );
        return;
      }
    }
    const preview = S.aiReadyPreview(
      transcript,
      template.value,
      elements["ai-custom"].value,
      { ...choices, turnIds: aiScopeTurnIds ?? undefined },
    );
    const count = preview.selectedIds?.length || 0;
    if (!held && preview.selectedIds && !count) {
      announce(
        "The selected turns are unavailable. Select new turns or choose Use whole meeting.",
        true,
      );
      elements["ai-scope-clear"].focus();
      return;
    }
    if (count)
      elements["ai-scope-text"].textContent =
        `${preview.source} · ${count} selected turn${count === 1 ? "" : "s"}`;
    if (!held)
      ui("ai-unsaved").hidden = !(
        transcript.captions.length &&
        choices.includeBrief &&
        pending
      );
    aiGeneration.prepare({
      id: transcript.id,
      startedAt: transcript.startedAt,
      title: transcript.title,
      taskLabel: label,
      instruction:
        template.value === "custom"
          ? S.normalizeWhitespace(elements["ai-custom"].value)
          : null,
      turnCount: transcript.captions.length,
      ...preview,
      overviewAt: transcript.meetingBrief?.updatedAt,
      choices,
      task: count
        ? `${label} · ${count} selected turn${count === 1 ? "" : "s"}`
        : label,
      context: JSON.stringify([aiScopeTurnIds, choices]),
    });
    // One primary at a time: the preview's Send takes over while it is open.
    elements["ai-preview"].hidden = true;
    aiGeneration.show();
  }
  elements["ask-ai-selected"].addEventListener("click", () => {
    if (!selectedTurnIds.size) return;
    aiScopeTurnIds = [...selectedTurnIds];
    resetAIOptions(true);
    renderAIScope();
    setView("brief");
    startAIPreview();
  });
  elements["ai-preview"].addEventListener("click", () => {
    startAIPreview();
  });
  elements["ai-copy"].addEventListener("click", async () => {
    const copied = await copyText(elements["ai-output"].value);
    announce(
      copied
        ? "Exact AI-ready text copied. Copying did not send it."
        : "Copy failed. Select the preview text and copy it manually.",
      !copied,
    );
  });

  function showBrief(actions = false) {
    ui("live-assistant-dialog").close();
    ui("live-dialog").close();
    if (actions) ui("brief-filter").value = "";
    setView("brief");
    if (actions) {
      const section = /** @type {HTMLElement|null} */ (
        document.querySelector('.brief-section[data-kind="action"]')
      );
      if (section?.querySelector(".action-check")) {
        section.tabIndex = -1;
        section.focus();
        section.scrollIntoView({ block: "center" });
      } else {
        openAnnotationDialog(null, []);
        elements["annotation-kind"].value = "action";
        showAssignmentFields();
        elements["annotation-text"].focus();
      }
    } else elements["brief-overview"].focus();
  }
  for (const origin of ["review", "assistant"]) {
    ui(origin + "-slides").addEventListener("click", () => {
      ui("live-assistant-dialog").close();
      ui("live-dialog").close();
      setView("slides");
    });
    ui(origin + "-draft").addEventListener("click", () => showBrief());
    ui(origin + "-sources").addEventListener("click", () => {
      ui("live-assistant-dialog").close();
      void livePanel?.compare();
    });
  }
  ui("review-actions").addEventListener("click", () => showBrief(true));
  ui("review-text").addEventListener("click", () => livePanel?.review());
  ui("review-export").addEventListener("click", () => {
    const tools = ui("export-tools");
    tools.open = true;
    tools.querySelector("summary").focus();
    tools.scrollIntoView({ block: "center" });
  });
  elements["receipt-open"].addEventListener("click", () => setView("meetings"));
  elements["receipt-export"].addEventListener(
    "click",
    () => transcript && downloadDocument(transcript, "json"),
  );

  for (const button of ui("archive-shortcuts").children) {
    button.addEventListener("click", () => {
      elements["archive-status"].value = button.dataset.filter;
      elements["archive-status"].dispatchEvent(
        new Event("change", { bubbles: true }),
      );
    });
  }
  ui("archive-retry").addEventListener("click", () => {
    elements["archive-search"].focus({ preventScroll: true });
    void runArchiveSearch();
  });
  elements["archive-search"].addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.repeat) return;
    event.preventDefault();
    if (!archiveSearchPending) void runArchiveSearch();
  });
  elements["archive-search"].addEventListener("input", () => {
    // Revoke the old result immediately, including during the debounce.
    archiveRequests.invalidate();
    resumeSearchFor = null;
    archiveSearchPending = false;
    ui("archive-retry").hidden = true;
    window.clearTimeout(archiveSearchTimer);
    if (!elements["archive-search"].value.trim()) void runArchiveSearch();
    else archiveSearchTimer = window.setTimeout(runArchiveSearch, 450);
  });
  for (const id of [
    "archive-sort",
    "archive-status",
    "archive-speaker",
    "archive-date",
    "archive-content",
  ]) {
    elements[id].addEventListener("change", renderMeetings);
  }
  function openBackupChoices() {
    if (!canUsePanel()) return;
    if (currentView !== "meetings") setView("meetings");
    const tools = ui("library-tools");
    tools.open = true;
    const summary = tools.querySelector("summary");
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: "start" });
  }
  elements["export-all"].addEventListener(
    "click",
    () => void exportAllMeetings(),
  );
  elements["encrypted-backup"].addEventListener(
    "click",
    () => void exportEncryptedBackup(),
  );
  elements["cancel-backup-job"].addEventListener("click", () => {
    if (nativeExportAttempt) nativeExportAttempt.cancelled = true;
    elements["cancel-backup-job"].disabled = true;
    elements["backup-job-status"].textContent =
      "Cancelling backup preparation. No new download will be requested.";
  });
  elements["backup-unlock-form"].addEventListener(
    "submit",
    (event) => void unlockBackup(event),
  );
  const backupKey = /** @type {any} */ (self).MinutesRecoveryCopy.library({
    available: () =>
      canUsePanel() &&
      encryptedImport &&
      elements["backup-unlock-dialog"].open &&
      elements["backup-use-key"].checked &&
      !elements["backup-unlock"].disabled,
    key: elements["backup-credential"],
    unmask: elements["backup-show"],
    error: elements["backup-error"],
    verify: elements["backup-unlock"],
  });
  elements["backup-method"].addEventListener("change", () => {
    backupKey.reset(elements["backup-use-key"].checked);
    elements["backup-credential"].value = "";
    elements["backup-credential"].type = "password";
    elements["backup-show"].checked = false;
    elements["backup-error"].textContent = "";
    elements["backup-credential-label"].textContent = elements["backup-use-key"]
      .checked
      ? "Backup recovery key"
      : "Backup passphrase";
  });
  elements["backup-show"].addEventListener("change", () => {
    elements["backup-credential"].type = elements["backup-show"].checked
      ? "text"
      : "password";
  });
  elements["backup-unlock-dialog"].addEventListener("close", () => {
    // Native close events are queued. An old dialog's cleanup must not cancel
    // a newer file read or clear a newly reopened credential form.
    if (
      elements["backup-unlock-dialog"].open ||
      backupUnlockAttempt !== backupAttempt
    )
      return;
    backupAttempt += 1;
    backupUnlockAttempt = 0;
    cancelBackupVerification();
    encryptedImport = false;
    elements["backup-unlock-form"].reset();
    elements["backup-method"].disabled = false;
    elements["backup-credential"].type = "password";
    elements["backup-progress"].textContent = "";
    elements["backup-unlock"].disabled = false;
  });
  elements["import-dialog"].addEventListener("close", () => {
    if (vaultInterrupted || elements["import-dialog"].open) return;
    disposePendingImportReader();
    pendingImport = null;
    pendingEvidence = null;
    resetImportRecovery();
    elements["import-preview"].replaceChildren();
  });
  elements["import-dialog"].addEventListener("cancel", (event) => {
    if (elements["import-confirm"].disabled) {
      event.preventDefault();
      requestImportStop();
    }
  });
  elements["restore-backup"].addEventListener("click", () =>
    elements["restore-file"].click(),
  );
  elements["retained-originals"].addEventListener("click", () => {
    if (backupBusy) return;
    openDialog(elements["originals-dialog"]);
    void loadRetainedOriginals();
  });
  elements["originals-refresh"].addEventListener(
    "click",
    () => void loadRetainedOriginals(),
  );
  elements["originals-source"].addEventListener(
    "change",
    () => void previewRetainedOriginal(),
  );
  elements["originals-meeting"].addEventListener(
    "change",
    originalMeetingSelection,
  );
  elements["originals-previous"].addEventListener("click", () => {
    if (originalsPage) void previewRetainedOriginal(originalsPage.offset - 50);
  });
  elements["originals-next"].addEventListener("click", () => {
    if (originalsPage) void previewRetainedOriginal(originalsPage.offset + 50);
  });
  elements["originals-export"].addEventListener(
    "click",
    () => void downloadRetainedOriginal(),
  );
  elements["originals-restore"].addEventListener(
    "click",
    previewRetainedMeeting,
  );
  elements["originals-dialog"].addEventListener("close", () => {
    if (vaultInterrupted || elements["originals-dialog"].open) return;
    originalsAttempt++;
    originalsPage = null;
    elements["originals-source"].replaceChildren();
    elements["originals-meeting"].replaceChildren();
    elements["originals-description"].textContent = "";
    elements["originals-download-scope"].textContent = "";
    elements["originals-meeting-info"].textContent = "";
    elements["originals-status"].textContent = "";
  });
  elements["clear-meeting-selection"].addEventListener("click", () => {
    selectedMeetingIds.clear();
    renderMeetings();
  });
  elements["combine-meetings"].addEventListener("click", async () => {
    if (selectedMeetingIds.size < 2 || holdMeetingEdits(null)) return;
    const isCurrent = viewRequests.begin();
    const sourceCount = selectedMeetingIds.size;
    elements["combine-meetings"].disabled = true;
    try {
      const response = await request("archive:combine", {
        sessionIds: [...selectedMeetingIds],
      });
      selectedMeetingIds.clear();
      if (isCurrent() && !holdMeetingEdits(response.data.document.id)) {
        archiveViewPinned = true;
        applyDocument(response.data.document, true);
        setView("transcript");
      }
      await refreshIndex();
      if (archiveQuery) await runArchiveSearch();
      const warnings = response.data.warnings?.length
        ? ` ${response.data.warnings.join(" ")}`
        : "";
      announce(
        `${sourceCount} meetings combined by timestamp. Originals were kept.${warnings}`,
      );
    } catch {
      renderMeetingSelection();
    }
  });
  elements["restore-file"].addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    void previewImport(file);
  });
  elements["copy-diagnostics"].addEventListener("click", async () => {
    const report = supportDiagnosticReport();
    if (!report) {
      announce("Open the active Teams meeting to collect diagnostics.", true);
      return;
    }
    const copied = await copyText(JSON.stringify(report, null, 2));
    announce(
      copied
        ? "Privacy-safe diagnostics copied. No meeting text included."
        : "Copy failed. Keep diagnostics open and try again.",
      !copied,
    );
  });
  elements["import-confirm"].addEventListener(
    "click",
    () => void importPendingBackup(),
  );
  elements["import-recovery"].addEventListener(
    "click",
    () => void downloadImportOriginal(),
  );

  document.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button === importCancel && elements["import-confirm"].disabled) {
        requestImportStop();
        return;
      }
      button.closest("dialog")?.close();
    });
  });

  document.querySelectorAll("button[data-view]").forEach((rawTab) => {
    const tab = /** @type {HTMLElement} */ (rawTab);
    tab.addEventListener("click", () => {
      if (tab.dataset.view === "meetings") return openLibrary();
      // A first note gets a short welcome. On return go straight to the
      // user's notes. Keep any held prompts reachable.
      if (
        tab.dataset.view === "brief" &&
        !transcript &&
        !parkedPrompts.size &&
        !aiGeneration?.hasDrafts() &&
        meetings.some(isManualNote)
      )
        return browseWrittenNotes();
      setView(tab.dataset.view);
    });
  });
  elements["settings-back"].addEventListener("click", () =>
    setView(lastMainView),
  );
  elements["empty-diagnostics"].addEventListener("click", () => {
    setView("settings");
    elements.diagnostics.open = true;
    elements["copy-diagnostics"].focus();
  });

  function setLibraryFilters(content) {
    elements["archive-sort"].value = "newest";
    elements["archive-status"].value = "all";
    elements["archive-speaker"].value = "";
    elements["archive-date"].value = "";
    elements["archive-content"].value = content;
  }
  function reflectLibrary() {
    if (currentView !== "meetings") return;
    const heading = ui("library-heading");
    const title = noteCollection ? "Written notes" : "Notes & meetings";
    if (heading.textContent !== title) heading.textContent = title;
    const target = noteCollection ? "brief" : "meetings";
    document.querySelectorAll(".view-tabs button[data-view]").forEach((tab) => {
      if (tab.getAttribute("data-view") === target) {
        if (!tab.hasAttribute("aria-current"))
          tab.setAttribute("aria-current", "page");
      } else if (tab.hasAttribute("aria-current"))
        tab.removeAttribute("aria-current");
    });
  }
  function openLibrary() {
    if (!canUsePanel()) return;
    if (noteCollection) {
      // Only undo the filter established by the dedicated Notes shortcut.
      // Preserve any explicit changes to search, dates, people and status.
      if (elements["archive-content"].value === "notes")
        elements["archive-content"].value = "all";
      noteCollection = false;
    }
    setView("meetings");
  }
  function browseWrittenNotes() {
    if (!canUsePanel()) return;
    noteCollection = !transcript;
    setLibraryFilters("notes");
    elements["archive-search"].value = "";
    ui("archive-filter-details").open = false;
    // Invalidate an unfinished search before drawing a dedicated notes list.
    void runArchiveSearch();
    setView("meetings");
    elements["archive-search"].focus({ preventScroll: true });
  }
  ui("brief-browse").addEventListener("click", browseWrittenNotes);
  ui("archive-clear-content").addEventListener("click", () => {
    elements["archive-content"].value = "all";
    renderMeetings();
    elements["archive-search"].focus({ preventScroll: true });
  });
  elements["archive-reset-filters"].addEventListener("click", () => {
    setLibraryFilters("all");
    renderMeetings();
    announce("Meeting filters reset.");
  });

  document.addEventListener("keydown", (event) => {
    if (
      vaultInterrupted ||
      vaultPreparing ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.key.toLowerCase() !== "f" ||
      document.querySelector("dialog[open]")
    )
      return;
    const search =
      currentView === "transcript"
        ? elements.search
        : currentView === "meetings"
          ? elements["archive-search"]
          : null;
    if (!search || search.closest("[hidden]")) return;
    event.preventDefault();
    search.focus();
    search.select();
  });

  elements.search.addEventListener("input", (event) => {
    query = /** @type {HTMLInputElement} */ (event.target).value;
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    transcriptWindowEnd = null;
    stickToLive = !query.trim() && !filterSpeakerId;
    renderTranscript(true);
  });

  ui("open-note").addEventListener("click", () => setView("brief"));
  elements["brief-read-transcript"].addEventListener("click", () => {
    // Leaving the Brief is not a save, discard, filter reset or selection
    // change. Keep the draft mounted and focus only the next reading target.
    setView("transcript");
    stickToLive = false;
    const target =
      elements.transcript.querySelector(".turn-select") || elements.search;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center", behavior: "instant" });
  });

  elements["clear-speaker-filter"].addEventListener("click", () => {
    filterSpeakerId = null;
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    transcriptWindowEnd = null;
    stickToLive = false;
    renderTranscript();
    elements.search.focus({ preventScroll: true });
  });

  elements["clear-search"].addEventListener("click", () => {
    query = "";
    filterSpeakerId = null;
    elements.search.value = "";
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    transcriptWindowEnd = null;
    // Clearing filters is a review action, not permission to jump to the tail.
    stickToLive = false;
    renderTranscript();
    elements.search.focus({ preventScroll: true });
  });

  function closeTurnLocator() {
    ui("turn-go").setAttribute("aria-expanded", "false");
    ui("turn-locator").hidden = true;
    ui("turn-target").value = "";
    ui("turn-target").removeAttribute("aria-invalid");
    ui("turn-locator-status").textContent = "";
  }
  ui("turn-go").addEventListener("click", () => {
    if (!ui("turn-locator").hidden) return closeTurnLocator();
    ui("turn-locator").hidden = false;
    ui("turn-go").setAttribute("aria-expanded", "true");
    ui("turn-target").focus();
  });
  ui("turn-locator").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeTurnLocator();
      ui("turn-go").focus();
    }
  });
  ui("turn-locator").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!transcript || currentView !== "transcript" || vaultInterrupted) return;
    const target = ui("turn-target");
    const row = PanelState.locateTurn(
      transcript.captions,
      transcript.startedAt,
      target.value,
    );
    if (!row) {
      ui("turn-locator-status").textContent =
        "Choose turn 1 to " +
        transcript.captions.length.toLocaleString() +
        " or a time within the transcript, such as 02:15.";
      target.setAttribute("aria-invalid", "true");
      target.focus();
      target.select();
      return;
    }
    closeTurnLocator();
    jumpToTurn(row.id);
  });
  ui("turns-top").addEventListener("click", () => {
    elements.search.focus({ preventScroll: true });
    elements.search.scrollIntoView({ block: "center", behavior: "instant" });
  });
  function moveRange(action) {
    const { start, end, capacity, after, before } = range;
    const expanding = action === "expand";
    const backward =
      action === "first" || action === "earlier" || (expanding && before > 0);
    // Near the beginning expansion can append below as well as prepend.
    // Anchor the previously first row, independent of changes after it.
    const previousTop =
      expanding && backward
        ? elements.transcript.firstElementChild?.getBoundingClientRect().top
        : undefined;
    stickToLive = false;
    if (expanding) transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE * 2;
    const total = end + after;
    if (action === "first") transcriptWindowEnd = capacity;
    else if (action === "last") transcriptWindowEnd = total;
    else if (expanding)
      transcriptWindowEnd = backward ? end : end + TRANSCRIPT_PAGE_SIZE;
    else transcriptWindowEnd = backward ? start : end + capacity;
    renderTranscript(true);
    const anchor = expanding
      ? backward
        ? start
        : end
      : action === "later"
        ? end
        : action === "last"
          ? total - 1
          : range.start;
    const row = elements.transcript.children[Math.max(0, anchor - range.start)];
    if (row && previousTop !== undefined)
      window.scrollBy({
        top: row.getBoundingClientRect().top - previousTop,
        behavior: "instant",
      });
    const target = row?.querySelector(".turn-select");
    if (target) {
      target.focus({ preventScroll: true });
      const { top, bottom } = target.getBoundingClientRect();
      if (!expanding || !backward || top < 0 || bottom > window.innerHeight)
        target.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }
  elements["load-more-turns"].addEventListener("click", () =>
    moveRange("expand"),
  );
  for (const direction of ["first", "earlier", "later", "last"])
    ui(direction + "-turns").addEventListener("click", () =>
      moveRange(direction),
    );
  ui("turns-continue").addEventListener("click", () => moveRange("later"));

  window.addEventListener("scroll", () => {
    if (
      currentView !== "transcript" ||
      !transcript?.captions.length ||
      transcript.captureStatus === "ended" ||
      query.trim() ||
      filterSpeakerId
    )
      return;
    // Ignore delayed feedback from our own follow. Scrolling away by wheel,
    // keyboard, focus or scrollbar still pins the reader's current window.
    if (stickToLive && (followFrame !== null || followedTop === window.scrollY))
      return;
    followedTop = null;
    const root = document.documentElement;
    const nearBottom =
      root.scrollHeight - window.scrollY - window.innerHeight < 100 &&
      !range.after;
    stickToLive = nearBottom;
    renderCapturedMarker();
    renderJumpToLive();
  });

  elements["jump-live"].addEventListener("click", () => {
    query = "";
    filterSpeakerId = null;
    elements.search.value = "";
    stickToLive = true;
    transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
    transcriptWindowEnd = null;
    renderTranscript();
    elements["jump-live"].hidden = true;
  });

  elements.copy.addEventListener("click", async () => {
    if (!transcript) return;
    const copied = await copyText(S.toMarkdown(transcript));
    announce(
      copied
        ? "Transcript copied as Markdown."
        : "Copy failed. Use the Markdown download instead.",
      !copied,
    );
  });
  elements.md.addEventListener(
    "click",
    () => transcript && downloadDocument(transcript, "md"),
  );
  elements.json.addEventListener(
    "click",
    () => transcript && downloadDocument(transcript, "json"),
  );

  async function callCommand(command) {
    const sessionId = activeSessionId,
      tabId = activeTabId;
    if (
      !sessionId ||
      !Number.isInteger(tabId) ||
      !activeCapture?.captureAllowed
    )
      return;
    const away = transcript?.id !== sessionId;
    const name = away
      ? meetings.find((m) => m.id === sessionId)?.title
      : transcript.title;
    if (
      command === "end" &&
      !confirm(
        "End capture for “" +
          (name || "Teams") +
          "” (tab " +
          tabId +
          ") and archive it in the Library?",
      )
    )
      return;
    if (command !== "resume") void slides?.stop();
    try {
      let expectedRevision = PanelState.captureRevision(transcript);
      if (away) {
        // An archive's revision cannot authorize a command on the live call.
        // Re-read the tab identity without reading any of its words.
        const { data } = await request("session:get", {
          tabId,
          includeDocument: false,
        });
        if (
          data.activeSessionId !== sessionId ||
          data.capture?.sessionId !== sessionId ||
          !data.capture.captureAllowed ||
          data.capture.captureStatus === "ended" ||
          activeSessionId !== sessionId ||
          activeTabId !== tabId ||
          (command !== "end" &&
            (data.capture.captureStatus === "paused") !==
              (command === "resume"))
        ) {
          await refreshIndex();
          renderHeader();
          return announce(
            "The active call changed. Check its status before retrying.",
            true,
          );
        }
        expectedRevision = data.capture.revision;
      }
      const response = await request("session:command", {
        tabId,
        sessionId,
        expectedRevision,
        command,
      });
      if (
        activeSessionId !== sessionId ||
        response.data.document.id !== sessionId
      )
        return;
      if (transcript?.id === sessionId) {
        if (command === "end") {
          stickToLive = false;
          transcriptVisibleLimit = TRANSCRIPT_PAGE_SIZE;
          transcriptWindowEnd = null;
        }
        applyDocument(response.data.document, false, true);
        if (command === "end") {
          setView("transcript");
          ui("receipt-title").tabIndex = -1;
          ui("receipt-title").focus();
          window.scrollTo({ top: 0 });
        }
      }
      if (command === "end" || away) {
        await refreshIndex();
        renderHeader();
      }
      if (command === "end" && !away) return;
      showToast(
        command === "end"
          ? "Meeting ended and archived."
          : command === "pause"
            ? "Capture paused. AI audio and slides stopped."
            : "Teams captions resumed. Restart audio and slides separately.",
      );
    } catch (error) {
      if (error.code === "revision-conflict") {
        if (transcript?.id === sessionId) await loadSession(sessionId);
        else {
          await refreshIndex();
          renderHeader();
        }
      }
    }
  }
  elements.pause.addEventListener("click", () =>
    callCommand(transcript?.captureStatus === "paused" ? "resume" : "pause"),
  );
  ui("pause-current").addEventListener("click", () =>
    callCommand(activeCapture?.captureStatus === "paused" ? "resume" : "pause"),
  );
  ui("audio-current").addEventListener("click", async () => {
    const sessionId = activeSessionId;
    if (
      !sessionId ||
      activeCapture?.sessionId !== sessionId ||
      !activeCapture.livePhase
    )
      return;
    try {
      await request("live:stop", { sessionId });
      await refreshIndex();
    } catch {
      /* The transport reports unconfirmed or failed commands. */
    }
  });
  ui("end-current").addEventListener("click", () => callCommand("end"));
  elements.end.addEventListener("click", () => callCommand("end"));

  elements.save.addEventListener("click", async () => {
    if (!transcript || !canUsePanel()) return;
    if (
      transcript.saveStatus === "saved" &&
      drafts.snapshot(PanelState.briefKey(transcript))
    ) {
      setView("brief");
      elements["brief-overview"].focus();
      return;
    }
    if (transcript.saveStatus !== "error") return;
    const sessionId = transcript.id;
    const startedAt = transcript.startedAt;
    try {
      const response = await request("session:update", {
        sessionId,
        expectedRevision: PanelState.captureRevision(transcript),
        expectedStartedAt: startedAt,
        operation: "save:retry",
      });
      if (
        transcript?.id !== sessionId ||
        transcript.startedAt !== startedAt ||
        response.data.document.id !== sessionId ||
        response.data.document.startedAt !== startedAt
      )
        return;
      applyDocument(response.data.document);
      showToast("Meeting saved locally.");
    } catch {
      // request() already surfaced the durable storage error.
    }
  });

  // The open document may be an archive. Only the current tab determines
  // whether this control offers setup, resumes an existing view or starts over.
  function meetingLauncher() {
    if (!activeSessionId) return "Live setup";
    const current =
      activeCapture?.sessionId === activeSessionId ? activeCapture : null;
    const status =
      transcript?.id === activeSessionId
        ? transcript.captureStatus
        : current?.captureStatus;
    if (status === "ended") return "New capture";
    if (!current) return "Check call";
    return current.captureAllowed ? "Back to call" : "Review setup";
  }
  function renderMeetingLauncher() {
    const button = elements["new-meeting"];
    const label = meetingLauncher();
    if (button.textContent.trim() === label) return;
    button.textContent = label;
    if (label === "Live setup") button.setAttribute("aria-haspopup", "dialog");
    else button.removeAttribute("aria-haspopup");
  }
  function showLiveGuide() {
    if (!vaultPreparing && !vaultInterrupted) openDialog(ui("live-guide"));
  }
  ui("home-live").addEventListener("click", showLiveGuide);

  elements["new-meeting"].addEventListener("click", async () => {
    if (vaultInterrupted || vaultPreparing) return;
    const expectedSessionId = activeSessionId;
    const tabId = activeTabId;
    if (!expectedSessionId || !Number.isInteger(tabId)) return showLiveGuide();
    if (meetingLauncher() !== "New capture") {
      if (await loadActive()) setView("transcript");
      return;
    }
    if (
      holdMeetingEdits(null) ||
      !confirm(
        "Start a new capture in this Teams tab? The previous meeting will stay in the Library.",
      )
    )
      return;
    const isCurrent = viewRequests.begin();
    try {
      const selected = await activeTab();
      if (!isCurrent() || vaultInterrupted || vaultPreparing) return;
      if (
        tabId !== selected ||
        tabId !== activeTabId ||
        expectedSessionId !== activeSessionId ||
        meetingLauncher() !== "New capture"
      ) {
        await followActiveTab();
        return announce(
          "The current tab changed. Check the meeting before starting again.",
          true,
        );
      }
      const response = await request("session:new", {
        tabId,
        expectedSessionId,
      });
      if (tabId !== activeTabId || vaultInterrupted || vaultPreparing) return;
      if (!isCurrent()) {
        // The worker can post the replacement over the live channel before
        // its reply arrives. Only follow our own request from the Library.
        const nextId = response.data.document.id;
        if (
          activeSessionId !== nextId ||
          currentView !== "meetings" ||
          archiveViewPinned
        )
          return;
        // A notice without the document can also have begun a baseline read.
        // Do not navigate a meeting the user chose in the meantime.
        if (transcript?.id === expectedSessionId && !hasPinnedEditor()) {
          if (!(await loadActive())) return;
        }
        if (
          activeSessionId === nextId &&
          transcript?.id === nextId &&
          currentView === "meetings" &&
          !archiveViewPinned
        )
          setView("transcript");
        return;
      }
      if (holdMeetingEdits(response.data.document.id)) {
        archiveViewPinned = true;
        await refreshIndex();
        return;
      }
      activeSessionId = response.data.document.id;
      activeCapture = response.data.capture || null;
      applyDocument(response.data.document, true);
      setView("transcript");
      announce(
        activeCapture?.captureAllowed
          ? "New capture is waiting for captions."
          : "New meeting created. Review and start capture.",
      );
    } catch (error) {
      if (error.code === "stale-session") await followActiveTab();
    }
  });

  ui("minutes-home").addEventListener("click", async () => {
    if (!canUsePanel()) return;
    // Back to the active tab uses the ordinary navigation and draft checks.
    if (
      (transcript || activeSessionId || readRecovery) &&
      transcript?.id !== activeSessionId &&
      !(await loadActive())
    )
      return;
    if (!canUsePanel()) return;
    setView("transcript");
    const target = ui("home").hidden
      ? ui("transcript-tab")
      : ui("home-heading");
    target.focus({ preventScroll: true });
  });
  elements["return-live"].addEventListener("click", () => {
    if (activeSessionId)
      void loadActive().then((loaded) => {
        if (loaded) setView("transcript");
      });
    else {
      setView("meetings");
      elements["archive-search"].focus({ preventScroll: true });
    }
  });
  elements["action-error-dismiss"].addEventListener("click", () => {
    elements["action-error"].hidden = true;
    const viewButton = /** @type {HTMLElement | null} */ (
      document.querySelector(`[data-view="${currentView}"]`)
    );
    viewButton?.focus();
  });

  elements["recovery-retry"].addEventListener("click", async () => {
    elements["recovery-retry"].disabled = true;
    try {
      const sessionId =
        readRecovery?.sessionId ||
        meetings.find((meeting) => meeting.storageIssue)?.id;
      if (sessionId) await loadSession(sessionId);
      else await loadActive();
    } finally {
      elements["recovery-retry"].disabled = false;
    }
  });
  elements["recovery-restore"].addEventListener("click", () =>
    elements["restore-file"].click(),
  );
  elements["recovery-export"].addEventListener("click", async () => {
    elements["recovery-export"].disabled = true;
    try {
      const response = await requestDisclosure("migration:export");
      downloadBlob(
        JSON.stringify(response.data, null, 2),
        `minutes-legacy-recovery-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
        "application/json",
      );
      announce(
        "Recovery download requested. Check that the JSON file was saved. Existing storage is unchanged.",
      );
    } catch (error) {
      elements["action-error-message"].textContent =
        error.message ||
        "Legacy recovery export failed. Keep this browser profile and retry.";
      elements["action-error"].hidden = false;
      announce(elements["action-error-message"].textContent, true, false);
    } finally {
      elements["recovery-export"].disabled = false;
    }
  });
  elements["clear-selection"].addEventListener("click", () => {
    clearTurnSelection();
    renderTranscript();
  });
  elements["assign-selected"].addEventListener("click", () =>
    setView("people"),
  );
  elements["assignment-cancel"].addEventListener("click", () => {
    elements["assignment-new-name"].value = "";
    clearTurnSelection();
    renderSelection();
  });

  elements["assignment-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!transcript || !selectedTurnIds.size) return;
    const sessionId = transcript.id;
    const speakerId = elements["assignment-speaker"].value;
    const displayName = elements["assignment-new-name"].value;
    if (!speakerId && !displayName.trim()) {
      announce("Choose a person or enter a new name.", true);
      return;
    }
    try {
      const response = await request("speaker:assign", {
        sessionId: transcript.id,
        expectedRevision: transcript.revision,
        expectedStartedAt: transcript.startedAt,
        turnIds: [...selectedTurnIds],
        ...(speakerId ? { speakerId } : { displayName }),
      });
      if (transcript?.id === sessionId) {
        clearTurnSelection();
        elements["assignment-new-name"].value = "";
        applyDocument(response.data.document);
      }
      announce("Speaker assignment saved.");
    } catch (error) {
      if (error.code === "revision-conflict" && transcript?.id === sessionId)
        await loadSession(sessionId);
    }
  });

  function acceptVaultRevision(revision) {
    if (
      vaultLeaving ||
      !Number.isSafeInteger(revision) ||
      revision < vaultRevision
    )
      return false;
    vaultRevision = revision;
    return true;
  }
  function releaseVaultPanel() {
    if (vaultInterrupted) return; // Unlock never reveals held text automatically.
    const needsRefresh = vaultPreparing;
    vaultPreparing = false;
    workspace.inert = false;
    clearTimeout(vaultCheckTimer);
    vaultCheckTimer = null;
    if (needsRefresh)
      void (viewedSessionId ? loadSession(viewedSessionId) : loadActive());
    // A dirty panel can veto preparation after its project binding was
    // dropped. Restore it without replacing the unsaved meeting.
    else if (transcript) projects?.refresh(true);
  }
  function cancelScheduledReads() {
    cancelPendingPaint();
    if (followFrame !== null) cancelAnimationFrame(followFrame);
    followFrame = null;
    meetingIndex.reset();
    indexRequests.invalidate();
    archiveRequests.invalidate();
    resumeSearchFor = null;
    archiveSearchPending = false;
    activationRequests.invalidate();
    window.clearTimeout(archiveSearchTimer);
  }

  function clearLockedPanel() {
    excerpt.clear();
    starterList();
    setCallFocus(false);
    largeInput.clear();
    briefOutlines.clear();
    if (vaultLeaving) return;
    importTarget = null;
    // Keep open drafts only in memory across involuntary key loss. The
    // interruption screen controls when the closed editors can reappear.
    draftShelf.hold();
    noteComposer.hold();
    transcriptImport.hold();
    videoTools.clear();
    subtitleExport.clear();
    noteAIExpanded = false;
    experience.clear();
    turnView.clear();
    archiveFilter.clear();
    captureHealthPanel?.reset();
    projects?.beforeLock();
    livePanel?.clear();
    slides?.clear();
    hideBookmark();
    cancelScheduledReads();
    aiConnections?.suspend();
    aiGeneration?.suspend();
    cancelBackupVerification();
    disclosures.invalidate();
    panelChannel?.pause();
    vaultStatusRequests.invalidate();
    clearTimeout(vaultCheckTimer);
    vaultCheckTimer = null;
    clearHomeRecent();
    if (vaultInterrupted) return;
    if (hasUnsavedVaultEdits()) {
      vaultInterrupted = true;
      vaultPreparing = false;
      viewRequests.invalidate();
      interruptedSelection = [...selectedTurnIds];
      interruptedFocus = document.activeElement;
      interruptedDialog = document.querySelector("dialog[open]");
      // Originals belong to the library, not the previously viewed meeting.
      // Only a read-only manager with no meeting-bound work may fall back when
      // that unrelated meeting disappears. Actual drafts keep snapshot recovery.
      interruptedOriginalsOnly =
        interruptedDialog === elements["originals-dialog"] &&
        !hasMeetingDrafts() &&
        selectedTurnIds.size === 0;
      const snapshot =
        interruptedDialog === elements["rename-dialog"]
          ? editingMeetingDocument
          : transcript;
      heldSnapshot = snapshot ? S.exportableDocument(snapshot) : null;
      heldCopyAttempt = null;
      document.getElementById("vault-interruption-copy-options").hidden = true;
      heldCopyConfirmed.checked = false;
      heldCopyButton.disabled = true;
      // Verification credentials are never preserved as drafts. Its source file
      // can be selected again; other editor inputs and pending import work remain.
      const verificationOnly =
        interruptedDialog === elements["backup-unlock-dialog"] &&
        !hasMeetingDrafts() &&
        selectedTurnIds.size === 0 &&
        !pendingImport?.length &&
        !pendingEvidence?.length;
      if (interruptedDialog === elements["backup-unlock-dialog"])
        interruptedDialog = null;
      for (const dialog of Array.from(
        document.querySelectorAll("dialog[open]"),
      ))
        /** @type {HTMLDialogElement} */ (dialog).close();
      workspace.inert = true;
      workspace.hidden = true;
      interruption.hidden = false;
      document.getElementById("vault-interruption-title").textContent =
        verificationOnly
          ? "Backup verification stopped"
          : "Unsaved work is being held";
      document.getElementById("vault-interruption-description").textContent =
        verificationOnly
          ? "The vault locked while this backup was being checked. Nothing was imported."
          : "Your meeting and edits are hidden, not discarded. Unlock the vault if needed, then choose how to return.";
      document.getElementById("vault-interruption-retention").textContent =
        verificationOnly
          ? "Your original file and saved meetings are unchanged. Unlock and return, then choose the backup again to restart verification."
          : "Keep this panel open. Unsaved edits remain only in its memory; closing or refreshing it loses them. Nothing is automatically saved or uploaded.";
      document.getElementById("vault-interruption-return").textContent =
        verificationOnly ? "Return to meetings" : "Return to unsaved work";
      interruptionStatus.textContent = verificationOnly
        ? "Unlock the vault, then return here and choose the backup again."
        : "Unlock the vault, then return here to review and save your edits. Keep this panel open.";
      document.getElementById("vault-interruption-title").focus();
      return;
    }
    // Navigation is asynchronous. Make this panel terminal before removing
    // controls so queued timer ticks, re-reads and duplicate lock notices
    // cannot repaint it, even during a forced lock from another window.
    vaultLeaving = vaultPreparing = true;
    clearInterval(headerTimer);
    viewRequests.invalidate();
    backupAttempt += 1;
    encryptedImport = null;
    pendingImport = null;
    pendingEvidence = null;
    transcript = null;
    capturedItem = null;
    meetings = [];
    meetingCards.clear();
    peopleCards.clear();
    turnElements.clear();
    drafts.clear();
    identityDrafts.clear();
    workspace.replaceChildren();
    workspace.hidden = true;
    location.replace(chrome.runtime.getURL("vault.html"));
  }
  function reconcileVaultState(state) {
    if (!acceptVaultRevision(state?.lockRevision)) return;
    if (state.state === "locked") clearLockedPanel();
    else if (state.state === "unlocked" && state.lockPhase === "cancelled")
      releaseVaultPanel();
  }

  async function checkVaultAvailability() {
    if (vaultLeaving) return;
    const isCurrent = vaultStatusRequests.begin();
    try {
      const response = await privateRequest({
        type: "vault:status",
        version: 2,
      });
      if (!isCurrent() || !response?.ok) return;
      const state = response.data;
      if (
        ["locked", "setup-required", "migration-pending"].includes(state.state)
      ) {
        if (acceptVaultRevision(state.lockRevision)) clearLockedPanel();
      } else if (vaultPreparing) reconcileVaultState(state);
    } catch {
      // A failed read is not proof of a lock. Existing error/retry controls and
      // held drafts remain; never erase work merely because messaging failed.
    }
  }

  async function returnToHeldWork() {
    if (!vaultInterrupted || vaultRestoring) return;
    const button = /** @type {HTMLButtonElement} */ (
      document.getElementById("vault-interruption-return")
    );
    button.disabled = true;
    vaultRestoring = true;
    interruptionStatus.textContent =
      "Checking the vault and the original meeting…";
    try {
      const status = await privateRequest({
        type: "vault:status",
        version: 2,
      });
      if (
        !status?.ok ||
        status.data.state !== "unlocked" ||
        status.data.lockPhase !== "cancelled"
      )
        throw new Error(
          "The vault is not available yet. Unlock it in the other tab, then return here. Your edits remain held.",
        );
      if (!acceptVaultRevision(status.data.lockRevision))
        throw new Error(
          "Vault state changed. Check again; your edits remain held.",
        );
      // An import can reuse a deleted ID. Check the original start before
      // binding any held edits or selected turns to the returned document.
      const original = heldSnapshot;
      const originalId = original?.id || viewedSessionId;
      const target = original && {
        startedAt: original.startedAt,
        valid: () => vaultInterrupted && heldSnapshot === original,
      };
      let refreshed = originalId
        ? await loadSession(originalId, target)
        : await loadActive();
      let returnedToOriginals = false;
      if (
        !refreshed &&
        interruptedOriginalsOnly &&
        interruptedDialog === elements["originals-dialog"]
      ) {
        // Refresh the library without reviving or overwriting the absent view.
        // loadActive still reports genuine vault/library read failures.
        refreshed = await loadActive();
        returnedToOriginals = refreshed;
      }
      if (!refreshed) {
        document.getElementById("vault-interruption-copy-options").hidden =
          !heldSnapshot;
        throw new Error(
          "The original meeting could not be read. Your edits remain held. Keep this panel open and retry after resolving the vault or meeting error.",
        );
      }
      // Check again after the asynchronous meeting read before exposing text.
      const confirmed = await privateRequest({
        type: "vault:status",
        version: 2,
      });
      if (
        !confirmed?.ok ||
        confirmed.data.state !== "unlocked" ||
        confirmed.data.lockPhase !== "cancelled" ||
        !acceptVaultRevision(confirmed.data.lockRevision)
      )
        throw new Error(
          "Vault state changed while checking. Your edits remain hidden; unlock and try again.",
        );
      revealHeldWork();
      announce(
        returnedToOriginals
          ? "Original recovery reopened. The previously viewed meeting is unavailable; no meeting edits were discarded."
          : "Held edits restored for review. Check the latest meeting before saving; nothing was automatically applied.",
      );
    } catch (error) {
      interruptionStatus.textContent =
        error.message ||
        "Could not return to held edits. Keep this panel open and retry.";
    } finally {
      vaultRestoring = false;
      button.disabled = false;
    }
  }
  function revealHeldWork() {
    for (const id of interruptedSelection)
      if (transcript?.captions.some((turn) => turn.id === id))
        selectedTurnIds.add(id);
    vaultInterrupted = false;
    workspace.inert = false;
    workspace.hidden = false;
    interruption.hidden = true;
    void experience.reload();
    // During the protected read, the workspace was still inert and its
    // preference layer was suspended. Check membership again now.
    if (transcript) projects?.refresh(true);
    renderVisibleDocument();
    if (currentView === "meetings") draftShelf.render();
    noteComposer.resume();
    transcriptImport.resume();
    // Temporary source dialogs remove themselves on close. Restore their
    // underlying editor without reviving a detached or obsolete preview.
    if (interruptedDialog?.isConnected) openDialog(interruptedDialog);
    if (interruptedFocus instanceof HTMLElement && interruptedFocus.isConnected)
      interruptedFocus.focus();
    interruptedDialog = null;
    interruptedOriginalsOnly = false;
    interruptedFocus = null;
    interruptedSelection = [];
    heldSnapshot = null;
    heldCopyAttempt = null;
    syncPanelChannel();
  }
  const heldCopyButton = /** @type {HTMLButtonElement} */ (
    document.getElementById("vault-interruption-copy")
  );
  const heldCopyConfirmed = /** @type {HTMLInputElement} */ (
    document.getElementById("vault-interruption-copy-confirm")
  );
  heldCopyConfirmed.addEventListener("change", () => {
    heldCopyButton.disabled = !heldCopyConfirmed.checked || vaultRestoring;
  });
  heldCopyButton.addEventListener("click", async () => {
    if (
      !vaultInterrupted ||
      vaultRestoring ||
      !heldSnapshot ||
      !heldCopyConfirmed.checked
    )
      return;
    vaultRestoring = true;
    heldCopyButton.disabled = true;
    interruptionStatus.textContent =
      "Verifying and saving a separate recovered snapshot…";
    try {
      const checkUnlocked = async () => {
        const state = await privateRequest({
          type: "vault:status",
          version: 2,
        });
        if (
          !state?.ok ||
          state.data.state !== "unlocked" ||
          state.data.lockPhase !== "cancelled" ||
          !acceptVaultRevision(state.data.lockRevision)
        )
          throw new Error(
            "Unlock the vault before restoring a copy. Your edits remain held.",
          );
      };
      await checkUnlocked();
      // Keep the same operation identity after a missing response or worker
      // restart. The worker verifies/reuses it rather than making more copies.
      heldCopyAttempt ||= {
        copyId: `recovery-${crypto.randomUUID()}`,
        document: heldSnapshot,
      };
      const response = await privateRequest(
        protocol("archive:recover-held", {
          ...heldCopyAttempt,
          confirmed: true,
        }),
      );
      if (!response?.ok)
        throw new Error(
          response?.message ||
            "The recovered copy was not confirmed. Your edits remain held. Retry to check this same copy; keep this panel open.",
        );
      await checkUnlocked();
      const sourceId = heldSnapshot.id;
      const recovered = response.data.document;
      aiGeneration?.rekey(sourceId, recovered.id);
      if (promptOwner === JSON.stringify([sourceId, heldSnapshot.startedAt]))
        promptOwner = JSON.stringify([recovered.id, recovered.startedAt]);
      drafts.rekey([
        [PanelState.briefKey(heldSnapshot), PanelState.briefKey(recovered)],
        [`consent:${sourceId}`, `consent:${recovered.id}`],
      ]);
      const recoveredKey = PanelState.briefKey(recovered);
      const heldNote = drafts.snapshot(recoveredKey);
      if (heldNote?.source)
        drafts.rebase(
          recoveredKey,
          heldNote,
          {
            ...PanelState.briefSource(recovered),
            overview: heldNote.source.overview,
          },
          heldNote.value,
        );
      identityDrafts.rekey(
        heldSnapshot.speakers.map((speaker) => [
          JSON.stringify([sourceId, speaker.id]),
          JSON.stringify([recovered.id, speaker.id]),
        ]),
      );
      if (editingMeetingId === sourceId) {
        editingMeetingId = recovered.id;
        editingMeetingRevision = recovered.revision;
        editingMeetingDocument = recovered;
        editingMeetingTitle = recovered.title;
      }
      // Explicit recovery creates a new ID for the same held meeting.
      if (annotationDraft?.sessionId === sourceId)
        annotationDraft.sessionId = recovered.id;
      if (bookmark?.sessionId === sourceId) bookmark.sessionId = recovered.id;
      transcript = recovered;
      viewedSessionId = recovered.id;
      archiveViewPinned = true;
      readRecovery = null;
      peopleCards.clear();
      elements["people-list"].replaceChildren();
      renderAll();
      revealHeldWork();
      announce(
        "Recovered snapshot saved as a separate archive. Review and save your unfinished edits; newer changes may be missing.",
      );
      void refreshIndex();
    } catch (error) {
      interruptionStatus.textContent =
        error.message ||
        "The recovered copy could not be confirmed. Keep this panel open and retry.";
    } finally {
      vaultRestoring = false;
      heldCopyButton.disabled = !heldCopyConfirmed.checked;
    }
  });
  document
    .getElementById("vault-interruption-return")
    .addEventListener("click", () => void returnToHeldWork());
  document
    .getElementById("vault-interruption-unlock")
    .addEventListener("click", () => {
      void chrome.tabs
        .create({ url: chrome.runtime.getURL("vault.html") })
        .catch(() => {
          interruptionStatus.textContent =
            "The unlock tab could not open. Keep this panel open and try again.";
        });
    });
  // Storage changes are only a wake-up signal. Ask the trusted worker to verify
  // current lock state; do not inspect, copy, log or persist key material here.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && Object.hasOwn(changes, "minutes:vault:unlocked"))
      void checkVaultAvailability();
  });
  window.addEventListener("focus", () => void checkVaultAvailability());
  window.addEventListener("beforeunload", (event) => {
    if (vaultLeaving || !hasUnsavedVaultEdits()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  function checkPendingVaultLock() {
    clearTimeout(vaultCheckTimer);
    vaultCheckTimer = setTimeout(async () => {
      if (!vaultPreparing) return;
      try {
        // Direct read-only status bypasses this frozen panel's mutation guard.
        // It repairs a worker dying after commit but before notifying this view.
        const response = await privateRequest({
          type: "vault:status",
          version: 2,
        });
        if (response?.ok) reconcileVaultState(response.data);
      } catch {
        /* Remain frozen; the vault screen offers explicit retry/cancel. */
      }
      if (vaultPreparing && !workspace.hidden) checkPendingVaultLock();
    }, 2000);
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (vaultLeaving) return;
    // Only this extension's worker may supply liveness evidence. Content-page
    // messages must not spoof a reassuring panel indicator.
    if (sender?.id !== chrome.runtime.id || sender.tab) return;
    if (message?.version === 2 && message.type === "continuity:changed") {
      if (!vaultInterrupted && !vaultPreparing) {
        noteComposer.withdrawAgenda();
        projects?.external(message.changeNotice);
      }
      return;
    }
    if (message?.version === 2 && message.type === "vault:prepare-lock") {
      if (!acceptVaultRevision(message.lockRevision)) return;
      aiConnections?.suspend();
      aiGeneration?.suspend();
      projects?.beforeLock();
      livePanel?.clear();
      if (slides?.hasDrafts()) {
        // A pending lock can still be cancelled. Stop sharing immediately and
        // refuse the lock while the editor has an unsaved human revision.
        void slides.stop();
        slides.suspend();
      } else slides?.clear();
      hideBookmark();
      disclosures.invalidate();
      // Navigation and fictional examples have no editable meeting content.
      // Close them before testing for real edits that must prevent a lock.
      experience?.dismissNavigation();
      excerpt.clear();
      videoTools.clear();
      subtitleExport.clear();
      // A video can open from the import help. The empty picker can be
      // dismissed. An in-flight file read, preview or pasted draft cannot.
      if (ui("transcript-import-dialog")?.open && !transcriptImport.isDirty())
        transcriptImport.clear();
      const dirty = Boolean(hasUnsavedVaultEdits());
      vaultPreparing = !dirty;
      if (vaultPreparing) {
        cancelScheduledReads();
        panelChannel?.pause();
      }
      workspace.inert = vaultInterrupted || !dirty;
      if (!dirty) checkPendingVaultLock();
      void chrome.runtime
        .sendMessage({
          type: "vault:panel-ready",
          version: 2,
          nonce: message.nonce,
          dirty,
        })
        .catch(() => undefined);
      return;
    }
    if (message?.version === 2 && message.type === "vault:cancel-lock") {
      if (acceptVaultRevision(message.lockRevision)) releaseVaultPanel();
      return;
    }
    if (message?.version === 2 && message.type === "vault:state") {
      updateVaultWarning(message.data);
      if (
        vaultPreparing ||
        vaultInterrupted ||
        message.data?.state === "locked"
      )
        reconcileVaultState(message.data);
      return;
    }
    if (message?.version === 2 && message.type === "vault:maintenance-state") {
      if (typeof message.data?.maintenancePending === "boolean")
        updateVaultWarning({
          maintenancePending: message.data.maintenancePending,
        });
      return;
    }
    if (message?.version === 2 && message.type === "vault:locked") {
      if (acceptVaultRevision(message.lockRevision)) clearLockedPanel();
      return;
    }
    // Meeting data is accepted only through this panel's private subscription.
  });

  function receivePanelMessage(message) {
    if (vaultPreparing || vaultInterrupted) return;
    if (
      message?.type === "preferences:changed" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      noteComposer.withdrawAgenda();
      experience.observeRevision(message.revision);
      return;
    }
    if (
      message?.type === "library:changed" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      videoTools.mute();
      experience.titlesChanged();
      if (currentView === "projects") void projects?.recheckSearch();
      // Batch large restores like live notices. Background panels defer until
      // shown and still verify the index over their private request channel.
      if (
        currentView === "meetings" ||
        currentView === "settings" ||
        (currentView === "transcript" && !transcript && !readRecovery)
      )
        meetingIndex.notice();
      return;
    }
    if (
      message?.type === "capture:connection" &&
      message.version === S.PROTOCOL_VERSION
    ) {
      acceptConnection(message.data);
      renderHeader();
      return;
    }
    if (
      !["session:delta", "session:notice"].includes(message?.type) ||
      message.version !== S.PROTOCOL_VERSION
    )
      return;
    videoTools.mute();
    acceptConnection(message.connection);
    // When an archive is pinned, live updates deliberately contain no speech.
    // At most one summary read is in flight. A new lifecycle or deletion
    // below may request an earlier refresh, superseding the pending timer.
    if (
      message.type === "session:notice" &&
      (currentView === "meetings" || archiveViewPinned)
    )
      meetingIndex.notice();
    if (message.delta?.deletedSessionId || message.deleted) {
      void refreshIndex();
      return;
    }
    const route = PanelState.routeSessionDelta(
      {
        activeTabId,
        activeSessionId,
        viewedSessionId,
        archiveViewPinned: archiveViewPinned || hasPinnedEditor(),
      },
      message,
    );
    if (route === "apply-viewed") {
      applyDelta(message);
      return;
    }
    if (route === "follow-active") {
      viewRequests.invalidate();
      activeSessionId = message.sessionId;
      archiveViewPinned = false;
      activeCapture = message.delta?.capture || activeCapture;
      if (message.delta?.replace) {
        viewedSessionId = message.sessionId;
        applyDelta(message);
        void refreshIndex();
      } else {
        void loadActive().then(() =>
          announce("A new live capture started in this Teams tab."),
        );
      }
      return;
    }
    if (route === "offer-active") {
      if (hasPinnedEditor()) {
        void slides?.stop();
        slides?.suspend();
        archiveViewPinned = true;
      }
      activeSessionId = message.sessionId;
      activeCapture = message.delta?.capture || activeCapture;
      void refreshIndex().then(() => {
        renderHeader();
        announce(
          "A new live capture is active. Use Return to live when you’re ready.",
        );
      });
    }
  }

  livePanel = /** @type {any} */ (self).MinutesLivePanel.mount({
    showCaptureMode,
    request: async (type, fields) => (await request(type, fields, true)).data,
    document: () => transcript,
    tab: () => activeTabId,
    active: () =>
      transcript?.id === activeSessionId && activeCapture?.captureAllowed,
    applyDocument,
    jump: jumpToTurn,
    turn: (id) => turnElements.get(id),
    download: downloadBlob,
    moments: () => slides?.moments() || [],
    projectChanged: () => slides?.refresh(),
    assigned: () => projects?.assigned(),
    coverageChanged: () => {
      if (transcript?.captureStatus === "ended") renderReceipt();
    },
    announce,
  });
  const canUseBrief = () =>
    Boolean(
      transcript &&
      (transcript.captions.length ||
        transcript.annotations.length ||
        transcript.meetingBrief?.overview ||
        transcript.captureStatus === "ended" ||
        (transcript.id === activeSessionId &&
          activeCapture?.captureAllowed &&
          transcript.captureStatus !== "ended")),
    );
  projects = /** @type {any} */ (self).MinutesProjectPanel?.create({
    canUseBrief,
    newProjectNote(target, agenda) {
      if (
        !canUsePanel() ||
        currentView !== "projects" ||
        readRecovery ||
        document.querySelector("dialog[open]")
      )
        return;
      importTarget = {
        view: currentView,
        session: viewedSessionId,
        tab: activeTabId,
      };
      noteComposer.open(null, null, target, agenda);
    },
    assignmentChanged: (membership) => {
      livePanel?.assignmentChanged?.();
      return experience.assigned?.(membership);
    },
    reviewStyle: (id) => experience.reviewStyle?.(id),
    openAgendaSettings: (binding) =>
      currentView === "projects" &&
      canUsePanel() &&
      canUseBrief() &&
      experience.openAgendaSettings(binding),
    ask: async (type, fields) => (await request(type, fields, true)).data,
    meetings: () => meetings,
    drafts: hasMeetingDrafts,
    briefOverview: (id, startedAt) =>
      transcript?.id === id && transcript.startedAt === startedAt
        ? drafts.value(
            PanelState.briefKey(transcript),
            transcript.meetingBrief?.overview || "",
          )
        : null,
    appendToBrief: (sessionId, startedAt, text) => {
      if (
        !canUsePanel() ||
        !transcript ||
        transcript.id !== sessionId ||
        transcript.startedAt !== startedAt ||
        !canUseBrief() ||
        savingDrafts.has(PanelState.briefKey(transcript)) ||
        !text?.trim() ||
        text.length > 16000
      )
        return false;
      const key = PanelState.briefKey(transcript);
      const existing = drafts.value(
        key,
        transcript.meetingBrief?.overview || "",
      );
      const next = [existing, text].filter(Boolean).join("\n\n");
      if (existing.includes(text) || next.length > 1000000) return false;
      const area = elements["brief-overview"];
      if (area.closest("[hidden], [inert]")) setView("brief");
      renderBriefDraft();
      if (area.value !== existing || !briefOutlines.appendAgenda(next))
        return false;
      area.scrollTop = area.scrollHeight;
      announce("Agenda added to your draft. Save your notes to keep it.");
      return true;
    },
    doc: () => transcript,
    refresh: refreshIndex,
    setView,
    announce,
    load: loadSession,
    jump: jumpToTurn,
    limited: () =>
      !!(/** @type {any} */ (self).MinutesCaptureHealth?.limited?.()),
    correct: (id) => {
      jumpToTurn(id);
      clearTurnSelection();
      selectedTurnIds.add(id);
      openCorrectionDialog();
    },
    slide: async (id) => {
      setView("slides");
      await slides?.openSource(id);
    },
    refreshSlides: () => slides?.refresh({ replace: true }),
    assistant: () => livePanel.review(),
    vocabulary: (id) => livePanel.vocabulary(id),
    dictionary: (pid, alias, term) => livePanel.vocabulary(pid, alias, term),
    illustrate: (minutes, verify) => {
      setView("slides");
      slides?.reviewReport(minutes, verify);
    },
  });
  const Slides = /** @type {any} */ (self).MinutesSlides;
  if (Slides) {
    slides = Slides.mount({
      request,
      doc: () => transcript,
      active: () =>
        !!activeCapture?.captureAllowed && transcript?.id === activeSessionId,
      tab: () => activeTabId,
      project: () => {
        const assigned = projects?.assigned(),
          vocab = livePanel?.project();
        return assigned && assigned.id !== vocab?.id
          ? { ...assigned, terms: [] }
          : vocab;
      },
      announce,
      jump: jumpToTurn,
      view: () => currentView,
      setView,
      bookmark: saveBookmark,
      openSession: async (id) => {
        if (!(await loadSession(id))) return false;
        setView("slides");
        return true;
      },
    });
    /** @type {HTMLElement} */ (
      document.querySelector('[data-view="slides"]')
    ).hidden = false;
    for (const id of ["illustrated", "review-slides", "assistant-slides"])
      ui(id).hidden = false;
  }
  const shortcutTargets = new Map([
    ["bookmark-moment", ["quick-bookmark", "shortcut-bookmark"]],
    ["flag-action", ["quick-action", "shortcut-action"]],
    ["save-slide", ["save-slide", "shortcut-slide"]],
  ]);
  async function refreshShortcuts() {
    if (!chrome.commands?.getAll) return;
    try {
      const bindings = await chrome.commands.getAll();
      for (const [command, [id, guide]] of shortcutTargets) {
        const key = bindings.find(
          (binding) => binding.name === command,
        )?.shortcut;
        ui(guide).textContent = key || "Set in Chrome";
        if (id === "save-slide") continue; // Its label depends on crop approval.
        const button = ui(id);
        button.dataset.hint ??= button.title;
        button.title =
          button.dataset.hint +
          (key ? " · " + key : " · Set a shortcut in Chrome");
      }
    } catch {
      // The buttons remain usable when the browser cannot report bindings.
    }
  }
  void refreshShortcuts();
  chrome.commands?.onCommand.addListener((command, tab) => {
    if (
      !shortcutTargets.has(command) ||
      !Number.isInteger(tab?.id) ||
      tab.id !== activeTabId ||
      document.hidden ||
      vaultPreparing ||
      vaultInterrupted ||
      transcript?.id !== activeSessionId ||
      !activeCapture?.captureAllowed ||
      transcript?.captureStatus === "ended" ||
      document.querySelector("dialog[open]")
    )
      return;
    const button = ui(shortcutTargets.get(command)[0]);
    if (!button.hidden && !button.disabled) button.click();
  });
  panelChannel = /** @type {any} */ (self).MinutesPanelChannel.createClient({
    connect: (options) => chrome.runtime.connect(options),
    onMessage: receivePanelMessage,
    onDisconnect: () => {
      void chrome.runtime.lastError;
      panelChannelReady = false;
      videoTools.mute();
      livePanel?.offline();
      void slides?.stop();
      renderHeader();
    },
    onError: () => {
      void checkVaultAvailability();
    },
    onReady: async (selection, isCurrent) => {
      if (!isCurrent() || vaultPreparing || vaultInterrupted) return;
      const mayRebase = PanelState.pendingBaseline(
        transcript,
        selection.sessionId,
      );
      // Subscribe before reading. The channel buffers deltas until this exact
      // baseline is installed, so newer sparse deltas cannot hide missed turns.
      const response = await request(
        "session:get",
        {
          tabId: selection.tabId,
          ...(selection.sessionId ? { sessionId: selection.sessionId } : {}),
          includeDocument: Boolean(selection.sessionId),
        },
        true,
      );
      if (!isCurrent() || vaultPreparing || vaultInterrupted) return;
      if (response.data.capture?.sessionId === activeSessionId) {
        activeCapture = response.data.capture;
        settings = response.data.settings || settings;
      }
      if (
        selection.sessionId &&
        response.data.document &&
        viewedSessionId === selection.sessionId
      ) {
        if (mayRebase(transcript, response.data.document, response.revision)) {
          transcript = response.data.document;
          clearTurnSelection();
          renderAll();
          const warning =
            "Reconnected to the last saved copy. Some recent changes could not be confirmed. Check this meeting before continuing.";
          elements["action-error-message"].textContent = warning;
          elements["action-error"].hidden = false;
          announce(warning, true, false);
        } else {
          applyDelta({
            sessionId: selection.sessionId,
            revision: response.revision,
            delta: { replace: response.data.document },
          });
        }
      }
      livePanel?.sync();
      meetings = response.data.meetings || meetings;
      acceptConnection(response.data.connection);
      if (response.data.recovery) showRecovery(response.data.recovery);
      panelChannelReady = true;
      renderHeader();
      renderOnboarding();
      renderPreferences();
      renderMeetings();
      if (
        !selection.sessionId &&
        response.data.activeSessionId &&
        !archiveViewPinned
      )
        void loadActive();
    },
  });
  window.addEventListener("pagehide", () => {
    importTarget = null;
    excerpt.clear();
    transcriptImport.clear();
    videoTools.clear();
    subtitleExport.clear();
    noteComposer.clear();
    briefOutlines.clear();
    cancelScheduledReads();
    panelChannel.pause();
  });

  async function followActiveTab() {
    if (vaultPreparing || vaultInterrupted) return;
    if (
      !archiveViewPinned &&
      (!viewedSessionId || viewedSessionId === activeSessionId)
    )
      return loadActive();
    // A pinned archive owns the editor only. Live controls and notices must
    // always follow the selected tab even while a note is being written.
    const isCurrent = activationRequests.begin();
    meetingIndex.reset();
    indexRequests.invalidate();
    const tabId = await activeTab();
    if (!isCurrent() || vaultPreparing || vaultInterrupted) return;
    if (activeTabId !== tabId) {
      activeTabId = tabId;
      activeSessionId = null;
      activeCapture = null;
      captureConnection = null;
      renderHeader();
      syncPanelChannel();
    }
    await refreshIndex();
  }

  chrome.tabs.onActivated.addListener(() => {
    videoTools.mute();
    void followActiveTab().catch(() =>
      announce("Could not switch the active meeting.", true),
    );
  });

  headerTimer = window.setInterval(() => {
    if (document.hidden || vaultInterrupted || vaultPreparing) return;
    renderHeader();
    if (
      currentView === "brief" &&
      transcript?.captureStatus !== "ended" &&
      elements["health-timeline-card"].open
    )
      renderHealthTimeline();
  }, 1_000);
  // Select only the explicitly supported entry view, before asynchronous reads
  // can race with user navigation. All other URLs retain the normal live view.
  const entry = new URLSearchParams(location.search);
  if (entry.get("view") === "meetings") setView("meetings", { refresh: false });
  loadActive()
    .then((loaded) => {
      if (
        loaded &&
        sampleFormat &&
        !transcript &&
        currentView === "transcript" &&
        document.activeElement === document.body
      )
        experience.openStarter(sampleFormat);
      if (
        currentView === "meetings" &&
        entry.get("view") === "meetings" &&
        entry.get("tools") === "backup" &&
        document.activeElement === document.body
      )
        openBackupChoices();
      if (entry.get("view") === "projects") void projects?.wide();
    })
    .catch((error) => {
      showRecovery({
        code: "extension-unavailable",
        message:
          error.message ||
          "Minutes could not connect. Keep this panel open and retry.",
      });
      renderAll();
    });
})();
