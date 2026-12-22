/* Worker only. Images are immutable, separate private vault records.
 * One catalog switch publishes the image pair and its metadata together.
 * No pixel data passes through session deltas, logs or transcript backups. */
(function (root) {
  "use strict";
  const maxCount = 180,
    maxBytes = 96 * 1024 * 1024,
    maxTotal = 384 * 1024 * 1024;
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const S = root.MinutesSession;
  function need(ok, message = "Slide data is invalid or no longer available.") {
    if (!ok)
      throw Object.assign(new Error(message), {
        code: "slide-unavailable",
        retryable: false,
      });
  }
  function clean(v, max) {
    need(typeof v === "string" && v.length <= max);
    return v;
  }
  const { pixels } = root.MinutesSlideRaster;
  function linked(doc, at) {
    // A gap or several concurrent speakers cannot establish a unique remark.
    let result = null;
    const t = doc.captions;
    for (let i = t.length - 1; i >= 0; i--) {
      const row = t[i];
      if (row.at <= at && at - Math.max(row.at, row.updatedAt || 0) <= 5000) {
        if (result) return null;
        result = row.id;
      }
    }
    return result;
  }
  function build(p, doc, id, projectId, restore) {
    const { at, source, image, thumbnail } = p;
    need(
      Number.isSafeInteger(at) &&
        at >= doc.startedAt &&
        at <= Date.now() + 2000,
    );
    need(["area", "tab", "window", "monitor"].includes(source) && p.crop);
    const { x, y, width, height, sourceWidth, sourceHeight } = p.crop;
    need(
      [x, y, width, height, sourceWidth, sourceHeight].every(
        Number.isSafeInteger,
      ),
    );
    need(
      x >= 0 &&
        y >= 0 &&
        width > 0 &&
        height > 0 &&
        x + width <= sourceWidth &&
        y + height <= sourceHeight &&
        sourceWidth <= 32768 &&
        sourceHeight <= 32768,
    );
    const large = pixels(image),
      thumb = pixels(thumbnail, true);
    need(
      large.w === width && large.h === height,
      "The approved area changed. Preview it again.",
    );
    const turnId = restore ? p.turnId : linked(doc, at);
    need(
      !turnId || doc.captions.some((t) => t.id === turnId),
      "Restore the matching transcript first.",
    );
    return {
      id,
      sessionId: doc.id,
      projectId,
      at,
      source,
      auto: p.auto === true,
      crop: { x, y, width, height, sourceWidth, sourceHeight },
      turnId: turnId || null,
      bytes: large.bytes + thumb.bytes,
      thumbnailBytes: thumb.bytes,
      title: restore ? clean(p.title, 140) : "",
      notes: restore ? clean(p.notes, 2000) : "",
      brief: restore && p.brief === true,
      revision: crypto.randomUUID(),
    };
  }
  const directory = "slides-directory-1";
  const fileNames = (key, id) => [key + ":" + id, key + ":" + id + ":t"];
  function create(deps, sessionKey) {
    const { api, store, check, meeting, clientAlive, exists, load } = deps;
    const leases = new Map();
    let writes = Promise.resolve(),
      queued = 0;
    function serial(fn, required = false) {
      need(
        required || queued < 3,
        "Slides are busy. Let the previous save finish.",
      );
      queued++;
      const res = writes.then(fn).finally(() => queued--);
      writes = res.catch(() => {});
      return res;
    }
    function cancel(l) {
      if (!l) return;
      l.abort.abort();
      if (leases.get(l.client) === l) leases.delete(l.client);
    }
    function revoke(tabId, sid) {
      for (const l of leases.values())
        if (
          (tabId === undefined || tabId === l.tabId) &&
          (sid === undefined || sid === l.sessionId)
        )
          cancel(l);
    }
    function watch(tabId) {
      for (const l of leases.values())
        if (l.tabId === tabId && !meeting(l)) cancel(l);
    }
    api.tabs.onUpdated?.addListener((id, c) => {
      if (c.status === "loading" || c.url || c.discarded) revoke(id);
    });
    api.tabs.onActivated?.addListener(({ tabId, windowId }) => {
      for (const l of leases.values())
        if (l.windowId === windowId && tabId !== l.tabId) cancel(l);
    });
    async function valid(l, sender, guard) {
      const tab = await api.tabs.get(l.tabId);
      guard.throwIfAborted();
      if (
        !meeting(l) ||
        !tab.active ||
        tab.discarded ||
        tab.splitViewId >= 0 ||
        !deps.teams(tab.url) ||
        (l.url && l.url !== tab.url) ||
        (l.windowId != null && l.windowId !== tab.windowId) ||
        !(await clientAlive(sender)) ||
        Date.now() - l.seen > 16000
      ) {
        cancel(l);
        need(false, "Source lost. Preview the presentation again.");
      }
      guard.throwIfAborted();
      l.abort.signal.throwIfAborted();
      l.url = tab.url;
      l.windowId = tab.windowId;
      l.seen = Date.now();
      return l.callTag;
    }
    function lease(sender, p, start) {
      const client = sender.webClientId;
      let l = leases.get(client);
      if (!p.callTag && start) {
        need(Number.isInteger(p.tabId) && exists(p.sessionId));
        cancel(l);
        l = {
          client,
          sessionId: p.sessionId,
          tabId: p.tabId,
          projectId: p.projectId || null,
          callTag: crypto.randomUUID(),
          seen: Date.now(),
          abort: new AbortController(),
        };
        need(meeting(l), "Select a live meeting and start captions first.");
        leases.set(client, l);
      } else
        need(
          l &&
            l.callTag === p.callTag &&
            l.sessionId === p.sessionId &&
            l.tabId === p.tabId &&
            l.projectId === (p.projectId || null),
          "Source changed. Preview it again.",
        );
      return l;
    }
    const readDir = async () =>
      (await store.read(directory)) || { version: 1, entries: {} };
    const keyOf = async (id) => (await sessionKey(id)) + ":slides";
    async function index(key, sid) {
      const rec = await store.read(key);
      need(
        !rec ||
          (rec.version === 1 &&
            rec.sessionId === sid &&
            Array.isArray(rec.items)),
      );
      return (
        rec || {
          version: 1,
          sessionId: sid,
          projectId: null,
          items: [],
          draft: null,
        }
      );
    }
    async function verifyForSend(sid, projectId, ids, signal, revisions) {
      await check();
      const r = await index(await keyOf(sid), sid);
      signal?.throwIfAborted();
      return (
        exists(sid) &&
        r.projectId === (projectId || null) &&
        Array.isArray(ids) &&
        ids.length > 0 &&
        Array.isArray(revisions) &&
        revisions.length === ids.length &&
        ids.every((id, n) =>
          r.items.some((i) => i.id === id && i.revision === revisions[n]),
        )
      );
    }
    async function handle(m, sender, guard) {
      const { type, sessionId: sid } = m;
      if (type === "slides:stop") {
        const l = leases.get(sender.webClientId);
        if (l && l.callTag === m.callTag) cancel(l);
        return true;
      }
      if (type === "slides:validate")
        return valid(lease(sender, m, true), sender, guard);
      const checkScope = () => {
        guard.throwIfAborted();
        need(sid && exists(sid), "Reopen the matching saved meeting.");
      };
      checkScope();
      const key = await keyOf(sid);
      const projectId = m.projectId || null;
      need(!projectId || uuid.test(projectId));
      if (type === "slides:meetings") {
        need(projectId);
        const dir = await readDir();
        checkScope();
        return Object.values(dir.entries)
          .filter((e) => e.projectId === projectId && exists(e.sessionId))
          .map(({ sessionId, title, startedAt }) => ({
            sessionId,
            title,
            startedAt,
          }));
      }
      const rec = await index(key, sid);
      checkScope();
      if (type === "slides:list")
        return { items: rec.items, projectId: rec.projectId };
      if (type === "slides:revision" && !m.value) return rec.draft;
      if (type === "slides:thumb" || type === "slides:image") {
        need(rec.items.some((i) => i.id === m.id));
        const value = await store.read(
          fileNames(key, m.id)[type === "slides:thumb" ? 1 : 0],
        );
        checkScope();
        need(value);
        return value;
      }
      if (type === "slides:search") {
        need(projectId && rec.projectId === projectId && m.explicit === true);
        const doc = (await load(sid, false)).document;
        checkScope();
        const q = clean(m.query, 160).trim().toLowerCase();
        need(q);
        const words = [q];
        for (const { term, replacement } of doc.glossary || []) {
          if ([term, replacement].some((w) => w?.toLowerCase() === q))
            for (const w of [term, replacement])
              if (w && words.length < 6) words.push(w.toLowerCase());
        }
        const wanted = new Set(rec.items.map((i) => i.turnId).filter(Boolean));
        const links = new Map(
          doc.captions.filter((t) => wanted.has(t.id)).map((t) => [t.id, t]),
        );
        return rec.items
          .flatMap((i) => {
            const t = links.get(i.turnId);
            const phrase = t ? S.resolvedText(doc, t) : "";
            const fields = [i.title, i.notes, phrase, t?.text || ""];
            const position = fields.findIndex((value) =>
              words.some((w) => value.toLowerCase().includes(w)),
            );
            const label = fields[position];
            return label
              ? [
                  {
                    id: i.id,
                    title: i.title,
                    at: i.at,
                    match:
                      ["Title", "Note", "Linked remark", "Original remark"][
                        position
                      ] +
                      " · " +
                      label.slice(0, 180),
                  },
                ]
              : [];
          })
          .slice(0, 30);
      }
      const l = type === "slides:add" ? lease(sender, m, false) : null;
      if (l) guard = AbortSignal.any([guard, l.abort.signal]);
      return serial(async () => {
        await check();
        checkScope();
        need(await clientAlive(sender));
        const r = await index(key, sid);
        const i = r.items.find((i) => i.id === m.id);
        const batch = {},
          drop = [];
        let result;
        if (type === "slides:revision") {
          const v = m.value;
          need(
            (v.previousId || null) === (r.draft?.id || null),
            "The draft changed elsewhere. Reopen before editing.",
          );
          need(
            uuid.test(v.id) &&
              v.id !== v.previousId &&
              Array.isArray(v.ids) &&
              v.ids.length <= maxCount &&
              v.ids.every((id) => r.items.some((t) => t.id === id)),
          );
          r.draft = result = {
            text: clean(v.text, 60000),
            ids: v.ids.slice(),
            id: v.id,
          };
        } else if (type === "slides:update" || type === "slides:remove") {
          need(
            i && i.revision === m.revision,
            "Slide changed. Reopen it first.",
          );
          if (type === "slides:remove") {
            await deps.projects?.detachSlide(sid, i.id, batch);
            r.items = r.items.filter((t) => t !== i);
            if (r.draft?.ids.includes(i.id)) {
              r.draft.ids = r.draft.ids.filter((id) => id !== i.id);
              r.draft.id = crypto.randomUUID();
            }
            drop.push(...fileNames(key, i.id));
            result = true;
          } else {
            if (m.title !== undefined) i.title = clean(m.title, 140);
            if (m.notes !== undefined) i.notes = clean(m.notes, 2000);
            if (m.brief !== undefined) i.brief = m.brief === true;
            if (m.turnId !== undefined) {
              const doc = (await load(sid, false)).document;
              need(
                m.turnId === null ||
                  doc.captions.some((t) => t.id === m.turnId),
              );
              i.turnId = m.turnId;
            }
            i.revision = crypto.randomUUID();
            result = i;
          }
        } else {
          const restore = type === "slides:restore";
          const assigned = await deps.projects?.association(sid);
          need(
            !assigned || assigned === projectId,
            "Refresh this meeting’s project before saving the slide.",
          );
          need(restore || l);
          if (l) {
            await valid(l, sender, guard);
            need(Date.now() - m.at <= 15000, "Save expired. Try again.");
          }
          const doc = (await load(sid, false)).document;
          if (restore) {
            need(
              m.startedAt === doc.startedAt &&
                uuid.test(m.id) &&
                m.confirm === true &&
                !i,
              "Wrong meeting or duplicate slide. No existing slide was replaced.",
            );
          }
          if (r.items.length)
            need(
              r.projectId === projectId,
              "Select the original slide project first.",
            );
          if (projectId && (!r.items.length || !restore)) {
            const list = await store.read("projects");
            need(
              list?.projects.some((p) => p.id === projectId),
              "Select the original project first.",
            );
          }
          r.projectId = projectId;
          result = build(
            m,
            doc,
            restore ? m.id : crypto.randomUUID(),
            projectId,
            restore,
          );
          if (restore) {
            // The portable archive is untrusted even after the passphrase
            // opens it. Bound the encoded and decoded dimensions independently.
            const validate =
              deps.validateRaster || root.MinutesSlideRaster.validate;
            await validate(m.image, false);
            await validate(m.thumbnail, true);
            checkScope();
          }
          r.items.push(result);
          r.items.sort((a, b) => a.at - b.at);
          const names = fileNames(key, result.id);
          batch[names[0]] = m.image;
          batch[names[1]] = m.thumbnail;
        }
        if (type !== "slides:revision") {
          const dir = await readDir();
          const bytes = r.items.reduce((sum, i) => sum + i.bytes, 0);
          if (!bytes) delete dir.entries[key];
          else {
            const doc = (await load(sid, false)).document;
            dir.entries[key] = {
              sessionId: sid,
              projectId: r.projectId,
              title: doc.title,
              startedAt: doc.startedAt,
              bytes,
            };
          }
          need(
            r.items.length <= maxCount &&
              bytes <= maxBytes &&
              Object.keys(dir.entries).length <= 1000 &&
              Object.values(dir.entries).reduce((sum, e) => sum + e.bytes, 0) <=
                maxTotal,
            "Slide limit reached. Back up and remove slides before continuing.",
          );
          batch[directory] = dir;
        }
        batch[key] = r;
        if (l) await valid(l, sender, guard);
        checkScope();
        await store.write(batch, guard, {}, drop);
        return result;
      });
    }
    // Only the archive repository supplies public deletion keys. Deleting a
    // meeting and retiring its private images use the same vault pointer.
    async function erase(sid, keys, payload) {
      revoke(undefined, sid);
      return serial(async () => {
        const key = await keyOf(sid);
        const rec = await index(key, sid);
        const dir = await readDir();
        delete dir.entries[key];
        const extra = await deps.projects?.erase(sid);
        await store.erase(
          keys,
          payload,
          { [directory]: dir, ...extra?.batch },
          [
            ...(extra?.names || []),
            key,
            ...rec.items.flatMap((i) => fileNames(key, i.id)),
          ],
        );
      }, true);
    }
    return Object.freeze({
      handle,
      watch,
      revoke,
      erase,
      verifyForSend,
      exclusive: (fn) => serial(fn, true),
    });
  }
  root.MinutesSlideStore = Object.freeze({ create, pixels, linked });
})(/** @type {any} */ (globalThis));
