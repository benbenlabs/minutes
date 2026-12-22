/* One authenticated project. Both file verification and local inventory use
 * this same grammar, walking the expected graph, never trusting file paths. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity,
    E = root.MinutesProjectEvidence,
    B = root.MinutesStorage;
  const { changed, check, fields, time, uuid, fold } = C;
  const { hash, keyOf, mib, describe, pageSize } = E;
  const file = root.MinutesProjectFile;
  const digest = ({ projectId, name, meetings, counts, records }) =>
    hash([
      projectId,
      name,
      meetings.map((m) => [m.id, m.startedAt, m.title]),
      Object.entries(counts).sort(),
      records.map((r) => [r.id, r.kind, r.bytes, r.digest]),
    ]);
  const inspect = (m) => {
    file.inspect(m);
    check(
      uuid(m.projectId) && m.records.every((r) => r.bytes <= 8 * mib),
      "Unsupported project record size or identity.",
      "project-limit",
    );
  };
  function create(deps) {
    const { store, area, io, index, ready, queue } = deps;
    const jobs = new Map();
    const directory = async () => E.directory(await store.read("continuity-1"));
    const registry = async () => E.registry(await store.read("projects"));
    const slides = async () =>
      (await store.read("slides-directory-1")) || { version: 1, entries: {} };
    async function header(pid) {
      const profile = (await registry()).projects.find((p) => p.id === pid);
      check(profile, "Choose a saved project.", "project-unavailable");
      const d = await directory();
      return {
        profile,
        links: d.links.filter((l) => l.projectId === pid),
        archived: d.archived.includes(pid),
      };
    }
    async function read(ref, pid) {
      const [type, key] = ref;
      if (type === "project") return header(pid);
      if (type === "board")
        return E.register(await store.read("board:" + pid), pid);
      if (type === "meeting" || type === "turns") {
        const v = (await area.get(key))[key];
        if (type === "meeting" && v) {
          if (v.internal?.captureOrigin)
            v.captureOrigin = v.internal.captureOrigin;
          delete v.internal;
        }
        return v;
      }
      const v = await store.read(key);
      if (!v) return null;
      if (type === "gallery") return E.portable(v);
      return type === "image" ? { image: v } : v;
    }
    async function guard(job, committed = false) {
      if (!committed) {
        job.ctrl.signal.throwIfAborted();
        check(
          !deps.limited(),
          "Capture needs priority. Wait for saves and try again.",
          "project-busy",
        );
        changed(await deps.alive(job.sender));
      }
      await ready();
    }
    async function scope(pid) {
      const stamps = await io.stamps(),
        headerValue = await header(pid);
      const names = new Set([io.liveName("board:" + pid)]);
      const gallery = await slides();
      const linked = new Map(
        headerValue.links.map((l) => [l.sessionId, l.startedAt]),
      );
      const entries = Object.entries(gallery.entries).filter(
        ([, e]) => e.projectId === pid || linked.has(e.sessionId),
      );
      for (const [k, e] of entries) {
        check(
          e.projectId === pid &&
            linked.get(e.sessionId) === e.startedAt &&
            k === (await keyOf(e.sessionId)) + ":slides",
          "Resolve orphaned slides in Membership before backing up.",
        );
      }
      const prefixes = new Set();
      const all = new Set(index().sessionIds);
      for (const id of linked.keys()) {
        check(all.has(id), "Repair the missing meeting in Membership.");
        names.add(B.metadataKey(id));
        prefixes.add(io.liveName(await keyOf(id)));
      }
      const rows = [...stamps].filter(([k]) => {
        if (names.has(k)) return true;
        if (k.startsWith(B.PREFIX + "captions:"))
          return linked.has(
            k.slice((B.PREFIX + "captions:").length, k.lastIndexOf(":")),
          );
        return prefixes.has(
          k.slice(0, io.liveName("m-" + "0".repeat(64)).length),
        );
      });
      rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return {
        fingerprint: await hash([headerValue, entries, rows]),
        rows: new Set(rows.map(([name]) => name)),
        gallery,
      };
    }
    // A reader may hold one editable meeting and a single decoded slide.
    // Only record descriptors and opaque names survive between page requests.
    async function walk(job, pid, input = null, out = null, committed = false) {
      const initial = input ? null : await scope(pid);
      const seen = new Set(),
        refs = [],
        records = [],
        expected = [],
        meetings = [],
        allSlides = new Set();
      const counts = {
        meetings: 0,
        actions: 0,
        decisions: 0,
        slides: 0,
        reviews: 0,
      };
      const sidMap = new Map(),
        slideMap = new Map();
      let bytes = 0,
        remapped = 0,
        slideBytes = 0;
      async function take(id, kind, key = "", optional = false) {
        const n = records.length;
        const ref = [kind, key];
        const spec = input?.records[n];
        if (input && optional && spec?.id !== id) return null;
        if (input) check(spec?.id === id && spec?.kind === kind);
        const value = input ? await job.tx.read(n) : await read(ref, pid);
        if (value == null && optional && !input) return null;
        check(
          value !== null && typeof value === "object",
          "A meeting record or slide original is missing. Repair the project before backup.",
        );
        const r = await describe(id, kind, value);
        if (spec) check(r.bytes === spec.bytes && r.digest === spec.digest);
        if (!input && key)
          seen.add(
            kind === "turns" || kind === "meeting" ? key : io.liveName(key),
          );
        if (kind === "board") seen.add(io.liveName("board:" + pid));
        refs.push(ref);
        records.push(r);
        bytes += r.bytes;
        check(
          records.length <= 20000 && bytes <= 768 * mib,
          "This project exceeds the file capacity.",
          "project-limit",
        );
        if (records.length % 8 === 0) await guard(job, committed);
        return value;
      }
      const h = await take("project", "project");
      check(
        fields(h, ["profile", "links", "archived"]) &&
          typeof h.archived === "boolean" &&
          h.profile?.id === pid,
      );
      E.registry({ version: 1, revision: 0, projects: [h.profile] });
      E.directory({ ...C.directory(), links: h.links });
      for (const l of h.links) {
        check(l.projectId === pid);
        sidMap.set(
          l.sessionId,
          // Destinations must be known before remapping earlier references.
          // Preserve the note namespace. Display still requires an ended
          // document with no transcript turns.
          out?.copy
            ? (l.sessionId.startsWith("note-") ? "note-" : "meeting-") +
                crypto.randomUUID()
            : l.sessionId,
        );
      }
      const b = E.register(await take("register", "board"), pid);
      const evidence = new Map();
      for (const kind of ["actions", "decisions"]) {
        counts[kind] = b[kind].length;
        for (const item of b[kind])
          for (const { source } of item.events) {
            if (!source) continue;
            check(
              sidMap.has(source.sessionId),
              "An item cites a meeting outside this project. Repair the reference first.",
            );
            if (!evidence.has(source.sessionId))
              evidence.set(source.sessionId, []);
            evidence.get(source.sessionId).push(source);
          }
      }
      for (const l of h.links) {
        await guard(job, committed);
        const sid = l.sessionId,
          base = await keyOf(sid),
          id = "m" + counts.meetings++;
        const dest = sidMap.get(sid),
          dk = await keyOf(dest);
        const meta = await take(id, "meeting", B.metadataKey(sid));
        check(
          !Object.hasOwn(meta, "internal") &&
            !Object.hasOwn(meta, "captions") &&
            meta.id === sid &&
            meta.startedAt === l.startedAt &&
            time(meta.chunkCount) &&
            time(meta.captionCount) &&
            meta.chunkCount === Math.ceil(meta.captionCount / deps.chunkSize),
        );
        if ("captureOrigin" in meta) {
          const o = meta.captureOrigin;
          check(
            fields(o, ["version", "policy", "at", "captions"]) &&
              o.version === 1 &&
              ["auto", "explicit"].includes(o.policy) &&
              time(o.at) &&
              typeof o.captions === "boolean",
          );
        }
        E.closed(meta);
        if (!input) changed(!deps.unsaved(sid));
        meetings.push({
          id: sid,
          title: meta.title,
          startedAt: meta.startedAt,
        });
        const captions = [];
        let docBytes = C.size(meta);
        if (out) {
          const next = { ...meta, id: dest };
          // Recovery snapshot source IDs are provenance, not live cross-links.
          if (next.recoverySnapshots)
            next.recoverySnapshots = next.recoverySnapshots.map((r) => ({
              ...r,
              sourceSessionId:
                sidMap.get(r.sourceSessionId) || r.sourceSessionId,
            }));
          expected[records.length - 1] = await hash(next);
          const internal = {
            captureAllowed: false,
            ...(next.captureOrigin
              ? { captureOrigin: next.captureOrigin }
              : {}),
          };
          delete next.captureOrigin;
          await job.tx.public(B.metadataKey(dest), { ...next, internal });
        }
        for (let n = 0; n < meta.chunkCount; n++) {
          const turns = await take(id + "/t" + n, "turns", B.chunkKey(sid, n));
          check(
            Array.isArray(turns) &&
              turns.length ===
                Math.min(deps.chunkSize, meta.captionCount - captions.length),
          );
          captions.push(...turns);
          docBytes += records.at(-1).bytes;
          check(
            docBytes <= 32 * mib,
            "A meeting exceeds the 32 MiB editable limit.",
            "project-limit",
          );
          if (out) await job.tx.public(B.chunkKey(dest, n), turns);
        }
        delete meta.captureOrigin;
        const doc = root.MinutesSession.hydrateDocument(meta, captions, {
          stored: true,
        });
        check(doc && doc.captions.length === meta.captionCount);
        const turns = new Set(captions.map((t) => t.id));
        const review = await take(
          id + "/review",
          "review",
          base + ":review",
          true,
        );
        if (review) {
          check(root.MinutesMeetingReview.validate(review, doc));
          counts.reviews++;
          if (out) {
            const next = root.MinutesMeetingReview.remap(
              review,
              dest,
              new Map(),
            );
            expected[records.length - 1] = await hash(next);
            await job.tx.private(dk + ":review", next);
          }
        }
        const history = await take(
          id + "/analysis",
          "analysis",
          base + ":analysis",
          true,
        );
        if (history) {
          E.analysis(history, doc, pid, turns);
          if (out) {
            history.sessionId = dest;
            if (history.projectId) history.projectId = out.pid;
            for (const r of history.revisions)
              for (const e of r.edits)
                if (e.applied) e.applied.sessionId = dest;
            expected[records.length - 1] = await hash(history);
            await job.tx.private(dk + ":analysis", history);
          }
        }
        const speech = await take(id + "/speech", "speech", base, true);
        if (speech) {
          E.speech(speech, doc);
          if (out) await job.tx.private(dk, speech);
          for (let n = 0; n < Math.ceil(speech.count / pageSize); n++) {
            const rows = await take(
              id + "/speech/" + n,
              "comparison",
              base + ":" + n,
            );
            E.comparison(rows, speech, turns, n);
            if (out) await job.tx.private(dk + ":" + n, rows);
          }
        }
        const g = await take(
          id + "/gallery",
          "gallery",
          base + ":slides",
          true,
        );
        const catalog = initial?.gallery.entries[base + ":slides"];
        if (initial)
          check(
            !!catalog === !!g?.items.length,
            "The slide index needs repair.",
          );
        for (const source of evidence.get(sid) || [])
          C.verifySource(source, doc, g?.items || []);
        if (!g) continue;
        const gi = records.length - 1;
        slideBytes += E.gallery(g, doc, pid, turns);
        check(slideBytes <= 384 * mib);
        const map = new Map();
        slideMap.set(sid, map);
        let total = 0;
        for (const item of g.items) {
          check(!allSlides.has(item.id));
          allSlides.add(item.id);
          const name = base + ":slides:" + item.id;
          const img = await take(id + "/image/" + map.size, "image", name);
          check(fields(img, ["image"]) && typeof img.image === "string");
          const raster = root.MinutesSlideRaster;
          const info = await raster.validate(img.image, false);
          check(
            info.w === item.crop.width &&
              info.h === item.crop.height &&
              info.bytes === item.bytes,
          );
          counts.slides++;
          const newId = out?.copy ? crypto.randomUUID() : item.id;
          map.set(item.id, newId);
          if (out) {
            const thumb = await raster.thumbnail(img.image);
            item.thumbnailBytes = raster.pixels(thumb, true).bytes;
            item.bytes += item.thumbnailBytes;
            total += item.bytes;
            item.id = newId;
            item.sessionId = dest;
            item.projectId = out.pid;
            const target = dk + ":slides:" + newId;
            await job.tx.private(target, img.image);
            await job.tx.private(target + ":t", thumb);
          }
          await guard(job, committed);
        }
        if (out) {
          g.sessionId = dest;
          if (g.projectId) g.projectId = out.pid;
          if (g.draft) g.draft.ids = g.draft.ids.map((x) => map.get(x));
          if (total)
            out.slides.entries[dk + ":slides"] = {
              sessionId: dest,
              projectId: out.pid,
              startedAt: l.startedAt,
              title: meta.title,
              bytes: total,
            };
          expected[gi] = await hash(E.portable(g));
          await job.tx.private(dk + ":slides", g);
        }
      }
      if (initial) {
        for (const n of initial.rows)
          check(
            seen.has(n) || (n.endsWith(":t") && seen.has(n.slice(0, -2))),
            "There is unlinked evidence. Repair membership or restore the original meeting.",
          );
        changed((await scope(pid)).fingerprint === initial.fingerprint);
      }
      const manifest = {
        version: 1,
        projectId: pid,
        name: h.profile.name,
        createdAt: Date.now(),
        meetings,
        counts,
        bytes,
        records,
      };
      inspect(manifest);
      const fingerprint = await digest(manifest);
      if (input)
        check(
          fingerprint === (await digest(input)),
          "The file inventory does not match the saved evidence.",
        );
      if (out) {
        h.profile.id = out.pid;
        h.profile.name = out.name;
        for (const l of h.links) {
          l.sessionId = sidMap.get(l.sessionId);
          l.projectId = out.pid;
        }
        const next = out.copy ? C.remapBoard(b, out.pid, sidMap, slideMap) : b;
        if (out.copy)
          remapped =
            1 +
            meetings.length +
            counts.slides +
            counts.actions +
            counts.decisions +
            new Set(
              [...b.actions, ...b.decisions].flatMap((item) =>
                item.events.map((event) => event.opId),
              ),
            ).size;
        expected[0] = await hash(h);
        expected[1] = await hash(next);
        out.registry.projects.push(h.profile);
        out.registry.revision++;
        out.directory.links.push(...h.links);
        out.directory.revision++;
        if (h.archived) out.directory.archived.push(out.pid);
        E.room(out.slides);
        await job.tx.private("projects", E.registry(out.registry));
        await job.tx.private("continuity-1", E.directory(out.directory));
        await job.tx.private("board:" + out.pid, next);
        if (counts.slides)
          await job.tx.private("slides-directory-1", out.slides);
        out.index.sessionIds.push(...sidMap.values());
        await job.tx.public(B.INDEX_KEY, out.index);
        out.hashes = records.map((r, i) => expected[i] || r.digest);
        out.remapped = remapped;
        // Publish an origin receipt with a remapped project, even when the
        // worker loses power before the post-commit readback can acknowledge it.
        if (out.copy)
          await job.tx.private("verified:" + out.pid, {
            origin: fingerprint,
            graph: await hash(out.hashes),
          });
      }
      return { manifest, fingerprint, refs, stamp: initial?.fingerprint };
    }

    async function dispose(j) {
      if (!j) return;
      j.ctrl.abort();
      clearTimeout(j.timer);
      jobs.delete(j.token);
      await j.tx?.discard().catch(() => {
        /* authenticated markers survive until next unlock */
      });
    }
    function arm(j) {
      clearTimeout(j.timer);
      j.timer = setTimeout(() => void dispose(j), 180000);
    }
    function start(sender, mode) {
      check(
        jobs.size < 2,
        "Finish or cancel the other backup first.",
        "project-busy",
      );
      const j = {
        sender,
        mode,
        token: crypto.randomUUID(),
        ctrl: new AbortController(),
        position: 0,
      };
      jobs.set(j.token, j);
      arm(j);
      return j;
    }
    async function inventory(j) {
      const m = j.manifest;
      changed(j.position === m.records.length);
      const checked = await walk(j, m.projectId, m);
      const conflicts = [];
      const r = await registry();
      const ids = new Set(index().sessionIds);
      const same = r.projects.find((p) => p.id === m.projectId);
      if (same) conflicts.push("The project ID already exists.");
      if (r.projects.some((p) => fold(p.name) === fold(m.name)))
        conflicts.push("The name already exists.");
      for (const meeting of m.meetings)
        if (ids.has(meeting.id))
          conflicts.push("Meeting already present · " + meeting.title);
      let identical = false;
      if (same) {
        try {
          identical =
            (await walk(j, m.projectId)).fingerprint === checked.fingerprint;
        } catch {
          await guard(j);
        }
      }
      if (identical)
        j.match = {
          projectId: m.projectId,
          name: m.name,
          fingerprint: checked.fingerprint,
        };
      else if (j.mode === "restore") {
        for (const p of r.projects) {
          if (p.id === m.projectId) continue;
          const receipt = await store.read("verified:" + p.id);
          if (receipt?.origin !== checked.fingerprint) continue;
          try {
            const result = await walk(j, p.id);
            if (
              (await hash(result.manifest.records.map((r) => r.digest))) !==
              receipt.graph
            )
              continue;
            identical = true;
            j.match = {
              projectId: p.id,
              name: p.name,
              fingerprint: result.fingerprint,
            };
            break;
          } catch {
            await guard(j);
          }
        }
      }
      j.checked = checked.fingerprint;
      j.preview = {
        name: m.name,
        counts: m.counts,
        meetings: m.meetings,
        bytes: m.bytes,
        conflicts,
        identical,
        ...(identical
          ? { match: { projectId: j.match.projectId, name: j.match.name } }
          : {}),
      };
      return j.preview;
    }
    async function publish(j, copy) {
      check(j.preview && j.mode === "restore" && typeof copy === "boolean");
      const m = j.manifest;
      if (j.preview.identical && !copy) {
        const proof = await walk(j, j.match.projectId);
        changed(proof.fingerprint === j.match.fingerprint);
        return {
          projectId: j.match.projectId,
          name: j.match.name,
          counts: m.counts,
          skipped: true,
          verified: true,
          remapped: 0,
        };
      }
      check(
        copy || !j.preview.conflicts.length,
        "Choose a separate copy for these conflicts.",
        "project-conflict",
      );
      const out = {
        copy,
        pid: copy ? crypto.randomUUID() : m.projectId,
        name: m.name,
        index: index(),
        registry: await registry(),
        directory: await directory(),
        slides: await slides(),
        hashes: [],
        remapped: 0,
      };
      if (copy) {
        for (let n = 1; n <= 50; n++) {
          out.name = m.name.slice(0, 48).trim() + " (copy " + n + ")";
          if (
            !out.registry.projects.some((p) => fold(p.name) === fold(out.name))
          )
            break;
        }
      }
      await walk(j, m.projectId, m, out);
      await guard(j);
      await queue(async () => {
        await guard(j);
        await j.tx.publish(j.ctrl.signal);
        deps.installed(out.index);
      });
      const proof = await walk(j, out.pid, null, null, true);
      check(
        proof.manifest.records.length === out.hashes.length &&
          proof.manifest.records.every((r, i) => r.digest === out.hashes[i]),
        "The commit finished but verification changed. Reopen the destination before retrying.",
        "project-changed",
      );
      await verified(out.pid, proof);
      return {
        projectId: out.pid,
        name: out.name,
        counts: proof.manifest.counts,
        verified: true,
        remapped: out.remapped,
        skipped: false,
      };
    }
    async function verified(pid, proof) {
      const prior = await store.read("verified:" + pid);
      await store.write({
        ["verified:" + pid]: {
          ...(prior?.origin
            ? { origin: prior.origin, graph: prior.graph }
            : {}),
          at: Date.now(),
          fingerprint: proof.fingerprint,
          stamp: proof.stamp,
        },
      });
    }
    async function freshness(pid, plan = null) {
      const v = await store.read("verified:" + pid);
      if (!v?.at) return { lastVerified: null, stale: false };
      return {
        lastVerified: v.at,
        stale: plan
          ? v.fingerprint !== plan.fingerprint
          : v.stamp !== (await scope(pid)).fingerprint,
      };
    }
    async function handle(m, sender) {
      const who = sender.webClientId;
      if (m.type === "project:verified") {
        inspect(m.manifest);
        const fp = await digest(m.manifest);
        const j = [...jobs.values()].find(
          (x) =>
            x.sender.webClientId === who &&
            x.mode === "verify" &&
            x.checked === fp,
        );
        check(j);
        const pid = m.manifest.projectId;
        if ((await registry()).projects.some((p) => p.id === pid)) {
          const proof = await walk(j, pid);
          if (fp === proof.fingerprint) {
            await guard(j);
            await verified(pid, proof);
            return { verified: true };
          }
        }
        return { verified: false };
      }
      const plan = m.type === "project:plan";
      const fresh = plan || m.type === "project:stage";
      const j = fresh
        ? start(sender, plan ? "backup" : m.mode)
        : jobs.get(m.token);
      if (!j && m.type === "project:discard") return {};
      changed(j && who === j.sender.webClientId);
      if (m.type === "project:discard") {
        await dispose(j);
        return {};
      }
      check(!j.busy);
      j.busy = true;
      arm(j);
      try {
        await guard(j);
        if (plan) {
          check(uuid(m.projectId));
          j.plan = await walk(j, m.projectId);
          j.manifest = j.plan.manifest;
          return {
            token: j.token,
            manifest: j.manifest,
            ...(await freshness(m.projectId, j.plan)),
          };
        }
        if (fresh) {
          check(["verify", "restore"].includes(m.mode));
          inspect(m.manifest);
          const estimate = await root.navigator?.storage?.estimate?.();
          const need =
            m.manifest.bytes * (m.mode === "verify" ? 1.5 : 3.5) +
            m.manifest.records.length * 4096 +
            2 * mib;
          check(
            !estimate?.quota || estimate.quota - estimate.usage >= need,
            "Allow at least " +
              Math.ceil(need / mib) +
              " MiB free for encrypted staging.",
            "project-limit",
          );
          j.manifest = m.manifest;
          j.tx = await io.start();
          return { token: j.token };
        }
        if (j.plan) {
          const { manifest, refs, stamp } = j.plan;
          if (m.type === "project:finish") {
            changed(
              j.position === refs.length &&
                (await scope(manifest.projectId)).fingerprint === stamp,
            );
            await dispose(j);
            return {};
          }
          check(
            m.type === "project:read" &&
              m.index === j.position &&
              m.index < refs.length,
          );
          const record = await read(refs[j.position], manifest.projectId);
          changed(
            (await hash(record)) === manifest.records[j.position++].digest,
          );
          return { record };
        }
        if (m.type === "project:put") {
          check(
            j.tx &&
              m.index === j.position &&
              j.position < j.manifest.records.length,
          );
          const spec = j.manifest.records[m.index];
          const r = await describe(spec.id, spec.kind, m.record);
          check(r.bytes === spec.bytes && r.digest === spec.digest);
          await j.tx.input(j.position++, m.record);
          return {};
        }
        if (m.type === "project:check") return await inventory(j);
        check(m.type === "project:publish");
        const result = await publish(j, m.copy);
        await dispose(j);
        return result;
      } catch (error) {
        await dispose(j);
        throw error;
      } finally {
        j.busy = false;
        if (jobs.has(j.token)) arm(j);
      }
    }
    return {
      handle,
      freshness,
      invalidate() {
        for (const j of jobs.values()) void dispose(j);
      },
    };
  }
  root.MinutesProjectArchive = Object.freeze({ create, digest });
})(/** @type {any} */ (globalThis));
