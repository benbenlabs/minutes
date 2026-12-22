importScripts(
  "session.js",
  "storage.js",
  "review-evidence.js",
  "vault-core.js",
  "vault-backup.js",
  "vault-backup-set.js",
  "vault-library-file.js",
  "vault-library-catalog.js",
  "library-evidence.js",
  "library-jobs.js",
  "library-intake.js",
  "vault-storage.js",
  "vault-access.js",
  "vault-lock.js",
  "live-core.js",
  "live-analysis.js",
  "slides-vision-core.js",
  "ai-openrouter.js",
  "ai-service.js",
  "ai-worker.js",
  "personal-style.js",
  "live-transport.js",
  "slides-raster.js",
  "slides-store.js",
  "live-worker.js",
  "live-projects.js",
  "meeting-review.js",
  "continuity.js",
  "agenda-rules.js",
  "work-list.js",
  "project-file.js",
  "project-evidence.js",
  "project-archive.js",
  "project-worker.js",
  "panel-channel.js",
  "request-channel.js",
  "capture-channel.js",
  "capture-delivery.js",
  "capture-health.js",
);

const S = /** @type {any} */ (self).MinutesSession;
const B = /** @type {any} */ (self).MinutesStorage;
const vault = /** @type {any} */ (self).MinutesVaultStorage.createController(
  chrome.storage.local,
  chrome.storage.session,
  (maintenancePending) =>
    chrome.runtime
      .sendMessage({
        type: "vault:maintenance-state",
        version: 2,
        data: { maintenancePending },
      })
      .catch(() => undefined),
);
const repo = B.createRepository(vault.area, S);
const reviewEvidence = /** @type {any} */ (
  self
).MinutesReviewEvidence.createRepository(vault.area, S);
const panelChannel = /** @type {any} */ (self).MinutesPanelChannel.createHub({
  trusted: (sender) =>
    isPanelSender(sender) &&
    (sender.frameId === undefined || sender.frameId === 0) &&
    (sender.documentLifecycle === undefined ||
      sender.documentLifecycle === "active"),
  authorize: () =>
    enqueueEvent(async () => {
      await vaultAccess.requireUnlocked();
      if (vaultLock.isPreparing())
        throw Object.assign(new Error("Lock pending"), {
          code: "vault-lock-pending",
        });
      await ensureReady();
    }),
});
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "minutes-live-audio" && liveWorker) liveWorker.accept(port);
  else panelChannel.accept(port);
});
const sessions = new Map();
const captureMonitor = /** @type {any} */ (globalThis).MinutesCaptureHealth;
// A collector may outlive an ended meeting by hours. Keep only bounded
// heartbeat and diagnostic data, never a transcript, title or speaker list.
const endedCollectors = new Map();
const MAX_REPLAY_SUSPICIONS = 10;
const archiveSearches = new Map();
const recoveryIssues = new Map();
const tabRuntimes = new Map();
const deliveryLedger = /** @type {any} */ (
  self
).MinutesCaptureDelivery.createLedger(chrome.storage.session);
const MAX_MESSAGE_BYTES = 32 * 1024;
const MAX_PANEL_MESSAGE_BYTES = 128 * 1024;
const MAX_IMPORT_MESSAGE_BYTES = 8 * 1024 * 1024;
// Reserve 512 KiB beneath the vault's per-record bound for import bookkeeping.
// This is a logical-record budget, not a whole-meeting or transport size limit.
const MAX_RESTORE_RECORD_BYTES = 7.5 * 1024 * 1024;
const MAX_EVIDENCE_CHUNK_MESSAGE_BYTES = 1024 * 1024;
const MAX_EVIDENCE_BATCH_MESSAGE_BYTES = 7 * 1024 * 1024;
const FRAME_STALE_MS = 8_000;
// A nonzero delivery count is "settling" (shown as still saving) for this long
// while its reporting document keeps heartbeating; after that, or once that
// document is gone while the tab still has live frames, it is "unconfirmed".
const DELIVERY_SETTLING_MS = 6_000;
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
const CONFIRMED_ABSENCE_MS = 10_000;
const EXTENSION_VERSION = chrome.runtime.getManifest().version;
const BROWSER_EPOCH_KEY = "minutes:vault:browser-epoch";
const CAPTURE_FRAMES_KEY = "minutes:vault:capture-frames";
let captureFrames = null;
// Teams tabs whose current meeting was deleted while the tab stayed open. They
// get a replacement record only once the tab shows a meeting again; otherwise
// every heartbeat would recreate the deleted meeting with a fresh timestamp.
const IDLE_TABS_KEY = "minutes:vault:idle-tabs";
let idleTabs = null;
// Only this non-sensitive preference is readable before unlocking. Capture
// consent, titles, labels and meeting metadata stay inside the encrypted vault.
const APPEARANCE_KEY = "minutes:appearance";
let browserEpoch = null;

let index = B.emptyIndex();
let settings = B.defaultSettings();
let readyPromise = null;
let writeQueue = Promise.resolve();
let eventQueue = Promise.resolve();
const vaultLock = /** @type {any} */ (self).MinutesVaultLock.createBarrier({
  session: chrome.storage.session,
  isPanel: isPanelSender,
  panelContexts: async () =>
    (await chrome.runtime.getContexts({})).filter((context) =>
      isPanelSender({ id: chrome.runtime.id, url: context.documentUrl }),
    ),
  broadcast: (message) =>
    chrome.runtime.sendMessage(message).catch(() => undefined),
  freezeFrames: (nonce) =>
    notifyCaptureFrames("vault:prepare-lock", nonce, true),
  cancelFrames: () => notifyCaptureFrames("vault:cancel-lock"),
  lockFrames: () => notifyCaptureFrames("vault:locked"),
  flushAndPause: async () => {
    await ensureReady();
    // Only mapped captures and resident records (including a failed edit
    // to an archive) can have work pending. A cold archive is already durable.
    for (const id of new Set([
      ...Object.values(index.activeByTab),
      ...sessions.keys(),
    ])) {
      const record =
        sessions.get(id) ||
        (endedCollectors.has(id) ? null : await loadRecord(id, false));
      if (!record) continue;
      if (record.needsFullSave || record.document.saveStatus === "error")
        await persistRecord(record, { full: true });
      if (record.document.captureStatus !== "ended") {
        S.commandSession(record.document, "pause", Date.now());
        record.internal.captureGeneration =
          (Number(record.internal.captureGeneration) || 1) + 1;
        await persistRecord(record, { changedIndexes: [] });
      }
    }
  },
  clearCaches: async () => {
    captureMonitor?.reset();
    liveWorker?.invalidate();
    projectWorker?.invalidate();
    libraryIntake.revoke();
    aiWorker.invalidate();
    libraryJobs.revokeAll();
    panelChannel.suspend();
    for (const tabId of tabRuntimes.keys()) await updateBadge(tabId, 0);
    sessions.clear();
    endedCollectors.clear();
    archiveSearches.clear();
    recoveryIssues.clear();
    index = B.emptyIndex();
    settings = B.defaultSettings();
    readyPromise = null;
  },
});
const vaultAccess = /** @type {any} */ (self).MinutesVaultAccess.createAccess(
  vault,
  chrome.storage.session,
  {
    afterUnlock: ensureReady,
    restoreLock: () => vaultLock.restore(),
    afterKeyAvailable: () => vaultLock.afterUnlock(),
    lockState: () => vaultLock.snapshot(),
    verifyRepository: async () => {
      await ensureReady();
      const savedIndex = await repo.loadIndex();
      for (const id of savedIndex.sessionIds)
        await repo.loadDocument(id, { required: true });
    },
    beforeLock: () => {
      liveWorker?.invalidate();
      projectWorker?.invalidate();
      archiveSearches.clear();
      libraryIntake.revoke();
      aiWorker.invalidate();
      libraryJobs.revokeAll();
      return vaultLock.prepare();
    },
    afterLock: () => vaultLock.finish(),
    cancelLock: () => vaultLock.cancel(),
    showRecovery: () => notifyCaptureFrames("vault:show-recovery"),
    isLockPreparing: () => vaultLock.isPreparing(),
    onState: (state) => {
      if (state.state !== "unlocked") {
        liveWorker?.invalidate();
        projectWorker?.invalidate();
        libraryIntake.revoke();
        archiveSearches.clear();
        aiWorker.invalidate();
        libraryJobs.revokeAll();
        panelChannel.suspend();
      }
      return chrome.runtime
        .sendMessage({ type: "vault:state", version: 2, data: state })
        .catch(() => undefined);
    },
  },
);

const aiWorkerCore = /** @type {any} */ (self).MinutesAIWorker;
const aiWorker = aiWorkerCore.createWorker({
  verifySlides: (sessionId, projectId, ids, signal, revisions) =>
    liveWorker.slides.verifyForSend(
      sessionId,
      projectId,
      ids,
      signal,
      revisions,
    ),
  reserve: (sessionId, cost, _scope, signal) =>
    liveWorker.reserve(sessionId, cost, signal),
  chrome,
  vault,
  requireAccess: () => vaultAccess.requireUnlocked(),
  isPreparing: () => vaultLock.isPreparing(),
  isPanel: isPanelSender,
  clientForId: (id) => /** @type {any} */ (self).clients.get(id),
});

const libraryJobCore = /** @type {any} */ (self).MinutesLibraryJobs;
async function libraryClientAlive(sender) {
  const client = await /** @type {any} */ (self).clients.get(
    sender.webClientId,
  );
  return Boolean(
    client &&
    client.id === sender.webClientId &&
    client.url === sender.url &&
    client.type === "window" &&
    client.frameType === "top-level",
  );
}
async function authorizeLibraryJob() {
  await vaultAccess.requireUnlocked();
  if (vaultLock.isPreparing())
    throw Object.assign(new Error("Finish or cancel the pending vault lock."), {
      code: "vault-lock-pending",
    });
}
function notifyProjectChange(changeNotice = undefined) {
  // A one-use random receipt lets the originating panel recognize its own
  // notice even if it arrives after the private reply. Never broadcast IDs
  // of stored objects, text, meeting details or an arbitrary caller value.
  const receipt =
    typeof changeNotice === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-)4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      changeNotice,
    )
      ? { changeNotice }
      : {};
  void chrome.runtime
    .sendMessage({
      type: "continuity:changed",
      version: S.PROTOCOL_VERSION,
      ...receipt,
    })
    .catch(() => {});
}
const projectWorker = /** @type {any} */ (self).MinutesProjectWorker?.create({
  store: vault.live,
  area: vault.area,
  io: vault.projectIO,
  chunkSize: repo.chunkSize,
  queue: enqueueEvent,
  ready: async () => {
    await authorizeLibraryJob();
    await ensureReady();
  },
  isPanel: isPanelSender,
  alive: libraryClientAlive,
  load: loadRecord,
  index: cloneIndex,
  slides: (fn) => liveWorker.slides.exclusive(fn),
  forgetting: (id) => liveWorker.forget(id, true),
  meta: async (id) =>
    (await vault.area.get(B.metadataKey(id)))[B.metadataKey(id)],
  unsaved: (id) => {
    const r = sessions.get(id);
    return (
      !!r &&
      (r.needsFullSave ||
        r.document.saveStatus !== "saved" ||
        r.document.captureStatus !== "ended")
    );
  },
  limited: () => !!captureMonitor?.limited(),
  notify: notifyProjectChange,
  installed: (next) => {
    index = next;
    notifyProjectChange();
  },
});
// No audio runs in the collector. Only a panel's private request can start
// a lease, for a current tab with an observed active call and local consent.
const liveWorker = /** @type {any} */ (self).MinutesLiveWorker?.create({
  api: chrome,
  store: vault.live,
  projects: projectWorker,
  transport: /** @type {any} */ (self).MinutesLiveTransport,
  queue: enqueueEvent,
  check: async () => {
    await authorizeLibraryJob();
    await ensureReady();
  },
  record: (id) => sessions.get(id),
  load: loadRecord,
  exists: (id) => index.sessionIds.includes(id),
  isPanel: isPanelSender,
  clientAlive: libraryClientAlive,
  teams: isTeamsUrl,
  meeting: (lease) => {
    const { tabId, sessionId } = lease;
    const record = sessions.get(sessionId);
    if (
      !record ||
      index.activeByTab[tabId] !== sessionId ||
      record.internal.tabId !== tabId ||
      !record.internal.captureAllowed ||
      ["paused", "ended"].includes(record.document.captureStatus) ||
      vaultLock.isPreparing()
    )
      return false;
    const frames = tabRuntimes.get(tabId)?.frames;
    if (!frames) return false;
    const valid = (f) =>
      f?.callControlCount > 0 &&
      f.callEpoch > 0 &&
      Date.now() - f.lastHeartbeatAt < FRAME_STALE_MS;
    if (lease.frameKey) {
      const bound = frames.get(lease.frameKey);
      return valid(bound) && bound.callEpoch === lease.callEpoch;
    }
    const frame = [...frames.values()]
      .filter(valid)
      .sort((a, b) => b.lastHeartbeatAt - a.lastHeartbeatAt)[0];
    if (!frame) return false;
    lease.frameKey = frame.key;
    lease.callEpoch = frame.callEpoch;
    return true;
  },
  notice: (id, live) => {
    captureMonitor?.speech(id, live.active, Boolean(live.evidenceCount));
    const item = sessions.get(id);
    if (item) notifyPanel(item.internal.tabId, item, { live });
  },
  badge: (tabId, id) => {
    const r = sessions.get(id);
    if (r) {
      void updateBadge(tabId, r.document.captions.length);
      notifyContent(tabId, r);
    }
  },
  removePermission: (origin) =>
    chrome.permissions.remove({ origins: [origin] }),
  correct: async (message, batch, signal) => {
    const record = await loadRecord(message.sessionId);
    if (!record || record.document.revision !== message.expectedRevision)
      throw new Error("Meeting changed. Review the turn again.");
    const draft = {
      ...record.document,
      corrections: record.document.corrections.slice(),
    };
    const result = S.setTurnCorrection(draft, {
      turnId: message.turnId,
      text: message.text,
      now: Date.now(),
    });
    if (!result.changed)
      throw new Error("No change to save. Reopen the comparison.");
    await commitLiveRecord(record, draft, [], batch(draft), signal);
    const document = S.exportableDocument(draft);
    notifyPanel(record.internal.tabId, record, { replace: document });
    return { document };
  },
  append: async (record, input, batch, signal) => {
    const staged = S.stageAudioObservation(record.document, input);
    if (!staged) throw new Error("Audio turn was not saved.");
    const { draft, change } = staged;
    const changedIndexes = Array.from(
      { length: draft.captions.length - change.index },
      (_, i) => change.index + i,
    );
    await commitLiveRecord(
      record,
      draft,
      changedIndexes,
      batch(change.turn),
      signal,
    );
    staged.committed();
    // Only the latest consecutive audio turns can move. Key the insertion
    // to its right neighbor so a stale panel can detect a baseline mismatch.
    const insertion =
      changedIndexes.length > 1
        ? {
            index: change.index,
            beforeId: draft.captions[change.index + 1].id,
            length: draft.captions.length - 1,
          }
        : undefined;
    notifyPanel(record.internal.tabId, record, {
      insertion,
      turns: [change.turn],
      speakers: change.speakers,
      documentPatch: {
        captureStatus: draft.captureStatus,
        updatedAt: draft.updatedAt,
        saveStatus: draft.saveStatus,
        captureHealth: draft.captureHealth,
      },
    });
    return change.turn;
  },
});
const libraryJobs = libraryJobCore.createManager({
  trusted: (sender) =>
    isPanelSender(sender) &&
    sender.frameId === 0 &&
    sender.documentLifecycle === "active",
  authorize: authorizeLibraryJob,
  clientAlive: libraryClientAlive,
  // Reserve only the saved snapshot on capture's transaction queue. Reading
  // and encryption run outside it; no long export can block caption commits.
  prepare: (sender, signal) =>
    enqueueEvent(async () => {
      signal.throwIfAborted();
      await authorizeLibraryJob();
      if (!(await libraryClientAlive(sender)))
        throw Object.assign(new Error("The initiating panel closed."), {
          code: "library-job-client-lost",
        });
      await ensureReady();
      for (const record of sessions.values())
        if (record.needsFullSave || record.document.saveStatus === "error")
          throw Object.assign(
            new Error("Finish pending saves before backup."),
            {
              code: "backup-unsaved",
            },
          );
      const view = await vault.openReadView({ signal });
      try {
        signal.throwIfAborted();
        return {
          view,
          snapshotAt: new Date().toISOString(),
          extensionVersion: EXTENSION_VERSION,
        };
      } catch (error) {
        view.close();
        throw error;
      }
    }),
});

