/* Private side panel. Only an explicit Start can request tab access. */
(function (root) {
  "use strict";
  const C = root.MinutesLiveCore,
    S = root.MinutesSession;
  const el = (id) => /** @type {any} */ (document.getElementById("live-" + id));
  const price = (units) => "$" + (units / 1e6).toFixed(4);
  const hourly = (id) => "$" + (60 * C.rates[id]).toFixed(3).replace(/0$/, "");
  const termCount = (n) => n + (n === 1 ? " term" : " terms");
  const vendor = (id) =>
    id === "openai" ? "OpenAI" : id === "gemini" ? "Gemini" : id;
  const mode = (id) =>
    id === "primary"
      ? "AI Primary"
      : id === "enhanced"
        ? "Enhanced"
        : "Standard";
  const time = (at) => new Date(at).toLocaleTimeString();
  function line(host, text, className = "") {
    const node = document.createElement("p");
    node.textContent = text;
    node.dir = "auto";
    node.className = className;
    host.append(node);
  }
  function mount(o) {
    const { request, document: doc } = o;
    const providerField = el("provider").closest("label");
    const setText = (node, value) => {
      if (node.textContent !== value) node.textContent = value;
    };
    let sid,
      epoch = 0,
      serial = 0,
      config = null,
      active = null,
      approved = null,
      reason = "",
      gap = false,
      busy = false,
      projectsReady = false,
      vocabularyVersion = 0,
      review = null;
    const alternatives = new Map();
    function decorate(item, turnId) {
      const old = item.querySelector(".live-alternative");
      const r = alternatives.get(turnId);
      if (!r) {
        old?.remove();
        return;
      }
      if (old?.dataset.event === r.eventId) return;
      old?.remove();
      const button = document.createElement("button");
      button.type = "button";
      button.className = "live-alternative";
      button.dataset.event = r.eventId;
      button.textContent =
        (r.match === "aligned" ? "AI suggestion" : "Uncertain match") +
        " · " +
        r.text;
      button.addEventListener("click", () => compare(r.page));
      item.querySelector(".turn-text")?.after(button);
    }
    function remember(row) {
      if (!row.captionId) return;
      const id = row.captionId;
      if (row.decision === "pending") {
        alternatives.set(id, row);
        if (alternatives.size > 128)
          alternatives.delete(alternatives.keys().next().value);
      } else if (alternatives.get(id)?.eventId === row.eventId)
        alternatives.delete(id);
      const item = o.turn(id);
      if (item) decorate(item, id);
    }
    const provider = () => el("provider").value;
    const feedback = (message) => {
      el("feedback").textContent = message;
    };
    const project = () => projects.current();
    const terms = () => C.termsFor(project().terms);
    // Keep the dictionary editor's selection and discard prompt authoritative.
    // A quick switch here never opens that editor or reveals its saved words.
    const selector = () =>
      /** @type {HTMLSelectElement|null} */ (
        el("projects").querySelector('[data-lp="selector"]')
      );
    const vocabulary = document.createElement("div");
    vocabulary.id = "live-term-check";
    const sourceLabel = document.createElement("label");
    sourceLabel.className = "backup-field";
    sourceLabel.textContent = "Vocabulary for speech";
    sourceLabel.hidden = true;
    const source = document.createElement("select");
    source.id = "live-speech-source";
    sourceLabel.append(source);
    const row = document.createElement("div");
    row.className = "live-actions";
    const count = document.createElement("span");
    count.id = "live-term-count";
    const check = document.createElement("button");
    check.type = "button";
    check.className = "text-button";
    check.id = "live-check-terms";
    check.setAttribute("aria-controls", "live-terms");
    const notice = document.createElement("p");
    notice.id = "live-term-notice";
    notice.setAttribute("role", "status");
    row.append(count, check);
    el("terms").before(vocabulary);
    vocabulary.append(sourceLabel, row, el("terms"), notice);
    el("consent").setAttribute(
      "aria-describedby",
      "live-target live-membership live-term-count live-term-notice live-data-use",
    );
    let checkVersion = 0,
      verified = false,
      checking = false;
    function syncSource() {
      const options = selector()?.options;
      source.replaceChildren(
        ...Array.from(options || [], (option) => option.cloneNode(true)),
      );
      source.value = project().id;
      sourceLabel.hidden = source.length < 2;
    }
    source.addEventListener("change", () => {
      const current = selector();
      if (current && !current.matches(":disabled")) {
        el("project-area").open = false;
        current.value = source.value;
        current.dispatchEvent(new Event("change"));
      }
      source.value = project().id;
    });
    function resetConsent() {
      checkVersion++;
      verified = checking = false;
      notice.textContent = "";
      el("terms").hidden = true;
      el("consent").checked = false;
      el("paid").checked = false;
    }
    function close(id) {
      if (el(id).open) el(id).close();
    }
    const projects = root.MinutesLiveProjects.mount({
      host: el("projects"),
      request,
      getGlossary: () => doc()?.glossary || [],
      onChange() {
        resetConsent();
        syncSource();
        if (config) {
          configure();
          o.projectChanged?.();
        }
        assistant.refresh();
      },
    });
    const assistant = root.MinutesLiveAssistant.mount({
      host: el("assistant-host"),
      request,
      document: doc,
      project: () => (project().id ? project() : null),
      moments: o.moments,
      evidence: async (ids, current = () => true) => {
        const stamp = epoch,
          sessionId = sid;
        const selected = new Set(ids);
        const matches = [];
        const pages = await request("live:lookup", { sessionId, ids });
        for (const page of pages) {
          if (stamp !== epoch || !current())
            throw new Error("Review cancelled.");
          const { rows } = await request("live:evidence", { sessionId, page });
          for (const r of rows)
            if (
              r.captionId &&
              selected.has(r.captionId) &&
              r.original &&
              r.match === "aligned"
            )
              matches.push(r);
        }
        return matches;
      },
      jump,
      apply,
    });
    function jump(id) {
      for (const d of ["assistant-dialog", "review-dialog", "dialog"]) close(d);
      o.jump(id);
    }
    async function apply({ captionId, original, text, expectedRevision }) {
      const stamp = epoch;
      const result = await request("live:apply", {
        sessionId: sid,
        captionId,
        original,
        text,
        expectedRevision,
      });
      if (stamp !== epoch) throw new Error("Meeting changed.");
      o.applyDocument(result.document);
      return result.document;
    }
    function clear() {
      epoch++;
      serial++;
      sid = undefined;
      config = active = review = null;
      approved = null;
      el("approved").hidden = true;
      el("approved").open = false;
      reason = "";
      busy = gap = projectsReady = false;
      for (const d of ["assistant-dialog", "review-dialog", "dialog"]) close(d);
      alternatives.clear();
      assistant.clear();
      projects.clear();
      resetConsent();
      for (const id of [
        "terms",
        "term-count",
        "approved-terms",
        "approved-label",
        "vocabulary",
        "membership",
        "issue",
        "words",
        "status",
        "rows",
        "target",
        "history",
        "review-notice",
        "page",
        "feedback",
        "active",
        "price",
        "totals",
        "connected",
      ])
        el(id).replaceChildren();
      for (const id of ["key", "meeting-limit", "month-limit"])
        el(id).value = "";
      for (const id of ["budget", "connection", "project-area", "account"])
        el(id).open = false;
      el("mode").value = "standard";
      el("provider").value = "openai";
      setupEl("data").open = false;
      el("strip").hidden = true;
      el("open").textContent = "Speech";
      setup();
    }
    const setupEl = (id) =>
      /** @type {any} */ (document.getElementById("setup-" + id));
    // Choosing a vocabulary never follows or changes meeting membership.
    // The assignment can change independently while this dialog is open.
    function assignmentChanged() {
      const selected = project();
      const assigned = sid && sid === doc()?.id ? o.assigned?.() : null;
      const mismatch = !!(
        assigned &&
        selected.id &&
        assigned.id !== selected.id
      );
      const included = C.termsFor(selected.terms).length;
      const label = selected.id
        ? selected.name +
          " · " +
          (included < selected.terms.length ? included + " of " : "") +
          termCount(selected.terms.length)
        : "";
      setText(el("vocabulary"), label || "Off · optional");
      el("membership").classList.toggle("live-mismatch", mismatch);
      setText(
        el("membership"),
        mismatch
          ? "This meeting belongs to “" +
              assigned.name +
              "”. Check that you want vocabulary from “" +
              selected.name +
              "” before sharing."
          : assigned && !selected.id
            ? "This meeting belongs to “" +
              assigned.name +
              "”. Choose its vocabulary separately to use its terms."
            : selected.id && !assigned
              ? "Choosing vocabulary leaves the meeting’s project unchanged."
              : "",
      );
      setText(
        setupEl("project"),
        label
          ? (el("mode").value === "standard"
              ? "Vocabulary · "
              : "Review vocabulary · ") +
              label +
              (mismatch ? " · Different project" : "")
          : "Choose vocabulary",
      );
    }
    function setup() {
      const m = el("mode").value;
      const p = provider();
      const local = m === "standard";
      setupEl("mode").value = m;
      setupEl("speech").hidden = local;
      setupEl("provider").value = p;
      o.showCaptureMode?.();
      setText(
        setupEl("routing"),
        local
          ? "Teams captions mode sends no meeting data to AI providers."
          : mode(m) +
              " sends this tab’s audio and any selected terms to " +
              (p === "gemini" ? "Google Gemini" : "the OpenAI API") +
              " only with your separate approval.",
      );
      setText(
        setupEl("cost"),
        local
          ? "Local captions · $0 · No audio shared"
          : [
              m === "primary"
                ? "Works without captions. Speakers may be unknown."
                : "Compare AI wording with Teams captions.",
              vendor(p) + " · about " + hourly(p) + "/hour.",
              config?.connected?.[p] ? "Key saved." : "API key required.",
            ].join(" "),
      );
      assignmentChanged();
      /** @type {HTMLElement} */ (
        document.getElementById("start-capture")
      ).textContent = local
        ? "Start this capture"
        : "Start local capture & review audio";
    }
    function approvedVocabulary(s) {
      // Reopening the panel clears the local selection. Only a matching
      // running stream can identify the actual vocabulary approved at Start.
      const meta = config?.meta;
      const context =
        s &&
        meta?.running &&
        meta.startedAt === s.started &&
        meta.provider === s.provider &&
        meta.mode === s.mode
          ? meta.contexts?.at(-1)
          : null;
      if (context === approved) return;
      approved = context;
      const hints = context?.terms || [];
      el("approved").hidden = !hints.length;
      if (!hints.length) el("approved").open = false;
      setText(
        el("approved-label"),
        "Approved vocabulary · " + termCount(hints.length),
      );
      setText(el("approved-terms"), hints.join(" | "));
    }
    function paint() {
      const s = active;
      el("strip").hidden = !s && !reason;
      el("controls").hidden = !s;
      const state = s ? "streaming" : reason ? "stopped" : "local";
      if (el("dialog").dataset.state !== state)
        el("dialog").dataset.state = state;
      el("active").classList.toggle(
        "live-attention",
        doc()?.saveStatus === "error" || !!s?.spend?.warning,
      );
      approvedVocabulary(s);
      if (s?.spend) updateTotals(s.spend);
      el("config").disabled = !!s || busy;
      el("stop").hidden = !s;
      el("open").textContent =
        !s &&
        (reason || config?.meta?.provider) &&
        o.active() &&
        doc()?.captureStatus !== "ended"
          ? "Restart audio"
          : "Speech";
      el("dismiss").hidden = !!s;
      const phase =
        s?.phase === "gap"
          ? "Renewing · audio paused"
          : s?.phase === "streaming"
            ? s.partial
              ? "Receiving words"
              : s.latest
                ? "AI words saved"
                : "Streaming · waiting for words"
            : "Connecting";
      const text = s
        ? [
            mode(s.mode),
            vendor(s.provider),
            phase,
            price(s.spend?.used || 0) + " reserved",
            s.spend?.warning ? "Near limit" : "",
            gap ? "Coverage gap" : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : reason
          ? "Audio off · " + reason
          : "Standard · audio off";
      setText(el("status"), text);
      const words = el("words");
      // Finals are already persisted before the worker sets latest. Keep
      // just one transient line so a final isn't echoed above the transcript.
      const interim = s?.partial ? "Interim · " + s.partial : "";
      if (words.textContent !== interim) words.textContent = interim;
      if (words.textContent) words.scrollTop = words.scrollHeight;
      const detail =
        (s || reason ? text : "Cloud audio off") +
        (s
          ? " · Tab audio only" +
            (approved?.terms?.length === 0
              ? " · No vocabulary terms"
              : s.project
                ? " · Vocabulary from “" + s.project + "”"
                : "")
          : "") +
        (doc()?.saveStatus === "error"
          ? " · Save failed"
          : doc()?.captions?.length
            ? " · Transcript " + doc().saveStatus
            : o.active()
              ? " · No words saved yet"
              : "");
      setText(el("active"), detail);
    }
    function configure() {
      const p = provider(),
        m = el("mode").value;
      const local = m === "standard";
      // Keep one control and one set of handlers. In Standard the provider
      // belongs inside account management. Cloud modes show it up front.
      if (local && !el("account").contains(providerField))
        el("connection").before(providerField);
      else if (!local && el("account").contains(providerField))
        el("account").before(providerField);
      const connected = config?.connected?.[p];
      setText(el("connect"), connected ? "Replace key" : "Connect");
      setText(
        el("connected"),
        connected ? vendor(p) + " · key saved" : "Connect " + vendor(p),
      );
      el("test").disabled = el("disconnect").disabled = !connected;
      setText(
        el("mode-help"),
        local
          ? "Save Teams captions on this device. No audio access or account needed."
          : m === "primary"
            ? "Transcribe tab audio even without captions. Review matches and turns marked “Unknown speaker”."
            : "Keep Teams speaker labels and compare AI wording. If audio stops, check that Teams captions are still on.",
      );
      el("approval").hidden = local;
      setText(
        el("data-use"),
        local
          ? ""
          : p === "gemini"
            ? "Gemini API data use varies by billing and region. Check the project’s billing. A saved key doesn’t confirm paid access. Google may use unpaid inputs for product improvement and human review. Don’t send sensitive, personal or confidential content under unpaid terms."
            : "OpenAI doesn’t use API inputs for training by default. Check whether your organization opted in and which retention rules apply.",
      );
      if (local && vocabulary.contains(el("membership")))
        el("project-area").after(el("membership"));
      else if (!local && !vocabulary.contains(el("membership")))
        sourceLabel.after(el("membership"));
      el("paid-row").hidden = p !== "gemini";
      const eligible =
        sid &&
        o.active() &&
        !["paused", "ended"].includes(doc()?.captureStatus);
      const existing = config?.meta?.provider;
      const issue = config?.elsewhere
        ? "Stop the stream in the other meeting first."
        : !eligible
          ? "Start or resume local capture in this Teams call first. Audio needs separate approval."
          : existing && p !== existing
            ? "Choose " +
              vendor(existing) +
              ". Each meeting can use only one speech provider."
            : !connected
              ? "Open Cloud account & spending to connect " + vendor(p) + "."
              : "";
      setText(el("issue"), issue);
      setText(
        el("target"),
        [
          "Share with " + vendor(p),
          doc()?.title || "No meeting",
          "Teams tab " + (o.tab() ?? "unavailable"),
        ].join(" · "),
      );
      const u = config?.usage;
      setText(
        el("price"),
        "About " +
          hourly(p) +
          "/hour\nMinutes reserves " +
          (p === "openai" ? "$0.009" : "$0.012") +
          " per 30 seconds including setup. Actual charges may vary." +
          (u
            ? "\nLimits · $" +
              (u.meetingLimit / 1e6).toFixed(2) +
              " per meeting and $" +
              (u.monthLimit / 1e6).toFixed(2) +
              " per UTC month."
            : ""),
      );
      const selected = project(),
        hints = C.termsFor(selected.terms);
      const needsCheck = !!hints.length && !verified;
      row.hidden = !hints.length;
      const total = hints.length + " of " + termCount(selected.terms.length);
      setText(count, hints.length ? total : "");
      setText(
        check,
        checking ? "Checking…" : verified ? "Hide terms" : "Check terms",
      );
      check.setAttribute("aria-expanded", String(verified));
      const preview = el("terms");
      preview.hidden = needsCheck;
      preview.tabIndex = hints.length ? 0 : -1;
      if (hints.length) {
        const title =
          "Vocabulary from “" + selected.name + "” · " + total + "\n";
        if (preview.textContent !== title + hints.join(" | ")) {
          const sample = document.createElement("strong");
          sample.textContent = hints.slice(0, 3).join(" | ");
          preview.replaceChildren(
            title,
            sample,
            hints.length > 3 ? " | " + hints.slice(3).join(" | ") : "",
          );
        }
      } else setText(preview, "No vocabulary terms will be sent.");
      el("consent").disabled = needsCheck;
      el("start").disabled =
        !!issue ||
        needsCheck ||
        checking ||
        m === "standard" ||
        !el("consent").checked ||
        (p === "gemini" && !el("paid").checked);
      el("compare").disabled = !sid;
      setup();
    }
    // Another panel can edit the vocabulary while this one is open. Compare
    // the chosen project's saved spellings, not an unrelated project revision.
    async function verifyTerms() {
      const selected = project();
      const version = ++checkVersion;
      checking = true;
      notice.textContent = "";
      configure();
      let problem = "";
      try {
        const registry = root.MinutesLiveProjects.validateRegistry(
          await request("projects:get", {}),
        );
        const saved = root.MinutesLiveProjects.snapshot(
          registry.projects.find((p) => p.id === selected.id),
        );
        if (
          saved.id !== selected.id ||
          saved.name !== selected.name ||
          saved.terms.length !== selected.terms.length ||
          saved.terms.some((word, i) => word !== selected.terms[i])
        )
          problem =
            "Vocabulary changed. Open Vocabulary → Manage projects → Reload projects, then choose your list again.";
      } catch {
        problem =
          "Couldn’t verify the saved terms. Check the vault and try again.";
      }
      if (version !== checkVersion || !el("dialog").open) return false;
      checking = false;
      if (problem) {
        resetConsent();
        notice.textContent = problem;
        configure();
        return false;
      }
      return true;
    }
    check.addEventListener("click", async () => {
      if (verified) resetConsent();
      else {
        if (checking || !(await verifyTerms())) return;
        verified = true;
      }
      configure();
      if (verified) {
        el("terms").scrollTop = 0;
        vocabulary.scrollIntoView({ block: "nearest" });
      }
    });
    function updateTotals(u) {
      setText(
        el("totals"),
        "Reserved " +
          price(u.used) +
          " for this meeting · " +
          price(u.total) +
          " this month",
      );
    }
    function updateBudget() {
      const u = config.usage;
      updateTotals(u);
      for (const k of ["meeting", "month"])
        el(k + "-limit").value = String(u[k + "Limit"] / 1e6);
      el("history").replaceChildren();
      for (const entry of u.history) {
        const li = document.createElement("li");
        li.textContent =
          new Date(entry.at).toLocaleString() +
          " · " +
          vendor(entry.service) +
          " · " +
          price(entry.cost);
        el("history").append(li);
      }
    }
    async function sync(edit = false) {
      const seq = ++serial;
      try {
        const data = await request("live:settings", {
          sessionId: sid,
          tabId: o.tab(),
        });
        if (config?.callTag !== data.callTag && seq === serial) resetConsent();
        if (seq !== serial) return;
        config = data;
        active = data.active;
        if (data.meta?.provider && !el("dialog").open && !active) {
          el("provider").value = data.meta.provider;
          if (data.meta.mode) el("mode").value = data.meta.mode;
        }
        o.coverageChanged?.();
        if (!active && data.meta?.running)
          reason = "Connection interrupted · review coverage";
        else if (!active && data.meta?.reason && !reason)
          reason = data.meta.reason;
        gap = gap || !!data.meta?.partialCoverage;
        if (edit || !el("dialog").open) updateBudget();
        configure();
        paint();
      } catch (err) {
        if (seq === serial) feedback(err.message);
      }
    }
    function refresh(delta) {
      const next = doc()?.id ?? null;
      if (sid !== next) {
        clear();
        sid = next;
        if (sid) void sync();
      }
      assistant.refresh(delta);
      if (delta?.documentPatch?.captureStatus === "ended") void sync();
      if (delta?.live) {
        if (delta.live.alternative) remember(delta.live.alternative);
        active = delta.live.active;
        if (delta.live.gap) gap = true;
        reason = delta.live.reason || "";
        if (reason) o.announce("Cloud audio off · " + reason, false, false);
        paint();
      }
      if (
        el("dialog").open &&
        (!delta || delta.capture || delta.documentPatch)
      ) {
        configure();
        paint();
      }
    }
    async function open(skipProjectLoad = false) {
      if (sid !== (doc()?.id ?? null)) refresh();
      const stamp = epoch;
      resetConsent();
      feedback("");
      paint();
      configure();
      el("dialog").showModal();
      if (!projectsReady && skipProjectLoad !== true)
        void projects.load().then((ok) => {
          if (epoch === stamp) projectsReady = ok;
        });
      await sync(true);
    }
    async function run(fn) {
      if (busy) return;
      const stamp = epoch;
      busy = true;
      paint();
      feedback("");
      try {
        await fn(() => epoch === stamp);
        if (epoch === stamp) await sync(true);
      } catch (e) {
        if (epoch === stamp) feedback(e.message || "Connection unavailable.");
      } finally {
        if (epoch === stamp) {
          busy = false;
          paint();
          configure();
        }
      }
    }
    async function permission(p, audio) {
      if (
        !(await root.chrome.permissions.request({
          origins: [C.origins[p]],
          permissions: audio ? ["tabCapture"] : [],
        }))
      )
        throw new Error(
          "Permission declined. Local capture is still available.",
        );
    }
    function bind(id, fn) {
      el(id).addEventListener("click", fn);
    }
    for (const name of ["mode", "provider"])
      setupEl(name).addEventListener("change", () => {
        el(name).value = setupEl(name).value;
        el("key").value = "";
        resetConsent();
        configure();
      });
    setupEl("project").addEventListener("click", () => {
      void open();
      if (source.value && el("mode").value !== "standard") {
        el("project-area").open = false;
        source.focus();
        vocabulary.scrollIntoView({ block: "center" });
        return;
      }
      el("project-area").open = true;
      el("project-area").querySelector("summary").focus();
      el("project-area").scrollIntoView({ block: "start" });
    });
    for (const name of ["open", "status"]) bind(name, open);
    bind("settings", () => {
      void open();
      el("account").open = true;
      el("account").querySelector("summary").focus();
      el("account").scrollIntoView({ block: "center" });
    });
    bind("close", () => close("dialog"));
    el("dialog").addEventListener("close", () => {
      vocabularyVersion++;
      resetConsent();
      el("key").value = "";
      for (const name of [
        "account",
        "connection",
        "budget",
        "project-area",
        "approved",
      ])
        el(name).open = false;
    });
    bind("dismiss", () => {
      reason = "";
      paint();
    });
    function showAssistant() {
      el("assistant-dialog").showModal();
      assistant.open();
    }
    for (const name of ["assist", "analysis"]) bind(name, showAssistant);
    bind("assistant-close", () => close("assistant-dialog"));
    for (const name of ["mode", "provider"])
      el(name).addEventListener("change", () => {
        el("key").value = "";
        resetConsent();
        feedback("");
        configure();
      });
    el("paid").addEventListener("change", configure);
    el("consent").addEventListener("change", async () => {
      if (el("consent").checked && verified && !(await verifyTerms())) return;
      configure();
    });
    for (const name of ["connect", "test", "disconnect"])
      bind(name, () =>
        run(async (current) => {
          const p = provider(),
            key = el("key").value.trim();
          el("key").value = "";
          resetConsent();
          if (name !== "disconnect") await permission(p, false);
          if (!current()) return;
          await request("live:" + name, {
            provider: p,
            ...(name === "connect" ? { key } : {}),
          });
          if (current())
            feedback(
              vendor(p) +
                (name === "disconnect"
                  ? " disconnected."
                  : " connection verified."),
            );
        }),
      );
    bind("limits", () =>
      run(async (current) => {
        const amount = (k) => {
          const f = el(k + "-limit");
          if (!f.value || !f.checkValidity())
            throw new Error("Check both spending limits.");
          return Math.round(f.valueAsNumber * 1e6);
        };
        await request("live:budget", {
          meetingLimit: amount("meeting"),
          monthLimit: amount("month"),
        });
        if (current()) {
          resetConsent();
          feedback("Limits saved.");
        }
      }),
    );
    bind("start", () =>
      run(async (current) => {
        const p = provider(),
          args = {
            sessionId: sid,
            tabId: o.tab(),
            callTag: config?.callTag,
            provider: p,
            mode: el("mode").value,
            terms: terms(),
            consent: el("consent").checked,
            paid: el("paid").checked,
            project: project().name,
          };
        await permission(p, true);
        if (
          !current() ||
          !el("dialog").open ||
          !el("consent").checked ||
          (args.terms.length && (!verified || !(await verifyTerms()))) ||
          args.tabId !== o.tab()
        )
          return;
        resetConsent();
        await request("live:start", args);
        if (current()) close("dialog");
      }),
    );
    for (const suffix of ["", "-dialog"])
      bind("stop" + suffix, async () => {
        const stamp = epoch;
        resetConsent();
        try {
          await request("live:stop", { sessionId: sid });
          if (epoch === stamp) await sync(true);
        } catch {
          if (epoch === stamp)
            o.announce(
              "Stop unconfirmed. End capture from the Teams tab.",
              true,
            );
        }
      });
    async function sources(maxPages) {
      const stamp = epoch;
      const first = await request("live:evidence", { sessionId: sid });
      const parts = [first.rows];
      if (maxPages === Infinity && first.pages > 1000)
        throw new Error(
          "Export too large. Export the local transcript from the meeting instead.",
        );
      for (
        let page = first.page - 1;
        page >= 0 && parts.length < maxPages;
        page--
      ) {
        if (stamp !== epoch) throw new Error("Selection changed.");
        parts.push(
          (await request("live:evidence", { sessionId: sid, page })).rows,
        );
      }
      if (stamp !== epoch) throw new Error("Selection changed.");
      return { rows: parts.reverse().flat(), gaps: first.meta?.gaps || [] };
    }
    const note = (t) => {
      el("review-notice").textContent = t;
    };
    function action(host, label, fn) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "button button-quiet";
      b.textContent = label;
      b.addEventListener("click", async () => {
        const stamp = epoch;
        b.disabled = true;
        try {
          await fn();
        } catch (e) {
          if (epoch === stamp) note(e.message);
        } finally {
          b.disabled = false;
        }
      });
      host.append(b);
    }
    function entry(row, page, turns, resolve, speaker) {
      const host = document.createElement("article");
      host.className = "live-entry";
      el("rows").append(host);
      const turn = turns.length === 1 ? turns[0] : null;
      const current = turn ? resolve(turn) : "";
      line(
        host,
        [
          time(row.startMs),
          mode(row.mode),
          vendor(row.provider),
          row.match,
          row.decision,
        ].join(" · "),
      );
      if (row.original) line(host, "Teams at match · " + row.original);
      line(host, "AI · " + row.text);
      for (const hint of projects.suggest(
        row.original || row.text,
        project().id,
      ))
        line(
          host,
          "Project suggestion · " + hint.term + " → " + hint.replacement,
        );
      if (row.original !== row.text && row.original)
        line(host, C.warning(row.original, row.text), "live-warning");
      if (turn) line(host, "Current · " + speaker(turn) + " · " + current);
      const bar = document.createElement("div");
      bar.className = "live-actions";
      host.append(bar);
      for (const t of turns)
        action(bar, "Go to " + time(t.at), () => jump(t.id));
      const decide = async (decision) => {
        const stamp = epoch;
        const result = await request("live:decision", {
          sessionId: sid,
          page,
          eventId: row.eventId,
          decision,
          expected: row.decision,
          original: current,
        });
        if (stamp !== epoch) return;
        remember({ ...row, decision, page });
        if (result?.document) o.applyDocument(result.document);
        if (stamp === epoch) await compare(page);
      };
      if (row.decision === "pending") {
        if (turn && row.match === "aligned" && turn.text === row.original)
          action(bar, "Accept AI wording", () => decide("accepted"));
        action(bar, "Reject", () => decide("rejected"));
      } else if (["accepted", "rejected"].includes(row.decision)) {
        action(bar, "Undo", () => decide("pending"));
        const p = project();
        if (p.id && row.decision === "accepted") {
          const a = row.original.split(/\s+/),
            b = row.text.split(/\s+/);
          const i = a.findIndex((v, k) => v !== b[k]);
          if (
            i >= 0 &&
            a.length === b.length &&
            a.slice(i + 1).join(" ") === b.slice(i + 1).join(" ") &&
            ![a[i], b[i]].some((v) => /\d/.test(v))
          )
            action(
              bar,
              "Remember " + a[i] + " → " + b[i] + " in " + p.name,
              async () => {
                const stamp = epoch;
                const ok = await projects.remember(a[i], b[i], p.id);
                if (stamp === epoch)
                  note(
                    ok
                      ? "Saved to project."
                      : "Review this term in Vocabulary.",
                  );
              },
            );
        }
      }
    }
    async function compare(page = undefined) {
      const stamp = epoch;
      if (!el("review-dialog").open) el("review-dialog").showModal();
      try {
        const data = await request("live:evidence", { sessionId: sid, page });
        if (stamp !== epoch || !el("review-dialog").open) return;
        review = data;
        el("older").disabled = data.page <= 0;
        el("newer").disabled = data.page + 1 >= data.pages;
        el("page").textContent = data.pages
          ? data.page + 1 + " / " + data.pages
          : "No AI turns";
        el("rows").replaceChildren();
        note(
          (data.meta?.gaps || [])
            .map(
              (g) =>
                time(g.at) +
                (g.until ? " – " + time(g.until) : g.open ? " onward" : "") +
                " · " +
                g.reason,
            )
            .join(" / "),
        );
        if (!data.rows.length) return;
        const d = doc(),
          byId = root.MinutesLiveAnalysis.citedTurns(
            d,
            data.rows.flatMap((row) => row.ids),
          ),
          resolve = S.createTextResolver(d),
          speaker = S.createSpeakerResolver(d);
        for (const row of data.rows) {
          const turns = row.ids.map((id) => byId.get(id)).filter(Boolean);
          entry(row, data.page, turns, resolve, speaker);
        }
      } catch (e) {
        if (stamp === epoch) note(e.message);
      }
    }
    bind("compare", () => compare());
    bind("review-close", () => close("review-dialog"));
    bind("older", () => compare(review.page - 1));
    bind("newer", () => compare(review.page + 1));
    for (const variant of ["original", "reviewed"])
      bind(variant, async () => {
        const stamp = epoch;
        try {
          const d = doc(),
            revision = d.revision;
          const data = await sources(Infinity);
          if (
            stamp !== epoch ||
            doc()?.revision !== revision ||
            !el("review-dialog").open
          )
            throw new Error(
              "Transcript changed. Retry when capture is stable.",
            );
          const original = variant === "original";
          const resolve = original ? (t) => t.text : S.createTextResolver(d);
          const speaker = original
            ? (t) => t.rawSpeakerLabel
            : S.createSpeakerResolver(d);
          const accepted = new Map(
            data.rows
              .filter((r) => r.decision === "accepted")
              .map((r) => [r.captionId, r]),
          );
          const turns = d.captions.map((t) => {
            const text = resolve(t);
            const alternative = accepted.get(t.id);
            return {
              id: t.id,
              at: t.at,
              source: t.sourceTurnId.startsWith("live:")
                ? "Tab transcription"
                : S.isImportedTurn(t)
                  ? "Imported transcript"
                  : "Teams",
              speaker: speaker(t),
              text,
              ...(original
                ? {}
                : {
                    wording:
                      text === t.text
                        ? "Original"
                        : alternative?.text === text
                          ? "Accepted " +
                            vendor(alternative.provider) +
                            " suggestion"
                          : "Reviewed or glossary edit",
                  }),
            };
          });
          o.download(
            JSON.stringify(
              {
                version: 1,
                title: d.title,
                variant,
                turns,
                gaps: data.gaps,
                ...(original
                  ? {
                      alternates: data.rows.map(({ prior: _prior, ...r }) => r),
                    }
                  : {}),
              },
              null,
              2,
            ),
            "minutes-" + variant + ".json",
            "application/json",
          );
          note("Plaintext export requested. Keep it private.");
        } catch (e) {
          if (stamp === epoch) note(e.message);
        }
      });
    root.addEventListener("pagehide", clear);
    return Object.freeze({
      clear,
      refresh,
      sync,
      open,
      project,
      assignmentChanged,
      vocabulary: async (id, alias = "", term = "") => {
        const token = ++vocabularyVersion;
        const shown = open(true);
        const stamp = epoch;
        const ready = () =>
          stamp === epoch && token === vocabularyVersion && el("dialog").open;
        await shown;
        if (!ready()) return;
        el("project-area").open = true;
        el("project-area").querySelector("summary").focus();
        if (projects.unfinished()) {
          feedback(
            "Finish your open vocabulary changes first. Then return to the meeting and try again.",
          );
          return;
        }
        const loaded = await projects.load();
        if (!ready()) return;
        projectsReady = loaded;
        if (!loaded || !projects.select(id)) {
          feedback(
            "Project unavailable. Reopen the workspace to check the project.",
          );
          return;
        }
        if (term && !projects.stageTerm(id, alias, term))
          feedback(
            "Couldn’t prepare the spelling. Review this project’s words first.",
          );
      },
      compare,
      primary: () => active?.mode === "primary" && sid === doc()?.id,
      coverage: () => {
        if (!sid || sid !== doc()?.id || !config?.meta?.provider) return "";
        const m = config.meta;
        const count = m.count || 0;
        const gaps = m.gaps?.length || (gap ? "Some" : 0);
        return (
          count +
          (count === 1 ? " AI final" : " AI finals") +
          " including comparisons · " +
          gaps +
          (gaps === 1 ? " recorded audio gap" : " recorded audio gaps")
        );
      },
      review() {
        showAssistant();
        const on = /** @type {HTMLInputElement|null} */ (
          document.getElementById("analysis-enabled")
        );
        if (on && !on.checked) on.click();
        const filter = /** @type {HTMLSelectElement|null} */ (
          document.getElementById("analysis-scope")
        );
        if (filter) {
          filter.value = "issues";
          filter.dispatchEvent(new Event("change"));
          filter.scrollIntoView({ block: "center" });
        }
      },
      decorate,
      offline() {
        if (active) {
          active = null;
          reason = "Connection lost · verify coverage";
          paint();
        }
      },
    });
  }
  root.MinutesLivePanel = Object.freeze({ mount });
})(/** @type {any} */ (globalThis));
