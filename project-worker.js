/* Private, panel-only project service. Single writer for membership, review
 * receipts and human decisions. File and search scans release the event queue. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity,
    E = root.MinutesProjectEvidence,
    R = root.MinutesMeetingReview,
    S = root.MinutesSession;
  const { check, changed, uuid, fold, latest, citation } = C;
  const { keyOf } = E;
  const viewsKey = "work-views-1";
  const viewsLimit = 8;
  const viewId = (id) => uuid(id) && id[14] === "4" && /[89ab]/.test(id[19]);
  function validateViews(catalog) {
    check(
      C.fields(catalog, ["version", "revision", "views"]) &&
        catalog.version === 1 &&
        Number.isSafeInteger(catalog.revision) &&
        catalog.revision >= 0 &&
        Array.isArray(catalog.views) &&
        catalog.views.length <= viewsLimit,
    );
    const { validViewLabel, validScope } = root.MinutesWorkList;
    const ids = new Set();
    const names = new Set();
    const filters = new Set();
    for (const view of catalog.views) {
      check(
        C.fields(view, ["id", "name", "owner", "exact", "scope"]) &&
          viewId(view.id) &&
          !ids.has(view.id) &&
          validViewLabel(view.name, 60) &&
          (view.owner === "" || validViewLabel(view.owner, 180)) &&
          typeof view.exact === "boolean" &&
          validScope(view.scope) &&
          (view.owner
            ? view.scope !== "unassigned"
            : !view.exact && view.scope !== "all"),
      );
      const name = fold(view.name);
      const filter = JSON.stringify([view.scope, fold(view.owner), view.exact]);
      check(!names.has(name), "Choose a different name for this view.");
      check(!filters.has(filter), "These filters are already saved.");
      ids.add(view.id);
      names.add(name);
      filters.add(filter);
    }
    return catalog;
  }
  function create(deps) {
    const { store, queue, ready, limited } = deps;
    let cycle = new AbortController();
    const archive = root.MinutesProjectArchive.create(deps);
    const directory = async () => E.directory(await store.read("continuity-1"));
    const registry = async () => E.registry(await store.read("projects"));
    const board = async (id) => E.register(await store.read("board:" + id), id);
    const readSlides = async (key) =>
      (await store.read(key + ":slides"))?.items || [];
    const linked = (d, sid) => d.links.find((l) => l.sessionId === sid);
    function pause() {
      check(
        !limited(),
        "Capture needs priority. Return when the backlog clears.",
        "project-busy",
      );
    }
    async function scoped(pid) {
      check(uuid(pid));
      const profile = (await registry()).projects.find((p) => p.id === pid);
      check(profile, "Choose a saved project first.");
      return profile;
    }
    async function load(id, startedAt = undefined) {
      check(
        typeof id === "string" && deps.index().sessionIds.includes(id),
        "Meeting no longer available.",
      );
      const doc = (await deps.load(id, false))?.document;
      changed(doc && (startedAt === undefined || doc.startedAt === startedAt));
      return doc;
    }
    async function member(pid, sid, startedAt = undefined) {
      const d = await directory();
      const l = linked(d, sid);
      changed(
        l &&
          l.projectId === pid &&
          !!pid &&
          (startedAt === undefined || startedAt === l.startedAt),
      );
      const doc = await load(sid, l.startedAt);
      changed(doc.id === sid);
      check(!doc.provenance);
      return { doc, key: await keyOf(sid), link: l, revision: d.revision };
    }
    async function source(pid, ref, requireCurrent = false) {
      const { doc, key } = await member(pid, ref.sessionId, ref.startedAt);
      const { stale, turn, slide } = C.verifySource(
        ref,
        doc,
        await readSlides(key),
      );
      if (requireCurrent) changed(!stale);
      return {
        stale,
        quote: turn ? S.resolvedText(doc, turn) : "",
        original: turn?.text || "",
        at: turn?.at ?? slide?.at,
        speaker: turn ? S.displayName(doc, turn) : "",
        slideTitle: slide?.title || "",
        slideNotes: slide?.notes || "",
      };
    }
    async function state(m) {
      const r = await registry(),
        d = await directory();
      const active = linked(d, m.sessionId);
      const pid = m.projectId ?? (active?.projectId || "");
      const p = r.projects.find((p) => p.id === pid);
      const selected = p ? p.id : "";
      if (m.agendaOnly === true) {
        // A linked note can display the saved reference without receiving
        // the entire board, its action history or unrelated memberships.
        pause();
        changed(
          !!active &&
            uuid(m.projectId) &&
            selected === m.projectId &&
            active.projectId === selected &&
            active.startedAt === m.startedAt &&
            m.directoryRevision === d.revision &&
            m.registryRevision === r.revision &&
            !d.archived.includes(selected) &&
            deps.index().sessionIds.includes(m.sessionId),
        );
        const saved = await board(selected);
        if (!saved?.agenda?.trim()) return { status: "empty" };
        if (!root.MinutesAgendaRules.canAppendAgenda(saved, ""))
          return { status: "review" };
        return { status: "current", agenda: saved.agenda };
      }
      const projects = r.projects.map(({ id, name }) => ({
        id,
        name,
        archived: d.archived.includes(id),
        count: d.links.filter((l) => l.projectId === id).length,
      }));
      const value = {
        projects,
        revision: d.revision,
        registryRevision: r.revision,
        projectId: selected,
        meetingProject: active?.projectId || "",
        links: d.links.filter((l) => l.projectId === selected),
      };
      if (m.compact) return value;
      return {
        ...value,
        board: selected ? await board(selected) : null,
        assignments: d.links,
      };
    }
    // Bulk preview binds the exact source, project, slide, revision and register
    // identities. Only confirmed moves can detach prior project citations.
    async function membership(m, signal) {
      const d = await directory(),
        reg = await registry(),
        pid = m.projectId;
      if (pid)
        check(
          reg.projects.some((p) => p.id === pid) && !d.archived.includes(pid),
          "Choose a current project.",
        );
      check(pid === "" || uuid(pid));
      check(
        C.validZone(m.zone) &&
          Array.isArray(m.meetings) &&
          m.meetings.length &&
          m.meetings.length <= 50 &&
          new Set(m.meetings.map((x) => x.sessionId)).size ===
            m.meetings.length,
        "Choose 1–50 distinct meetings and a valid time zone.",
      );
      const dir = (await store.read("slides-directory-1")) || {
        version: 1,
        entries: {},
      };
      const batch = {},
        changes = [],
        moves = new Map();
      for (const row of m.meetings) {
        const sid = row.sessionId,
          old = linked(d, sid);
        if (m.meetings.length > 1) pause();
        const saved = await deps.meta(sid);
        const doc =
          saved?.captureStatus === "ended"
            ? saved
            : await load(sid, row.startedAt);
        changed(
          doc.id === sid &&
            doc.startedAt === row.startedAt &&
            deps.index().sessionIds.includes(sid),
        );
        check(
          !doc.provenance,
          "Combined archives stay unassigned. Select each original instead.",
        );
        check(!old || old.startedAt === doc.startedAt);
        if (doc.captureStatus !== "ended")
          check(
            !old && pid && m.meetings.length === 1,
            "Finish this meeting before moving it.",
          );
        const base = await keyOf(sid),
          key = base + ":slides";
        const g = await store.read(key),
          a = await store.read(base + ":analysis");
        const entry = dir.entries[key];
        // Save & link is allowed to add only the untouched, unassigned note
        // from this import. A read can also verify a lost success reply.
        const fresh = m.freshNote;
        if (fresh !== undefined)
          changed(
            fresh &&
              pid &&
              m.meetings.length === 1 &&
              reg.revision === fresh.registryRevision &&
              reg.projects.find((p) => p.id === pid)?.name === fresh.name &&
              C.time(fresh.revision) &&
              d.revision === fresh.revision + (old ? 1 : 0) &&
              (!old ||
                (m.type === "project:preview" &&
                  old.projectId === pid &&
                  old.zone === m.zone)) &&
              root.MinutesStorage.validImportOperationId(fresh.operationId) &&
              saved?.internal?.archiveImport?.operationId ===
                fresh.operationId &&
              !saved.internal.archiveImport.retainedSource &&
              S.isManualNote(saved) &&
              saved.saveStatus === "saved" &&
              saved.revision === row.revision &&
              row.revision === 1 &&
              saved.captionCount === 0 &&
              saved.chunkCount === 0 &&
              saved.speakers?.length === 0 &&
              saved.annotations?.length === 0 &&
              saved.corrections?.length === 0 &&
              saved.glossary?.length === 0 &&
              !saved.recoverySnapshots &&
              !saved.captionDelivery &&
              !deps.unsaved(sid) &&
              !entry &&
              g == null &&
              a == null &&
              (await store.read(base)) == null &&
              (await store.read(base + ":review")) == null,
          );
        check(
          !entry || g?.items?.length,
          "The gallery originals are unavailable. Repair the meeting first.",
        );
        changes.push({
          sessionId: sid,
          title: doc.title,
          startedAt: doc.startedAt,
          from: old?.projectId || "",
          to: pid,
          revision: doc.captureStatus === "ended" ? doc.revision : null,
          slides: g?.items.length || 0,
          priorGallery: g?.projectId || "",
          galleryStamp: g ? await E.hash(g) : "",
          priorAnalysis: a?.projectId || "",
          analysisStamp: a?.id || "",
          ...(fresh ? { freshNote: fresh.operationId } : {}),
        });
        if (old && old.projectId !== pid) {
          if (!moves.has(old.projectId)) moves.set(old.projectId, new Set());
          moves.get(old.projectId).add(sid);
        }
        if (old) d.links.splice(d.links.indexOf(old), 1);
        if (pid)
          d.links.push({
            sessionId: sid,
            startedAt: doc.startedAt,
            projectId: pid,
            zone: m.zone,
            assignedAt: Date.now(),
          });
        if (g) {
          g.projectId = pid || null;
          for (const item of g.items) item.projectId = pid || null;
          if (g.items.length)
            dir.entries[key] = {
              sessionId: sid,
              projectId: pid || null,
              startedAt: doc.startedAt,
              title: doc.title,
              bytes: g.items.reduce((n, i) => n + i.bytes, 0),
            };
          batch[key] = g;
          batch["slides-directory-1"] = dir;
        }
        if (a && a.projectId !== (pid || null))
          batch[base + ":analysis"] = {
            ...a,
            projectId: pid || null,
            id: crypto.randomUUID(),
          };
      }
      let detached = 0;
      const refs = [];
      for (const [from, ids] of moves) {
        const prior = await board(from);
        const { board: next, n } = C.unlink(prior, ids);
        refs.push([from, prior.revision, n]);
        detached += n;
        if (n) batch["board:" + from] = next;
      }
      const proof = await E.hash([
        d.revision,
        reg.revision,
        m.zone,
        changes,
        refs,
      ]);
      if (m.type === "project:preview") return { changes, detached, proof };
      changed(proof === m.proof);
      d.revision++;
      batch["continuity-1"] = C.validateDirectory(d);
      E.room(dir);
      await store.write(batch, signal);
      deps.notify(m.changeNotice);
      return m.freshNote ? { changes, detached, proof } : { changes, detached };
    }
    async function reviewTasks(projectId, refs = undefined) {
      const actions = (await board(projectId)).actions
        .filter((i) => !C.isMergedAction(i))
        .map((i) => {
          const { opId, text, owner, due, status, zone } = latest(i);
          return { id: i.id, opId, text, owner, due, status, zone };
        });
      if (refs === undefined) return actions;
      // Each editor may have been built from a different selection. Check
      // every version, including a shared task rebuilt in just one editor.
      check(Array.isArray(refs) && refs.length > 0 && refs.length <= 4000);
      const byId = new Map(actions.map((a) => [a.id, a]));
      return refs.map((ref) => {
        check(uuid(ref?.id) && uuid(ref.opId));
        const action = byId.get(ref.id);
        check(
          action?.opId === ref.opId,
          "A selected register entry changed. Refresh entries and rebuild.",
          "project-tasks-changed",
        );
        return action;
      });
    }
    async function review(m, signal) {
      const doc = await load(m.sessionId, m.startedAt);
      check(
        doc.captureStatus === "ended" && doc.saveStatus === "saved",
        "Finish saving before reviewing this meeting.",
      );
      const key = await keyOf(doc.id);
      const record = await store.read(key + ":review");
      check(!record || R.validate(record, doc), "Saved review needs recovery.");
      const link = linked(await directory(), doc.id);
      if (link) changed(link.startedAt === doc.startedAt);
      const projectId = link?.projectId || "";
      if (m.type === "project:review-tasks") {
        changed(
          projectId &&
            projectId === m.projectId &&
            doc.revision === m.sourceRevision &&
            (record?.revision || 0) === m.expectedRevision,
        );
        return { actions: await reviewTasks(projectId, m.taskRefs) };
      }
      if (m.type === "project:review-check" && m.quoteOnly === true) {
        // This ordered read cannot authorize copy, export or approval. Keep
        // the response separate and never send back any meeting content.
        const quoteCurrent = Boolean(
          record &&
          !record.draft?.approved &&
          doc.startedAt === m.startedAt &&
          doc.revision === m.sourceRevision &&
          projectId === m.projectId &&
          record.revision === m.expectedRevision &&
          typeof m.pending === "boolean" &&
          typeof m.turnId === "string" &&
          R.quoteSource(record, R.context(doc), m.index, m.pending)?.turnId ===
            m.turnId,
        );
        return { quoteCurrent };
      }
      if (m.type === "project:review-check") {
        // Only the worker's current, approved revision can authorize the
        // previewed text. A peer may have withdrawn approval without ever
        // changing the transcript revision. Return no meeting content.
        const current = Boolean(
          record &&
          R.current(record, doc) &&
          doc.revision === m.sourceRevision &&
          projectId === m.projectId &&
          record.revision === m.expectedRevision &&
          record.draft?.approved &&
          !record.draft.stale &&
          record.draft.minutes === m.minutes &&
          record.draft.email === m.email,
        );
        return { current };
      }
      if (m.type === "project:review-save") {
        changed(
          (record?.revision || 0) === m.expectedRevision &&
            m.record?.sourceRevision === doc.revision &&
            (!("projectId" in m) || m.projectId === projectId),
        );
        check(
          R.validate(m.record, doc) && m.record.revision > m.expectedRevision,
          "Review is invalid. Keep your current draft.",
        );
        if (m.taskRefs !== undefined) {
          changed(projectId && projectId === m.projectId);
          await reviewTasks(projectId, m.taskRefs);
        }
        await store.write({ [key + ":review"]: m.record }, signal);
        deps.notify(m.changeNotice);
        return { revision: m.record.revision };
      }
      const slides = (await readSlides(key)).map((i) => ({
        id: i.id,
        title: i.title,
        turnId: i.turnId,
        inBrief: i.brief,
        revision: i.revision,
        notes: i.notes,
      }));
      const actions = projectId ? await reviewTasks(projectId) : [];
      const meta = await store.read(key);
      const alternates = [];
      let alternateBytes = 0;
      for (let n = 0; n < Math.ceil((meta?.count || 0) / E.pageSize); n++) {
        pause();
        signal.throwIfAborted();
        const rows = await store.read(key + ":" + n);
        for (const row of rows)
          for (const turnId of row.ids)
            if (row.text !== row.original) {
              const value = { turnId, text: row.text };
              alternateBytes += C.size(value);
              alternates.push(value);
            }
        check(
          alternateBytes <= 4 * E.mib,
          "Use the paged comparison in Assistant. The alternate wording exceeds the review limit.",
          "project-limit",
        );
      }
      changed(
        ((await directory()).links.find((l) => l.sessionId === doc.id)
          ?.projectId || "") === projectId,
      );
      return {
        record,
        projectId,
        slides,
        alternates,
        actions,
        zone: link?.zone || "",
      };
    }
    async function notes(m, signal) {
      pause();
      check(C.text(m.query, 300) && C.time(m.offset || 0));
      const pid = m.projectId,
        p = await scoped(pid),
        b = await board(pid);
      const revision = await E.hash([p, b.revision]);
      if (m.revision !== undefined) changed(revision === m.revision);
      const query = fold(m.query),
        hits = [],
        from = m.offset || 0;
      let total = 0;
      function add(type, text, at = null, itemId = "", source = "") {
        if (m.kind && m.kind !== type) return;
        const pos = fold(text).indexOf(query);
        if (pos < 0 || total++ < from || hits.length >= 25) return;
        const start = Math.max(0, pos - 70);
        hits.push({
          type,
          text: (start ? "…" : "") + text.slice(start, start + 350),
          at,
          itemId,
          speaker: start && source ? source : "Project record",
        });
      }
      for (const entries of Object.values(p.profiles))
        for (const e of entries)
          add(
            "term",
            [e.word, ...e.variants, e.pronunciation]
              .filter(Boolean)
              .join(" · "),
          );
      if (b.agenda)
        add("note", "Saved agenda · " + b.agenda, null, "", "Saved agenda");
      for (const a of b.agendaHistory)
        if (a.text)
          add("note", "Earlier agenda · " + a.text, a.at, "", "Earlier agenda");
      for (const kind of ["actions", "decisions"])
        for (const i of b[kind])
          for (const e of i.events)
            if (!e.source)
              add(
                kind,
                [
                  e.text,
                  e.status,
                  e.owner,
                  e.due,
                  e.rawDue,
                  e.note,
                  C.day(e.at, e.zone),
                ].join(" "),
                e.at,
                i.id,
              );
      signal.throwIfAborted();
      return {
        hits,
        total,
        revision,
        next: total > from + hits.length ? from + hits.length : null,
      };
    }
    const includesRegister = (kind) =>
      !kind || kind === "actions" || kind === "decisions";
    const includesSlides = (kind) => includesRegister(kind) || kind === "slide";
    const slideVersion = (slides, projectId, sessionId) =>
      E.hash(
        slides
          .filter((i) => i.projectId === projectId && i.sessionId === sessionId)
          .map(({ id, revision }) => [id, revision]),
      );
    function suggestionGuard(signal) {
      signal.throwIfAborted();
      pause();
      // The active-tab index can retain an ended, durably saved meeting.
      // Consult only in-memory capture state. Never load those other meetings.
      check(
        !Object.values(deps.index().activeByTab).some((id) => deps.unsaved(id)),
        "Finish capture and wait for saves before suggesting topics.",
        "project-busy",
      );
    }
    // One explicitly selected original per request. Fetch up to three
    // caption chunks together, within the same aggregate byte budget.
    async function suggestTopics(m, signal) {
      const { projectId, sessionId, startedAt, revision } = m;
      check(
        uuid(projectId) &&
          C.text(sessionId, 512, true) &&
          C.time(startedAt) &&
          C.time(revision) &&
          m.kind === "remark",
      );
      suggestionGuard(signal);
      const d = await directory();
      const link = linked(d, sessionId);
      changed(
        link?.projectId === projectId &&
          link.startedAt === startedAt &&
          deps.index().sessionIds.includes(sessionId),
      );
      const meta = await deps.meta(sessionId);
      changed(
        meta?.id === sessionId &&
          meta.startedAt === startedAt &&
          meta.revision === revision &&
          !deps.unsaved(sessionId),
      );
      E.closed(meta, "project-unavailable");
      check(
        !Object.hasOwn(meta, "captions") &&
          C.time(meta.captionCount) &&
          meta.chunkCount === Math.ceil(meta.captionCount / deps.chunkSize),
      );
      const limit = C.topicLimits;
      function withinBudget(ok) {
        check(
          ok,
          "This transcript exceeds the suggestion limit.",
          "project-limit",
        );
      }
      withinBudget(
        C.size(meta) <= 2 * E.mib &&
          (meta.glossary || []).length <= 128 &&
          (meta.glossary || []).every(
            (g) => C.text(g.term, 128, true) && C.text(g.replacement, 128),
          ),
      );
      suggestionGuard(signal);
      const size = deps.chunkSize;
      const positions = C.topicPositions(meta.captionCount, size);
      const chunk = (n) => Math.floor(n / size);
      const key = (n) => root.MinutesStorage.chunkKey(sessionId, n);
      const indices = [...new Set(positions.map(chunk))];
      const data = indices.length ? await deps.area.get(indices.map(key)) : {};
      const turns = [];
      let bytes = 0;
      for (const index of indices) {
        const rows = data[key(index)];
        check(
          Array.isArray(rows) &&
            rows.length === Math.min(meta.captionCount - index * size, size),
        );
        bytes += C.size(rows);
        withinBudget(bytes <= E.mib);
        turns.push(...rows);
      }
      check(
        S.inspectV2Document(meta, turns, {
          stored: true,
          validateOnly: true,
          // Unsampled chunks can have note and correction targets of their own.
          metadataOnly: meta.captionCount > turns.length,
        }).ok,
      );
      suggestionGuard(signal);
      const resolve = S.createTextResolver(meta);
      const corrections = new Map(
        (meta.corrections || []).map((c) => [c.turnId, c.text]),
      );
      const turnAt = (i) => data[key(chunk(i))][i % size];
      const lines = [],
        order = [];
      let rawLeft = limit.characters,
        left = limit.characters;
      for (const position of positions) {
        const turn = turnAt(position);
        const raw = corrections.get(turn.id) ?? turn.text;
        if (raw.length > limit.perTurn || raw.length > rawLeft) continue;
        rawLeft -= raw.length;
        const line = resolve(turn);
        if (line.length > left || !C.text(line, limit.perTurn, true)) continue;
        left -= line.length;
        lines.push(line);
        order.push(position);
      }
      const sample = C.topicSample(lines, order);
      // Multiple phrases can point into the same reviewed turn. Send it
      // once, and only when it supplies a first sampled occurrence.
      const sources = [],
        offsets = new Map();
      for (const hit of sample.hits) {
        const n = hit[0];
        if (!offsets.has(n)) {
          const position = order[n];
          const turn = turnAt(position);
          offsets.set(n, sources.length);
          sources.push({
            position,
            at: turn.at,
            turnId: turn.id,
            reviewed: lines[n] !== turn.text,
            text: lines[n],
          });
        }
        hit[0] = offsets.get(n);
      }
      changed(
        (await directory()).revision === d.revision &&
          (await deps.meta(sessionId))?.revision === revision,
      );
      suggestionGuard(signal);
      return {
        projectId,
        sessionId,
        startedAt,
        revision,
        total: meta.captionCount,
        gaps: !!(
          S.interruptionCount(meta) || meta.captionDelivery?.unconfirmedCount
        ),
        sources,
        ...sample,
      };
    }
    // A comparison spans several reads. Recheck only the exact originals on
    // the visible page before showing them together or reusing saved excerpts.
    // Nothing from the source documents is returned by this check.
    async function checkSearch(m, signal) {
      const refs = m.meetings;
      check(
        uuid(m.projectId) &&
          Array.isArray(refs) &&
          refs.length > 0 &&
          refs.length <= 12,
      );
      pause();
      if (m.suggestions === true) suggestionGuard(signal);
      const d = await directory();
      let boardRevision;
      for (const ref of refs) {
        signal.throwIfAborted();
        pause();
        check(
          C.text(ref?.sessionId, 512, true) &&
            C.time(ref.startedAt) &&
            C.time(ref.revision),
        );
        const link = linked(d, ref.sessionId);
        changed(
          link?.projectId === m.projectId && link.startedAt === ref.startedAt,
        );
        const meta = await deps.meta(ref.sessionId);
        changed(
          meta?.id === link.sessionId &&
            meta.startedAt === link.startedAt &&
            meta.revision === ref.revision &&
            meta.captureStatus === "ended" &&
            meta.saveStatus === "saved" &&
            !deps.unsaved(link.sessionId),
        );
        if (includesRegister(m.kind)) {
          boardRevision ??= (await board(m.projectId)).revision;
          changed(boardRevision === ref.boardRevision);
        }
        if (includesSlides(m.kind) || m.kind === "review") {
          const key = await keyOf(link.sessionId);
          if (includesSlides(m.kind))
            changed(
              ref.slideVersion ===
                (await slideVersion(
                  await readSlides(key),
                  m.projectId,
                  link.sessionId,
                )),
            );
          if (!m.kind || m.kind === "review")
            changed(
              ref.reviewRevision ===
                ((await store.read(key + ":review"))?.revision ?? null),
            );
        }
      }
      changed((await directory()).revision === d.revision);
      if (m.suggestions === true) suggestionGuard(signal);
      return { current: true };
    }
    async function browse(m, signal) {
      pause();
      const pid = m.projectId;
      const comparing = m.type === "project:search" && m.comparison === true;
      if (comparing) check(C.time(m.startedAt) && C.time(m.revision));
      const { doc, link, key, revision } = await member(
        pid,
        m.sessionId,
        m.startedAt,
      );
      // An unfinished member is unavailable for this scan. Only a real
      // capture backlog should stop the search through older meetings.
      E.closed(doc, "project-unavailable");
      if (m.revision !== undefined) changed(m.revision === doc.revision);
      const record =
        m.type === "project:prepare" || !m.kind || m.kind === "review"
          ? await store.read(key + ":review")
          : null;
      const approved = R.approved(record, doc);
      if (m.type === "project:prepare") {
        return {
          questions: approved
            .filter((t) => t.kind === "question")
            .map((t) => ({ text: t.text, source: citation(doc, t.turnId) })),
          revision: doc.revision,
          stale: !!record && record.sourceRevision !== doc.revision,
          unavailable: !record,
        };
      }
      check(C.text(m.query, 300) && C.time(m.offset || 0));
      const hits = [],
        from = m.offset || 0,
        query = fold(m.query);
      // Local question matching uses only concrete words and returns passages.
      // Numeric searches preserve the entire query including decimal separators.
      const tokens = [...C.words(query)].filter(
        (t) => !["change", "changed", "agreed", "about", "were"].includes(t),
      );
      const phrase = m.transcriptPhrase === true;
      if (phrase) check(comparing && m.kind === "remark" && query.length > 0);
      const strict = /[0-9]/.test(query);
      let total = 0;
      let oldLinks = false;
      const stamp = C.day(doc.startedAt, link.zone);
      const speaker = S.createSpeakerResolver(doc);
      const add = (
        type,
        value,
        turn = null,
        slide = null,
        extra = "",
        sourceRef = null,
      ) => {
        if (m.kind && type !== m.kind) return;
        // A topic cell represents words actually present in the reviewed
        // transcript. Never fill a gap with a date, speaker or token fallback.
        const all = phrase
          ? fold(value)
          : fold([value, extra, stamp].join(" "));
        if (
          query &&
          !all.includes(query) &&
          (phrase ||
            strict ||
            !tokens.length ||
            !tokens.every((t) => all.includes(t)))
        )
          return;
        if (total++ < from || hits.length >= 25) return;
        const at = turn?.at || slide?.at || doc.startedAt;
        let pos = Math.max(0, fold(value).indexOf(query) - 70);
        if (phrase && value.length > 350) {
          // Normalized offsets are not original offsets (tabs, ligatures).
          // Locate only the visible match, without building character maps
          // for every turn of a long meeting.
          const index = all.indexOf(query);
          let lo = 0,
            hi = value.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (fold(value.slice(0, mid)).length > index) hi = mid;
            else lo = mid + 1;
          }
          pos = Math.max(0, lo - 1 - Math.min(70, 350 - query.length));
          if (
            pos &&
            value.charCodeAt(pos) >= 0xdc00 &&
            value.charCodeAt(pos) <= 0xdfff
          )
            pos--;
        }
        const end = pos + 350;
        const split =
          value.charCodeAt(end) >= 0xdc00 && value.charCodeAt(end) <= 0xdfff;
        hits.push({
          type,
          text: (pos ? "…" : "") + value.slice(pos, split ? end - 1 : end),
          ...(phrase && turn?.text !== value ? { reviewed: true } : {}),
          ...(comparing && (pos || value.length > 350)
            ? { clipped: true }
            : {}),
          speaker: turn ? speaker(turn) : "",
          at,
          source:
            sourceRef ||
            (turn || slide ? citation(doc, turn?.id, slide) : null),
        });
      };
      const turns = new Map();
      const resolveText =
        !m.kind || m.kind === "remark" ? S.createTextResolver(doc) : null;
      for (let i = 0; i < doc.captions.length; i++) {
        if (i && i % 400 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          pause();
          signal.throwIfAborted();
        }
        const t = doc.captions[i];
        turns.set(t.id, t);
        if (!resolveText) continue;
        const v = resolveText(t);
        add(
          "remark",
          phrase || t.text === v ? v : t.text + " → " + v,
          t,
          null,
          phrase ? "" : speaker(t) + " " + t.rawSpeakerLabel,
        );
      }
      for (const n of doc.annotations)
        add("note", n.text, turns.get(n.turnIds[0]));
      if (doc.meetingBrief?.overview) add("note", doc.meetingBrief.overview);
      for (const g of doc.glossary) add("term", g.term + " → " + g.replacement);
      for (const t of approved)
        add("review", t.kind + " · " + t.text, turns.get(t.turnId));
      const slides =
        !m.kind || m.kind === "slide" || (comparing && includesRegister(m.kind))
          ? await readSlides(key)
          : [];
      for (const i of slides)
        if (i.projectId === pid && i.sessionId === doc.id)
          add("slide", [i.title, i.notes].join(" "), turns.get(i.turnId), i);
      let boardRevision;
      if (includesRegister(m.kind)) {
        const b = await board(pid);
        boardRevision = b.revision;
        for (const k of ["actions", "decisions"])
          for (const i of b[k])
            for (const e of i.events)
              if (
                e.source?.sessionId === doc.id &&
                e.source.startedAt === doc.startedAt
              ) {
                if (
                  comparing &&
                  (e.source.sourceRevision !== doc.revision ||
                    (e.source.slideId &&
                      !slides.some(
                        (s) =>
                          s.id === e.source.slideId &&
                          s.revision === e.source.slideRevision &&
                          s.projectId === pid &&
                          s.sessionId === doc.id,
                      )))
                ) {
                  if (!m.kind || m.kind === k) oldLinks = true;
                  continue;
                }
                add(
                  k,
                  [e.text, e.owner, e.due, e.status, e.note].join(" "),
                  turns.get(e.source.turnId),
                  null,
                  "",
                  e.source,
                );
              }
      }
      changed(
        (await directory()).revision === revision &&
          (await deps.meta(doc.id))?.revision === doc.revision,
      );
      return {
        hits,
        total,
        next: total > from + hits.length ? from + hits.length : null,
        revision: doc.revision,
        scanned: turns.size,
        ...(comparing
          ? {
              projectId: pid,
              sessionId: doc.id,
              startedAt: doc.startedAt,
              boardRevision,
              reviewRevision: record?.revision ?? null,
              slideVersion: includesSlides(m.kind)
                ? await slideVersion(slides, pid, doc.id)
                : null,
              warnings: [
                !turns.size && "No saved transcript",
                S.interruptionCount(doc) && "Capture gaps",
                doc.captionDelivery?.unconfirmedCount && "Unconfirmed captions",
                doc.recoverySnapshots?.length && "Recovered snapshot",
                !doc.captureHealth?.timeline?.length &&
                  "Capture history unavailable",
                oldLinks && "Outdated citations omitted",
                record &&
                  record.sourceRevision !== doc.revision &&
                  "Outdated review omitted",
              ].filter(Boolean),
            }
          : {}),
      };
    }

    // Only an explicit panel request opens this private record. Keep reads
    // and edits ordered, independent of project records and change notices.
    async function workViews(m, sender, signal) {
      const edit = m.type === "project:views-edit";
      check(
        edit
          ? C.fields(m, ["type", "version", "revision", "change"]) &&
              Number.isSafeInteger(m.revision) &&
              m.revision >= 0
          : C.fields(m, ["type", "version"]),
      );
      signal.throwIfAborted();
      pause();
      const saved = await store.read(viewsKey);
      signal.throwIfAborted();
      changed(await deps.alive(sender));
      signal.throwIfAborted();
      pause();
      const current = validateViews(
        saved ?? { version: 1, revision: 0, views: [] },
      );
      if (!edit) return current;
      changed(m.revision === current.revision);
      const { change } = m;
      let views;
      if (change?.type === "save") {
        check(C.fields(change, ["type", "view"]));
        check(
          current.views.length < viewsLimit,
          "Remove a saved view before adding another.",
          "project-limit",
        );
        views = [...current.views, change.view];
      } else {
        check(
          C.fields(change, ["type", "id"]) &&
            change.type === "remove" &&
            viewId(change.id),
        );
        views = current.views.filter((view) => view.id !== change.id);
        changed(views.length < current.views.length);
      }
      // Keep an empty catalog so an old panel cannot reuse revision zero.
      const next = validateViews({
        version: 1,
        revision: m.revision + 1,
        views,
      });
      await store.write({ [viewsKey]: next }, signal);
      signal.throwIfAborted();
      changed(await deps.alive(sender));
      return next;
    }
    async function mutate(m, signal) {
      const pid = m.projectId;
      if (/^project:(create|rename)$/.test(m.type)) {
        const r = await registry();
        const p =
          m.type === "project:create"
            ? { id: crypto.randomUUID(), enabled: [], profiles: {} }
            : r.projects.find((v) => v.id === pid);
        changed(
          p &&
            (m.registryRevision === undefined ||
              m.registryRevision === r.revision),
        );
        p.name = m.name.trim();
        if (m.type === "project:create") r.projects.push(p);
        r.revision++;
        await store.write({ projects: E.registry(r) }, signal);
        deps.notify(m.changeNotice);
        return { projectId: p.id };
      }
      if (m.type === "project:assign" || m.type === "project:preview")
        return deps.slides(() => membership(m, signal));
      if (m.type === "project:review-save") return review(m, signal);
      const project = await scoped(pid);
      if (m.expectedProjectName !== undefined)
        changed(m.expectedProjectName === project.name);
      const d = await directory();
      if (m.type === "project:archive") {
        changed(d.revision === m.expectedRevision);
        d.archived = d.archived.filter((id) => id !== pid);
        if (m.archived) d.archived.push(pid);
        d.revision++;
        await store.write({ "continuity-1": C.validateDirectory(d) }, signal);
        deps.notify(m.changeNotice);
        return {};
      }
      check(
        !d.archived.includes(pid),
        "Unarchive this project before editing it.",
      );
      const old = await board(pid);
      if (m.type === "project:change" && m.input?.value?.source)
        await source(pid, m.input.value.source, true);
      check(m.type === "project:agenda" || m.type === "project:change");
      const next =
        m.type === "project:agenda"
          ? C.saveAgenda(old, m)
          : C.change(old, m.input);
      await store.write({ ["board:" + pid]: next }, signal);
      deps.notify(m.changeNotice);
      return { board: next };
    }
    async function handle(m, sender) {
      const signal = cycle.signal;
      check(
        deps.isPanel(sender) &&
          sender.frameId === 0 &&
          sender.documentLifecycle === "active" &&
          sender.webClientId &&
          (await deps.alive(sender)) &&
          m.version === S.PROTOCOL_VERSION,
      );
      signal.throwIfAborted();
      await ready();
      signal.throwIfAborted();
      const read = async () => {
        switch (m.type) {
          case "project:work":
            return root.MinutesWorkList.read(m, {
              registry,
              directory,
              board,
              pause,
              signal,
            });
          case "project:state":
            return state(m);
          case "project:source":
            return source(m.projectId, m.source);
          case "project:review-get":
            return review(m, signal);
          case "project:review-tasks":
          case "project:review-check":
            // Order these reads with register edits and saved approvals.
            return queue(async () => {
              signal.throwIfAborted();
              await ready();
              changed(await deps.alive(sender));
              return review(m, signal);
            });
          case "project:search-notes":
            return notes(m, signal);
          case "project:search-check":
            return checkSearch(m, signal);
          case "project:search-suggest":
            return suggestTopics(m, signal);
          case "project:prepare":
          case "project:search":
            return browse(m, signal);
          case "project:freshness":
            pause();
            await scoped(m.projectId);
            return archive.freshness(m.projectId);
        }
        if (
          /^project:(plan|read|finish|stage|put|check|publish|discard|verified)$/.test(
            m.type,
          )
        )
          return archive.handle(m, sender);
        return queue(async () => {
          await ready();
          signal.throwIfAborted();
          changed(await deps.alive(sender));
          if (m.type === "project:views-get" || m.type === "project:views-edit")
            return workViews(m, sender, signal);
          if (m.type === "project:change" || m.type === "project:agenda")
            return deps.slides(() => mutate(m, signal));
          return mutate(m, signal);
        });
      };
      const result = await read();
      signal.throwIfAborted();
      return result;
    }
    async function protect(next) {
      const d = await directory(),
        r = await registry();
      E.registry(next);
      for (const p of r.projects) {
        if (next.projects.some((v) => v.id === p.id)) continue;
        check(
          !d.links.some((l) => l.projectId === p.id) &&
            !d.archived.includes(p.id) &&
            !(await store.read("board:" + p.id)),
          "This project has records. Archive it from the project workspace.",
        );
      }
    }
    async function erase(sid) {
      const d = await directory(),
        l = linked(d, sid);
      const { batch, names } = await deps.forgetting(sid);
      names.push((await keyOf(sid)) + ":review");
      if (l) {
        const result = C.unlink(await board(l.projectId), new Set([sid]));
        if (result.n) batch["board:" + l.projectId] = result.board;
        d.links.splice(d.links.indexOf(l), 1);
        d.revision++;
        batch["continuity-1"] = d;
      }
      return { batch, names };
    }
    async function detachSlide(sid, slideId, batch) {
      check(uuid(slideId));
      const l = linked(await directory(), sid);
      if (!l) return;
      const result = C.unlink(
        await board(l.projectId),
        new Set([sid]),
        slideId,
      );
      if (result.n) batch["board:" + l.projectId] = result.board;
    }
    return {
      handle,
      protect,
      erase,
      detachSlide,
      association: async (sid) =>
        linked(await directory(), sid)?.projectId || "",
      invalidate() {
        cycle.abort();
        cycle = new AbortController();
        archive.invalidate();
      },
    };
  }
  root.MinutesProjectWorker = Object.freeze({ create });
})(/** @type {any} */ (globalThis));