const libraryIntakeCore = /** @type {any} */ (self).MinutesLibraryIntake;
const libraryIntake = libraryIntakeCore.createService({
  repository: /** @type {any} */ (self).MinutesLibraryEvidence.createRepository(
    vault.area,
    S,
  ),
  trusted: (sender) =>
    isPanelSender(sender) &&
    sender.frameId === 0 &&
    sender.documentLifecycle === "active",
  authorize: authorizeLibraryJob,
  clientAlive: libraryClientAlive,
  canStore: (document) =>
    repo.canStoreDocument(document, MAX_RESTORE_RECORD_BYTES) &&
    fitsLaunchDocument(document),
  restore: (document, message, sender, checkEpoch) =>
    enqueueEvent(async () => {
      await authorizeLibraryJob();
      if (!(await libraryClientAlive(sender)))
        throw Object.assign(
          new Error(
            "The requesting panel closed. Retry the same restore identity from its retained source.",
          ),
          { code: "library-job-client-lost" },
        );
      await ensureReady();
      // Recovery can revoke intake while this operation waits in the queue
      // and still leave an unlocked vault and a live panel.
      checkEpoch();
      const result = await handleArchiveImport(
        { type: "archive:import", document, operationId: message.operationId },
        {
          id: `native-library:${message.id}`,
          documentIndex: message.documentIndex,
        },
      );
      if (!result.ok)
        throw Object.assign(new Error(result.message), {
          code: result.code,
          retryable: result.retryable,
        });
      return {
        ...result.data,
        retainedOriginalId: message.id,
        documentIndex: message.documentIndex,
        unfinishedEditsApplied: false,
      };
    }),
});

