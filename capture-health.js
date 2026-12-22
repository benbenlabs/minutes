// Observation and presentation only. No timers, permissions, persistent data or I/O.
(function (root) {
  "use strict";

  const reasons = Object.freeze({
    capacity: "Caption queue full",
    quota: "Local storage quota reached",
    storage: "Local write failed",
    backlog: "Captions are waiting to save",
    ack: "Caption confirmation is slow",
    retry: "Retrying a delivery",
    write: "Local saves are slow",
    lag: "The Teams tab is running behind",
    reconnect: "Capture connection interrupted",
    healthy: "Local saving caught up",
    paused: "Paused",
    ended: "Ended",
    unknown: "Reason unavailable",
  });
  const count = (n) =>
    Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1_000_000) : 0;
  const reasonCode = (r) =>
    typeof r === "string" && Object.hasOwn(reasons, r) ? r : "unknown";
  const transition = (value) =>
    ["Saving behind", "Limited", "Recovered", "Paused", "Ended"].includes(value)
      ? value
      : "Unknown";
  const seconds = (ms) => Math.floor(Math.max(0, ms) / 5000) * 5;

  function createMonitor() {
    const calls = new Map();
    function active(id, now) {
      let c = calls.get(id);
      if (!c) {
        // The panel may inspect the recent summary after End. Retire old
        // summaries before making a new one. No background cleanup timer.
        for (const [key, row] of calls)
          if (row.ended && (now - row.last > 300_000 || calls.size >= 32))
            calls.delete(key);
        c = {
          started: now,
          last: now,
          sampled: false,
          active: true,
          ended: false,
          limited: false,
          bad: 0,
          good: 0,
          until: 0,
          reason: "",
          current: "",
          slowestWrite: 0,
          writes: 0,
          errors: 0,
          samples: 0,
          queue: 0,
          maxQueue: 0,
          maxWrite: 0,
          maxAck: 0,
          gaps: 0,
          capacity: false,
          capacityOpen: false,
          events: [],
          source: "",
          phase: "",
          confirmedPrimary: false,
          primaryLostAt: 0,
          frame: null,
        };
        calls.set(id, c);
      }
      return c;
    }
    function change(c, reason, now) {
      const state = c.limited
        ? "Limited"
        : reason === "healthy"
          ? "Recovered"
          : reason === "paused"
            ? "Paused"
            : reason === "ended"
              ? "Ended"
              : "Saving behind";
      const prior = c.events.at(-1);
      if (prior?.reason === reason && prior.state === state) return;
      c.events.push({ seconds: seconds(now - c.started), state, reason });
      if (c.events.length > 32) c.events.shift();
    }
    function restrict(c, reason, now) {
      c.limited = true;
      c.reason = reason;
      c.until = now + 10_000;
      c.good = 0;
      change(c, reason, now);
    }
    // Save receipts and the elected collector's existing heartbeat drive the
    // monitor. No repeated document reads, polling tasks or per-turn histories.
    function write(id, elapsed, error = null, now = Date.now()) {
      const c = calls.get(id);
      if (!c?.active) return;
      c.writes++;
      c.slowestWrite = Math.max(c.slowestWrite, count(elapsed));
      c.maxWrite = Math.max(c.maxWrite, c.slowestWrite);
      if (error) {
        c.errors++;
        restrict(c, error === "quota" ? "quota" : "storage", now);
      }
    }
    // A connected transport, a durable provider final and a fresh Teams
    // observation are distinct. Do not close a loss on a connection alone.
    function speech(id, stream, confirmed = false, now = Date.now()) {
      const c = calls.get(id);
      if (!c?.active) return;
      const primary = stream?.mode === "primary";
      const phase = primary ? stream.phase : "";
      if (
        (primary && phase === "gap" && c.phase !== "gap") ||
        (!primary && c.source === "primary")
      ) {
        c.primaryLostAt ||= now;
        c.confirmedPrimary = false;
      }
      if (primary && confirmed && phase === "streaming") {
        c.primaryLostAt = 0;
        c.confirmedPrimary = true;
      }
      c.phase = phase;
      c.source = primary ? "primary" : stream ? "supplement" : "";
    }
    function caption(id, at) {
      const c = calls.get(id);
      if (c?.primaryLostAt && at > c.primaryLostAt) c.primaryLostAt = 0;
    }
    function sample(
      id,
      signal = /** @type {any} */ ({}),
      now = Date.now(),
      frame = null,
      stream = null,
      lastCaption = 0,
    ) {
      const c = active(id, now);
      if (c.ended) return null;
      const elapsed = c.sampled && c.active ? now - c.last : 0;
      const moved =
        c.active && c.frame != null && frame != null && c.frame !== frame;
      const lag = count(signal?.lag);
      const full = signal?.full === true;
      const lost = elapsed > 8000 || lag > 6000 || moved;
      const gapAt =
        lost || (full && !c.capacityOpen)
          ? Math.max(
              1,
              now -
                Math.max(
                  elapsed,
                  lag > 6000 ? lag + 2000 : 0,
                  count(signal?.blockedMs),
                ),
            )
          : null;
      c.active = true;
      c.sampled = true;
      c.last = now;
      c.frame = frame;
      if (gapAt) c.gaps++;
      c.capacity ||= full;
      c.capacityOpen = full;
      speech(id, stream, false, now);
      caption(id, lastCaption);
      c.queue = count(signal?.queued);
      c.maxQueue = Math.max(c.maxQueue, c.queue);
      c.maxAck = Math.max(c.maxAck, count(signal?.ack));
      c.samples++;
      const age = count(signal?.age);
      const ack = count(signal?.ack);
      const failures = count(signal?.retries);
      const slow = c.slowestWrite;
      c.slowestWrite = 0;
      const reason = full
        ? "capacity"
        : lost
          ? "reconnect"
          : c.queue >= 64 || age >= 3000
            ? "backlog"
            : failures >= 2
              ? "retry"
              : ack >= 1500
                ? "ack"
                : slow >= 1000
                  ? "write"
                  : lag >= 750
                    ? "lag"
                    : "";
      c.current = reason;
      if (reason) {
        c.good = 0;
        c.bad++;
        if (full || c.queue >= 256 || age >= 8000 || c.bad >= 2)
          restrict(c, reason, now);
        else if (!c.limited) change(c, reason, now);
      } else {
        c.bad = 0;
        const calm =
          c.queue < 16 &&
          age < 1000 &&
          ack < 650 &&
          slow < 500 &&
          lag < 300 &&
          !failures;
        c.good = calm ? c.good + 1 : 0;
        if (c.limited && c.good >= 3 && now >= c.until) {
          c.limited = false;
          c.reason = "";
          change(c, "healthy", now);
        } else if (!c.limited && c.events.length && calm)
          change(c, "healthy", now);
      }
      return gapAt;
    }
    function stop(id, ended = true, now = Date.now()) {
      const c = calls.get(id);
      if (!c || c.ended) return;
      c.active = c.limited = c.sampled = false;
      c.ended = ended;
      c.reason = c.current = c.source = c.phase = "";
      c.confirmedPrimary = false;
      c.primaryLostAt = c.queue = c.good = c.bad = c.slowestWrite = 0;
      c.frame = null;
      c.last = now;
      change(c, ended ? "ended" : "paused", now);
    }
    function snapshot(id, now = Date.now()) {
      const c = calls.get(id);
      if (!c) return null;
      if (c.ended && now - c.last > 300_000) {
        calls.delete(id);
        return null;
      }
      return {
        limited: c.limited,
        reason: c.reason || c.current,
        queue: c.queue,
        capacity: c.capacity,
        source: c.source,
        primaryLost: Boolean(c.primaryLostAt),
        confirmedPrimary: c.confirmedPrimary,
        seconds: seconds(c.last - c.started),
        samples: c.samples,
        writes: c.writes,
        errors: c.errors,
        maxQueue: c.maxQueue,
        maxWriteMs: Math.ceil(c.maxWrite / 100) * 100,
        maxAckMs: Math.ceil(c.maxAck / 100) * 100,
        gaps: c.gaps,
        events: c.events.slice(),
      };
    }
    function limited(id) {
      if (id) return Boolean(calls.get(id)?.limited);
      for (const c of calls.values()) if (c.limited) return true;
      return false;
    }
    return {
      sample,
      speech,
      caption,
      write,
      stop,
      snapshot,
      limited,
      reset: () => calls.clear(),
      forget: (id) => calls.delete(id),
    };
  }

  // Reconstruct from an allowlist even though the input normally comes from
  // our own worker. Never serialize a transcript, connection or Error object.
  function diagnostic(version, stats, state, turns, pending, skipped) {
    return {
      version:
        typeof version === "string" &&
        /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)
          ? version
          : "unknown",
      state: [
        "Capturing",
        "Limited",
        "Saving behind",
        "Paused",
        "Interrupted",
        "Ended",
        "Waiting",
      ].includes(state)
        ? state
        : "Interrupted",
      seconds: count(stats?.seconds),
      samples: count(stats?.samples),
      captions: count(turns),
      unconfirmed: count(pending),
      skippedVisualChecks: count(skipped),
      writes: count(stats?.writes),
      writeFailures: count(stats?.errors),
      maxQueue: count(stats?.maxQueue),
      maxWriteMs: count(stats?.maxWriteMs),
      maxAckMs: count(stats?.maxAckMs),
      possibleGaps: count(stats?.gaps),
      transitions: Array.isArray(stats?.events)
        ? stats.events.slice(-32).map((e) => ({
            seconds: count(e?.seconds),
            state: transition(e?.state),
            reason: reasonCode(e?.reason),
          }))
        : [],
    };
  }
  function describe(doc, connected, unconfirmed, slow) {
    const stats = connected?.monitor;
    const health = doc.captureHealth;
    const pending = Math.max(
      count(stats?.queue),
      count(connected?.delivery?.count),
    );
    const failed = doc.saveStatus === "error";
    const behind =
      slow ||
      pending >= 64 ||
      connected?.delivery?.state === "unconfirmed" ||
      Boolean(stats?.reason && !stats?.limited);
    const ended = doc.captureStatus === "ended",
      paused = doc.captureStatus === "paused";
    const unknown = unconfirmed || connected?.delivery?.state === "unavailable";
    const interrupted =
      unknown ||
      stats?.primaryLost ||
      health?.currentState === "meeting-unavailable" ||
      (!stats?.confirmedPrimary &&
        ["captions-off", "selector-warning"].includes(health?.currentState));
    const state = ended
      ? "Ended"
      : paused
        ? "Paused"
        : failed || interrupted
          ? "Interrupted"
          : stats?.limited
            ? "Limited"
            : behind
              ? "Saving behind"
              : health?.lastCaptionAt || stats?.confirmedPrimary
                ? "Capturing"
                : "Waiting";
    const limit = Boolean(stats?.limited && !ended && !paused);
    const why = stats?.reason ? reasons[reasonCode(stats.reason)] : "";
    const prompt = failed
      ? stats?.reason === "quota"
        ? "Free local space, then retry the save."
        : "Retry the save. Keep Teams open."
      : pending
        ? "Keep Teams open. Save pending JSON before closing if offered."
        : ended
          ? "Review gaps before sharing."
          : paused
            ? "Resume when ready. Paused speech is excluded."
            : stats?.primaryLost
              ? "Primary speech was interrupted. Check Teams for new captions."
              : unknown
                ? "Check the Teams tab before continuing."
                : interrupted
                  ? "Check live captions in Teams."
                  : limit
                    ? "Optional work paused. Text saves have priority."
                    : behind
                      ? "Keep Teams open while saves catch up."
                      : "Check the latest caption against Teams.";
    const changes = Math.max(
      0,
      count(doc.revision) - count(health?.lastSavedRevision),
    );
    const outstanding =
      [
        pending
          ? pending +
            " caption" +
            (pending === 1 ? "" : "s") +
            " awaiting confirmation"
          : "",
        failed
          ? "Save failed"
          : doc.saveStatus === "saving"
            ? "Write in progress"
            : changes
              ? changes + " unsaved change" + (changes === 1 ? "" : "s")
              : "",
        unknown ? "Current delivery unconfirmed" : "",
      ]
        .filter(Boolean)
        .join(" · ") || "No known unsaved changes";
    return { state, pending, prompt, why, outstanding, limit };
  }

  const monitor = createMonitor();
  let panelBusy = false,
    panelId = null,
    skipCount = 0,
    savingAt = null;
  function setPanel(id, busy) {
    const before = panelBusy;
    if (panelId !== id) {
      skipCount = 0;
      savingAt = null;
    }
    panelBusy = busy;
    panelId = id;
    if (before && !busy && id)
      root.dispatchEvent?.(new Event("minutes-health-recovered"));
  }
  function mount(download) {
    const el = (id) => /** @type {any} */ (document.getElementById(id));
    const button = el("capture-health-open");
    const dialog = el("capture-health-details");
    const note = el("capture-health-alert");
    const preview = el("capture-health-data");
    const save = el("capture-health-download");
    let current = null;
    const assign = (element, value) => {
      if (element.textContent !== value) element.textContent = value;
    };
    function resetPreview() {
      preview.textContent = "";
      preview.hidden = save.hidden = true;
      el("capture-health-preview").hidden = false;
    }
    function reset() {
      setPanel(null, false);
      current = null;
      button.hidden = note.hidden = true;
      if (dialog.open) dialog.close();
      for (const id of ["state", "receipt", "action", "source", "pressure"])
        el("capture-health-" + id).textContent = "";
      resetPreview();
    }
    function paint(
      doc,
      connection,
      activeId,
      unconfirmed,
      allowed,
      version,
      now = Date.now(),
    ) {
      if (!doc) {
        if (current) reset();
        return;
      }
      if (doc.id !== current?.id) {
        if (dialog.open) dialog.close();
        resetPreview();
      }
      const live = connection?.sessionId === activeId ? connection : null;
      const hasActive =
        allowed &&
        live?.captureStatus !== "paused" &&
        live?.captureStatus !== "ended";
      const viewing = doc.id === activeId;
      const context = viewing ? live : null;
      const stats = context?.monitor;
      if (viewing && hasActive && doc.saveStatus === "saving") {
        if (savingAt === null || panelId !== activeId) savingAt = now;
      } else savingAt = null;
      const slow = savingAt !== null && now - savingAt >= 3000;
      setPanel(
        activeId,
        Boolean(
          hasActive &&
          (live?.monitor?.limited ||
            slow ||
            (viewing && (doc.saveStatus === "error" || unconfirmed))),
        ),
      );
      const info = describe(doc, context, unconfirmed, slow);
      current = {
        id: doc.id,
        version,
        stats,
        info,
        turns: doc.captions?.length || 0,
        imported:
          doc.captureStatus === "ended" &&
          root.MinutesSession?.isImportedTurn?.(doc.captions?.[0]),
        viewing,
      };
      if (button.hidden) button.hidden = false;
      const warn =
        info.limit ||
        slow ||
        (info.state === "Saving behind" && (info.why || info.pending >= 64)) ||
        stats?.capacity ||
        stats?.primaryLost ||
        doc.saveStatus === "error";
      const title =
        info.state + " · " + (info.why ? info.why + ". " : "") + info.prompt;
      if (warn) assign(note, title);
      if (note.hidden !== !warn) note.hidden = !warn;
      if (button.title !== title) button.title = title;
      const flag = warn ? "true" : "false";
      if (button.dataset.warning !== flag) button.dataset.warning = flag;
      if (dialog.open) refreshDetails();
    }
    function refreshDetails() {
      const { info, stats, viewing } = current;
      assign(el("capture-health-state"), info.state + " · " + info.outstanding);
      const receipt =
        el("last-save").textContent + " · " + el("last-caption").textContent;
      assign(el("capture-health-receipt"), receipt);
      assign(el("capture-health-action"), info.prompt);
      const source = stats?.primaryLost
        ? "No Teams fallback confirmed since the interruption."
        : stats?.source === "primary"
          ? stats?.confirmedPrimary
            ? "Primary speech has saved words. Check Live for the latest receipt."
            : "Primary stream enabled. Waiting for confirmed words."
          : stats?.source === "supplement"
            ? "Supplemental stream enabled. Check Teams captions separately."
            : "Teams captions. Silence and a stalled caption surface can look alike.";
      assign(
        el("capture-health-source"),
        current.imported
          ? "This meeting includes imported text. There is no coverage guarantee for a file."
          : source + " A connection alone cannot confirm complete coverage.",
      );
      const pressure = [
        info.why,
        info.limit
          ? "Text saves continue to retry. Optional work is limited."
          : "",
        stats?.capacity
          ? "Queue capacity was reached. Some captions may be missing."
          : "",
        stats?.gaps
          ? stats.gaps +
            " possible interruptions detected. Review the gap timeline."
          : "",
        viewing && skipCount
          ? skipCount + " visual checks skipped in this panel."
          : "",
      ].filter(Boolean);
      assign(el("capture-health-pressure"), pressure.join(" · "));
      el("capture-health-pressure").hidden = !pressure.length;
    }
    button.addEventListener("click", () => {
      if (current) {
        refreshDetails();
        dialog.showModal();
      }
    });
    dialog.addEventListener("close", resetPreview);
    el("capture-health-close").addEventListener("click", () => dialog.close());
    el("capture-health-preview").addEventListener("click", () => {
      if (!current) return;
      const { version, stats, info, turns, viewing } = current;
      preview.textContent = JSON.stringify(
        diagnostic(
          version,
          stats,
          info.state,
          turns,
          info.pending,
          viewing ? skipCount : 0,
        ),
        null,
        2,
      );
      preview.hidden = save.hidden = false;
      el("capture-health-preview").hidden = true;
      preview.focus();
    });
    save.addEventListener("click", () => {
      if (dialog.open && current && !preview.hidden && preview.textContent)
        download(
          preview.textContent,
          "minutes-diagnostics.json",
          "application/json",
        );
    });
    return { paint, reset };
  }
  root.MinutesCaptureHealth = Object.freeze({
    ...monitor,
    createMonitor,
    diagnostic,
    describe,
    mount,
    limited: (id = undefined) =>
      monitor.limited(id) || (panelBusy && (!id || panelId === id)),
    skippedVisual: () => {
      skipCount = count(skipCount + 1);
    },
  });
})(/** @type {any} */ (globalThis));
