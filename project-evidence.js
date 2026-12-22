/* Strict, inert project-file records. File keys are never storage keys. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity;
  const { check, fields, text, time, uuid, size } = C;
  const mib = 1024 * 1024;
  const shape = (v, names) =>
    v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).every((k) => names.includes(k));
  const provider = (v) => ["openai", "gemini"].includes(v);
  const mode = (v) => ["enhanced", "primary"].includes(v);
  const pageSize = root.MinutesLiveCore.pageSize;
  const encoder = new TextEncoder();
  async function describe(id, kind, value) {
    const bytes = encoder.encode(JSON.stringify(value));
    const sha = await crypto.subtle.digest("SHA-256", bytes);
    return {
      id,
      kind,
      bytes: bytes.length,
      digest: Array.from(new Uint8Array(sha), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join(""),
    };
  }
  const hash = async (v) => (await describe("", "", v)).digest;
  const keyOf = async (id) => "m-" + (await hash(id));
  function speech(meta, doc) {
    check(
      shape(meta, [
        "count",
        "gaps",
        "running",
        "contexts",
        "reason",
        "startedAt",
        "provider",
        "mode",
        "stoppedAt",
        "readyAt",
        "partialCoverage",
        "ranges",
        "lastFinalAt",
      ]) &&
        time(meta.count) &&
        meta.count <= 640000 &&
        Array.isArray(meta.gaps) &&
        meta.gaps.length <= 80,
    );
    check(
      meta.running === false,
      "The speech comparison has no final stop receipt. End audio and wait for its save before backup.",
    );
    check(
      mode(meta.mode) &&
        provider(meta.provider) &&
        time(meta.startedAt) &&
        text(meta.reason, 256),
    );
    if ("contexts" in meta)
      check(
        Array.isArray(meta.contexts) &&
          meta.contexts.length <= 64 &&
          meta.contexts.every(
            (s) =>
              fields(s, ["at", "mode", "terms"]) &&
              time(s.at) &&
              mode(s.mode) &&
              Array.isArray(s.terms) &&
              JSON.stringify(root.MinutesLiveCore.termsFor(s.terms)) ===
                JSON.stringify(s.terms),
          ),
      );
    for (const k of ["readyAt", "stoppedAt", "lastFinalAt"])
      if (k in meta) check(time(meta[k]));
    if ("partialCoverage" in meta)
      check(typeof meta.partialCoverage === "boolean");
    for (const gap of meta.gaps) {
      check(
        shape(gap, ["at", "reason", "until", "open"]) &&
          time(gap.at) &&
          text(gap.reason, 256, true) &&
          (!("until" in gap) || time(gap.until)) &&
          (!("open" in gap) || typeof gap.open === "boolean"),
      );
    }
    if (meta.ranges)
      check(
        Array.isArray(meta.ranges) &&
          meta.ranges.length <= Math.ceil(meta.count / pageSize) &&
          meta.ranges.every(
            (r) =>
              r === null ||
              (Array.isArray(r) &&
                r.length === 2 &&
                r.every(time) &&
                r[0] <= r[1] &&
                r[1] < doc.captions.length),
          ),
      );
  }
  function comparison(rows, meta, turns, page) {
    check(
      Array.isArray(rows) &&
        rows.length === Math.min(pageSize, meta.count - page * pageSize),
    );
    for (const r of rows) {
      check(
        shape(r, [
          "eventId",
          "text",
          "startMs",
          "endMs",
          "at",
          "provider",
          "mode",
          "ids",
          "match",
          "original",
          "decision",
          "captionId",
          "prior",
          "appliedAt",
        ]) &&
          text(r.eventId, 190, true) &&
          text(r.text, 12000, true) &&
          Number.isFinite(r.startMs) &&
          Number.isFinite(r.endMs) &&
          r.endMs >= r.startMs &&
          time(r.at) &&
          provider(r.provider) &&
          mode(r.mode),
      );
      check(
        Array.isArray(r.ids) &&
          r.ids.every((id) => turns.has(id)) &&
          new Set(r.ids).size === r.ids.length &&
          r.captionId === (r.ids.length === 1 ? r.ids[0] : "") &&
          [
            "aligned",
            "uncertain",
            "multiple",
            "unmatched",
            "audio only",
          ].includes(r.match),
      );
      check(
        text(r.original, mib) &&
          ["agreed", "pending", "accepted", "rejected", "source"].includes(
            r.decision,
          ) &&
          (!("prior" in r) || text(r.prior, 65536)) &&
          (r.appliedAt == null || time(r.appliedAt)),
      );
    }
  }
  function analysis(a, doc, pid, turns) {
    check(
      fields(a, ["version", "sessionId", "projectId", "revisions", "id"]) &&
        a.version === 1 &&
        uuid(a.id) &&
        a.sessionId === doc.id &&
        (a.projectId === null || a.projectId === pid) &&
        Array.isArray(a.revisions) &&
        size(a) <= 512 * 1024,
      "Reconcile the saved assistant revisions with this meeting’s project.",
    );
    const seen = new Set();
    for (const r of a.revisions) {
      check(
        fields(r, [
          "items",
          "edits",
          "omitted",
          "id",
          "createdAt",
          "model",
          "task",
          "sourceRevision",
        ]) &&
          uuid(r.id) &&
          !seen.has(r.id) &&
          time(r.createdAt) &&
          time(r.omitted) &&
          text(r.model, 256, true) &&
          ["ask", "minutes", "update", "review"].includes(r.task) &&
          time(r.sourceRevision) &&
          Array.isArray(r.items) &&
          Array.isArray(r.edits),
      );
      seen.add(r.id);
      for (const i of r.items) {
        check(
          shape(i, ["text", "kind", "refs", "owner", "date"]) &&
            text(i.text, 1500, true) &&
            text(i.kind, 24, true) &&
            Array.isArray(i.refs) &&
            i.refs.length &&
            i.refs.length <= 10 &&
            i.refs.every((id) => turns.has(id)),
        );
        for (const k of ["owner", "date"]) if (k in i) check(text(i[k], 200));
      }
      for (const e of r.edits) {
        check(
          shape(e, [
            "captionId",
            "raw",
            "original",
            "before",
            "text",
            "reason",
            "applied",
          ]) &&
            turns.has(e.captionId) &&
            [e.raw, e.original, e.before].every((t) => text(t, mib)) &&
            text(e.text, 4000, true) &&
            text(e.reason, 1500, true),
        );
        const p = e.applied;
        if (p != null)
          check(
            fields(p, [
              "revisionId",
              "sessionId",
              "captionId",
              "documentRevision",
              "updatedAt",
            ]) &&
              p.revisionId === r.id &&
              p.sessionId === doc.id &&
              p.captionId === e.captionId &&
              time(p.documentRevision) &&
              (p.updatedAt === null || time(p.updatedAt)),
          );
      }
    }
  }
  function gallery(g, doc, pid, turns) {
    check(
      fields(g, ["version", "sessionId", "projectId", "items", "draft"]) &&
        g.version === 1 &&
        g.sessionId === doc.id &&
        (g.projectId === pid || (!g.items?.length && g.projectId === null)) &&
        Array.isArray(g.items) &&
        g.items.length <= 180,
      "Confirm the original slide project before backing up.",
    );
    const ids = new Set();
    let total = 0;
    for (const i of g.items) {
      check(
        fields(i, [
          "id",
          "sessionId",
          "projectId",
          "at",
          "source",
          "auto",
          "crop",
          "turnId",
          "bytes",
          "thumbnailBytes",
          "title",
          "notes",
          "brief",
          "revision",
        ]) &&
          uuid(i.id) &&
          !ids.has(i.id) &&
          uuid(i.revision) &&
          i.sessionId === doc.id &&
          i.projectId === pid &&
          time(i.at) &&
          i.at >= doc.startedAt &&
          ["area", "tab", "window", "monitor"].includes(i.source) &&
          typeof i.auto === "boolean" &&
          typeof i.brief === "boolean" &&
          text(i.title, 140) &&
          text(i.notes, 2000) &&
          (i.turnId === null || turns.has(i.turnId)),
      );
      ids.add(i.id);
      check(time(i.bytes) && i.bytes <= 3 * mib && i.thumbnailBytes === 0);
      const { x, y, width, height, sourceWidth, sourceHeight } = i.crop;
      check(
        fields(i.crop, [
          "x",
          "y",
          "width",
          "height",
          "sourceWidth",
          "sourceHeight",
        ]) &&
          [x, y, width, height, sourceWidth, sourceHeight].every(time) &&
          width &&
          height &&
          x + width <= sourceWidth &&
          y + height <= sourceHeight &&
          sourceWidth <= 32768 &&
          sourceHeight <= 32768,
      );
      total += i.bytes;
    }
    const d = g.draft;
    check(
      d === null ||
        (fields(d, ["text", "ids", "id"]) &&
          uuid(d.id) &&
          text(d.text, 60000) &&
          Array.isArray(d.ids) &&
          d.ids.length <= 180 &&
          d.ids.every((id) => ids.has(id))),
    );
    check(total <= 96 * mib);
    return total;
  }
  function portable(g) {
    const copy = structuredClone(g);
    for (const item of copy.items) {
      item.bytes -= item.thumbnailBytes;
      item.thumbnailBytes = 0;
    }
    return copy;
  }
  const registry = (v) =>
    root.MinutesLiveProjects.validateRegistry(
      v || { version: 1, revision: 0, projects: [] },
    );
  const directory = (v) => C.validateDirectory(v || C.directory());
  function register(v, pid) {
    const b = C.validateBoard(v || C.board(pid));
    check(b.projectId === pid);
    return b;
  }
  function room(dir) {
    const rows = Object.values(dir.entries);
    check(
      rows.length <= 1000 &&
        rows.reduce((n, r) => n + r.bytes, 0) <= 384 * mib &&
        rows.every((r) => r.bytes <= 96 * mib),
      "Slide storage would exceed 96 MiB per meeting or 384 MiB in this vault. Try a fresh vault.",
      "project-limit",
    );
  }
  function closed(doc, unavailable = "project-busy") {
    check(
      doc && doc.captureStatus === "ended" && doc.saveStatus === "saved",
      "Finish the meeting and wait for a confirmed save first.",
      unavailable,
    );
    check(
      !doc.provenance,
      "Combined archives have mixed origins. Assign each original meeting separately.",
    );
  }
  root.MinutesProjectEvidence = Object.freeze({
    mib,
    pageSize,
    describe,
    hash,
    keyOf,
    speech,
    comparison,
    analysis,
    gallery,
    portable,
    registry,
    directory,
    register,
    room,
    closed,
  });
})(/** @type {any} */ (globalThis));