async function notifyCaptureFrames(
  type,
  nonce,
  requireReply = false,
  onlyTabId = null,
) {
  const requests = [];
  const frames = await readCaptureFrames();
  const openTabs = await chrome.tabs.query({});
  for (const frame of frames) {
    const tabId = frame.tabId;
    if (onlyTabId !== null && tabId !== onlyTabId) continue;
    if (!openTabs.some((tab) => tab.id === tabId && isTeamsUrl(tab.url)))
      continue;
    let timer;
    const request = Promise.race([
      chrome.tabs.sendMessage(
        tabId,
        { type, version: 2, nonce, ...vaultLock.snapshot() },
        {
          frameId: frame.frameId,
          ...(frame.documentId ? { documentId: frame.documentId } : {}),
        },
      ),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Capture confirmation timed out")),
          2000,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    requests.push(
      requireReply ? request.catch(() => null) : request.catch(() => undefined),
    );
  }
  return Promise.all(requests);
}

async function registerCaptureFrame(sender) {
  if (!captureFrames) captureFrames = await readCaptureFrames();
  const frame = {
    tabId: sender.tab.id,
    frameId: Number(sender.frameId) || 0,
    ...(sender.documentId ? { documentId: sender.documentId } : {}),
  };
  if (
    captureFrames.some(
      (item) =>
        item.tabId === frame.tabId &&
        item.frameId === frame.frameId &&
        item.documentId === frame.documentId,
    )
  )
    return;
  const next = [
    ...captureFrames.filter(
      (item) => item.tabId !== frame.tabId || item.frameId !== frame.frameId,
    ),
    frame,
  ];
  // Register before acknowledging any collector, including after worker sleep.
  // Counts and captions never enter this browser-session-only roster.
  await chrome.storage.session.set({ [CAPTURE_FRAMES_KEY]: next });
  const confirmed = await readCaptureFrames();
  if (
    confirmed.length !== next.length ||
    confirmed.some(
      (item, i) =>
        item.tabId !== next[i].tabId ||
        item.frameId !== next[i].frameId ||
        item.documentId !== next[i].documentId,
    )
  )
    throw Object.assign(
      new Error(
        "Chrome could not preserve capture-frame identity. Retry before capturing.",
      ),
      { code: "vault-session-failed", retryable: true },
    );
  captureFrames = next;
}

async function readCaptureFrames() {
  const value =
    (await chrome.storage.session.get(CAPTURE_FRAMES_KEY))[
      CAPTURE_FRAMES_KEY
    ] ?? [];
  if (
    !Array.isArray(value) ||
    value.length > 16384 ||
    value.some(
      (frame) =>
        !frame ||
        !Number.isInteger(frame.tabId) ||
        !Number.isInteger(frame.frameId) ||
        frame.frameId < 0 ||
        (frame.documentId !== undefined &&
          typeof frame.documentId !== "string"),
    )
  )
    throw Object.assign(
      new Error(
        "Capture-frame identity is unreadable. Keep any pending caption recovery copies, then reload the extension.",
      ),
      { code: "vault-session-failed", retryable: true },
    );
  return value;
}

// Serialize the entire read/validate/mutate/persist transaction, not only its
// final storage call. MV3 events can otherwise load independent copies of the
// same record or pass an expected-revision check while another edit is saving.
/**
 * @template T
 * @param {() => T | Promise<T>} operation
 * @returns {Promise<T>}
 */
function enqueueEvent(operation) {
  const next = eventQueue.then(operation, operation);
  // Retain completion only; the returned promise belongs to the caller.
  // At this serialized boundary no later mutation has started. Finished,
  // durably saved archives can be read back on demand; active captures and
  // unsuccessful saves must retain their exact in-memory state for retry.
  eventQueue = next.then(releaseSavedArchives, releaseSavedArchives);
  return next;
}

// Keep only the numeric windows produced by suspectedReplayWindows. An
// unfamiliar diagnostic shape needs an ordinary read, not a partial summary.
function replaySummary(windows) {
  if (!Array.isArray(windows)) return [];
  if (
    windows.length > MAX_REPLAY_SUSPICIONS ||
    !windows.every(
      (row) =>
        Number.isSafeInteger(row?.originalStart) &&
        Number.isSafeInteger(row?.repeatedStart) &&
        Number.isSafeInteger(row?.length) &&
        Object.keys(row).length === 3,
    )
  )
    return null;
  return windows.map(({ originalStart, repeatedStart, length }) => ({
    originalStart,
    repeatedStart,
    length,
  }));
}

function releaseSavedArchives() {
  for (const [id, record] of sessions) {
    if (
      record.document.captureStatus === "ended" &&
      record.document.saveStatus === "saved" &&
      !record.needsFullSave
    ) {
      const { document: doc, internal } = record;
      const { tabId, captureAllowed, captureGeneration } = internal;
      if (index.activeByTab[String(tabId)] === id) {
        const { currentState, lastCaptionAt, lastSavedAt, lastSavedRevision } =
          doc.captureHealth;
        endedCollectors.set(id, {
          document: {
            id,
            revision: doc.revision,
            captureStatus: "ended",
            saveStatus: "saved",
            captionCount: doc.captions.length,
            captionDelivery: doc.captionDelivery,
            captureHealth: {
              currentState,
              lastCaptionAt,
              lastSavedAt,
              lastSavedRevision,
            },
          },
          internal: {
            tabId,
            captureAllowed,
            captureGeneration,
            replaySuspicions: replaySummary(internal.replaySuspicions),
          },
        });
      }
      sessions.delete(id);
    }
  }
}

function ok(revision, data) {
  return { ok: true, revision: Number(revision) || 0, data };
}

function fail(code, message, retryable) {
  return { ok: false, code, message, retryable: Boolean(retryable) };
}

function cloneIndex() {
  return B.normalizeIndex(index);
}

function enqueueWrite(operation) {
  const next = writeQueue.then(operation, operation);
  // A successful read/write result can contain plaintext too.
  writeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function isTeamsUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    return (
      url.hostname === "teams.microsoft.com" ||
      url.hostname.endsWith(".teams.microsoft.com") ||
      url.hostname === "teams.cloud.microsoft" ||
      url.hostname.endsWith(".teams.cloud.microsoft") ||
      url.hostname === "teams.live.com"
    );
  } catch {
    return false;
  }
}

function isContentSender(sender) {
  const sourceUrl = sender?.url;
  const origin = sender && sender.origin;
  return Boolean(
    sender &&
    sender.id === chrome.runtime.id &&
    sender.tab &&
    Number.isInteger(sender.tab.id) &&
    isTeamsUrl(sender.tab.url) &&
    isTeamsUrl(sourceUrl) &&
    (origin === undefined || isTeamsUrl(origin)) &&
    (!sender.documentLifecycle || sender.documentLifecycle === "active"),
  );
}

function isPanelSender(sender) {
  const panelUrl = `chrome-extension://${chrome.runtime.id}/panel.html`;
  const matchesPanel = (value) => {
    try {
      const url = new URL(value);
      return `${url.protocol}//${url.host}${url.pathname}` === panelUrl;
    } catch {
      return false;
    }
  };
  return Boolean(
    sender &&
    sender.id === chrome.runtime.id &&
    typeof sender.url === "string" &&
    matchesPanel(sender.url) &&
    (!sender.tab ||
      (typeof sender.tab.url === "string" && matchesPanel(sender.tab.url))),
  );
}

function isVaultSender(sender) {
  if (sender?.id !== chrome.runtime.id) return false;
  try {
    const url = new URL(sender.url);
    const expected = `chrome-extension://${chrome.runtime.id}/vault.html`;
    return (
      `${url.protocol}//${url.host}${url.pathname}` === expected &&
      (!sender.tab || sender.tab.url?.split(/[?#]/)[0] === expected)
    );
  } catch {
    return false;
  }
}

function validateEnvelope(message, maxBytes) {
  if (!message || typeof message !== "object")
    return fail("invalid-message", "Message must be an object.");
  if (message.version !== S.PROTOCOL_VERSION) {
    return fail(
      "unsupported-version",
      "Reload Minutes so every extension context uses protocol v2.",
      true,
    );
  }
  if (typeof message.type !== "string")
    return fail("invalid-message", "Message type is required.");
  try {
    const serialized = JSON.stringify(message);
    if (
      new TextEncoder().encode(serialized).byteLength >
      (Number(maxBytes) || MAX_MESSAGE_BYTES)
    ) {
      return fail(
        "payload-too-large",
        "Message exceeds Minutes's safety limit.",
      );
    }
  } catch {
    return fail("invalid-message", "Message payload is not serializable.");
  }
  return null;
}

function frameKey(sender) {
  const documentId = sender.documentId || "legacy-document";
  return `${documentId}:${Number(sender.frameId) || 0}`;
}

function getTabRuntime(tabId) {
  let runtime = tabRuntimes.get(tabId);
  if (!runtime) {
    runtime = {
      frames: new Map(),
      activeFrameKey: null,
      seenMeeting: false,
      absentSince: null,
      endedAbsent: false,
      deliverySince: new Map(),
    };
    tabRuntimes.set(tabId, runtime);
  }
  return runtime;
}

async function initialize() {
  await vaultAccess.requireUnlocked();
  captureFrames = null;
  idleTabs = null;
  const lifetime = await chrome.storage.session.get(BROWSER_EPOCH_KEY);
  browserEpoch = lifetime[BROWSER_EPOCH_KEY];
  if (
    typeof browserEpoch !== "string" ||
    !/^[0-9a-f-]{36}$/.test(browserEpoch)
  ) {
    browserEpoch = crypto.randomUUID();
    await chrome.storage.session.set({ [BROWSER_EPOCH_KEY]: browserEpoch });
    if (
      (await chrome.storage.session.get(BROWSER_EPOCH_KEY))[
        BROWSER_EPOCH_KEY
      ] !== browserEpoch
    )
      throw Object.assign(
        new Error(
          "Chrome could not preserve this browser's capture identity. Retry before capturing.",
        ),
        { code: "vault-session-failed", retryable: true },
      );
  }
  // Finish both reads before permitting a retry, so a failed initialization
  // cannot overlap an earlier migration still writing its verified copy.
  const migration = await repo.migrateV1CopyFirst();
  const loadedSettings = await repo.loadSettings();
  index = migration.index;
  settings = loadedSettings;
  await deliveryLedger.load();
  await vault.projectIO?.recover().catch((cause) => {
    if (cause.code !== "vault-storage-failed") throw cause;
  });
  // Once per worker initialization/unlock, retry only the authenticated list
  // of superseded records. Unconfirmed staged writes remain recovery evidence.
  if ((await vault.status()).maintenancePending) {
    try {
      await vault.compact();
    } catch (cause) {
      // Failed deletion is maintenance, not a lost caption save. Corruption or
      // failed reads still fail closed rather than certifying a healthy vault.
      if (cause.code !== "vault-storage-failed") throw cause;
    }
  }
  await saveAppearanceBootstrap(settings.appearance);
  // A tab can close while the vault is locked. Reconcile only after unlocking,
  // when the encrypted session can be ended and archived durably.
  if (typeof chrome.tabs.query === "function") {
    const tabs = await chrome.tabs.query({});
    for (const [tabId, sessionId] of Object.entries(index.activeByTab)) {
      let record;
      try {
        record = await loadRecord(sessionId);
      } catch (error) {
        // A damaged logical meeting is recoverable independently of healthy
        // archives. Keep its active mapping and remaining evidence: deleting it
        // here would let a returning collector silently create a replacement.
        // Authentication and I/O failures still block initialization globally.
        if (error.code !== "storage-corrupt") throw error;
        continue;
      }
      const sameLifetime = record?.internal.browserEpoch === browserEpoch;
      if (
        sameLifetime &&
        tabs.some((tab) => tab.id === Number(tabId) && isTeamsUrl(tab.url))
      )
        continue;
      if (record && record.document.captureStatus !== "ended")
        await archiveRecord(
          record,
          sameLifetime ? "tab-closed-while-locked" : "browser-session-ended",
        );
      delete index.activeByTab[tabId];
      await repo.saveIndex(cloneIndex());
    }
  }
  return true;
}

function ensureReady() {
  if (!readyPromise) {
    readyPromise = initialize().catch((error) => {
      readyPromise = null;
      throw error;
    });
  }
  return readyPromise;
}

async function loadRecord(sessionId, retain = true) {
  if (!sessionId) return null;
  if (sessions.has(sessionId)) return sessions.get(sessionId);
  let loaded;
  try {
    loaded = await repo.loadDocument(sessionId, {
      required: index.sessionIds.includes(sessionId),
    });
    recoveryIssues.delete(sessionId);
  } catch (error) {
    if (error.code === "storage-corrupt")
      recoveryIssues.set(sessionId, {
        code: error.code,
        message: error.message,
      });
    throw error;
  }
  if (!loaded) return null;
  const record = { document: loaded.document, internal: loaded.internal || {} };
  if (typeof record.internal.captureAllowed !== "boolean") {
    record.internal.captureAllowed = Boolean(
      settings.disclosureAcceptedAt && settings.captureMode === "auto",
    );
  }
  // Sequential read-only archive scans must not accumulate every transcript
  // before the enclosing transaction finishes. Existing dirty/active records
  // above remain authoritative, and newly read non-final records stay resident.
  if (
    retain ||
    record.document.captureStatus !== "ended" ||
    record.document.saveStatus !== "saved"
  )
    sessions.set(sessionId, record);
  return record;
}

function makeInternal(tabId, generation) {
  return {
    tabId,
    browserEpoch,
    captureGeneration: generation,
    ...(settings.disclosureAcceptedAt && settings.captureMode === "auto"
      ? {
          captureOrigin: {
            version: 1,
            policy: "auto",
            at: Date.now(),
            captions: !!settings.autoEnableCaptions,
          },
        }
      : {}),
    captureAllowed: Boolean(
      settings.disclosureAcceptedAt && settings.captureMode === "auto",
    ),
    replaySuspicions: [],
  };
}

async function createSessionForTab(tabId, title) {
  liveWorker?.stop("meeting changed", tabId);
  const oldId = index.activeByTab[String(tabId)];
  const oldRecord = oldId ? await collectorRecord(oldId) : null;
  const oldGeneration =
    Number(oldRecord && oldRecord.internal.captureGeneration) || 0;
  const now = Date.now();
  const document = S.createDocument({
    title,
    now,
    seed: `${tabId}:${oldGeneration + 1}`,
  });
  const record = {
    document,
    internal: makeInternal(tabId, oldGeneration + 1),
  };
  sessions.set(document.id, record);
  endedCollectors.delete(oldId);
  if (oldId) captureMonitor?.forget(oldId);
  index.activeByTab[String(tabId)] = document.id;
  index.sessionIds = [
    document.id,
    ...index.sessionIds.filter((id) => id !== document.id),
  ];
  // Notify even panels following a different tab before capture can begin.
  // Their next summary request queues behind this transaction.
  panelChannel.library();
  await persistRecord(record, { full: true, includeIndex: true });
  await updateBadge(tabId, document.captions.length);
  return record;
}

async function getRecordForTab(tabId, create, title) {
  const sessionId = index.activeByTab[String(tabId)];
  const record = sessionId ? await loadRecord(sessionId) : null;
  if (record || !create) return record;
  return createSessionForTab(tabId, title);
}

async function readIdleTabs() {
  if (idleTabs) return idleTabs;
  const value = (await chrome.storage.session.get(IDLE_TABS_KEY))[
    IDLE_TABS_KEY
  ];
  idleTabs = new Set(
    Array.isArray(value) ? value.filter((id) => Number.isInteger(id)) : [],
  );
  return idleTabs;
}

async function setTabIdle(tabId, idle) {
  const tabs = await readIdleTabs();
  if (tabs.has(tabId) === idle) return;
  if (idle) tabs.add(tabId);
  else tabs.delete(tabId);
  await chrome.storage.session.set({ [IDLE_TABS_KEY]: [...tabs] });
}

/**
 * The record a collector handshake or heartbeat should use. A tab normally
 * gets a record as soon as it reports in. A tab whose meeting was explicitly
 * deleted follows the same rule as an ended meeting instead: the next record
 * starts only after the call has gone away and a meeting shows again, so the
 * deleted one cannot come back as a new entry with the current time.
 */
async function recordForCollector(tabId, runtime, title) {
  const id = index.activeByTab[String(tabId)];
  const record = id ? await collectorRecord(id) : null;
  if (record) return record;
  if ((await readIdleTabs()).has(tabId)) {
    const anyMeeting = [...runtime.frames.values()].some(frameHasMeeting);
    if (!anyMeeting) runtime.endedAbsent = true;
    if (!anyMeeting || !runtime.endedAbsent) return null;
    runtime.endedAbsent = false;
    runtime.seenMeeting = true;
    runtime.absentSince = null;
    await setTabIdle(tabId, false);
  }
  return createSessionForTab(tabId, title);
}

// For handshake/heartbeat only. A pending write always wins over an older
// saved projection. User reads, edits and delivery changes load real records.
async function collectorRecord(id) {
  return sessions.get(id) || endedCollectors.get(id) || loadRecord(id);
}

function idleStateForContent() {
  return {
    ...vaultLock.snapshot(),
    sessionId: null,
    generation: 0,
    revision: 0,
    captureStatus: "ended",
    saveStatus: "saved",
    count: 0,
    delivery: { state: "clear", count: 0 },
    captureAllowed: Boolean(
      settings.disclosureAcceptedAt && settings.captureMode === "auto",
    ),
    needsConsent: !settings.disclosureAcceptedAt,
    captureMode: settings.captureMode,
    autoEnableCaptions: Boolean(settings.autoEnableCaptions),
    appearance: settings.appearance,
    healthState: "waiting",
    lastCaptionAt: null,
    lastSavedAt: null,
    lastSavedRevision: 0,
  };
}

function deliveryFor(record) {
  const current = deliveryLedger.summary(
    record.internal.tabId,
    record.document.id,
  );
  // A durable projection can commit just before the temporary journal fails or
  // disappears. Neither that boundary nor a healthy new frame clears evidence.
  const stored = record.document.captionDelivery?.unconfirmedCount || 0;
  const count = Math.max(current.count, stored);
  const sessionId = record.document.id;
  const runtime = tabRuntimes.get(record.internal.tabId);
  if (current.state === "unavailable") return { state: "unavailable", count };
  if (!count) {
    runtime?.deliverySince.delete(sessionId);
    return { state: "clear", count };
  }
  // The settling clock starts at the first sighting of the count and never
  // resets while it stays above zero. After a worker restart the durable
  // projection's change time stands in, so an old count escalates at once.
  const now = Date.now();
  const since =
    runtime?.deliverySince.get(sessionId) ??
    (stored > 0 && Number.isFinite(record.document.captionDelivery?.updatedAt)
      ? record.document.captionDelivery.updatedAt
      : now);
  runtime?.deliverySince.set(sessionId, since);
  const live = [...(runtime?.frames.values() || [])].filter(
    (frame) => now - frame.lastHeartbeatAt <= FRAME_STALE_MS,
  );
  const sources = Array.isArray(record.internal.deliverySources)
    ? record.internal.deliverySources
    : [];
  const sourceGone =
    live.length > 0 &&
    sources.some(
      (source) =>
        source.count > 0 &&
        !live.some(
          (frame) =>
            frame.frameId === source.frameId &&
            frame.documentId === source.documentId,
        ),
    );
  return {
    state:
      sourceGone || now - since >= DELIVERY_SETTLING_MS
        ? "unconfirmed"
        : "settling",
    count,
  };
}

// A one-call exception stays with that meeting across worker restarts. Other
// calls, including automatic starts, still follow live preference changes.
function captionsForCapture(record) {
  const choice = record.internal.captionChoice;
  if (choice === undefined) return Boolean(settings.autoEnableCaptions);
  return choice?.version === 1 && choice.enabled === true;
}

function stateForContent(record) {
  const document = record.document;
  return {
    ...vaultLock.snapshot(),
    sessionId: document.id,
    generation: Number(record.internal.captureGeneration) || 1,
    revision: document.revision,
    captureStatus: document.captureStatus,
    saveStatus: document.saveStatus,
    count: document.captions?.length ?? document.captionCount,
    ...(liveWorker?.snapshot(document.id)
      ? { livePhase: liveWorker.snapshot(document.id).phase }
      : {}),
    delivery: deliveryFor(record),
    limited: Boolean(captureMonitor?.limited(document.id)),
    captureAllowed: Boolean(record.internal.captureAllowed),
    needsConsent: !settings.disclosureAcceptedAt,
    captureMode: settings.captureMode,
    autoEnableCaptions: captionsForCapture(record),
    appearance: settings.appearance,
    healthState: document.captureHealth.currentState,
    lastCaptionAt: document.captureHealth.lastCaptionAt,
    lastSavedAt: document.captureHealth.lastSavedAt,
    lastSavedRevision: document.captureHealth.lastSavedRevision,
  };
}

function connectionForPanel(tabId, record) {
  if (
    !record ||
    !Number.isInteger(tabId) ||
    index.activeByTab[String(tabId)] !== record.document.id
  )
    return null;
  const runtime = tabRuntimes.get(tabId);
  const active = runtime?.frames.get(runtime.activeFrameKey);
  const heartbeats = [...(runtime?.frames.values() || [])].map(
    (frame) => frame.lastHeartbeatAt,
  );
  const lastHeartbeatAt =
    active?.lastHeartbeatAt ??
    (heartbeats.length ? Math.max(...heartbeats) : null);
  // Deliberately volatile: a saved capture status is not evidence that an old
  // content context survived a worker restart, extension reload or page crash.
  return {
    tabId,
    sessionId: record.document.id,
    generation: Number(record.internal.captureGeneration) || 1,
    observedAt: Date.now(),
    captureStatus: record.document.captureStatus,
    lastHeartbeatAt,
    delivery: deliveryFor(record),
    monitor: captureMonitor?.snapshot(record.document.id),
    expiresAt:
      lastHeartbeatAt == null ? null : lastHeartbeatAt + FRAME_STALE_MS,
  };
}

function notifyConnection(tabId, record) {
  panelChannel.connection({
    type: "capture:connection",
    version: S.PROTOCOL_VERSION,
    data: connectionForPanel(tabId, record),
  });
}

function diagnosticsFor(tabId, record) {
  const runtime = getTabRuntime(tabId);
  const frames = [...runtime.frames.values()].map((frame) => ({
    host: frame.host,
    frameId: frame.frameId,
    isTop: frame.isTop,
    captionRootCount: frame.captionRootCount,
    captionTextCount: frame.captionTextCount,
    captionPanelCount: frame.captionPanelCount,
    callControlCount: frame.callControlCount,
    captionControlState: frame.captionControlState,
    autoCaptionState: frame.autoCaptionState,
    autoCaptionReason: frame.autoCaptionReason,
    autoCaptionAttempts: frame.autoCaptionAttempts,
    lastHeartbeatAt: frame.lastHeartbeatAt,
    active: frame.key === runtime.activeFrameKey,
  }));
  return {
    version: EXTENSION_VERSION,
    saveStatus: record.document.saveStatus,
    captureStatus: record.document.captureStatus,
    captureAllowed: Boolean(record.internal.captureAllowed),
    autoEnableCaptions: captionsForCapture(record),
    captureHealth: {
      currentState: record.document.captureHealth.currentState,
      lastCaptionAt: record.document.captureHealth.lastCaptionAt,
      lastSavedAt: record.document.captureHealth.lastSavedAt,
      lastSavedRevision: record.document.captureHealth.lastSavedRevision,
      interruptionCount:
        record.interruptionCount ?? S.interruptionCount(record.document),
    },
    frames,
    replaySuspicions: Array.isArray(record.internal.replaySuspicions)
      ? record.internal.replaySuspicions.map((item) => ({ ...item }))
      : [],
  };
}

function notifyContent(tabId, record) {
  if (
    !Number.isInteger(tabId) ||
    index.activeByTab[String(tabId)] !== record.document.id
  )
    return;
  chrome.tabs
    .sendMessage(tabId, {
      type: "capture:state",
      version: S.PROTOCOL_VERSION,
      data: stateForContent(record),
    })
    .catch(() => undefined);
}

async function confirmContentState(tabId, record) {
  const frames = (await readCaptureFrames()).filter(
    (frame) => frame.tabId === tabId,
  );
  const runtime = getTabRuntime(tabId);
  const active = electFrame(runtime);
  const replies = await Promise.all(
    frames.map(async (frame) => {
      let timer;
      try {
        return await Promise.race([
          chrome.tabs.sendMessage(
            tabId,
            {
              type: "capture:state",
              version: S.PROTOCOL_VERSION,
              data: {
                ...stateForContent(record),
                active:
                  active?.key ===
                  `${frame.documentId || "legacy-document"}:${frame.frameId}`,
              },
            },
            {
              frameId: frame.frameId,
              ...(frame.documentId ? { documentId: frame.documentId } : {}),
            },
          ),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Capture state timed out")),
              2000,
            );
          }),
        ]);
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  if (
    !frames.length ||
    replies.some(
      (reply) =>
        !reply?.stateApplied ||
        reply.sessionId !== record.document.id ||
        reply.generation !== record.internal.captureGeneration,
    )
  )
    throw Object.assign(
      new Error(
        "Resume was saved, but a Teams frame has not confirmed it. Keep Teams open and check capture before speaking.",
      ),
      { code: "capture-state-unconfirmed", retryable: true },
    );
}

function notifyPanel(
  tabId,
  record,
  delta,
  revision = record.document.revision,
) {
  panelChannel.session(
    {
      type: "session:delta",
      version: S.PROTOCOL_VERSION,
      tabId,
      sessionId: record.document.id,
      startedAt: record.document.startedAt,
      revision,
      connection: connectionForPanel(tabId, record),
      delta,
    },
    delta?.noteEdit ? () => S.exportableDocument(record.document) : null,
  );
}

async function updateBadge(tabId, count) {
  const live = liveWorker?.snapshot(index.activeByTab[tabId]);
  const text = live
    ? live.phase === "streaming"
      ? "AI"
      : "…"
    : count > 999
      ? "999+"
      : count > 0
        ? String(count)
        : "";
  await Promise.allSettled([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#c95f4d" }),
  ]);
}

// A permanent storage failure must not cause every frame, heartbeat and
// correction to start another full save. One immediate retry is allowed.
// User actions (including Retry, Pause, End and Lock) always go through.
function coolingDown(record) {
  return record.needsFullSave && Date.now() < record.retryAfter;
}

// This operation already runs on the session queue. Keep uncommitted audio
// and review edits out of the current record, including automatic save retries.
async function commitLiveRecord(record, draft, changedIndexes, batch, signal) {
  if (record.needsFullSave || record.document.saveStatus === "error")
    throw new Error("Retry the meeting save before adding a correction.");
  signal.throwIfAborted();
  draft.captureHealth = { ...draft.captureHealth };
  draft.saveStatus = "saved";
  S.markDurablySaved(draft, draft.revision, Date.now());
  const writer = B.createRepository(
    { set: (payload) => vault.live.write(batch, signal, payload) },
    S,
    { retryAttempts: 1 },
  );
  await enqueueWrite(() =>
    writer.saveDocument(draft, {
      captureOwner: record,
      internal: structuredClone(record.internal),
      changedIndexes,
    }),
  );
  record.document = draft;
  notifyContent(record.internal.tabId, record);
}

async function persistRecord(record, options) {
  const input = options || {};
  const document = record.document;
  const tabId = Number(record.internal.tabId);
  // A failed chunk must accompany every subsequent successful save, including
  // metadata-only heartbeats and End. Never clear the error with a partial save.
  const recoverFull = Boolean(
    record.needsFullSave || document.saveStatus === "error",
  );
  record.needsFullSave = true;
  document.saveStatus = "saving";
  notifyContent(tabId, record);
  // A status packet must not authorize an edit against a turn, speaker or
  // note the reader hasn't seen. Announce the control revision separately.
  // The caller publishes the content and its receipt in the same packet.
  const pendingEdit = input.editBase !== undefined;
  notifyPanel(
    tabId,
    record,
    {
      documentPatch: { saveStatus: "saving" },
      ...(pendingEdit || recoverFull
        ? { pendingRevision: document.revision }
        : {}),
    },
    input.editBase ?? document.revision,
  );

  // enqueueEvent serializes mutations until this write finishes. Only the
  // status and durability receipt differ. Keep those private to the write
  // and let the repository copy just the changed chunks.
  const snapshot = {
    ...document,
    saveStatus: "saved",
    captureHealth: { ...document.captureHealth },
  };
  const savedAt = Date.now();
  S.markDurablySaved(snapshot, snapshot.revision, savedAt);
  const indexSnapshot = input.includeIndex || recoverFull ? cloneIndex() : null;
  const internalSnapshot = structuredClone(record.internal);
  try {
    await enqueueWrite(() =>
      repo.saveDocument(snapshot, {
        captureOwner: record,
        index: indexSnapshot,
        internal: internalSnapshot,
        changedIndexes: input.changedIndexes,
        full: Boolean(input.full || recoverFull),
      }),
    );
    record.needsFullSave = false;
    record.writeFailures = 0;
    record.retryAfter = 0;
    captureMonitor?.write(document.id, Date.now() - savedAt);
    S.markDurablySaved(document, snapshot.revision, savedAt);
    if (document.revision === snapshot.revision) document.saveStatus = "saved";
    notifyContent(tabId, record);
    // A full recovery still repairs every missing turn in one snapshot.
    if (pendingEdit && !recoverFull) return;
    notifyPanel(tabId, record, {
      // A failed observation was never broadcast as a turn. Repair the open
      // panel too; a Saved-only delta would leave its transcript incomplete.
      ...(recoverFull ? { replace: S.exportableDocument(document) } : {}),
      documentPatch: {
        saveStatus: document.saveStatus,
        captureHealth: { ...document.captureHealth },
      },
    });
  } catch (error) {
    captureMonitor?.write(
      document.id,
      Date.now() - savedAt,
      /quota|no space/i.test(String(error?.name) + " " + String(error?.message))
        ? "quota"
        : "storage",
    );
    record.writeFailures = Math.min(6, (record.writeFailures || 0) + 1);
    record.retryAfter =
      record.writeFailures < 2
        ? 0
        : Date.now() +
          Math.min(30_000, 2_000 * 2 ** (record.writeFailures - 2));
    document.saveStatus = "error";
    S.recordCaptureState(document, "storage-error", Date.now());
    notifyContent(tabId, record);
    notifyPanel(tabId, record, {
      pendingRevision: document.revision,
      documentPatch: {
        saveStatus: "error",
        captureHealth: { ...document.captureHealth },
      },
      error: {
        code: "storage-write-failed",
        message: "Changes are not safely stored yet.",
      },
    });
    const storageError = Object.assign(
      new Error(
        error && error.message
          ? error.message
          : "Changes are not safely stored yet.",
      ),
      { code: "storage-write-failed" },
    );
    throw storageError;
  }
}

function updateFrame(sender, message) {
  const tabId = sender.tab.id;
  const runtime = getTabRuntime(tabId);
  const key = frameKey(sender);
  let host = "unknown";
  try {
    host = new URL(sender.origin || sender.url || sender.tab.url).hostname;
  } catch {
    // The validated sender still gets a privacy-safe diagnostic host.
  }
  const frame = {
    key,
    documentId: sender.documentId,
    host,
    frameId: Number(sender.frameId) || 0,
    isTop: (Number(sender.frameId) || 0) === 0,
    captionRootCount: Math.max(0, Number(message.captionRootCount) || 0),
    captionTextCount: Math.max(0, Number(message.captionTextCount) || 0),
    captionPanelCount: Math.max(0, Number(message.captionPanelCount) || 0),
    callControlCount: Math.max(0, Number(message.callControlCount) || 0),
    callEpoch: Number.isSafeInteger(message.callEpoch) ? message.callEpoch : 0,
    captionControlState: ["on", "off"].includes(message.captionControlState)
      ? message.captionControlState
      : "unknown",
    autoCaptionState: [
      "disabled",
      "idle",
      "scheduled",
      "attempting",
      "observed-on",
      "succeeded",
      "failed",
    ].includes(message.autoCaptionState)
      ? message.autoCaptionState
      : "unknown",
    autoCaptionReason: AUTO_CAPTION_REASONS.includes(message.autoCaptionReason)
      ? message.autoCaptionReason
      : "unknown",
    autoCaptionAttempts: Math.min(
      3,
      Math.max(0, Math.trunc(Number(message.autoCaptionAttempts) || 0)),
    ),
    lastHeartbeatAt: Date.now(),
  };
  runtime.frames.set(key, frame);
  liveWorker?.watch(tabId);
  return { runtime, frame };
}

function frameHasMeeting(frame) {
  return Boolean(
    frame &&
    (frame.captionRootCount > 0 ||
      frame.captionTextCount > 0 ||
      frame.captionPanelCount > 0 ||
      frame.callControlCount > 0),
  );
}

function frameHasCaptions(frame) {
  return Boolean(
    frame && (frame.captionRootCount > 0 || frame.captionTextCount > 0),
  );
}

function recordHasMeetingEvidence(record) {
  if (record?.document?.captions?.length) return true;
  return Boolean(
    record?.document?.captureHealth?.timeline?.some((event) =>
      [
        "captions-active",
        "captions-off",
        "selector-warning",
        "meeting-unavailable",
      ].includes(event?.state),
    ),
  );
}

function electFrame(runtime) {
  const now = Date.now();
  for (const [key, frame] of runtime.frames) {
    if (now - frame.lastHeartbeatAt > FRAME_STALE_MS)
      runtime.frames.delete(key);
  }
  const current =
    runtime.activeFrameKey && runtime.frames.get(runtime.activeFrameKey);
  if (current && frameHasCaptions(current)) return current;
  const frames = [...runtime.frames.values()];
  const captionFrames = frames.filter(frameHasCaptions);
  const candidates = (
    captionFrames.length ? captionFrames : frames.filter(frameHasMeeting)
  ).sort((a, b) => {
    const aScore =
      a.captionTextCount * 10 + a.captionRootCount * 4 + (a.isTop ? 1 : 0);
    const bScore =
      b.captionTextCount * 10 + b.captionRootCount * 4 + (b.isTop ? 1 : 0);
    return bScore - aScore;
  });
  runtime.activeFrameKey = candidates[0] ? candidates[0].key : null;
  return candidates[0] || null;
}

function matchesIdentity(record, message, allowAhead = false) {
  if (message.sessionId !== record.document.id)
    return fail("stale-session", "This capture belongs to a replaced meeting.");
  if (
    Number(message.generation) !== Number(record.internal.captureGeneration)
  ) {
    return fail(
      "stale-generation",
      "This capture generation is no longer active.",
    );
  }
  if (
    !allowAhead &&
    Number(message.expectedRevision) > record.document.revision
  ) {
    return fail(
      "future-revision",
      "The sender is ahead of the saved meeting state.",
      true,
    );
  }
  return null;
}

async function archiveRecord(record, reason) {
  const editBase = record.document.revision;
  liveWorker?.stop("end", record.internal.tabId, record.document.id);
  captureMonitor?.stop(record.document.id);
  // A closed browser or vanished tab cannot confirm what happened after
  // the last receipt. Preserve that boundary before sealing the meeting.
  if (
    ["browser-session-ended", "tab-closed-while-locked", "tab-closed"].includes(
      reason,
    ) &&
    record.document.captureStatus === "capturing"
  ) {
    S.recordCaptureState(
      record.document,
      "meeting-unavailable",
      record.document.captureHealth.lastSavedAt || Date.now(),
    );
  }
  const result = S.commandSession(record.document, "end", Date.now());
  if (result.changed) record.internal.endReason = reason;
  // New and tab closure must flush a previously failed End before they
  // replace or remove the only active mapping for its pending turns.
  if (result.changed || record.needsFullSave) {
    await persistRecord(record, { changedIndexes: [], editBase });
    publishSessionState(Number(record.internal.tabId), record);
  }
  return result;
}

function publishSessionState(tabId, record) {
  const { captureStatus, endedAt, updatedAt, saveStatus, captureHealth } =
    record.document;
  notifyPanel(tabId, record, {
    documentPatch: {
      captureStatus,
      endedAt,
      updatedAt,
      saveStatus,
      captureHealth: { ...captureHealth },
    },
  });
}

async function publishDetectedTitle(tabId, record, title, now) {
  const editBase = record.document.revision;
  const changed = S.updateDetectedTitle(record.document, title, now);
  if (!changed.changed) return;
  await persistRecord(record, { changedIndexes: [], editBase });
  const doc = record.document;
  notifyPanel(tabId, record, {
    documentPatch: {
      title: doc.title,
      rawTitle: doc.rawTitle,
      titleSource: doc.titleSource,
      updatedAt: doc.updatedAt,
      saveStatus: doc.saveStatus,
      captureHealth: { ...doc.captureHealth },
    },
  });
}

// A brief toolbar redraw alone must not end a meeting. A different call
// control with independent evidence of replacement does end it, even when a
// second call starts before the normal ten-second absence check. The witness
// stays in this worker and contains no meeting title or participant data.
async function checkCallTransition(tabId, runtime, frame, record, message) {
  if (
    !frame.callEpoch ||
    !frame.callControlCount ||
    (!frame.isTop &&
      [...runtime.frames.values()].some(
        (item) => item.isTop && item.callControlCount,
      ))
  )
    return record;
  const previous = runtime.callWitness;
  const sameRecord = previous?.sessionId === record.document.id;
  const replaced =
    sameRecord &&
    previous.frameId === frame.frameId &&
    (previous.key !== frame.key || frame.callEpoch > previous.epoch);
  const title = S.sanitizeTitle(message.title);
  const named = (value) =>
    value && value !== S.DEFAULT_TITLE && !/^Teams meeting\s*·/iu.test(value);
  const retitled =
    frame.isTop &&
    named(record.document.rawTitle) &&
    named(title) &&
    record.document.rawTitle !== title;
  // The collector can still see both old and new DOM identities when the
  // service worker has restarted. Never reuse such evidence for another ID.
  const changedSurface =
    message.replacedCallSurface === true &&
    message.sessionId === record.document.id &&
    frame.callEpoch > 1;
  if (
    record.document.captureStatus !== "ended" &&
    ((replaced &&
      (runtime.absentSince !== null || retitled || changedSurface)) ||
      (!previous && changedSurface))
  ) {
    runtime.endedAbsent = true;
    await archiveRecord(record, "new-session");
    record = await createSessionForTab(tabId, message.title);
    runtime.endedAbsent = false;
    runtime.absentSince = null;
    runtime.seenMeeting = true;
    notifyPanel(tabId, record, {
      replace: S.exportableDocument(record.document),
      capture: stateForContent(record),
      reason: "new-caption-lifecycle",
    });
    notifyContent(tabId, record);
  }
  runtime.callWitness = {
    key: frame.key,
    frameId: frame.frameId,
    epoch: frame.callEpoch,
    sessionId: record.document.id,
  };
  return record;
}

async function handleHello(message, sender) {
  const tabId = sender.tab.id;
  const updated = updateFrame(sender, message);
  if (!updated.frame.isTop || !frameHasMeeting(updated.frame))
    message = { ...message, title: S.DEFAULT_TITLE };
  let record = await recordForCollector(tabId, updated.runtime, message.title);
  await acceptDelivery(message, sender);
  if (record) record = sessions.get(record.document.id) || record;
  if (!record) {
    electFrame(updated.runtime);
    return ok(0, idleStateForContent());
  }
  record = await checkCallTransition(
    tabId,
    updated.runtime,
    updated.frame,
    record,
    message,
  );
  const title =
    sender.frameId === 0 ? S.sanitizeTitle(message.title) : S.DEFAULT_TITLE;
  if (
    !coolingDown(record) &&
    title !== S.DEFAULT_TITLE &&
    record.document.captureStatus !== "ended"
  ) {
    await publishDetectedTitle(tabId, record, title, Date.now());
  }
  electFrame(updated.runtime);
  notifyContent(tabId, record);
  notifyConnection(tabId, record);
  return ok(record.document.revision, stateForContent(record));
}

async function handleHeartbeat(message, sender) {
  const tabId = sender.tab.id;
  const { runtime, frame } = updateFrame(sender, message);
  if (!frame.isTop || !frameHasMeeting(frame))
    message = { ...message, title: S.DEFAULT_TITLE };
  let record = await recordForCollector(tabId, runtime, message.title);
  if (!record) {
    await acceptDelivery(message, sender);
    electFrame(runtime);
    return ok(0, { ...idleStateForContent(), active: false });
  }
  if (message.sessionId || message.generation) {
    // A failed save can advertise an in-memory revision that disappears on
    // worker termination. Heartbeats must restore source election so the
    // original queued observations can retry. Session/generation checks remain
    // strict, and observations/edits still reject future revisions.
    const identityError = matchesIdentity(record, message, true);
    if (identityError) return identityError;
  }
  const active = electFrame(runtime);
  const anyMeeting = [...runtime.frames.values()].some(frameHasMeeting);
  liveWorker?.watch(tabId);
  if (record.document.captureStatus === "ended") {
    if (!anyMeeting) runtime.endedAbsent = true;
    else if (
      runtime.endedAbsent &&
      record.needsFullSave &&
      !record.retriedForNewMeeting
    ) {
      // Give a returning call one immediate retry, including any pending
      // delivery report. Repeated frames still observe storage backoff.
      record.retriedForNewMeeting = true;
      record.retryAfter = 0;
    }
  }
  const deliveryChanged = await acceptDelivery(message, sender);
  record = sessions.get(record.document.id) || record;
  record = await checkCallTransition(tabId, runtime, frame, record, message);
  const now = Date.now();
  // Service workers and extension reloads lose their in-memory frame history.
  // Durable captions/health events prove that this session previously reached
  // a meeting, allowing confirmed absence to finish it after a restart.
  if (
    record.document.captureStatus !== "ended" &&
    !runtime.seenMeeting &&
    recordHasMeetingEvidence(record)
  ) {
    runtime.seenMeeting = true;
  }

  if (record.document.captureStatus === "ended") {
    if (record.needsFullSave && !coolingDown(record))
      await persistRecord(record, { full: true });
    if (anyMeeting && runtime.endedAbsent && !record.needsFullSave) {
      record = await createSessionForTab(tabId, message.title);
      runtime.endedAbsent = false;
      runtime.seenMeeting = true;
      runtime.absentSince = null;
      notifyPanel(tabId, record, {
        replace: S.exportableDocument(record.document),
        capture: stateForContent(record),
        reason: "new-caption-lifecycle",
      });
      notifyContent(tabId, record);
    }
  } else if (anyMeeting) {
    runtime.seenMeeting = true;
    runtime.absentSince = null;
  } else if (runtime.seenMeeting) {
    runtime.absentSince = runtime.absentSince || now;
    if (now - runtime.absentSince >= CONFIRMED_ABSENCE_MS) {
      runtime.endedAbsent = true;
      await archiveRecord(record, "confirmed-absence");
    }
  }

  // Teams often supplies its real title only after the startup handshake.
  // A background chat/calendar or child caption frame must not rename the call,
  // and losing the title temporarily must not replace it with our dated fallback.
  const detectedTitle = S.sanitizeTitle(message.title);
  if (
    !coolingDown(record) &&
    sender.frameId === 0 &&
    frameHasMeeting(frame) &&
    record.document.captureStatus !== "ended" &&
    detectedTitle !== S.DEFAULT_TITLE &&
    !/^Teams meeting\s*·/iu.test(detectedTitle)
  ) {
    await publishDetectedTitle(tabId, record, detectedTitle, now);
  }

  if (
    !coolingDown(record) &&
    record.document.captureStatus !== "paused" &&
    record.document.captureStatus !== "ended"
  ) {
    const liveFrames = [...runtime.frames.values()];
    const hasCaptions = liveFrames.some(frameHasCaptions);
    const captionControlOn = liveFrames.some(
      (frame) => frame.captionControlState === "on",
    );
    const captionControlOff = liveFrames.some(
      (frame) => frame.captionControlState === "off",
    );
    // Only the elected collector advances hysteresis. Retire the sample
    // across Pause, End and lock. A new generation cannot report for the old one.
    const elected = active ? active.key === frame.key : frame.isTop;
    const gapAt =
      elected &&
      record.internal.captureAllowed &&
      message.sessionId === record.document.id &&
      (anyMeeting || runtime.seenMeeting)
        ? captureMonitor?.sample(
            record.document.id,
            message.healthSample,
            now,
            frame.key,
            liveWorker?.snapshot(record.document.id),
          )
        : null;
    const gap =
      gapAt &&
      S.recordCaptureState(
        record.document,
        "meeting-unavailable",
        Math.max(gapAt, record.document.captureHealth.timeline.at(-1)?.at || 0),
      ).changed;
    const healthState = hasCaptions
      ? "captions-active"
      : !anyMeeting && runtime.seenMeeting
        ? "meeting-unavailable"
        : captionControlOn
          ? "selector-warning"
          : captionControlOff || anyMeeting
            ? "captions-off"
            : "waiting";
    const healthResult = S.recordCaptureState(
      record.document,
      healthState,
      now,
    );
    if (healthResult.changed || gap) {
      await persistRecord(record, { changedIndexes: [] });
      notifyPanel(tabId, record, {
        documentPatch: {
          updatedAt: record.document.updatedAt,
          captureHealth: { ...record.document.captureHealth },
        },
      });
    }
  }

  notifyConnection(tabId, record);
  if (deliveryChanged) notifyContent(tabId, record);
  return ok(record.document.revision, {
    ...stateForContent(record),
    active: Boolean(active && active.key === frameKey(sender)),
  });
}

async function acceptDelivery(message, sender) {
  if (message.deliveryReport === undefined) return false;
  try {
    return await deliveryLedger.accept(
      {
        tabId: sender.tab.id,
        frameId: sender.frameId,
        documentId: sender.documentId,
      },
      message.deliveryReport,
      async (group, previouslyAuthorized) => {
        // Previously owned recovery can outlive an explicitly deleted archive.
        // Do not resurrect it or let its retained count block another meeting.
        if (!index.sessionIds.includes(group.sessionId))
          return previouslyAuthorized;
        const record = await loadRecord(group.sessionId);
        // Retained work may be older, but cannot belong to another tab/lifetime.
        return Boolean(
          record &&
          record.internal.tabId === sender.tab.id &&
          record.internal.browserEpoch === browserEpoch &&
          group.generation <= record.internal.captureGeneration,
        );
      },
      async (sessionIds) => {
        for (const sessionId of sessionIds) {
          // Explicitly deleted archives stay deleted, including a late clear.
          if (!index.sessionIds.includes(sessionId)) continue;
          const record = await loadRecord(sessionId);
          if (
            !record ||
            record.internal.tabId !== sender.tab.id ||
            record.internal.browserEpoch !== browserEpoch
          )
            throw Object.assign(
              new Error("Caption delivery ownership changed."),
              {
                code: "capture-delivery-unavailable",
                retryable: true,
              },
            );
          if (coolingDown(record))
            throw Object.assign(
              new Error("Waiting to retry the pending save."),
              {
                code: "storage-write-failed",
                retryable: true,
              },
            );
          const changed = /** @type {any} */ (
            self
          ).MinutesCaptureDelivery.updateRecord(
            record,
            sender,
            message.deliveryReport,
            Date.now(),
          );
          if (
            changed ||
            record.needsFullSave ||
            record.document.saveStatus === "error"
          ) {
            await persistRecord(record, { changedIndexes: [] });
            notifyPanel(sender.tab.id, record, {
              documentPatch: {
                captionDelivery: { ...record.document.captionDelivery },
                updatedAt: record.document.updatedAt,
              },
            });
          }
        }
      },
    );
  } catch (cause) {
    const record = await getRecordForTab(sender.tab.id, false);
    if (record) {
      notifyContent(sender.tab.id, record);
      notifyConnection(sender.tab.id, record);
    }
    throw cause;
  }
}

async function handleObservation(message, sender) {
  const tabId = sender.tab.id;
  const record = await getRecordForTab(tabId, false);
  if (!record)
    return fail("session-not-found", "No active meeting session exists.", true);
  const identityError = matchesIdentity(record, message);
  if (identityError) return identityError;
  if (!record.internal.captureAllowed) {
    return fail(
      "consent-required",
      "Review Minutes's local capture notice and start capture from the side panel.",
      false,
    );
  }
  const runtime = getTabRuntime(tabId);
  const active = electFrame(runtime);
  if (!active || active.key !== frameKey(sender)) {
    return fail(
      "inactive-frame",
      "Another Teams frame is the active caption source.",
      true,
    );
  }
  if (coolingDown(record))
    return fail(
      "storage-write-failed",
      "Waiting to retry the pending save.",
      true,
    );
  const editBase = record.document.revision;
  const result = S.applyObservation(record.document, {
    sourceTurnId: message.sourceTurnId,
    rawSpeakerLabel: message.rawSpeakerLabel,
    text: message.text,
    at: message.at,
    updatedAt: Date.now(),
  });
  if (!result.changed) {
    if (result.code === "unchanged" && record.needsFullSave) {
      await persistRecord(record, { full: true });
    }
    return result.code === "unchanged"
      ? ok(record.document.revision, stateForContent(record))
      : fail(
          result.code || "observation-rejected",
          "Caption observation was rejected.",
          false,
        );
  }

  const suspicions = S.suspectedReplayWindows(record.document.captions, 4);
  if (suspicions.length) {
    record.internal.replaySuspicions = suspicions.slice(-MAX_REPLAY_SUSPICIONS);
    record.document.captureHealth.replayWarningCount =
      record.internal.replaySuspicions.length;
  }
  await persistRecord(record, { changedIndexes: [result.index], editBase });
  captureMonitor?.caption(record.document.id, message.at);
  await updateBadge(tabId, record.document.captions.length);
  notifyPanel(tabId, record, {
    turns: [result.turn],
    speakers: result.speakers,
    documentPatch: {
      captureHealth: { ...record.document.captureHealth },
      captureStatus: record.document.captureStatus,
      updatedAt: record.document.updatedAt,
      saveStatus: record.document.saveStatus,
    },
  });
  return ok(record.document.revision, stateForContent(record));
}

async function resolveRequestedRecord(message, sender, create) {
  const tabId = isContentSender(sender)
    ? sender.tab.id
    : Number.isInteger(message.tabId)
      ? message.tabId
      : null;
  if (message.sessionId)
    return { tabId, record: await loadRecord(message.sessionId) };
  if (!Number.isInteger(tabId)) return { tabId: null, record: null };
  return {
    tabId,
    record: await getRecordForTab(tabId, Boolean(create), message.title),
  };
}

async function handleGet(message, sender) {
  let tabId = Number.isInteger(message.tabId) ? message.tabId : null;
  // Refreshing the index after End need not load every encrypted caption
  // chunk. Labels and health counts still come from current stored metadata.
  // Never use the projection for an explicit session read, an unsaved edit,
  // a known recovery issue, or delivery that needs the original frame IDs.
  const id = tabId === null ? null : index.activeByTab[String(tabId)];
  const projection =
    message.includeDocument === false &&
    !message.sessionId &&
    id &&
    !sessions.has(id) &&
    !recoveryIssues.has(id)
      ? endedCollectors.get(id)
      : null;
  const summaries = projection ? await repo.listSummaries(index) : null;
  const summary = summaries?.find((item) => item.id === id);
  let record = null;
  let recovery = null;
  try {
    if (
      summary &&
      !summary.storageIssue &&
      summary.captureStatus === "ended" &&
      summary.saveStatus === "saved" &&
      summary.revision === projection.document.revision &&
      summary.captionCount === projection.document.captionCount &&
      !projection.document.captionDelivery?.unconfirmedCount &&
      projection.internal.replaySuspicions !== null
    )
      record = { ...projection, interruptionCount: summary.interruptionCount };
    else
      ({ tabId, record } = await resolveRequestedRecord(
        message,
        sender,
        false,
      ));
  } catch (error) {
    if (error.code !== "storage-corrupt") throw error;
    recovery = {
      code: error.code,
      message: error.message,
      sessionId: message.sessionId || index.activeByTab[String(tabId)],
    };
  }
  const meetings = summaries ?? (await repo.listSummaries(index));
  for (const meeting of meetings) {
    if (recoveryIssues.has(meeting.id))
      meeting.storageIssue = recoveryIssues.get(meeting.id);
  }
  const storageBytes = await chrome.storage.local.getBytesInUse(null);
  return ok(record ? record.document.revision : 0, {
    document:
      record && message.includeDocument !== false
        ? S.exportableDocument(record.document)
        : null,
    activeSessionId: index.activeByTab[String(tabId)] || null,
    recovery,
    meetings,
    diagnostics:
      record && Number.isInteger(tabId) ? diagnosticsFor(tabId, record) : null,
    storageBytes,
    settings: { ...settings },
    capture: record ? stateForContent(record) : null,
    connection: connectionForPanel(tabId, record),
  });
}

async function handleNew(message) {
  const tabId = Number.isInteger(message.tabId) ? message.tabId : null;
  if (!Number.isInteger(tabId))
    return fail(
      "tab-required",
      "Choose a Teams tab before starting a meeting.",
    );
  const current = await getRecordForTab(tabId, false);
  // A delayed library click must never end a live call or roll a newer
  // meeting into the archive. Legacy explicit split requests omit this field.
  if (
    Object.hasOwn(message, "expectedSessionId") &&
    (!current ||
      current.document.id !== message.expectedSessionId ||
      current.document.captureStatus !== "ended")
  )
    return fail(
      "stale-session",
      "The meeting in this tab changed. Check the current call before starting another.",
    );
  if (current) await archiveRecord(current, "new-session");
  await setTabIdle(tabId, false);
  const next = await createSessionForTab(tabId, message.title);
  const runtime = getTabRuntime(tabId);
  runtime.endedAbsent = false;
  runtime.absentSince = null;
  notifyPanel(tabId, next, { replace: S.exportableDocument(next.document) });
  notifyContent(tabId, next);
  return ok(next.document.revision, {
    document: S.exportableDocument(next.document),
    capture: stateForContent(next),
  });
}

// End has two serialized checks with an unlocked queue between them. The
// elected content frame can deliver its already observed last edits through
// the normal private capture channel. No transcript travels in this reply.
async function finishFromPanel(message, sender) {
  const fence = /** @type {any} */ ({});
  const first = await enqueueEvent(() => routeMessage(message, sender, fence));
  if (!fence.target) return first;
  const { tabId, sessionId, generation, target } = fence;
  let timer;
  let receipt;
  try {
    receipt = await Promise.race([
      chrome.tabs.sendMessage(
        tabId,
        {
          type: "capture:prepare-end",
          version: S.PROTOCOL_VERSION,
          sessionId,
          generation,
          expires: Date.now() + 600,
        },
        target,
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 650);
      }),
    ]);
  } catch {
    // A closed or discarded frame cannot confirm coverage.
  } finally {
    clearTimeout(timer);
  }
  const confirmed =
    receipt?.sessionId === sessionId &&
    receipt.generation === generation &&
    Number.isSafeInteger(receipt.revision);
  fence.uncertain = !confirmed || receipt.complete !== true;
  const expectedRevision =
    confirmed && receipt.revision > message.expectedRevision
      ? receipt.revision
      : message.expectedRevision;
  return enqueueEvent(() =>
    routeMessage(
      { ...message, tabId, sessionId, expectedRevision },
      sender,
      fence,
    ),
  );
}

async function handleCommand(message, sender, fence = null) {
  const { tabId, record } = await resolveRequestedRecord(
    message,
    sender,
    false,
  );
  if (!record) return fail("session-not-found", "Meeting session not found.");
  const storedTabId = Number(record.internal.tabId);
  const owningTabId = Number.isInteger(storedTabId) ? storedTabId : tabId;
  const identityError = isContentSender(sender)
    ? matchesIdentity(record, message)
    : null;
  if (identityError) return identityError;
  if (
    isContentSender(sender) &&
    (storedTabId !== sender.tab.id ||
      index.activeByTab[String(sender.tab.id)] !== record.document.id)
  ) {
    return fail(
      "stale-session",
      "This capture does not belong to the sending Teams tab.",
    );
  }
  if (
    isPanelSender(sender) &&
    message.tabId !== undefined &&
    (!Number.isInteger(message.tabId) ||
      message.tabId !== storedTabId ||
      index.activeByTab[String(storedTabId)] !== record.document.id)
  ) {
    return fail(
      "stale-session",
      "This meeting no longer owns the selected tab.",
    );
  }
  if (
    !isContentSender(sender) &&
    Number(message.expectedRevision) !== record.document.revision
  ) {
    return fail(
      "revision-conflict",
      "Meeting changed. Refresh the panel and try again.",
      true,
    );
  }
  if (message.command === "resume") {
    const captureTabId = Number(record.internal.tabId);
    if (Number.isInteger(captureTabId)) {
      await chrome.tabs
        .sendMessage(captureTabId, {
          type: "capture:prepare-resume",
          version: S.PROTOCOL_VERSION,
        })
        .catch(() => undefined);
    }
  }
  if (
    fence?.target &&
    (fence.generation !== record.internal.captureGeneration ||
      fence.sessionId !== record.document.id ||
      fence.tabId !== owningTabId)
  )
    return fail(
      "stale-generation",
      "Check the active meeting before ending capture.",
    );
  if (!fence?.target && ["pause", "end", "archive"].includes(message.command))
    liveWorker?.stop(
      message.command === "pause" ? "paused" : "end",
      owningTabId,
      record.document.id,
    );
  if (
    fence &&
    !fence.target &&
    Number.isInteger(owningTabId) &&
    record.internal.captureAllowed &&
    index.activeByTab[String(owningTabId)] === record.document.id &&
    !["paused", "ended"].includes(record.document.captureStatus)
  ) {
    const active = electFrame(getTabRuntime(owningTabId));
    if (active?.documentId) {
      Object.assign(fence, {
        tabId: owningTabId,
        sessionId: record.document.id,
        generation: record.internal.captureGeneration,
        target: { frameId: active.frameId, documentId: active.documentId },
      });
      return ok(record.document.revision, null);
    }
    // A newly restarted worker may have the durable transcript but no
    // recent proof that the original page is still collecting captions.
    fence.uncertain = recordHasMeetingEvidence(record);
  }
  if (fence?.target) {
    const current = electFrame(getTabRuntime(owningTabId));
    if (
      current?.documentId !== fence.target.documentId ||
      current?.frameId !== fence.target.frameId ||
      !captureFrames?.some(
        (f) =>
          f.tabId === owningTabId &&
          f.frameId === fence.target.frameId &&
          f.documentId === fence.target.documentId,
      )
    )
      fence.uncertain = true;
  }
  const editBase = record.document.revision;
  if (
    fence?.uncertain &&
    !["paused", "ended"].includes(record.document.captureStatus)
  )
    S.recordCaptureState(record.document, "meeting-unavailable", Date.now());
  const result = S.commandSession(record.document, message.command, Date.now());
  if (result.changed && ["pause", "end", "archive"].includes(message.command))
    captureMonitor?.stop(record.document.id, message.command !== "pause");
  if (!result.changed && result.code !== "unchanged") {
    return fail(
      result.code || "command-rejected",
      "Meeting command was rejected.",
    );
  }
  // A repeated command can be unchanged in memory but still missing from
  // storage after an interrupted write. Only acknowledge a durable state.
  if (
    result.changed ||
    record.needsFullSave ||
    record.document.saveStatus === "error"
  )
    await persistRecord(record, { changedIndexes: [], editBase });
  // Resume still waits for the frame boundary. Even on an unconfirmed reply
  // the panel needs the state actually written, together with its receipt.
  try {
    if (message.command === "resume" && Number.isInteger(owningTabId))
      await confirmContentState(owningTabId, record);
  } finally {
    publishSessionState(owningTabId, record);
  }
  if (message.command === "end" || message.command === "archive") {
    if (Number.isInteger(owningTabId)) {
      getTabRuntime(owningTabId).endedAbsent = false;
    }
  }
  notifyContent(owningTabId, record);
  return ok(
    record.document.revision,
    isContentSender(sender)
      ? stateForContent(record)
      : { document: S.exportableDocument(record.document) },
  );
}

// Archived edits can change quotations and speaker names in a different
// panel. Reuse the private, content-free library notice only after a manual
// save. Live turns and heartbeats must never trigger an archive refresh.
function archivedEdit(record) {
  if (record.document.captureStatus === "ended") panelChannel.library();
}

async function handleSpeakerAssign(message) {
  const record = await loadRecord(message.sessionId);
  if (!record) return fail("session-not-found", "Meeting session not found.");
  if (
    Number(message.expectedRevision) !== record.document.revision ||
    (message.expectedStartedAt !== undefined &&
      message.expectedStartedAt !== record.document.startedAt)
  ) {
    return fail(
      "revision-conflict",
      "Meeting changed. Refresh and try the assignment again.",
      true,
    );
  }
  const result = S.assignSpeaker(record.document, message);
  if (!result.changed && result.code !== "unchanged")
    return fail(
      result.code || "assignment-rejected",
      "Speaker assignment was not changed.",
    );
  if (result.changed)
    await persistRecord(record, {
      changedIndexes: result.changedIndexes,
      editBase: Number(message.expectedRevision),
    });
  else if (record.needsFullSave || record.document.saveStatus !== "saved")
    await persistRecord(record, { full: true });
  if (result.changed) archivedEdit(record);
  notifyPanel(Number(record.internal.tabId), record, {
    replace: S.exportableDocument(record.document),
  });
  return ok(record.document.revision, {
    document: S.exportableDocument(record.document),
  });
}

async function handleMergeLabels(message) {
  const record = await loadRecord(message.sessionId);
  if (!record) return fail("session-not-found", "Meeting session not found.");
  if (
    Number(message.expectedRevision) !== record.document.revision ||
    (message.expectedStartedAt !== undefined &&
      message.expectedStartedAt !== record.document.startedAt)
  ) {
    return fail(
      "revision-conflict",
      "Meeting changed. Refresh and try the merge again.",
      true,
    );
  }
  const result = S.mergeSpeakerLabels(record.document, message);
  if (!result.changed && result.code !== "unchanged")
    return fail(
      result.code || "merge-rejected",
      "Speaker labels were not merged.",
    );
  if (result.changed)
    await persistRecord(record, {
      changedIndexes: result.changedIndexes,
      editBase: Number(message.expectedRevision),
    });
  else if (record.needsFullSave || record.document.saveStatus !== "saved")
    await persistRecord(record, { full: true });
  if (result.changed) archivedEdit(record);
  notifyPanel(Number(record.internal.tabId), record, {
    replace: S.exportableDocument(record.document),
  });
  return ok(record.document.revision, {
    document: S.exportableDocument(record.document),
  });
}

async function handleCaptureConsent(message) {
  const tabId = Number.isInteger(message.tabId) ? message.tabId : null;
  if (!Number.isInteger(tabId)) {
    return fail(
      "tab-required",
      "Open a Teams meeting before starting capture.",
    );
  }
  const scoped = Object.hasOwn(message, "captionsForCall");
  if (
    scoped &&
    (!message.sessionId || typeof message.captionsForCall !== "boolean")
  ) {
    return fail("invalid-consent", "Review the caption choice for this call.");
  }
  if (message.sessionId && message.sessionId !== index.activeByTab[tabId]) {
    return fail("stale-session", "The meeting changed. Review setup again.");
  }
  const record = await getRecordForTab(tabId, true, message.title);
  // A retry after a failed save may already have the same choice in memory.
  if (
    (message.sessionId && record.document.id !== message.sessionId) ||
    (scoped &&
      (record.document.captureStatus === "ended" ||
        (record.internal.captureAllowed &&
          captionsForCapture(record) !== message.captionsForCall)))
  ) {
    return fail("stale-session", "The meeting changed. Review setup again.");
  }
  // Only the first setup edits defaults. A later or stale panel cannot
  // overwrite them. Direct callers without a per-call choice keep their API.
  if (!scoped || !settings.disclosureAcceptedAt) {
    const nextSettings = {
      ...settings,
      schemaVersion: 2,
      disclosureAcceptedAt: settings.disclosureAcceptedAt || Date.now(),
      captureMode: message.captureMode === "auto" ? "auto" : "ask",
      autoEnableCaptions: message.autoEnableCaptions === true,
    };
    settings = await enqueueWrite(() => repo.saveSettings(nextSettings));
  }
  const captions = scoped
    ? message.captionsForCall
    : settings.autoEnableCaptions;
  if (captions !== settings.autoEnableCaptions)
    record.internal.captionChoice = { version: 1, enabled: captions };
  record.internal.captureAllowed = true;
  record.internal.captureOrigin ??= {
    version: 1,
    policy: "explicit",
    at: Date.now(),
    captions,
  };
  await persistRecord(record, { changedIndexes: [] });
  notifyContent(tabId, record);
  notifyPanel(tabId, record, {
    replace: S.exportableDocument(record.document),
    capture: stateForContent(record),
    settings: { ...settings },
  });
  return ok(record.document.revision, {
    ...stateForContent(record),
    settings: { ...settings },
  });
}

async function handleSettingsUpdate(message) {
  const captureMode = message.captureMode === "auto" ? "auto" : "ask";
  const nextSettings = {
    ...settings,
    schemaVersion: 2,
    disclosureAcceptedAt: settings.disclosureAcceptedAt,
    captureMode,
    autoEnableCaptions: message.autoEnableCaptions === true,
  };
  settings = await enqueueWrite(() => repo.saveSettings(nextSettings));
  for (const [rawTabId, sessionId] of Object.entries(index.activeByTab)) {
    const record = await loadRecord(sessionId);
    if (record) notifyContent(Number(rawTabId), record);
  }
  const requestedRecord = Number.isInteger(message.tabId)
    ? await getRecordForTab(message.tabId, false)
    : null;
  return ok(requestedRecord?.document?.revision || 0, {
    settings: { ...settings },
    capture: requestedRecord ? stateForContent(requestedRecord) : null,
  });
}

async function handleAIInviteDismiss() {
  settings = await enqueueWrite(() =>
    repo.saveSettings({ ...settings, aiInviteDismissedAt: Date.now() }),
  );
  return ok(0, { settings: { ...settings } });
}

async function handleAIModelUpdate(message) {
  const model =
    typeof message.model === "string" &&
    message.model.length > 0 &&
    message.model.length <= 200
      ? message.model
      : null;
  settings = await enqueueWrite(() =>
    repo.saveSettings({ ...settings, aiModel: model }),
  );
  // A model preference never touches capture consent or meeting data.
  return ok(0, { aiModel: settings.aiModel });
}

async function handleAppearanceUpdate(message) {
  if (!["system", "light", "dark"].includes(message.appearance))
    return fail("invalid-appearance", "Choose System, Light, or Dark.");
  settings = await enqueueWrite(() =>
    repo.saveSettings({ ...settings, appearance: message.appearance }),
  );
  await saveAppearanceBootstrap(settings.appearance);
  const notice = {
    type: "appearance:changed",
    version: S.PROTOCOL_VERSION,
    appearance: settings.appearance,
  };
  chrome.runtime.sendMessage(notice).catch(() => undefined);
  for (const tabId of Object.keys(index.activeByTab))
    chrome.tabs.sendMessage(Number(tabId), notice).catch(() => undefined);
  // Appearance never mutates capture consent, meeting data or session revisions.
  return ok(0, { appearance: settings.appearance });
}

async function saveAppearanceBootstrap(appearance) {
  const value = ["light", "dark"].includes(appearance) ? appearance : "system";
  try {
    if (
      (await chrome.storage.local.get(APPEARANCE_KEY))[APPEARANCE_KEY] === value
    )
      return;
    await chrome.storage.local.set({ [APPEARANCE_KEY]: value });
    if (
      (await chrome.storage.local.get(APPEARANCE_KEY))[APPEARANCE_KEY] !== value
    )
      throw new Error();
  } catch {
    throw Object.assign(
      new Error(
        "Chrome could not save the vault screen's color theme. Retry the theme setting.",
      ),
      { code: "storage-write-failed", retryable: true },
    );
  }
}

async function handleSessionUpdate(message) {
  const record = await loadRecord(message.sessionId);
  if (!record) return fail("session-not-found", "Meeting session not found.");
  if (
    Number(message.expectedRevision) !== record.document.revision ||
    (message.expectedStartedAt !== undefined &&
      message.expectedStartedAt !== record.document.startedAt)
  ) {
    return fail(
      "revision-conflict",
      "Meeting changed. Refresh and try that edit again.",
      true,
    );
  }

  if (message.operation === "save:retry") {
    await persistRecord(record, { full: true });
    archivedEdit(record);
    return ok(record.document.revision, {
      document: S.exportableDocument(record.document),
    });
  }

  // Accept compact acknowledgements only from a panel with this protocol.
  // Recovery, failed writes and legacy callers still get the full snapshot.
  const compact =
    message.noteDelta === true &&
    !record.needsFullSave &&
    record.document.saveStatus === "saved" &&
    ["brief:update", "annotation:upsert", "annotation:remove"].includes(
      message.operation,
    );
  const editBase = record.document.revision;
  const previousCount = record.document.annotations.length;
  let result;
  if (message.operation === "rename") {
    result = S.renameMeeting(record.document, message.title, Date.now());
  } else if (message.operation === "brief:update") {
    const current = record.document.meetingBrief;
    if (
      message.expectedOverviewAt !== undefined &&
      message.expectedOverviewAt !== current.updatedAt &&
      message.overview !== current.overview
    )
      return fail(
        "revision-conflict",
        "These notes changed. Check the saved text before saving.",
        true,
      );
    result = S.updateMeetingBrief(record.document, {
      overview: message.overview,
      now: Date.now(),
    });
  } else if (message.operation === "correction:set") {
    result = S.setTurnCorrection(record.document, {
      turnId: message.turnId,
      text: message.text,
      now: Date.now(),
    });
  } else if (message.operation === "annotation:upsert") {
    result = S.upsertAnnotation(record.document, {
      id: message.annotationId,
      kind: message.kind,
      text: message.text,
      turnIds: message.turnIds,
      done: message.done,
      now: Date.now(),
    });
  } else if (message.operation === "annotation:remove") {
    result = S.removeAnnotation(
      record.document,
      message.annotationId,
      Date.now(),
    );
  } else if (message.operation === "glossary:upsert") {
    result = S.upsertGlossary(record.document, {
      id: message.glossaryId,
      term: message.term,
      replacement: message.replacement,
      now: Date.now(),
    });
  } else if (message.operation === "glossary:remove") {
    result = S.removeGlossary(record.document, message.glossaryId, Date.now());
  } else {
    return fail("invalid-operation", "That meeting edit is not supported.");
  }

  if (!result.changed && result.code === "unchanged") {
    // An edit may already exist in memory after a rejected disk write. A user
    // resubmitting that exact draft still deserves a durable acknowledgement.
    if (record.needsFullSave || record.document.saveStatus !== "saved")
      await persistRecord(record, { full: true });
    return ok(record.document.revision, {
      document: S.exportableDocument(record.document),
    });
  }
  if (!result.changed) {
    return fail(
      result.code || "update-rejected",
      result.code === "unchanged"
        ? "Nothing changed."
        : "The meeting edit could not be applied.",
    );
  }
  await persistRecord(record, { changedIndexes: [], editBase });
  archivedEdit(record);
  if (compact) {
    const doc = record.document;
    const noteEdit = {
      sessionId: doc.id,
      startedAt: doc.startedAt,
      base: editBase,
      revision: doc.revision,
      updatedAt: doc.updatedAt,
      captureHealth: structuredClone(doc.captureHealth),
      turnCount: doc.captions.length,
      lastTurnId: doc.captions.at(-1)?.id || null,
      previousCount,
      ...(result.meetingBrief
        ? { meetingBrief: result.meetingBrief }
        : result.annotation
          ? {
              annotation: result.annotation,
              position: doc.annotations.findIndex(
                (note) => note.id === result.annotation.id,
              ),
            }
          : { removedId: result.removed.id }),
    };
    notifyPanel(Number(record.internal.tabId), record, { noteEdit });
    return ok(doc.revision, { noteEdit });
  }
  const exported = S.exportableDocument(record.document);
  notifyPanel(Number(record.internal.tabId), record, { replace: exported });
  return ok(record.document.revision, { document: exported });
}

// The web client's identity is authenticated by requestChannel. A new query
// cancels only that panel's scan. Keep one read at a time on the transaction
// queue, so a caption or lock never waits for the entire library.
async function handleArchiveSearch(message, sender) {
  const validation = validateEnvelope(message, MAX_PANEL_MESSAGE_BYTES);
  if (validation) return validation;
  const client = sender.webClientId;
  const token = {};
  archiveSearches.set(client, token);
  const query = S.archiveSearchQuery(message.query);
  const matches = [];
  const unavailable = [];
  const current = () =>
    archiveSearches.get(client) === token && !captureMonitor?.limited();
  const cancelled = () =>
    archiveSearches.get(client) === token && captureMonitor?.limited()
      ? fail(
          "search-limited",
          "Search paused to keep capture responsive.",
          true,
        )
      : fail(
          "search-cancelled",
          "Search interrupted. Retry from the Library.",
          true,
        );
  try {
    const ids = await enqueueEvent(async () => {
      await authorizeLibraryJob();
      await ensureReady();
      return query ? [...index.sessionIds] : [];
    });
    for (const sessionId of ids) {
      if (!current()) return cancelled();
      await enqueueEvent(async () => {
        if (!current() || !index.sessionIds.includes(sessionId)) return;
        await authorizeLibraryJob();
        if (!(await libraryClientAlive(sender))) {
          if (archiveSearches.get(client) === token)
            archiveSearches.delete(client);
          return;
        }
        let record;
        try {
          record = await loadRecord(sessionId, false);
        } catch (error) {
          if (error.code !== "storage-corrupt") throw error;
          unavailable.push({
            sessionId,
            code: error.code,
            message: error.message,
          });
          return;
        }
        if (!record || !current()) return;
        const result = S.searchDocument(record.document, query);
        if (result.match) {
          matches.push({
            id: sessionId,
            reasons: result.reasons,
            turnIds: result.turnIds.slice(0, 100),
          });
        }
      });
    }
    return current() ? ok(0, { matches, unavailable }) : cancelled();
  } finally {
    if (archiveSearches.get(client) === token) archiveSearches.delete(client);
  }
}

async function handleReviewEvidence(message) {
  const fields = {
    "archive:evidence:begin": ["descriptor"],
    "archive:evidence:chunk": ["id", "chunkIndex", "text"],
    "archive:evidence:chunks": ["id", "chunks"],
    "archive:evidence:commit": ["id"],
    "archive:evidence:list": [],
    "archive:evidence:preview": ["id", "offset"],
    "archive:evidence:export": ["id"],
    "archive:evidence:restore": ["id", "documentIndex", "operationId"],
  }[message.type];
  if (
    !fields ||
    Object.keys(message).length !== fields.length + 2 ||
    !fields.every((field) => Object.hasOwn(message, field))
  )
    return fail(
      "invalid-message",
      "Choose a valid retained-backup operation. No recovery edits were applied.",
    );
  if (message.type === "archive:evidence:begin")
    return ok(0, await reviewEvidence.begin(message.descriptor));
  if (message.type === "archive:evidence:chunk")
    return ok(
      0,
      await reviewEvidence.append(message.id, message.chunkIndex, message.text),
    );
  if (message.type === "archive:evidence:commit")
    return ok(0, {
      ...(await reviewEvidence.commit(message.id)),
      captionsRestored: false,
    });
  if (message.type === "archive:evidence:chunks")
    return ok(0, await reviewEvidence.appendMany(message.id, message.chunks));
  if (message.type === "archive:evidence:list")
    return ok(0, {
      backups: await reviewEvidence.list(),
      hasRetainedData: await reviewEvidence.hasRetainedData(),
    });
  if (
    message.type === "archive:evidence:preview" &&
    (!Number.isSafeInteger(message.offset) ||
      message.offset < 0 ||
      message.offset % 50 !== 0)
  )
    return fail("invalid-message", "Choose a valid original-backup page.");
  if (
    message.type === "archive:evidence:restore" &&
    (!Number.isSafeInteger(message.documentIndex) ||
      message.documentIndex < 0 ||
      !B.validImportOperationId(message.operationId))
  )
    return fail(
      "invalid-message",
      "Choose a valid document and restore identity. Nothing was imported.",
    );
  // Authentication and source verification must finish before any caption write.
  // Never accept a caller-supplied replacement for the retained public document.
  const evidence =
    message.type === "archive:evidence:export"
      ? await reviewEvidence.read(message.id)
      : await reviewEvidence.readParsed(message.id);
  if (message.type === "archive:evidence:preview") {
    const source = evidence.source;
    const documents = /** @type {any} */ (
      self
    ).MinutesReviewEvidence.sourceDocuments(source);
    if (
      message.offset >= documents.length &&
      !(message.offset === 0 && documents.length === 0)
    )
      return fail(
        "invalid-message",
        "That page is not in this retained backup.",
      );
    // Authenticate the entire immutable source, but send only bounded metadata
    // to the panel. Neither captions nor unfinished editor text belong here.
    return ok(0, {
      id: evidence.id,
      summary: evidence.summary,
      exportedAt:
        source.schemaVersion === 2
          ? null
          : new Date(source.exportedAt).toISOString(),
      ...(source.schemaVersion === 2
        ? { documentUpdatedAt: source.updatedAt }
        : {}),
      offset: message.offset,
      documents: documents
        .slice(message.offset, message.offset + 50)
        .map(({ document }, index) => ({
          documentIndex: message.offset + index,
          title: document.title.slice(0, 240),
          titleTruncated: document.title.length > 240,
          startedAt: document.startedAt,
          turnCount: document.captions.length,
          restorable:
            repo.canStoreDocument(document, MAX_RESTORE_RECORD_BYTES) &&
            fitsLaunchDocument(document),
        })),
    });
  }
  if (message.type === "archive:evidence:restore") {
    const source = evidence.source;
    const document = /** @type {any} */ (
      self
    ).MinutesReviewEvidence.sourceDocuments(source)[message.documentIndex]
      ?.document;
    if (!document)
      return fail(
        "invalid-message",
        "That document is not in this retained backup.",
      );
    const result = await handleArchiveImport(
      {
        type: "archive:import",
        document,
        operationId: message.operationId,
      },
      { id: evidence.id, documentIndex: message.documentIndex },
    );
    if (!result.ok) return result;
    return ok(result.revision, {
      ...result.data,
      retainedOriginalId: evidence.id,
      documentIndex: message.documentIndex,
      unfinishedEditsApplied: false,
    });
  }
  return ok(0, {
    id: evidence.id,
    summary: evidence.summary,
    file: await vault.exportBackup(evidence.text),
  });
}

async function handleEncryptedBackup(encrypted = true) {
  if (
    (
      await /** @type {any} */ (self).MinutesLibraryEvidence.createRepository(
        vault.area,
        S,
      ).list()
    ).length
  )
    return fail(
      "native-backup-required",
      "This library includes native originals that the older JSON backup format cannot preserve. Use Encrypted backup for the complete library. Individual meeting JSON and Markdown exports remain available.",
    );
  const documents = [];
  const limit = /** @type {any} */ (self).MinutesVaultBackupSet
    .MAX_LAUNCH_PLAINTEXT_BYTES;
  let bytes = 0;
  for (const sessionId of index.sessionIds) {
    const cached = sessions.get(sessionId);
    if (cached?.needsFullSave || cached?.document.saveStatus === "error")
      return fail(
        "backup-unsaved",
        "Finish pending saves before making a backup. Nothing was exported.",
        true,
      );
    // Read the durable repository, not a partial UI view or storage-only metadata.
    const record = await repo.loadDocument(sessionId, { required: true });
    const serialized = S.toLosslessJson(record.document);
    const document = JSON.parse(serialized);
    const size = new TextEncoder().encode(JSON.stringify(document)).length;
    bytes += size;
    if (bytes > limit)
      return fail(
        "backup-too-large",
        `This library exceeds the portable backup limit (${limit / 1024 / 1024} MiB total). Nothing was exported. Keep this browser profile and previous complete backups; individual meeting exports are not a complete recovery copy.`,
      );
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(serialized),
      ),
    );
    documents.push({
      checksum: `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`,
      document,
    });
  }
  const evidence = await reviewEvidence.exportSnapshot();
  const counts = await /** @type {any} */ (
    self
  ).MinutesReviewEvidence.validateSnapshot(evidence, S);
  const hasEvidence = evidence.uploads.length > 0;
  if (!documents.length && !hasEvidence)
    return fail("backup-empty", "There are no saved meetings to back up.");
  const text = JSON.stringify({
    format: "minutes-archive",
    formatVersion: hasEvidence ? 3 : 1,
    exportedAt: new Date().toISOString(),
    extensionVersion: EXTENSION_VERSION,
    documentCount: documents.length,
    documents,
    ...(hasEvidence
      ? {
          reviewEvidence: evidence,
          reviewEvidenceChecksum: await /** @type {any} */ (
            self
          ).MinutesReviewEvidence.snapshotChecksum(evidence),
        }
      : {}),
  });
  if (new TextEncoder().encode(text).length > limit)
    return fail(
      "backup-too-large",
      `This complete library exceeds the ${limit / 1024 / 1024} MiB ${encrypted ? "encrypted-content" : "plain-file"} limit, including retained originals. Keep the vault and original files. Nothing was exported.`,
    );
  return ok(0, {
    ...(encrypted ? { file: await vault.exportBackup(text) } : { text }),
    documentCount: documents.length,
    reviewOriginalCount: counts.committedCount,
    unfinishedUploadCount: counts.stagedCount,
  });
}

// Retained-source mutations acknowledge durable state, never return a second
// whole transcript. Private session reads remain a separate explicit operation.
function archiveImportData(document, details, retainedSource) {
  return retainedSource
    ? {
        id: details.id,
        conflict: details.conflict,
        ...(details.reused ? { reused: true } : {}),
        addedFields: details.addedFields,
        turnCount: document.captions.length,
      }
    : { ...details, document: S.exportableDocument(document) };
}

function fitsLaunchDocument(document) {
  try {
    /** @type {any} */ (self).MinutesVaultBackupSet.accountLaunchText(
      JSON.stringify(S.exportableDocument(document)),
    );
    return true;
  } catch {
    return false;
  }
}

/** @param {any} message
 * @param {{id:string, documentIndex:number} | null} [retainedSource] */
async function handleArchiveImport(message, retainedSource = null) {
  const heldRecovery = message.type === "archive:recover-held";
  // Legacy v2 callers may omit this field; the current preview always provides
  // one stable identity per item. Never coerce untrusted arrays/objects to IDs.
  const operationId =
    !heldRecovery && Object.hasOwn(message, "operationId")
      ? message.operationId
      : null;
  if (
    !heldRecovery &&
    Object.hasOwn(message, "operationId") &&
    !B.validImportOperationId(operationId)
  )
    return fail(
      "invalid-import-id",
      "Reopen the backup preview to start a valid import operation.",
    );
  if (heldRecovery && message.confirmed !== true)
    return fail(
      "recovery-confirmation-required",
      "Confirm that this is an older held snapshot before restoring a separate copy.",
    );
  if (
    heldRecovery &&
    (typeof message.copyId !== "string" ||
      !/^recovery-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
        message.copyId,
      ))
  )
    return fail(
      "invalid-recovery-id",
      "The held snapshot needs a new recovery identity.",
    );
  const input = message.document;
  const checked = S.inspectV2Document(input, input && input.captions);
  if (!checked.ok) return fail(checked.code, checked.message);
  const imported = checked.document;
  if (
    retainedSource &&
    !repo.canStoreDocument(imported, MAX_RESTORE_RECORD_BYTES)
  )
    return fail(
      "backup-too-large",
      "A metadata or caption chunk in this meeting exceeds the safe restore size. Its complete original remains retained; no caption copy was imported. Download the original for recovery.",
    );
  const originalId = imported.id;
  let sourceDigest = null;
  if (operationId) {
    sourceDigest = await B.evidenceHash(S.exportableDocument(imported));
    const receipt = await repo.loadImportReceipt(operationId);
    if (receipt) {
      if (receipt.state === "deleted")
        return fail(
          "import-target-deleted",
          "This imported meeting was deleted. Reopen the backup preview only if you want to import it again.",
        );
      if (receipt.sourceDigest !== sourceDigest)
        return fail(
          "import-operation-conflict",
          "This import identity belongs to different backup data. Existing meetings were not changed.",
        );
      const cached = sessions.get(receipt.targetId);
      if (cached?.needsFullSave || cached?.document.saveStatus === "error")
        return fail(
          "import-pending-save",
          "This meeting has newer edits waiting to be saved. Finish its pending save before retrying this restore.",
          true,
        );
      const previous = await repo.loadDocument(receipt.targetId, {
        required: true,
      });
      const previousSource = previous?.internal?.archiveImport?.retainedSource;
      if (
        retainedSource
          ? previousSource?.id !== retainedSource.id ||
            previousSource?.documentIndex !== retainedSource.documentIndex
          : previousSource !== undefined
      )
        return fail(
          "import-operation-conflict",
          "This restore identity belongs to a different backup position or import. Existing meetings and retained originals were not changed.",
        );
      if (
        previous?.internal?.archiveImport?.operationId !== operationId ||
        (receipt.state === "staged" &&
          (await B.evidenceHash(S.exportableDocument(previous.document))) !==
            receipt.documentDigest)
      )
        return fail(
          "restore-verification-failed",
          "The staged import could not be verified. Keep the original backup and browser profile; no stored evidence was overwritten.",
        );
      if (
        !index.sessionIds.includes(receipt.targetId) ||
        receipt.state === "staged"
      ) {
        const recoveredIndex = cloneIndex();
        if (!recoveredIndex.sessionIds.includes(receipt.targetId))
          recoveredIndex.sessionIds.unshift(receipt.targetId);
        await enqueueWrite(() =>
          repo.saveIndex(recoveredIndex, { ...receipt, state: "committed" }),
        );
        index = recoveredIndex;
        panelChannel.library();
      }
      sessions.set(receipt.targetId, previous);
      return ok(
        previous.document.revision,
        archiveImportData(
          previous.document,
          {
            id: receipt.targetId,
            originalId,
            conflict: receipt.conflict,
            reused: true,
            addedFields: checked.addedFields,
          },
          retainedSource,
        ),
      );
    }
  }
  if (heldRecovery) {
    sourceDigest = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(S.toLosslessJson(imported)),
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    // Keep the recovery operation stable, and keep a written note in Notes
    // when the same snapshot is retried after a worker restart.
    imported.id = S.isManualNote(imported)
      ? "note-" + message.copyId
      : message.copyId;
    if (
      index.sessionIds.includes(imported.id) ||
      (await repo.hasDocument(imported.id))
    ) {
      // An unanswered earlier request may already have committed this copy.
      // Reuse only the exact authenticated operation; never overwrite a collision.
      const cached = sessions.get(imported.id);
      if (cached?.needsFullSave || cached?.document.saveStatus === "error")
        return fail(
          "import-pending-save",
          "This meeting has newer edits waiting to be saved. Finish its pending save before retrying this restore.",
          true,
        );
      const previous = await repo.loadDocument(imported.id, { required: true });
      if (
        previous?.internal?.heldRecovery?.sourceDigest !== sourceDigest ||
        previous.internal.heldRecovery.sourceId !== originalId
      )
        return fail(
          "recovery-copy-conflict",
          "This recovery identity already belongs to different evidence. Existing meetings were not changed.",
        );
      if (!index.sessionIds.includes(imported.id)) {
        const recoveredIndex = cloneIndex();
        recoveredIndex.sessionIds.unshift(imported.id);
        await enqueueWrite(() => repo.saveIndex(recoveredIndex));
        index = recoveredIndex;
        panelChannel.library();
      }
      sessions.set(imported.id, previous);
      return ok(previous.document.revision, {
        id: imported.id,
        originalId,
        conflict: false,
        reused: true,
        document: S.exportableDocument(previous.document),
      });
    }
    const now = Date.now();
    imported.title = `${imported.title.slice(0, 155)} (recovered snapshot)`;
    imported.titleSource = "custom";
    imported.recoverySnapshots = [
      ...(imported.recoverySnapshots || []),
      {
        sourceSessionId: originalId,
        sourceRevision: input.revision,
        snapshotUpdatedAt: input.updatedAt,
        recoveredAt: now,
      },
    ];
    imported.annotations.push({
      id: `held-recovery-${crypto.randomUUID()}`,
      kind: "bookmark",
      text: `Recovered from a held panel snapshot of “${input.title}” at source revision ${input.revision}. Newer changes may be missing. Unfinished editor drafts were not applied automatically.`,
      turnIds: [],
      done: false,
      createdAt: now,
      updatedAt: now,
    });
    imported.updatedAt = Math.max(imported.updatedAt, now);
  }
  // Never overwrite an unindexed copy from an interrupted earlier restore.
  const conflict =
    !heldRecovery &&
    (index.sessionIds.includes(originalId) ||
      (await repo.hasDocument(originalId)));
  if (conflict) {
    let attempt = 0;
    do {
      if (++attempt > 32)
        return fail(
          "restore-id-conflict",
          "A separate restore identity could not be reserved. Keep the backup and retry.",
          true,
        );
      imported.id = S.isManualNote(imported)
        ? "note-" + crypto.randomUUID()
        : S.createDocument({
            title: imported.title,
            now: Date.now(),
            seed: `import:${originalId}:${Date.now()}:${attempt}`,
          }).id;
    } while (
      index.sessionIds.includes(imported.id) ||
      (await repo.hasDocument(imported.id))
    );
    // Imported titles are evidence, not a newly entered bounded form value.
    // Display clipping must not truncate the source or hide the copy suffix.
    imported.title = `${imported.title} (imported copy)`;
    imported.titleSource = "custom";
  }
  // A restored in-progress snapshot is an inactive archive, not a resumed call.
  // Do not append fabricated Teams capture events or revise the raw transcript.
  if (imported.captureStatus !== "ended") {
    imported.captureStatus = "ended";
    imported.endedAt = input.updatedAt;
  }
  imported.saveStatus = "saved";
  S.markDurablySaved(imported, imported.revision, Date.now());
  // New editable copies must fit the same per-document budget as native export.
  // Receipt/recovery replay above remains available for older data. Archived
  // meetings and independent originals are not a lifetime-storage quota.
  try {
    const capacity = /** @type {any} */ (self).MinutesVaultBackupSet;
    capacity.accountLaunchText(JSON.stringify(S.exportableDocument(imported)));
  } catch (error) {
    if (error?.code !== "backup-launch-capacity") throw error;
    return fail(
      "backup-launch-capacity",
      "This editable meeting would exceed the 32 MiB launch backup limit. No new caption copy was saved. Keep the retained original and this browser profile; existing meetings were not deleted.",
    );
  }
  const record = {
    document: imported,
    internal: {
      importedAt: Date.now(),
      importedFromId: originalId,
      sourceCaptureStatus: input.captureStatus,
      sourceEndedAt: input.endedAt,
      captureAllowed: false,
      replaySuspicions: [],
      ...(operationId
        ? {
            archiveImport: {
              operationId,
              ...(retainedSource
                ? { retainedSource: { ...retainedSource } }
                : {}),
            },
          }
        : {}),
      ...(heldRecovery
        ? {
            heldRecovery: {
              sourceDigest,
              sourceId: originalId,
              sourceRevision: input.revision,
            },
          }
        : {}),
    },
  };
  const nextIndex = cloneIndex();
  nextIndex.sessionIds = [
    imported.id,
    ...nextIndex.sessionIds.filter((id) => id !== imported.id),
  ];
  // Persist the existing (possibly first-ever empty) index before staging data.
  // A terminated first restore must not look like a lost index on next startup.
  await enqueueWrite(() => repo.saveIndex(index));
  const importReceipt = operationId
    ? {
        schemaVersion: 1,
        operationId,
        state: "staged",
        targetId: imported.id,
        conflict,
        sourceDigest,
        documentDigest: await B.evidenceHash(S.exportableDocument(imported)),
      }
    : undefined;
  await enqueueWrite(() =>
    repo.saveDocument(imported, {
      full: true,
      internal: record.internal,
      importReceipt,
    }),
  );
  if (!(await repo.verifyDocument(imported))) {
    throw Object.assign(
      new Error(
        "The restored copy did not match the backup data. It was not added to the Library. Keep the original backup and retry; existing meetings were not replaced.",
      ),
      { code: "restore-verification-failed" },
    );
  }
  await enqueueWrite(() =>
    repo.saveIndex(
      nextIndex,
      importReceipt ? { ...importReceipt, state: "committed" } : undefined,
    ),
  );
  index = nextIndex;
  sessions.set(imported.id, record);
  panelChannel.library();
  return ok(
    imported.revision,
    archiveImportData(
      imported,
      {
        id: imported.id,
        originalId,
        conflict,
        addedFields: checked.addedFields,
      },
      retainedSource,
    ),
  );
}

