/* Trusted-worker coordinator. No provider wait is placed on the caption queue. */
(function (root) {
  "use strict";
  const C = root.MinutesLiveCore;
  const fail = (message) => {
    throw Object.assign(new Error(message), {
      code: "live-unavailable",
      retryable: false,
    });
  };
  const checked = (value) => {
    if (
      !value ||
      new TextEncoder().encode(JSON.stringify(value)).length > 524288
    )
      fail("Review data exceeds the local limit.");
    return value;
  };
  // Avoid embedding meeting names or unbounded archive IDs in physical keys.
  const sessionKey = async (id) => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(id)),
    );
    return (
      "m-" +
      Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("")
    );
  };
  const transportError =
    "Provider unavailable. Check your connection, permission, API key and spending limit.";
  function create(deps) {
    const {
      api,
      store,
      transport,
      queue,
      check,
      record,
      notice,
      badge,
      append,
      meeting,
      removePermission,
    } = deps;
    const path = api.runtime.getURL("live-offscreen.html");
    const slides = root.MinutesSlideStore?.create(deps, sessionKey);
    const calls = new Map();
    let active = null,
      opening = Promise.resolve(),
      cycle = new AbortController();
    const closing = new Set();
    const snapshot = (sid) => {
      const s = active;
      if (!s || s.sessionId !== sid) return null;
      return {
        provider: s.provider,
        mode: s.mode,
        started: s.started,
        phase: s.phase,
        project: s.project,
        partial: s.partial,
        latest: s.latest,
        spend: s.spend,
        deadline: s.deadline,
      };
    };
    function signal(s, extra = {}) {
      notice(s.sessionId, { ...extra, active: snapshot(s.sessionId) });
      if (s.lastPhase !== active?.phase) {
        s.lastPhase = active?.phase;
        badge(s.tabId, s.sessionId);
      }
    }
    function verify(s) {
      if (active !== s || s.abort.signal.aborted || !meeting(s))
        fail("This meeting has changed. Start again from the Teams tab.");
    }
    async function ensureAccess(provider, audio = false) {
      if (!Object.hasOwn(C.origins, provider))
        fail("Select a supported provider.");
      if (
        !(await api.permissions.contains({
          origins: [C.origins[provider]],
          permissions: audio ? ["tabCapture"] : [],
        }))
      )
        fail("Grant access for this provider and tab first.");
    }
    async function mark(s, info, guard = s.abort.signal) {
      const key = await sessionKey(s.sessionId);
      const meta = (await store.read(key)) || { count: 0, gaps: [] };
      if (info.readyAt) {
        for (const gap of meta.gaps)
          if (gap.open) {
            gap.until = info.readyAt;
            delete gap.open;
          }
      }
      await store.write({ [key]: { ...meta, ...info } }, guard);
    }
    async function gap(s, reason, guard = s.abort.signal) {
      const key = await sessionKey(s.sessionId);
      const meta = (await store.read(key)) || { count: 0, gaps: [] };
      const entry = { at: Date.now(), reason };
      if (
        reason === "session rollover" ||
        reason === "Unconfirmed final words" ||
        reason === "unconfirmed speech"
      )
        entry.at = s.lastFinalAt || s.started;
      if (reason === "previous connection interrupted")
        entry.at = meta.lastFinalAt || meta.startedAt || entry.at;
      if (
        reason === "previous connection interrupted" ||
        reason === "unconfirmed speech" ||
        reason === "Unconfirmed final words"
      )
        entry.until = Date.now();
      else entry.open = true;
      meta.gaps = [...meta.gaps, entry].slice(-80);
      meta.partialCoverage = true;
      await store.write({ [key]: meta }, guard);
    }
    function stop(reason, tabId = undefined, sessionId = undefined) {
      if (
        tabId !== undefined &&
        [
          "paused",
          "meeting changed",
          "end",
          "tab closed",
          "navigation",
        ].includes(reason)
      )
        slides?.revoke(tabId, sessionId);
      const s = active;
      if (
        !s ||
        (tabId !== undefined && tabId !== s.tabId) ||
        (sessionId !== undefined && sessionId !== s.sessionId)
      )
        return;
      active = null;
      s.abort.abort();
      clearTimeout(s.watchdog);
      clearTimeout(s.partialTimer);
      for (const timer of s.grace.values()) clearTimeout(timer);
      s.grace.clear();
      s.reject?.(new Error("Ended"));
      try {
        s.port?.postMessage({ type: "stop", id: s.id });
      } catch {}
      if (s.document) {
        const p = api.offscreen
          .closeDocument()
          .catch(() => {})
          .finally(() => closing.delete(p));
        closing.add(p);
      }
      signal(s, { reason });
      const unfinished = !!s.partial || s.pending > 0;
      const tail =
        s.phase === "streaming" &&
        Date.now() - (s.lastFinalAt || s.started) > 1500;
      if (reason !== "locked" && s.reserved) {
        const before = cycle.signal;
        queue(async () => {
          if (before.aborted || !deps.exists(s.sessionId)) return;
          if (reason !== "end") await gap(s, reason, before);
          if (unfinished || tail)
            await gap(s, "Unconfirmed final words", before);
          await mark(
            s,
            { running: false, reason, stoppedAt: Date.now() },
            before,
          );
        }).catch(() => {});
      }
    }
    function invalidate() {
      slides?.revoke();
      stop("locked");
      cycle.abort();
      cycle = new AbortController();
      for (const controller of calls.values()) controller.abort();
      calls.clear();
    }
    async function charge(s, initial = false) {
      verify(s);
      const now = Date.now(),
        until = initial ? now : s.deadline;
      const usage = C.ledger(await store.read("usage"), now);
      // Reserve a full half-minute, with extra allowance for variable transcript
      // output. Renewal and connection setup also consume the wall-clock budget.
      const amount = s.provider === "gemini" ? 0.012 : 0.009;
      const spend = C.reserve(usage, s.sessionId, s.provider, amount, now);
      await store.write({ usage }, s.abort.signal);
      verify(s);
      s.deadline = until + 30000;
      s.spend = spend;
    }
    function arm(s) {
      clearTimeout(s.watchdog);
      s.watchdog = setTimeout(() => {
        if (active === s) stop("connection lost");
      }, 12500);
    }
    async function authorization(s) {
      verify(s);
      await ensureAccess(s.provider, true);
      const conn = await store.read("key-" + s.provider);
      if (!conn?.key) fail("Connect the selected provider first.");
      verify(s);
      const auth = await transport.authorize({
        provider: s.provider,
        key: conn.key,
        signal: s.abort.signal,
        terms: s.terms,
      });
      verify(s);
      return auth;
    }
    async function prepare(s) {
      await opening;
      await Promise.allSettled([...closing]);
      verify(s);
      if (
        (
          await api.runtime.getContexts({
            contextTypes: ["OFFSCREEN_DOCUMENT"],
            documentUrls: [path],
          })
        ).length
      )
        await api.offscreen.closeDocument();
      verify(s);
      const connected = new Promise((resolve, reject) => {
        s.resolve = resolve;
        s.reject = reject;
      });
      connected.catch(() => {});
      opening = api.offscreen
        .createDocument({
          url: "live-offscreen.html",
          reasons: ["USER_MEDIA"],
          justification:
            "Stream an explicitly selected Teams tab for transcription and preserve local playback.",
        })
        .then(async () => {
          if (active !== s) {
            await api.offscreen.closeDocument().catch(() => {});
            return;
          }
          s.document = true;
        });
      await opening.finally(() => {
        opening = Promise.resolve();
      });
      verify(s);
      const timer = setTimeout(() => s.reject(new Error("Timeout")), 5000);
      try {
        await connected;
      } finally {
        clearTimeout(timer);
      }
      verify(s);
    }
    const callTag = (s) =>
      JSON.stringify([s.tabId, s.sessionId, s.frameKey, s.callEpoch]);
    async function start(m, sender, guard) {
      if (active) fail("Stop the existing audio stream first.");
      const { sessionId, tabId, provider, mode, terms } = m;
      if (calls.has(provider)) fail("Finish connecting before starting.");
      if (
        !Number.isInteger(tabId) ||
        !["enhanced", "primary"].includes(mode) ||
        m.consent !== true ||
        !Array.isArray(terms) ||
        JSON.stringify(C.termsFor(terms)) !== JSON.stringify(terms) ||
        (provider === "gemini" && m.paid !== true)
      )
        fail("Review audio, terms and provider before starting.");
      await ensureAccess(provider, true);
      const tab = await api.tabs.get(tabId);
      if (!tab.active || !deps.teams(tab.url))
        fail("Open the selected Teams Web tab and invoke Minutes there.");
      const s = {
        sessionId,
        tabId,
        provider,
        mode,
        terms,
        project: String(m.project || "").slice(0, 120),
        url: tab.url,
        abort: new AbortController(),
        id: crypto.randomUUID(),
        phase: "connecting",
        started: Date.now(),
        deadline: 0,
        partial: "",
        latest: "",
        pending: 0,
        seen: new Set(),
        grace: new Map(),
      };
      if (guard.aborted || active || calls.has(provider) || !meeting(s))
        fail(
          "Start local capture in the current Teams meeting first. An active call is required.",
        );
      if (!m.callTag || m.callTag !== callTag(s))
        fail(
          "The call changed. Reopen Live audio and approve the current meeting.",
        );
      active = s;
      signal(s);
      try {
        await queue(async () => {
          await check();
          verify(s);
          const meta = await store.read(await sessionKey(sessionId));
          if (meta?.provider && meta.provider !== provider)
            fail("Keep the same provider for this meeting.");
          if (!(await store.read("key-" + provider))?.key)
            fail("Connect the selected provider first.");
          verify(s);
          // Historical review context never grants live access. Only record the
          // explicit vocabulary sent with this session, never other profiles.
          const contexts = [...(meta?.contexts || [])];
          const last = contexts.at(-1);
          if (
            last?.mode !== mode ||
            JSON.stringify(last?.terms) !== JSON.stringify(terms)
          ) {
            if (contexts.length >= 64)
              fail(
                "This meeting has 64 distinct vocabulary changes. Keep local captions running.",
              );
            contexts.push({ at: s.started, mode, terms: terms.slice() });
          }
          await charge(s, true);
          s.reserved = true;
          if (meta?.running) await gap(s, "previous connection interrupted");
          await mark(s, {
            running: true,
            contexts,
            provider,
            mode,
            reason: "",
            startedAt: s.started,
          });
        });
        await prepare(s);
        const auth = await authorization(s);
        const current = await api.tabs.get(tabId);
        if (
          !current.active ||
          current.url !== s.url ||
          !(await deps.clientAlive(sender))
        )
          fail("Tab or panel changed. Confirm again.");
        verify(s);
        const streamId = await api.tabCapture.getMediaStreamId({
          targetTabId: tabId,
        });
        verify(s);
        if (!streamId || Date.now() >= s.deadline)
          fail("Capture timed out. Reopen Minutes from the Teams tab.");
        s.port.postMessage({
          type: "start",
          id: s.id,
          provider,
          terms,
          auth,
          streamId,
          deadline: s.deadline,
        });
        arm(s);
        return snapshot(sessionId);
      } catch (e) {
        if (active === s) stop("start failed");
        fail(
          e?.code === "live-unavailable"
            ? e.message
            : "Could not start audio. Click the Minutes extension icon on the Teams tab, verify permissions and retry.",
        );
      }
    }
    async function finalize(s, event) {
      verify(s);
      const item = record(s.sessionId);
      const { text, startMs, endMs, eventId } = event;
      if (
        !item ||
        !text.trim() ||
        text.length > 12000 ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs < startMs ||
        typeof eventId !== "string" ||
        !eventId ||
        eventId.length > 190
      )
        fail("Invalid provider response.");
      if (s.seen.has(eventId)) return;
      const key = await sessionKey(s.sessionId);
      const meta = await store.read(key);
      const page = Math.floor(meta.count / C.pageSize),
        pageKey = key + ":" + page;
      const list = meta.count % C.pageSize ? await store.read(pageKey) : [];
      const match = C.align(item.document.captions, event);
      const rows = match.ids.map((id) =>
        item.document.captions.slice(-40).find((t) => t.id === id),
      );
      const original = rows.map((t) => t.text).join(" ");
      const row = {
        eventId,
        text,
        startMs,
        endMs,
        at: Date.now(),
        provider: s.provider,
        mode: s.mode,
        ids: match.ids,
        match: match.confidence,
        original,
        decision: "pending",
        captionId: match.ids.length === 1 ? match.ids[0] : "",
      };
      verify(s);
      if (match.ids.length && original === text) row.decision = "agreed";
      // Keep immutable source evidence separate from reversible user decisions.
      // Each page stores a conservative span of matching caption positions.
      // Lookup skips unrelated encrypted pages, even for very old selections.
      if (match.ids.length) {
        const ranges = (meta.ranges ??= []);
        const tail = item.document.captions.slice(-40);
        const indexes = rows.map(
          (t) => item.document.captions.length - tail.length + tail.indexOf(t),
        );
        // Audio-only pages have no Teams spans. Explicit nulls keep the
        // encrypted record dense when the first match arrives much later.
        while (ranges.length < page) ranges.push(null);
        ranges[page] = [
          Math.min(...indexes, ranges[page]?.[0] ?? Infinity),
          Math.max(...indexes, ranges[page]?.[1] ?? 0),
        ];
      }
      list.push(row);
      meta.count++;
      meta.lastFinalAt = s.lastFinalAt = Date.now();
      const batch = { [key]: meta, [pageKey]: list };
      if (!match.ids.length) {
        await append(
          item,
          {
            sourceTurnId: "live:" + eventId,
            rawSpeakerLabel: "Unknown speaker",
            text,
            at: Math.max(item.document.startedAt, startMs),
            updatedAt: Date.now(),
          },
          (native) => {
            row.captionId = native.id;
            row.ids = [native.id];
            row.match = "audio only";
            row.decision = "source";
            return batch;
          },
          s.abort.signal,
        );
      } else await store.write(batch, s.abort.signal);
      if (active !== s) return;
      s.seen.add(eventId);
      if (s.seen.size > 2048) s.seen.delete(s.seen.values().next().value);
      s.latest = text;
      if (s.partialId === eventId) s.partial = "";
      signal(s, {
        evidenceCount: meta.count,
        ...(row.decision === "pending" && row.captionId
          ? { alternative: { ...row, page } }
          : {}),
      });
    }
    function receive(s, msg) {
      if (active !== s || msg?.id !== s.id) return;
      if (!meeting(s)) {
        stop("meeting changed");
        return;
      }
      const send = (message) => {
        if (active === s) s.port.postMessage({ ...message, id: s.id });
      };
      const abort = (reason) => {
        if (active === s) stop(reason);
      };
      switch (msg.type) {
        case "heartbeat":
          arm(s);
          if (Date.now() >= s.deadline) return abort("spending or time limit");
          send({ type: "heartbeat", deadline: s.deadline });
          if (!s.charging && s.deadline - Date.now() <= 12700) {
            s.charging = true;
            queue(() => charge(s))
              .then(() => {
                if (active === s) {
                  send({ type: "heartbeat", deadline: s.deadline });
                  signal(s);
                }
              })
              .catch(() => abort("spending limit or save failure"))
              .finally(() => {
                s.charging = false;
              });
          }
          break;
        case "ready": {
          const readyAt = Date.now();
          queue(() => active === s && mark(s, { readyAt })).catch(() =>
            abort("storage failure"),
          );
          s.phase = "streaming";
          signal(s);
          break;
        }
        case "partial":
          if (
            typeof msg.text !== "string" ||
            s.seen.has(msg.eventId) ||
            s.grace.has(msg.eventId)
          )
            return;
          s.partialId = msg.eventId;
          s.partial = msg.text.slice(-12000);
          if (!s.partialTimer)
            s.partialTimer = setTimeout(() => {
              s.partialTimer = null;
              if (active === s) signal(s);
            }, 120);
          break;
        case "final": {
          if (s.seen.has(msg.eventId) || s.grace.has(msg.eventId)) return;
          if (++s.pending > 64) return abort("save backlog");
          const finish = () => {
            s.grace.delete(msg.eventId);
            if (active !== s) return;
            queue(() => finalize(s, msg))
              .catch(() => abort("unconfirmed text"))
              .finally(() => s.pending--);
          };
          // A service final can precede the corresponding DOM row. Wait
          // outside the event queue so that row can arrive and be saved.
          const captions = record(s.sessionId)?.document.captions || [];
          if (
            s.mode === "enhanced" &&
            typeof msg.text === "string" &&
            msg.text.length <= 12000 &&
            !C.align(captions, msg).ids.length
          ) {
            s.grace.set(msg.eventId, setTimeout(finish, 1200));
            if (!s.partial || s.partialId === msg.eventId) {
              s.partial = msg.text;
              s.partialId = msg.eventId;
              signal(s);
            }
          } else finish();
          break;
        }
        case "gap":
          if (msg.eventId && msg.eventId === s.partialId) s.partial = "";
          if (msg.code === "rollover") {
            s.partial = "";
            s.phase = "gap";
          }
          signal(s, { gap: true });
          queue(
            () =>
              active === s &&
              gap(
                s,
                msg.code === "unconfirmed"
                  ? "unconfirmed speech"
                  : "session rollover",
              ),
          ).catch(() => abort("storage failure"));
          break;
        case "renew":
          if (s.renewing) return;
          s.renewing = true;
          authorization(s)
            .then((auth) => send({ type: "renew", auth }))
            .catch(() => abort("renewal failed"))
            .finally(() => (s.renewing = false));
          break;
        case "error":
        case "ended":
          abort(
            [
              "auth",
              "rate",
              "provider",
              "protocol",
              "timeout",
              "disconnected",
              "capture",
              "source",
              "interrupted",
              "backpressure",
              "lease",
              "limit",
            ].includes(msg.code)
              ? msg.code
              : "connection ended",
          );
          break;
      }
    }
    function accept(port) {
      const s = active;
      if (
        !s ||
        s.port ||
        !s.resolve ||
        port.sender?.id !== api.runtime.id ||
        port.sender.url !== path ||
        port.sender.tab
      ) {
        port.disconnect();
        return;
      }
      s.port = port;
      port.onDisconnect.addListener(() => {
        if (active === s) stop("disconnected");
      });
      port.onMessage.addListener((msg) => receive(s, msg));
      s.resolve();
    }
    async function credentials(m, guard) {
      const { provider, type } = m;
      if (!Object.hasOwn(C.origins, provider)) fail("Unknown provider.");
      const name = "key-" + provider;
      calls.get(provider)?.abort();
      const controller = new AbortController();
      calls.set(provider, controller);
      const { signal } = controller;
      try {
        if (type === "live:disconnect") {
          if (active?.provider === provider) stop("disconnected");
          await store.remove([name]);
          await removePermission(C.origins[provider]);
          return true;
        }
        if (active?.provider === provider)
          fail("Stop audio before updating the connection.");
        await ensureAccess(provider);
        const key =
          type === "live:test" ? (await store.read(name))?.key : m.key;
        if (
          typeof key !== "string" ||
          key.length < 16 ||
          key.length > 512 ||
          guard.aborted ||
          signal.aborted
        )
          fail("Provide a valid API key first.");
        try {
          await transport.test({ provider, key, signal });
        } catch {
          fail(transportError);
        }
        signal.throwIfAborted();
        guard.throwIfAborted();
        if (type === "live:connect")
          await store.write({ [name]: { provider, key } }, signal);
        return true;
      } finally {
        if (calls.get(provider) === controller) calls.delete(provider);
      }
    }
    async function settings(id, tabId) {
      const usage = C.ledger(await store.read("usage"));
      const connected = {};
      for (const p of Object.keys(C.origins))
        connected[p] = !!(await store.read("key-" + p))?.key;
      const key = id ? await sessionKey(id) : null;
      const meta = key ? await store.read(key) : null;
      const probe = { sessionId: id, tabId };
      return {
        callTag:
          Number.isInteger(tabId) && id && meeting(probe)
            ? callTag(probe)
            : null,
        connected,
        active: snapshot(id),
        elsewhere: !!active && active.sessionId !== id,
        meta,
        usage: {
          used: usage.meetings["s-" + id] || 0,
          total: usage.total,
          meetingLimit: usage.meetingLimit,
          monthLimit: usage.monthLimit,
          history: usage.history
            .slice(0, 20)
            .map(({ at, service, cost }) => ({ at, service, cost })),
        },
      };
    }
    // All model requests share the same serialized ledger as audio. Only
    // reservation runs here. Provider I/O must never block a caption write.
    function reserve(id, cost, cancellation) {
      const guard = cancellation
        ? AbortSignal.any([cycle.signal, cancellation])
        : cycle.signal;
      return queue(async () => {
        guard.throwIfAborted();
        await check();
        if (!id || !deps.exists(id)) fail("Select a saved meeting first.");
        const usage = C.ledger(await store.read("usage"));
        const result = C.reserve(usage, id, "OpenRouter", cost);
        guard.throwIfAborted();
        await store.write({ usage }, guard);
        if (active?.sessionId === id) {
          active.spend = result;
          signal(active);
        }
        return result;
      });
    }
    // The project picker and speech dictionary are independent of membership.
    // Recheck the assignment that Brief displayed inside the same queue as
    // registry, membership, restore and style writes. Do not load a transcript.
    async function verifyStyleProject(change, guard) {
      const E = root.MinutesProjectEvidence;
      const registry = E.registry(await store.read("projects"));
      guard.throwIfAborted();
      const directory = E.directory(await store.read("continuity-1"));
      guard.throwIfAborted();
      const { projectId, sessionId, startedAt } = change;
      root.MinutesContinuity.changed(
        registry.revision === change.registryRevision &&
          directory.revision === change.directoryRevision &&
          registry.projects.some((p) => p.id === projectId) &&
          !directory.archived.includes(projectId) &&
          deps.exists(sessionId) &&
          directory.links.some(
            (link) =>
              link.projectId === projectId &&
              link.sessionId === sessionId &&
              link.startedAt === startedAt,
          ),
      );
    }
    async function handle(m, sender) {
      if (!deps.isPanel(sender) || !sender.webClientId || m.version !== 2)
        fail("Use the private Minutes panel.");
      const guard = cycle.signal;
      await check();
      guard.throwIfAborted();
      const id = m.sessionId;
      if (m.type.startsWith("slides:")) return slides.handle(m, sender, guard);
      if (m.type === "live:start") return start(m, sender, guard);
      if (["live:connect", "live:test", "live:disconnect"].includes(m.type))
        return credentials(m, guard);
      if (m.type === "live:stop" || m.type === "live:pause") {
        if (active && id !== active.sessionId)
          fail("Return to the streaming meeting.");
        stop(m.type === "live:pause" ? "paused" : "stopped");
        return true;
      }
      return queue(async () => {
        await check();
        guard.throwIfAborted();
        const styles =
          m.type === "live:styles-get" || m.type === "live:styles-edit";
        if (
          (styles || m.type === "projects:save") &&
          (sender.frameId !== 0 ||
            sender.documentLifecycle !== "active" ||
            !(await deps.clientAlive(sender)))
        )
          fail("Reopen the private Minutes panel.");
        if (styles)
          return root.MinutesPersonalStyle.handle(m, store, guard, (change) =>
            verifyStyleProject(change, guard),
          );
        if (m.type === "projects:get") return store.read("projects");
        if (m.type === "projects:save") {
          const current = await store.read("projects");
          if (
            m.value?.revision !== (current?.revision ?? 0) + 1 ||
            m.value?.version !== 1 ||
            !Array.isArray(m.value?.projects)
          )
            fail("Project list changed. Reload and try again.");
          await deps.projects?.protect(m.value);
          const projects = checked(m.value);
          const retained = new Set(projects.projects.map((p) => p.id));
          const removed = (current?.projects || [])
            .map((p) => p.id)
            .filter((id) => !retained.has(id));
          const cleanup = removed.length
            ? await root.MinutesPersonalStyle.removeProjects(
                removed,
                store,
                guard,
              )
            : {};
          guard.throwIfAborted();
          await store.write({ projects, ...cleanup }, guard);
          return true;
        }
        if (m.type === "live:settings") return settings(id, m.tabId);
        if (m.type === "live:budget") {
          const usage = C.ledger(await store.read("usage"));
          for (const k of ["meetingLimit", "monthLimit"]) {
            if (!Number.isSafeInteger(m[k]) || m[k] < 0 || m[k] > 1e11)
              fail("Enter a valid spending limit.");
            usage[k] = m[k];
          }
          await store.write({ usage }, guard);
          if (
            active &&
            (usage.total >= usage.monthLimit ||
              usage.meetings["s-" + active.sessionId] >= usage.meetingLimit)
          )
            stop("spending limit");
          return true;
        }
        if (!id || !deps.exists(id)) fail("Select a saved meeting first.");
        const key = await sessionKey(id);
        const rev = key + ":analysis";
        if (m.type === "analysis:get") return store.read(rev);
        if (m.type === "analysis:save") {
          const prior = await store.read(rev);
          if (
            (prior?.id ?? null) !== m.previousId ||
            m.value?.version !== 1 ||
            m.value?.sessionId !== id
          )
            fail("Revision changed. Reload before saving.");
          const association = await deps.projects?.association(id);
          if (
            association &&
            m.value.projectId &&
            m.value.projectId !== association
          )
            fail(
              "Select the meeting’s assigned project before saving revisions.",
            );
          await store.write({ [rev]: checked(m.value) }, guard);
          return true;
        }
        if (m.type === "analysis:reserve") {
          const usage = C.ledger(await store.read("usage"));
          const result = C.reserve(usage, id, "OpenRouter", m.cost);
          await store.write({ usage }, guard);
          return result;
        }
        if (m.type === "live:lookup") {
          if (!Array.isArray(m.ids) || m.ids.length > 5000)
            fail("Select up to 5,000 turns.");
          const selected = new Set(m.ids);
          const meta = await store.read(key);
          if (!meta?.count) return [];
          const positions = [];
          (await deps.load(id)).document.captions.forEach((t, i) => {
            if (selected.has(t.id)) positions.push(i);
          });
          return Array.from(
            { length: Math.ceil(meta.count / C.pageSize) },
            (_, i) => i,
          ).filter((i) => {
            const range = meta.ranges?.[i];
            return (
              !meta.ranges ||
              (range && positions.some((n) => n >= range[0] && n <= range[1]))
            );
          });
        }
        if (m.type === "live:evidence" || m.type === "live:decision") {
          const meta = await store.read(key);
          const pages = Math.ceil((meta?.count || 0) / C.pageSize);
          const page = m.page ?? Math.max(0, pages - 1);
          if (!Number.isInteger(page) || page < 0 || page >= Math.max(1, pages))
            fail("Invalid comparison page.");
          const name = key + ":" + page;
          const rows = pages ? await store.read(name) : [];
          if (m.type === "live:evidence") return { meta, page, pages, rows };
          const row = rows.find((r) => r.eventId === m.eventId);
          if (
            !row ||
            row.decision !== m.expected ||
            !(row.decision === "pending"
              ? ["accepted", "rejected"].includes(m.decision)
              : ["accepted", "rejected"].includes(row.decision) &&
                m.decision === "pending")
          )
            fail("Comparison changed. Reopen it first.");
          let result = null;
          if (m.decision === "accepted" || row.decision === "accepted") {
            const doc = (await deps.load(id)).document;
            const turn = doc.captions.find((t) => t.id === row.captionId);
            const correction = doc.corrections.find(
              (c) => c.turnId === row.captionId,
            );
            const undo = row.decision === "accepted";
            if (
              !turn ||
              row.match !== "aligned" ||
              turn.text !== row.original ||
              root.MinutesSession.resolvedText(doc, turn) !== m.original ||
              (undo &&
                (correction?.text !== row.text ||
                  correction?.updatedAt !== row.appliedAt))
            )
              fail("This turn changed. Review the current wording manually.");
            guard.throwIfAborted();
            const prior = correction?.text || "";
            result = await deps.correct(
              {
                sessionId: id,
                expectedRevision: doc.revision,
                turnId: turn.id,
                text: undo ? row.prior || "" : row.text,
              },
              (draft) => {
                row.prior = undo ? "" : prior;
                row.appliedAt = undo
                  ? null
                  : draft.corrections.find((c) => c.turnId === turn.id)
                      ?.updatedAt;
                row.decision = m.decision;
                return { [name]: rows };
              },
              guard,
            );
          } else {
            row.decision = m.decision;
            await store.write({ [name]: rows }, guard);
          }
          return result;
        }
        if (m.type === "live:apply") {
          const doc = (await deps.load(id)).document;
          const turn = doc.captions.find((c) => c.id === m.captionId);
          if (
            !turn ||
            m.expectedRevision !== doc.revision ||
            root.MinutesSession.resolvedText(doc, turn) !== m.original ||
            typeof m.text !== "string" ||
            m.text.length > 12000
          )
            fail("This turn changed. Review the latest wording first.");
          return deps.correct(
            {
              sessionId: id,
              expectedRevision: doc.revision,
              operation: "correction:set",
              turnId: turn.id,
              text: m.text,
            },
            () => ({}),
            guard,
          );
        }
        fail("Unsupported live request.");
      });
    }
    async function forget(id, atomic = false) {
      const key = await sessionKey(id);
      const meta = await store.read(key);
      const names = meta
        ? [
            key,
            ...Array.from(
              { length: Math.ceil(meta.count / C.pageSize) },
              (_, i) => key + ":" + i,
            ),
          ]
        : [];
      if (await store.read(key + ":analysis")) names.push(key + ":analysis");
      if (!atomic && names.length) await store.remove(names);
      const batch = {};
      const usage = await store.read("usage");
      if (usage && Object.hasOwn(usage.meetings, "s-" + id)) {
        delete usage.meetings["s-" + id];
        for (const row of usage.history) if (row.id === id) row.id = "";
        if (atomic) batch.usage = usage;
        else await store.write({ usage });
      }
      return { batch, names };
    }
    api.tabs.onUpdated?.addListener((id, change) => {
      if (
        active?.tabId === id &&
        (change.status === "loading" ||
          (change.url && change.url !== active.url))
      )
        stop("navigation");
    });
    api.permissions?.onRemoved?.addListener(
      ({ origins = [], permissions = [] }) => {
        for (const [provider, origin] of Object.entries(C.origins)) {
          if (origins.includes(origin) || permissions.includes("tabCapture")) {
            calls.get(provider)?.abort();
            if (active?.provider === provider) stop("permission removed");
          }
        }
      },
    );
    return Object.freeze({
      handle,
      slides,
      reserve,
      accept,
      snapshot,
      invalidate,
      stop,
      forget,
      watch(tabId) {
        slides?.watch(tabId);
        if (active?.tabId === tabId && !meeting(active))
          stop("meeting changed");
      },
    });
  }
  root.MinutesLiveWorker = Object.freeze({ create });
})(/** @type {any} */ (globalThis));