async function handleArchiveCombine(message) {
  const sessionIds = message.sessionIds;
  if (
    !Array.isArray(sessionIds) ||
    sessionIds.some((id) => typeof id !== "string" || !id.length)
  )
    return fail(
      "invalid-selection",
      "The meeting selection is invalid. Select the meetings again; nothing was combined.",
    );
  if (sessionIds.length < 2) {
    return fail(
      "select-two-archives",
      "Select at least two archived meetings to combine.",
    );
  }
  if (sessionIds.length > 50)
    return fail(
      "too-many-archives",
      "Select at most 50 meetings at a time. Nothing was combined; your originals are unchanged.",
    );
  if (new Set(sessionIds).size !== sessionIds.length)
    return fail(
      "duplicate-archive",
      "Choose each meeting only once. Nothing was combined.",
    );
  // IDs are opaque imported identity: never trim them or truncate selection.
  const records = await Promise.all(
    sessionIds.map((sessionId) => loadRecord(sessionId)),
  );
  if (records.some((record) => !record)) {
    return fail(
      "archive-not-found",
      "One of the selected meetings is no longer available.",
    );
  }
  if (records.some((record) => record.document.captureStatus !== "ended")) {
    return fail(
      "meeting-active",
      "Only ended meetings can be combined. End the active capture first.",
    );
  }
  let combinedId;
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `combined-${crypto.randomUUID()}`;
    if (
      !index.sessionIds.includes(candidate) &&
      !(await repo.hasDocument(candidate))
    ) {
      combinedId = candidate;
      break;
    }
  }
  if (!combinedId)
    return fail(
      "combine-id-conflict",
      "A separate combined copy could not be reserved. Your originals are unchanged; retry.",
      true,
    );
  const combined = S.combineArchivedDocuments(
    records.map((record) => record.document),
    { id: combinedId, title: message.title, now: Date.now() },
  );
  if (!combined.changed) {
    return fail(
      combined.code || "combine-rejected",
      "The selected meetings could not be combined.",
    );
  }
  const record = {
    document: combined.document,
    internal: {
      combinedAt: Date.now(),
      combinedFromIds: [...sessionIds],
      captureAllowed: false,
      replaySuspicions: [],
    },
  };
  const nextIndex = cloneIndex();
  nextIndex.sessionIds = [
    record.document.id,
    ...index.sessionIds.filter((id) => id !== record.document.id),
  ];
  // Stage and verify every value before publishing the copy. A count match
  // cannot detect truncation/corruption; originals and their index stay intact
  // on failure or worker termination, just as during explicit archive restore.
  S.markDurablySaved(record.document, record.document.revision, Date.now());
  await enqueueWrite(() => repo.saveIndex(index));
  await enqueueWrite(() =>
    repo.saveDocument(record.document, {
      full: true,
      internal: record.internal,
    }),
  );
  if (!(await repo.verifyDocument(record.document)))
    return fail(
      "combine-verification-failed",
      "The combined copy could not be verified and was not added to the Library. Your originals are unchanged; retry.",
      true,
    );
  await enqueueWrite(() => repo.saveIndex(nextIndex));
  index = nextIndex;
  sessions.set(record.document.id, record);
  panelChannel.library();
  return ok(record.document.revision, {
    document: S.exportableDocument(record.document),
    sourceSessionIds: [...sessionIds],
    warnings: combined.warnings,
  });
}

async function handleDelete(message) {
  const record = await loadRecord(message.sessionId);
  if (!record) return fail("session-not-found", "Meeting session not found.");
  if (
    message.expectedStartedAt !== undefined &&
    message.expectedStartedAt !== record.document.startedAt
  )
    return fail(
      "revision-conflict",
      "The saved item changed. Check the list before deleting.",
      true,
    );
  if (record.document.captureStatus !== "ended") {
    return fail(
      "meeting-active",
      "End and archive the meeting before deleting it.",
    );
  }
  const tabId = Number(record.internal.tabId);
  const currentForTab = index.activeByTab[String(tabId)] === message.sessionId;
  if (!projectWorker) await liveWorker?.forget(message.sessionId);
  index = await enqueueWrite(() =>
    repo.deleteDocument(
      message.sessionId,
      cloneIndex(),
      liveWorker?.slides?.erase,
    ),
  );
  sessions.delete(message.sessionId);
  captureMonitor?.forget(message.sessionId);
  endedCollectors.delete(message.sessionId);
  // The Teams tab may still be open on the post-call chat. Its collector keeps
  // reporting in; do not let that recreate the meeting the user just deleted.
  if (currentForTab && Number.isInteger(tabId)) await setTabIdle(tabId, true);
  notifyPanel(tabId, record, {
    deletedSessionId: message.sessionId,
  });
  if (projectWorker) notifyProjectChange();
  return ok(0, { deletedSessionId: message.sessionId });
}

async function routeMessage(message, sender, fence = null) {
  if (
    typeof message?.type === "string" &&
    message.type.startsWith(aiWorkerCore.PREFIX)
  )
    return fail(
      "private-transport-required",
      "AI requests require the private Minutes panel connection.",
      false,
    );
  const content = isContentSender(sender);
  const panel = isPanelSender(sender);
  const vaultPanel = isVaultSender(sender);
  if (!content && !panel && !vaultPanel)
    return fail(
      "untrusted-sender",
      "Minutes rejected an untrusted message source.",
    );
  const maxBytes = content
    ? MAX_MESSAGE_BYTES
    : panel && message?.type === "archive:evidence:chunk"
      ? MAX_EVIDENCE_CHUNK_MESSAGE_BYTES
      : panel && message?.type === "archive:evidence:chunks"
        ? MAX_EVIDENCE_BATCH_MESSAGE_BYTES
        : message &&
            ["archive:import", "archive:recover-held"].includes(message.type)
          ? MAX_IMPORT_MESSAGE_BYTES
          : MAX_PANEL_MESSAGE_BYTES;
  const validation = validateEnvelope(message, maxBytes);
  if (validation) return validation;

  if (
    (panel || vaultPanel) &&
    ["vault:recover", "vault:change-passphrase"].includes(message.type)
  ) {
    archiveSearches.clear();
    libraryIntake.revoke();
    libraryJobs.revokeAll();
    aiWorker.invalidate();
    liveWorker?.invalidate();
    projectWorker?.invalidate();
  }
  const vaultResult = await vaultAccess.handle(message, panel || vaultPanel);
  if (vaultResult !== null) return ok(0, vaultResult);
  if (vaultPanel)
    return fail(
      "unsupported-message",
      "The vault screen cannot read meeting transcripts.",
    );
  await vaultAccess.requireUnlocked();
  if (vaultLock.isPreparing() && message.type !== "capture:observation") {
    if (content && message.type === "capture:heartbeat") {
      await ensureReady();
      const record = await getRecordForTab(sender.tab.id, false);
      if (record && !matchesIdentity(record, message, true)) {
        const { runtime } = updateFrame(sender, message);
        const active = electFrame(runtime);
        return ok(record.document.revision, {
          ...stateForContent(record),
          active: active?.key === frameKey(sender),
        });
      }
    }
    return {
      ...fail(
        "vault-lock-pending",
        "Capture is paused while pending saves finish before locking.",
        true,
      ),
      ...vaultLock.snapshot(),
    };
  }
  if (message.type === "migration:export") {
    if (!panel)
      return fail(
        "unsupported-message",
        "Legacy recovery export is available only in the Minutes panel.",
      );
    // Await an existing initialization, but do not start/retry migration here.
    // Recovery must remain read-only even when ordinary startup cannot finish.
    if (readyPromise) await readyPromise.catch(() => undefined);
    return ok(0, await repo.exportLegacyRecovery());
  }

  await ensureReady();

  if (message.type.startsWith("archive:evidence:")) {
    if (
      !panel ||
      (sender.frameId !== undefined && sender.frameId !== 0) ||
      (sender.documentLifecycle !== undefined &&
        sender.documentLifecycle !== "active")
    )
      return fail(
        "unsupported-message",
        "Retained review backups are available only in the active Minutes panel.",
      );
    return handleReviewEvidence(message);
  }

  if (
    content &&
    ["capture:hello", "capture:heartbeat", "capture:observation"].includes(
      message.type,
    )
  )
    await registerCaptureFrame(sender);
  if (message.type === "capture:hello" && content)
    return handleHello(message, sender);
  if (message.type === "capture:heartbeat" && content)
    return handleHeartbeat(message, sender);
  if (message.type === "capture:observation" && content)
    return handleObservation(message, sender);
  if (message.type === "capture:show-recovery" && panel) {
    const record = await loadRecord(message.sessionId);
    const tabId = record?.internal.tabId;
    if (
      !Number.isInteger(tabId) ||
      record.internal.browserEpoch !== browserEpoch ||
      index.activeByTab[String(tabId)] !== message.sessionId
    )
      return fail(
        "recovery-unavailable",
        "The original live Teams tab is not available.",
        true,
      );
    const replies = await notifyCaptureFrames(
      "vault:show-recovery",
      null,
      true,
      tabId,
    );
    return ok(record.document.revision, {
      availableCount: replies.filter((reply) => reply?.available === true)
        .length,
    });
  }
  if (message.type === "session:get" && panel)
    return handleGet(message, sender);
  if (message.type === "session:new" && panel) return handleNew(message);
  if (message.type === "capture:consent" && panel)
    return handleCaptureConsent(message);
  if (message.type === "settings:update" && panel)
    return handleSettingsUpdate(message);
  if (message.type === "appearance:update" && panel)
    return handleAppearanceUpdate(message);
  if (message.type === "settings:ai-model" && panel)
    return handleAIModelUpdate(message);
  if (message.type === "settings:ai-invite-dismiss" && panel)
    return handleAIInviteDismiss();
  if (message.type === "session:command" && (content || panel))
    return handleCommand(message, sender, fence);
  if (message.type === "speaker:assign" && panel)
    return handleSpeakerAssign(message);
  if (message.type === "speaker:merge-labels" && panel)
    return handleMergeLabels(message);
  if (message.type === "session:update" && panel)
    return handleSessionUpdate(message);
  if (
    ["archive:import", "archive:recover-held"].includes(message.type) &&
    panel
  )
    return handleArchiveImport(message);
  if (message.type === "archive:export-encrypted" && panel)
    return handleEncryptedBackup();
  if (message.type === "archive:export-json" && panel)
    return handleEncryptedBackup(false);
  if (message.type === "archive:combine" && panel)
    return handleArchiveCombine(message);
  if (message.type === "session:delete" && panel) return handleDelete(message);
  return fail(
    "unsupported-message",
    "This message is not allowed from the current context.",
  );
}

const requestChannel = /** @type {any} */ (self).MinutesRequestChannel;
const requestFailure = (error) =>
  fail(
    error?.code || "internal-error",
    error?.message || "Unexpected error",
    error?.retryable !== false,
  );
self.addEventListener(
  "message",
  requestChannel.createHandler({
    sender: (event) =>
      requestChannel.webSender(event, {
        extensionId: chrome.runtime.id,
        client: (id) => /** @type {any} */ (self).clients.get(id),
      }),
    dispatch: (message, sender) =>
      typeof message?.type === "string" &&
      message.type.startsWith("project:") &&
      projectWorker
        ? projectWorker.handle(message, sender).then((data) => ok(0, data))
        : typeof message?.type === "string" &&
            /^(?:live|analysis|projects|slides):/.test(message.type) &&
            liveWorker
          ? liveWorker.handle(message, sender).then((data) => {
              if (message.type === "live:styles-edit")
                panelChannel.preferences(data.revision);
              return ok(0, data);
            })
          : message?.type === "archive:search" && isPanelSender(sender)
            ? handleArchiveSearch(message, sender)
            : typeof message?.type === "string" &&
                message.type.startsWith(aiWorkerCore.PREFIX)
              ? aiWorker.handle(message, sender).then((data) => ok(0, data))
              : typeof message?.type === "string" &&
                  message.type.startsWith(libraryJobCore.PREFIX)
                ? libraryJobs
                    .handle(message, sender)
                    .then((data) => ok(0, data))
                : typeof message?.type === "string" &&
                    message.type.startsWith(libraryIntakeCore.PREFIX)
                  ? libraryIntake
                      .handle(message, sender)
                      .then((data) => ok(0, data))
                  : message?.type === "session:command" &&
                      message.command === "end" &&
                      isPanelSender(sender)
                    ? finishFromPanel(message, sender)
                    : enqueueEvent(() => routeMessage(message, sender)),
    failure: requestFailure,
  }),
);

const captureChannel = /** @type {any} */ (self).MinutesCaptureChannel;
const receiveCaptureRequest = captureChannel.createReceiver({
  trusted: isContentSender,
  pull: (tabId, message, target) =>
    chrome.tabs.sendMessage(tabId, message, target),
  dispatch: (message) => message,
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Lock acknowledgements do not mutate transcripts. Handle them outside the
  // event queue so the queued lock can await every open panel without deadlock.
  if (message?.type === "vault:panel-ready") {
    const accepted =
      !validateEnvelope(message, 4096) &&
      vaultLock.acknowledge(message, sender);
    sendResponse(
      accepted
        ? ok(0, null)
        : fail("invalid-lock-ack", "Lock acknowledgement was not accepted."),
    );
    return false;
  }
  if (
    message?.type === "capture:control-lost" &&
    isContentSender(sender) &&
    message.version === 2
  ) {
    const tabId = sender.tab.id,
      frame = tabRuntimes.get(tabId)?.frames.get(frameKey(sender));
    if (frame && frame.callEpoch === message.callEpoch) {
      frame.callEpoch = 0;
      liveWorker?.watch(tabId);
    }
    sendResponse(ok(0, null));
    return false;
  }
  if (message && message.type === "openPanel" && isContentSender(sender)) {
    chrome.sidePanel
      .open({ tabId: sender.tab.id })
      .then(() => sendResponse(ok(0, null)))
      .catch((error) =>
        sendResponse(fail("panel-open-failed", error.message, true)),
      );
    return true;
  }
  if (message?.type === captureChannel.READY) {
    const body = receiveCaptureRequest(message, sender);
    // Start the bounded pull now, but reserve event order immediately. A tab
    // close or newer generation cannot overtake an already announced caption.
    void body.catch(() => undefined);
    enqueueEvent(async () => routeMessage(await body, sender))
      .then(sendResponse)
      .catch((error) => sendResponse(requestFailure(error)));
    return true;
  }
  if (
    isPanelSender(sender) ||
    isVaultSender(sender) ||
    isContentSender(sender)
  ) {
    sendResponse(
      fail(
        "private-transport-required",
        "Reload this page to use Minutes's private request channel.",
        true,
      ),
    );
    return false;
  }
  enqueueEvent(() => routeMessage(message, sender))
    .then(sendResponse)
    .catch((error) =>
      sendResponse(
        fail(
          error && error.code ? error.code : "internal-error",
          error && error.message ? error.message : "Unexpected error",
          true,
        ),
      ),
    );
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => undefined);
  enqueueEvent(ensureReady).catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => undefined);
  enqueueEvent(ensureReady).catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  liveWorker?.stop("tab closed", tabId);
  enqueueEvent(async () => {
    // Do not revoke an elected frame ahead of an earlier announced caption
    // whose targeted payload reply is still in flight.
    try {
      await ensureReady();
      // Browser helpers, downloads and unrelated tabs have no capture to end.
      // Do not create a new encrypted catalog for an unchanged meeting index.
      if (!Object.hasOwn(index.activeByTab, String(tabId))) return;
      const id = index.activeByTab[String(tabId)];
      const record = await collectorRecord(id);
      if (record) await archiveRecord(record, "tab-closed");
      endedCollectors.delete(id);
      delete index.activeByTab[String(tabId)];
      await enqueueWrite(() => repo.saveIndex(cloneIndex()));
    } finally {
      tabRuntimes.delete(tabId);
      await setTabIdle(tabId, false).catch(() => undefined);
    }
  }).catch(() => undefined);
});

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => undefined);
enqueueEvent(ensureReady).catch(() => undefined);
