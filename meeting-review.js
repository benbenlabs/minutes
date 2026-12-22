/* Local End review. No transport, model, browser permissions or storage here.
   The worker validates the document and the independent review revisions. */
(function (root) {
  "use strict";
  const S = root.MinutesSession;
  const labels = Object.freeze({
    discussion: "Discussion",
    proposal: "Proposal",
    decision: "Decision",
    action: "Commitment",
    question: "Question",
    completed: "Completion mentioned",
    negated: "Negation",
  });
  const types = Object.keys(labels);
  // This changes only the order and framing of text the reviewer selected.
  // Style choices are kept out of the versioned review and the source meeting.
  const styles = Object.freeze({
    recap: "General notes",
    team: "Team update",
    client: "Client follow-up",
    interview: "Interview notes",
    study: "Study notes",
    "one-on-one": "One-on-one",
  });
  const statuses = ["approved", "deferred", "rejected"];
  const limits = Object.freeze({
    bytes: 1048576,
    chunk: 96,
    history: 24,
    text: 16000,
    draft: 64000,
    marks: 3000,
    shortlist: 12,
  });
  const encoder = new TextEncoder();
  const flags = Object.freeze({
    measurement: 1,
    uncertain: 2,
    edited: 4,
    terms: 8,
    marked: 16,
    conflict: 32,
    changed: 64,
    skipped: 128,
  });
  const names = {
    measurement: "Check value, unit or date",
    uncertain: "Speaker uncertain",
    edited: "Reviewed wording differs",
    terms: "Check terminology",
    marked: "Marked during the meeting",
    conflict: "Compare evidence",
    changed: "Source changed",
    skipped: "Source text unavailable",
  };
  const {
    hasAcronym,
    measurement,
    dateCue,
    dateKey,
    unitFamily,
    negation,
    question,
    conditional,
    isConditional,
    unsettled,
    sensitiveChange,
  } = root.MinutesLiveCore.review;
  const needsCheck = (s) => measurement.test(s) || dateCue.test(s);
  // Two unrelated quantities in succession do not imply a correction.
  // Compare compatible units, and err toward checking unknown units.
  const quantities = new RegExp(measurement.source, "giu");
  const dates = new RegExp(dateCue.source, "giu");
  const dateKeys = (text) =>
    text
      .match(dates)
      .filter((s) => !/^(?:due|deadlines?)$/i.test(s))
      .map(dateKey);
  function comparable(a, b) {
    if (dateCue.test(a) && dateCue.test(b)) {
      const left = dateKeys(a),
        right = dateKeys(b);
      if (!left.length || JSON.stringify(left) !== JSON.stringify(right))
        return true;
    }
    // A numeric date on its own is not a competing price or measurement.
    a = a.replace(dates, " ");
    b = b.replace(dates, " ");
    if (!measurement.test(a) || !measurement.test(b)) return false;
    const families = new Set();
    for (const [value] of a.matchAll(quantities))
      families.add(unitFamily(value));
    if (families.has("")) return true;
    for (const [value] of b.matchAll(quantities)) {
      const family = unitFamily(value);
      if (!family || families.has(family)) return true;
    }
    return false;
  }
  const conflicting =
    /\b(?:revis(?:ed|ion)\s+(?:to|from|amount|date|deadline|estimate|total|limit|figure|value|price|quantity)|disput\w*|contested|correction|actually|instead|conflict\w*|disagree\w*|versus|vs|changed|rescind\w*|replac\w*|supersed\w*)\b/i;
  const obligation =
    /\b(?:shall|must|ought to|(?:need|needs|have|has|required) to|assigned to|responsible for)\b/i;
  const future =
    /\b(?:will|(?:i|we|they|you|he|she|it)['’]ll|going to|to be)\b/i;
  const offer =
    /(?:^|[.!,:])\s*(?:i|we)(?:['’]ll| will)\s+(?!(?:[a-z]+ly\s+)?(?:be|have|need|owe|get|see|feel|seem|appear|receive|grow|miss)\b)[a-z]+\b/i;
  // Require a predicate, e.g. “we sent”, “was delivered” or “Ava sent the
  // form”. A request for a completed form by itself says nothing about status.
  const completion =
    /\b(?:(?:(?:i|we|you|he|she|they|it)(?:['’](?:ve|s|d))?|have|has|had|is|are|was|were|been|already|just)\s+(?:(?:already|just|now|recently)\s+)?(?:sent|submitted|delivered|completed|finished|done|closed|resolved)|(?:sent|submitted|delivered|completed|finished|closed|resolved)\s+(?:the|an?|our|their|my|your|this|that|it))\b/i;
  const cues = new RegExp(
    [
      dateCue,
      measurement,
      negation,
      conflicting,
      conditional,
      unsettled,
      obligation,
    ]
      .map((r) => r.source)
      .join("|"),
    "giu",
  );
  // Bounded offsets into the exact source. Omitted decorations never remove
  // characters from the quotation and these hints never approve a finding.
  function highlights(text) {
    const out = [];
    for (const match of text.matchAll(cues)) {
      out.push({ start: match.index, text: match[0] });
      if (out.length === 32) break;
    }
    return out;
  }
  function classify(text) {
    if (negation.test(text)) return "negated";
    if (question.test(text)) return "question";
    // A report of an existing dispute is neither consent nor a new offer.
    if (
      /\b(?:is|are|remain|remains|still)\s+(?:being\s+|still\s+)?(?:disputed|contested|in dispute)\b/i.test(
        text,
      )
    )
      return "discussion";
    if (isConditional(text)) return "proposal";
    if (unsettled.test(text)) return "discussion";
    // A requirement does not establish assent. Check tense before looking
    // for participles so a future passive cannot become a reported result.
    if (
      obligation.test(text) ||
      /^\s*(?:what|when|why|how|did|does|was|were|is|are|has|have|can|please)\s/i.test(
        text,
      )
    )
      return "discussion";
    if (offer.test(text)) return "action";
    if (future.test(text)) return "discussion";
    if (/\b(?:(?:i|we) commit to|committed to)\b/i.test(text)) return "action";
    if (
      /\b(?:decided|agreed|approved|adopted|confirmed the decision|decision is|voted to)\b/i.test(
        text,
      )
    )
      return "decision";
    if (completion.test(text)) return "completed";
    return "discussion";
  }
  function demand(condition, message = "Invalid review record.") {
    if (!condition) throw new Error(message);
  }
  const positive = (v) => Number.isSafeInteger(v) && v >= 0;
  const string = (s, limit) => typeof s === "string" && s.length <= limit;
  const exact = (v, fields) =>
    v !== null &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).length === fields.length &&
    fields.every((k) => Object.hasOwn(v, k));
  const isEnded = (doc) =>
    doc && doc.captureStatus === "ended" && doc.saveStatus === "saved";
  const same = (r, doc) =>
    r.sessionId === doc.id && r.startedAt === doc.startedAt;
  const current = (r, doc) =>
    same(r, doc) &&
    r.sourceRevision === doc.revision &&
    r.total === doc.captions.length;
  // The fast signature is only for locating changed rows, never authority to
  // publish or to change a meeting. Acceptances also carry exact source text.
  const stride = (n) => (n <= 40000 ? 15 : 3);
  function empty(doc) {
    demand(isEnded(doc), "Finish saving the meeting before reviewing.");
    return {
      version: 1,
      sessionId: doc.id,
      startedAt: doc.startedAt,
      sourceRevision: doc.revision,
      revision: 0,
      total: doc.captions.length,
      cursor: 0,
      codes: "",
      marks: [],
      history: [],
      draft: null,
      priorDraft: null,
      removed: 0,
    };
  }
  function validDraft(d) {
    return (
      d === null ||
      (exact(d, ["minutes", "email", "stale", "approved", "updatedAt"]) &&
        string(d.minutes, limits.draft) &&
        string(d.email, limits.draft) &&
        typeof d.approved === "boolean" &&
        typeof d.stale === "boolean" &&
        (!d.approved || !d.stale) &&
        positive(d.updatedAt))
    );
  }
  function validMark(m) {
    return (
      exact(m, [
        "turnId",
        "kind",
        "status",
        "text",
        "speaker",
        "at",
        "original",
        "wording",
        "sourceRevision",
        "included",
        "updatedAt",
      ]) &&
      string(m.turnId, 1024) &&
      !!m.turnId &&
      types.includes(m.kind) &&
      statuses.includes(m.status) &&
      string(m.text, limits.text) &&
      !!m.text.trim() &&
      string(m.speaker, 4096) &&
      string(m.original, 65536) &&
      string(m.wording, 65536) &&
      positive(m.sourceRevision) &&
      positive(m.updatedAt) &&
      typeof m.included === "boolean" &&
      (!m.included || m.status === "approved") &&
      positive(m.at)
    );
  }
  function fits(record) {
    return encoder.encode(JSON.stringify(record)).byteLength <= limits.bytes;
  }
  function validate(r, doc = undefined) {
    try {
      if (
        !exact(r, [
          "version",
          "sessionId",
          "startedAt",
          "sourceRevision",
          "revision",
          "total",
          "cursor",
          "codes",
          "marks",
          "history",
          "draft",
          "priorDraft",
          "removed",
        ]) ||
        r.version !== 1 ||
        !string(r.sessionId, 1024) ||
        !r.sessionId ||
        ![
          r.startedAt,
          r.revision,
          r.sourceRevision,
          r.total,
          r.cursor,
          r.removed,
        ].every(positive) ||
        r.cursor > r.total ||
        !string(r.codes, limits.bytes) ||
        !Array.isArray(r.marks) ||
        r.marks.length > limits.marks ||
        !Array.isArray(r.history) ||
        r.history.length > limits.history ||
        !validDraft(r.draft) ||
        !validDraft(r.priorDraft)
      )
        return false;
      const width = stride(r.total);
      if (
        r.codes.length % width ||
        r.codes.length / width < r.cursor ||
        r.codes.length / width > r.total
      )
        return false;
      const tag =
        width === 15
          ? /^[0-6][a-f0-9]{2}[a-zA-Z0-9+/]{12}$/
          : /^[0-6][a-f0-9]{2}$/;
      for (let i = 0; i < r.codes.length; i += width)
        if (!tag.test(r.codes.slice(i, i + width))) return false;
      if (
        doc &&
        (!same(r, doc) ||
          r.sourceRevision > doc.revision ||
          (doc.revision === r.sourceRevision &&
            r.total !== doc.captions.length))
      )
        return false;
      const sources = doc ? new Set(doc.captions.map((t) => t.id)) : null;
      const ids = new Set();
      for (const m of r.marks) {
        if (
          !validMark(m) ||
          ids.has(m.turnId) ||
          m.sourceRevision > r.sourceRevision ||
          (sources && !sources.has(m.turnId))
        )
          return false;
        ids.add(m.turnId);
      }
      for (const h of r.history) {
        if (
          !exact(h, ["turnId", "before"]) ||
          !string(h.turnId, 1024) ||
          !h.turnId ||
          (sources && !sources.has(h.turnId)) ||
          (h.before !== null &&
            (!validMark(h.before) ||
              h.before.turnId !== h.turnId ||
              h.before.sourceRevision > r.sourceRevision))
        )
          return false;
      }
      return fits(r);
    } catch {
      return false;
    }
  }
  function remap(record, newSessionId, _slideMap) {
    demand(validate(record));
    const copy = { ...structuredClone(record), sessionId: newSessionId };
    demand(validate(copy));
    return copy;
  }
  function capacity(r) {
    demand(
      r.marks.length <= limits.marks && fits(r),
      "Review is too large to save. Your last checkpoint is intact. Shorten edits or drafts and retry.",
    );
    return r;
  }
  function next(r, doc) {
    demand(
      current(r, doc) && isEnded(doc),
      "Meeting changed. Reopen the review to compare sources.",
    );
    return { ...r, revision: r.revision + 1 };
  }
  function invalidate(d) {
    return d && { ...d, stale: true, approved: false };
  }
  function prepare(r, doc) {
    if (!r) return empty(doc);
    demand(same(r, doc) && isEnded(doc), "Reopen the original saved meeting.");
    if (current(r, doc)) return r;
    const total = doc.captions.length;
    return {
      ...r,
      sourceRevision: doc.revision,
      total,
      cursor: 0,
      codes:
        stride(total) === stride(r.total)
          ? r.codes.slice(0, total * stride(total))
          : "",
      removed: Math.max(0, r.total - total),
      draft: invalidate(r.draft),
      priorDraft: invalidate(r.priorDraft),
    };
  }
  function context(doc) {
    const speakers = new Map(doc.speakers.map((s) => [s.id, s]));
    const corrections = new Map(doc.corrections.map((c) => [c.turnId, c]));
    const marked = new Map();
    for (const a of doc.annotations)
      for (const id of a.turnIds || []) marked.set(id, a.kind);
    return {
      doc,
      speakers,
      corrections,
      marked,
      resolve: S.createTextResolver(doc),
    };
  }
  function evidence(ctx, index) {
    const turn = ctx.doc.captions[index];
    const speaker = ctx.speakers.get(turn.speakerId);
    const wording = ctx.resolve(turn);
    return {
      turnId: turn.id,
      at: turn.at,
      speaker:
        speaker?.displayName || turn.rawSpeakerLabel || "Unknown speaker",
      original: turn.text,
      wording,
    };
  }
  function matches(m, e) {
    return (
      m.turnId === e.turnId &&
      m.at === e.at &&
      m.original === e.original &&
      m.wording === e.wording &&
      m.speaker === e.speaker
    );
  }
  // User glossary replacements carry a terminology hint even in lowercase.
  // A hint alone never requires a decision or prioritizes a particular field.
  function hasTerminology(ctx, turn, text) {
    return (
      hasAcronym(text) ||
      (text !== turn.text && hasAcronym(turn.text)) ||
      (ctx.doc.glossary?.length &&
        text !==
          (ctx.corrections.get(turn.id)?.text ??
            S.normalizeWhitespace(turn.text)))
    );
  }
  function analyse(ctx, i) {
    const doc = ctx.doc,
      turn = doc.captions[i],
      e = evidence(ctx, i);
    const text = e.wording;
    const speaker = ctx.speakers.get(turn.speakerId);
    const marker = ctx.marked.get(turn.id);
    let kind = classify(text),
      mask = 0;
    if (!text.trim()) mask |= flags.skipped;
    if (needsCheck(text) || needsCheck(e.original)) mask |= flags.measurement;
    if (!speaker || speaker.kind !== "person") mask |= flags.uncertain;
    if (text !== e.original) mask |= flags.edited;
    if (hasTerminology(ctx, turn, text)) mask |= flags.terms;
    if (marker) {
      mask |= flags.marked;
      if (
        kind === "discussion" &&
        ["decision", "question", "action"].includes(marker)
      )
        kind = marker;
    }
    // Look across a chunk boundary without producing the neighboring turn
    // twice. Disagreements are prompts to inspect context, not resolutions.
    if (
      conflicting.test(text) ||
      kind === "negated" ||
      (text !== e.original &&
        (mask & flags.measurement || sensitiveChange(text, e.original))) ||
      (mask & flags.measurement &&
        [i - 1, i + 1].some((j) => {
          if (!doc.captions[j]) return false;
          const other = evidence(ctx, j).wording;
          return other !== text && comparable(text, other);
        }))
    )
      mask |= flags.conflict;
    return { kind, mask, e };
  }
  async function stamp(e) {
    const hash = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(JSON.stringify(e)),
    );
    return btoa(String.fromCharCode(...new Uint8Array(hash, 0, 9)));
  }
  function tag(r, i) {
    const size = stride(r.total),
      start = i * size;
    return {
      kind: types[Number(r.codes[start])],
      mask: parseInt(r.codes.slice(start + 1, start + 3), 16),
    };
  }
  function reasons(mask) {
    return Object.keys(flags)
      .filter((key) => mask & flags[key])
      .map((k) => names[k]);
  }
  async function scanChunk(r, ctx) {
    const { doc } = ctx;
    demand(current(r, doc) && isEnded(doc), "Review source changed.");
    const width = stride(r.total);
    const end = Math.min(r.total, r.cursor + limits.chunk);
    const tags = await Promise.all(
      Array.from({ length: end - r.cursor }, async (_, offset) => {
        const i = r.cursor + offset;
        const row = analyse(ctx, i);
        const digest = width === 15 ? await stamp(row.e) : "";
        const old = r.codes.slice(i * width, (i + 1) * width);
        if (old && (width === 3 || old.slice(3) !== digest))
          row.mask |= flags.changed;
        return (
          types.indexOf(row.kind) +
          row.mask.toString(16).padStart(2, "0") +
          digest
        );
      }),
    );
    demand(current(r, doc), "Review source changed.");
    return {
      ...r,
      cursor: end,
      codes:
        r.codes.slice(0, r.cursor * width) +
        tags.join("") +
        r.codes.slice(end * width),
    };
  }
  // A checkpoint advances the review CAS once, irrespective of how many
  // small cooperative chunks were processed since the prior acknowledgement.
  async function scan(
    r,
    doc,
    {
      stopped = () => false,
      wait = () => new Promise((resolve) => setTimeout(resolve, 5)),
      progress = (_n, _t) => {},
      save = async (_r, _v) => {},
    } = {},
  ) {
    let record = prepare(r, doc);
    const ctx = context(doc);
    let saved = record.cursor;
    while (record.cursor < record.total) {
      if (stopped()) break;
      record = await scanChunk(record, ctx);
      progress(record.cursor, record.total);
      if (
        record.cursor - saved >= limits.chunk * 8 ||
        record.cursor === record.total
      ) {
        const checkpoint = capacity(next(record, doc));
        await save(checkpoint, record.revision);
        record = checkpoint;
        saved = record.cursor;
      }
      if (record.cursor < record.total) await wait();
    }
    if (
      record.cursor !== saved ||
      (!record.total && (!r || r.sourceRevision !== record.sourceRevision))
    ) {
      const checkpoint = capacity(next(record, doc));
      await save(checkpoint, record.revision);
      record = checkpoint;
    }
    return record;
  }

  function decide(
    r,
    doc,
    i,
    { status, kind, text, included = status === "approved" },
  ) {
    const edit = next(r, doc);
    demand(
      positive(i) && i < r.cursor && !(tag(r, i).mask & flags.skipped),
      "Choose a scanned turn with source text.",
    );
    const e = evidence(context(doc), i);
    const m = {
      ...e,
      status,
      kind,
      text: text.trim(),
      included,
      sourceRevision: doc.revision,
      updatedAt: Date.now(),
    };
    demand(
      validMark(m),
      "Check the finding, evidence and wording before saving.",
    );
    const before = r.marks.find((x) => x.turnId === e.turnId) || null;
    edit.marks = r.marks.filter((x) => x.turnId !== e.turnId).concat(m);
    edit.history = r.history
      .concat({ turnId: e.turnId, before })
      .slice(-limits.history);
    edit.draft = invalidate(edit.draft);
    edit.priorDraft = invalidate(edit.priorDraft);
    return capacity(edit);
  }
  function undo(r, doc) {
    const edit = next(r, doc),
      h = r.history.at(-1);
    demand(h, "There is no earlier decision to restore.");
    edit.history = r.history.slice(0, -1);
    edit.marks = r.marks.filter((x) => x.turnId !== h.turnId);
    if (h.before) edit.marks.push(h.before);
    edit.draft = invalidate(edit.draft);
    edit.priorDraft = invalidate(edit.priorDraft);
    return capacity(edit);
  }
  function approved(r, doc) {
    if (!r || !doc || !current(r, doc) || !isEnded(doc) || !validate(r, doc))
      return [];
    const ctx = context(doc);
    const entries = new Map(
      r.marks.filter((m) => m.status === "approved").map((m) => [m.turnId, m]),
    );
    const out = [];
    for (let i = 0; i < r.cursor; i++) {
      const turn = doc.captions[i],
        m = entries.get(turn.id);
      if (!m || !matches(m, evidence(ctx, i))) continue;
      out.push({
        id: turn.id,
        turnId: turn.id,
        sessionId: doc.id,
        startedAt: doc.startedAt,
        sourceRevision: m.sourceRevision,
        kind: m.kind,
        text: m.text,
        at: turn.at,
        speaker: m.speaker,
        included: m.included,
        owner: "",
        due: "",
        index: i,
      });
    }
    return out;
  }
  function addRange(list, n) {
    const last = list.at(-1);
    if (last && last[1] === n - 1) last[1] = n;
    else list.push([n, n]);
  }
  function coverage(record, doc) {
    const reviewed = [],
      skipped = [],
      changed = [],
      pending = [],
      gaps = [];
    let reviewedCount = 0;
    const r = prepare(record, doc);
    for (let i = 0; i < r.cursor; i++) {
      const mask = tag(r, i).mask;
      if (mask & flags.changed) addRange(changed, i + 1);
      if (mask & flags.skipped) addRange(skipped, i + 1);
      else {
        addRange(reviewed, i + 1);
        reviewedCount++;
      }
    }
    if (r.cursor < r.total) pending.push([r.cursor + 1, r.total]);
    const timeline = doc.captureHealth?.timeline || [];
    for (let i = 0; i < timeline.length; i++) {
      const t = timeline[i];
      if (["captions-active", "ended"].includes(t.state)) continue;
      const to = timeline[i + 1]?.at ?? doc.endedAt ?? null;
      if (to === null || to > t.at)
        gaps.push({ state: t.state, from: t.at, to });
    }
    return {
      reviewed,
      reviewedCount,
      skipped,
      changed,
      pending,
      gaps,
      removed: r.removed,
      unconfirmed: doc.captionDelivery?.unconfirmedCount || 0,
    };
  }
  function reviewRows(r, ctx) {
    const urgent = [],
      routine = [],
      resolved = [];
    const marks = new Map(r.marks.map((m) => [m.turnId, m]));
    for (let i = 0; i < r.cursor; i++) {
      const { kind, mask } = tag(r, i),
        turn = ctx.doc.captions[i];
      const mark = marks.get(turn.id);
      const stale = !!mark && !matches(mark, evidence(ctx, i));
      const status = stale ? "changed" : mark?.status || "pending";
      const check =
        !!(mask & ~flags.terms) ||
        kind !== "discussion" ||
        stale ||
        status === "deferred";
      const row = {
        i,
        kind: mark?.kind || kind,
        status,
        mask,
        mark,
        check,
        stale,
      };
      if (["approved", "rejected"].includes(status)) resolved.push(row);
      else if (check) urgent.push(row);
      else routine.push(row);
    }
    const score = ({ mask, stale, kind }) =>
      stale
        ? 0
        : mask & flags.conflict
          ? 1
          : mask & flags.marked
            ? 2
            : ["decision", "action", "completed", "question"].includes(kind)
              ? 3
              : mask & flags.measurement
                ? 4
                : 5;
    const buckets = Array.from({ length: 6 }, () => []);
    urgent.forEach((row) => buckets[score(row)].push(row));
    return [...buckets.flat(), ...routine, ...resolved];
  }
  // A shortlist is a view of existing findings. Leave doubtful claims and
  // source changes to the full comparison, where the reviewer can edit them.
  const suggestionKinds = [
    "decision",
    "action",
    "question",
    "completed",
    "discussion",
  ];
  const wordingKey = (text) =>
    text
      .normalize("NFC")
      .toLowerCase()
      .trim()
      .replace(/\s+/gu, " ")
      .replace(/[.!?。！？]$/u, "");
  function suggestionKey(kind, mask, text) {
    if (
      mask & (flags.skipped | flags.changed) ||
      !suggestionKinds.includes(kind) ||
      !string(text, limits.text) ||
      !/\p{L}/u.test(text) ||
      // A saved scan may predate the current rules. Never reinterpret its
      // tags in place or offer a bulk choice under an obsolete label.
      classify(text) !== kind ||
      (kind === "discussion" &&
        (future.test(text) || obligation.test(text) || unsettled.test(text))) ||
      (kind !== "question" && conflicting.test(text))
    )
      return "";
    const key = wordingKey(text);
    return /^(?:hi|hello|thanks?|thank you|ok(?:ay)?|right|yeah|yes|sounds good|uh+|um+)(?: everyone)?$/u.test(
      key,
    )
      ? ""
      : key;
  }
  function shortlist(rows, ctx, style) {
    const { order } = structure(style?.base || style, style || {});
    const groups = new Map(order.map((kind) => [kind, []]));
    const seen = new Set();
    for (const { mark } of rows)
      if (mark) {
        seen.add(wordingKey(mark.wording));
        seen.add(wordingKey(mark.text));
      }
    for (const row of rows) {
      const { i, mask, kind } = row;
      if (
        row.status !== "pending" ||
        row.mark ||
        row.stale ||
        !suggestionKinds.includes(kind)
      )
        continue;
      const turn = ctx.doc.captions[i];
      const text = ctx.resolve(turn);
      const group = groups.get(kind);
      // Break ties across the call so a long discussion does not produce
      // twelve opening remarks. A bookmark outranks every other hint.
      const section = Math.floor(
        (i * limits.shortlist) / ctx.doc.captions.length,
      );
      const score =
        (mask & flags.marked ? 16 : 0) +
        (mask & flags.measurement ? 8 : 0) +
        // Recheck older terminology flags without rewriting saved evidence.
        (mask & flags.terms && hasTerminology(ctx, turn, text) ? 4 : 0) +
        (text.length >= 24 ? 2 : 0) +
        (group.some((item) => item.section === section) ? 0 : 1);
      // Keep at most twelve candidates per kind even on a very long call.
      if (group.length === limits.shortlist && group.at(-1).score >= score)
        continue;
      const key = suggestionKey(kind, mask, text);
      if (!key || seen.has(key) || group.some((item) => item.key === key))
        continue;
      const before = group.findIndex((item) => item.score < score);
      group.splice(before < 0 ? group.length : before, 0, {
        row,
        key,
        score,
        section,
      });
      if (group.length > limits.shortlist) group.pop();
    }
    // Take turns so one busy group cannot crowd out the rest. Within each
    // heading restore source order, the same order as the eventual draft.
    const selected = [];
    for (
      let n = 0;
      n < limits.shortlist && selected.length < limits.shortlist;
      n++
    ) {
      for (const group of groups.values()) {
        const item = group[n];
        if (!item || seen.has(item.key)) continue;
        selected.push(item.row);
        seen.add(item.key);
        if (selected.length === limits.shortlist) break;
      }
    }
    return selected.sort(
      (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.i - b.i,
    );
  }
  function acceptSelection(r, doc, picks) {
    demand(
      Array.isArray(picks) && picks.length && picks.length <= limits.shortlist,
      "Choose up to twelve suggestions to include.",
    );
    demand(validate(r, doc) && r.revision < Number.MAX_SAFE_INTEGER);
    const edit = next(r, doc);
    const ctx = context(doc);
    const taken = new Set(r.marks.map((mark) => mark.turnId));
    const seen = new Set(
      r.marks.flatMap((mark) => [
        wordingKey(mark.wording),
        wordingKey(mark.text),
      ]),
    );
    const updatedAt = Date.now();
    const additions = [];
    for (const pick of picks) {
      demand(
        exact(pick, ["i", "turnId", "kind", "text"]) &&
          positive(pick.i) &&
          pick.i < r.cursor,
        "Choose a scanned turn with source text.",
      );
      const scanned = tag(r, pick.i);
      const { kind, mask, e } = analyse(ctx, pick.i);
      const key = suggestionKey(kind, scanned.mask, e.wording);
      demand(
        key &&
          !seen.has(key) &&
          !taken.has(e.turnId) &&
          scanned.kind === kind &&
          scanned.mask === mask &&
          pick.kind === kind &&
          pick.turnId === e.turnId &&
          pick.text === e.wording,
        "Check the selected suggestions against the current meeting before saving.",
      );
      const mark = {
        ...e,
        kind,
        text: e.wording.trim(),
        status: "approved",
        included: true,
        sourceRevision: doc.revision,
        updatedAt,
      };
      demand(validMark(mark));
      additions.push(mark);
      taken.add(e.turnId);
      seen.add(key);
    }
    // One saved revision, but the existing undo button still removes one
    // explicit choice at a time, in reverse selection order.
    edit.marks = r.marks.concat(additions);
    edit.history = r.history
      .concat(additions.map(({ turnId }) => ({ turnId, before: null })))
      .slice(-limits.history);
    edit.draft = invalidate(edit.draft);
    edit.priorDraft = invalidate(edit.priorDraft);
    return capacity(edit);
  }
  function citation(doc, item) {
    return (
      "[" +
      (item.index + 1) +
      " · " +
      S.formatClock(item.at - doc.startedAt) +
      " · " +
      item.speaker +
      "]"
    );
  }
  // A typed bracket is only a lookup hint. Link the entire, unchanged
  // generated passage to its selected mark and that mark's exact evidence.
  // Offsets are UTF-16 indices, also used by textarea.setSelectionRange.
  function draftPassages(r, ctx, text, rebuilt = false) {
    const { doc } = ctx;
    if (
      !r ||
      !current(r, doc) ||
      !isEnded(doc) ||
      r.cursor > r.total ||
      (r.draft?.stale && !rebuilt) ||
      !string(text, limits.draft)
    )
      return [];
    const marks = new Map(r.marks.map((m) => [m.turnId, m]));
    const candidates = [];
    const seen = new Set();
    const ambiguous = new Set();
    for (const hit of text.matchAll(/\[([1-9]\d*) · /g)) {
      const index = Number(hit[1]) - 1;
      if (!positive(index) || index >= r.cursor) continue;
      const turnId = doc.captions[index].id;
      const mark = marks.get(turnId);
      if (
        mark?.status !== "approved" ||
        !mark.included ||
        mark.sourceRevision > r.sourceRevision
      )
        continue;
      const label = citation(doc, { ...mark, index });
      const start = hit.index - mark.text.length - 3;
      const end = hit.index + label.length;
      if (
        start < 0 ||
        (start && text[start - 1] !== "\n") ||
        (end !== text.length && text[end] !== "\n") ||
        !text.startsWith(label, hit.index) ||
        !text.startsWith("- " + mark.text + " ", start)
      )
        continue;
      // A copied passage or nested bullet cannot identify a unique source
      // location in the draft. Leave both occurrences as ordinary text.
      if (seen.has(turnId)) ambiguous.add(turnId);
      seen.add(turnId);
      candidates.push({ index, turnId, start, citationStart: hit.index, end });
    }
    candidates.sort((a, b) => a.start - b.start);
    let outer;
    for (const row of candidates) {
      if (outer && row.start < outer.end) {
        ambiguous.add(outer.turnId);
        ambiguous.add(row.turnId);
      }
      if (!outer || row.end > outer.end) outer = row;
    }
    return candidates.filter(
      ({ turnId, index }) =>
        !ambiguous.has(turnId) &&
        matches(marks.get(turnId), evidence(ctx, index)),
    );
  }
  // Only a complete, freshly resolved passage can supply evidence. A caret
  // uses the current line. A selection (including one trailing line break)
  // takes precedence. Unlinked text can only seed a local transcript search.
  function checkLine(ctx, text, start, end, links) {
    if (
      !string(text, limits.draft) ||
      !positive(start) ||
      !positive(end) ||
      start > end ||
      end > text.length
    )
      return { query: "" };
    const selected = start !== end;
    if (selected && text[end - 1] === "\n") end--;
    if (selected && start === end) return { query: "" };
    const passage = links.find((p) => start >= p.start && end <= p.end);
    if (passage) return { passage };
    if (!selected) {
      start = text.slice(0, start).lastIndexOf("\n") + 1;
      end = text.indexOf("\n", end);
      if (end === -1) end = text.length;
    }
    const words = text.slice(start, end).trim().replace(/^- /, "");
    if (words.includes("\n")) return { query: "" };
    // An intact label on a rewritten line is a useful lookup hint. Never
    // treat a typed number or even a valid label as a source link.
    const from = words.lastIndexOf(" [") + 1;
    const label = words.slice(from);
    const hit = /^\[([1-9]\d*) · /.exec(label);
    if (hit) {
      const index = Number(hit[1]) - 1;
      if (
        index < ctx.doc.captions.length &&
        label === citation(ctx.doc, { ...evidence(ctx, index), index })
      )
        return { query: "#" + hit[1], claim: words.slice(0, from).trimEnd() };
    }
    return { query: words.length <= 240 ? words : "" };
  }
  // A restore may reuse the current reviewed quote, never a finding's
  // interpretation. A proposal is checked against the unmodified record
  // in the worker, where its turn must still be available.
  function quoteSource(r, ctx, index, pending = false) {
    const { doc } = ctx;
    if (
      !r ||
      !current(r, doc) ||
      !isEnded(doc) ||
      r.draft?.stale ||
      r.cursor !== r.total ||
      r.removed ||
      doc.captionDelivery?.unconfirmedCount ||
      !positive(index) ||
      index >= r.cursor
    )
      return null;
    const { kind, mask, e } = analyse(ctx, index);
    const scanned = tag(r, index);
    if (
      scanned.kind !== kind ||
      scanned.mask !== mask ||
      mask &
        (flags.conflict | flags.changed | flags.skipped | flags.uncertain) ||
      !string(e.wording, limits.text) ||
      !e.original.trim() ||
      e.wording.trim() !== e.wording ||
      coverage(r, doc).gaps.some(
        ({ from, to }) => from <= e.at && (to == null || e.at < to),
      )
    )
      return null;
    const mark = r.marks.find((m) => m.turnId === e.turnId);
    if (pending)
      return !mark && suggestionKey(kind, mask, e.wording) ? e : null;
    return mark?.status === "approved" &&
      mark.included &&
      mark.sourceRevision === doc.revision &&
      mark.text === e.wording &&
      matches(mark, e)
      ? e
      : null;
  }
  // Match the same, previously linked bullet in a generated or saved
  // snapshot. A label in the editor is only a way to find that snapshot.
  // Replacing just the wording leaves even the citation bytes untouched.
  function quoteRestore(r, ctx, original, text, start, end) {
    if (
      !string(original, limits.draft) ||
      !original ||
      original === text ||
      !string(text, limits.draft)
    )
      return null;
    const before = draftPassages(r, ctx, text);
    const { query, claim } = checkLine(ctx, text, start, end, before);
    if (!claim || !string(claim, limits.text)) return null;
    const index = Number(query.slice(1)) - 1;
    const source = quoteSource(r, ctx, index);
    if (!source) return null;
    const { turnId, wording } = source;
    const label = citation(ctx.doc, { ...source, index });
    const prefix = "[" + (index + 1) + " · ";
    const row = text.slice(0, start).lastIndexOf("\n") + 1;
    const from = row + 2,
      to = from + claim.length,
      stop = to + 1 + label.length;
    // A continuation under the citation might qualify the statement.
    // Leave the whole passage to the reviewer in that case.
    const following = text.slice(stop + 1).split("\n", 1)[0];
    if (
      claim === wording ||
      (following.trim() && !following.startsWith("- ")) ||
      claim.trim() !== claim ||
      claim.startsWith("- ") ||
      wording.startsWith("- ") ||
      conflicting.test(claim) ||
      negation.test(claim) ||
      [claim, wording, source.original, source.speaker].some((part) =>
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}[\]]/u.test(part),
      ) ||
      (start !== end && (start !== row || end !== stop)) ||
      text.slice(row, stop) !== "- " + claim + " " + label ||
      (stop !== text.length && text[stop] !== "\n") ||
      text.indexOf(prefix) !== text.lastIndexOf(prefix) ||
      original.indexOf(prefix) !== original.lastIndexOf(prefix)
    )
      return null;
    const anchor = draftPassages(r, ctx, original).find(
      (p) => p.turnId === turnId && p.index === index,
    );
    if (
      !anchor ||
      original.slice(0, anchor.start).split("\n").length !==
        text.slice(0, row).split("\n").length
    )
      return null;
    const value = text.slice(0, from) + wording + text.slice(to);
    const links = draftPassages(r, ctx, value);
    const exact = links.find((p) => p.turnId === turnId);
    const rest = links.filter((p) => p !== exact);
    const shift = wording.length - claim.length;
    if (
      !exact ||
      exact.index !== index ||
      exact.start !== row ||
      exact.citationStart !== from + wording.length + 1 ||
      exact.end !== exact.citationStart + label.length ||
      rest.length !== before.length ||
      rest.some((p, i) => {
        const prior = before[i],
          delta = prior.start < row ? 0 : shift;
        return (
          p.turnId !== prior.turnId ||
          p.start !== prior.start + delta ||
          p.citationStart !== prior.citationStart + delta ||
          p.end !== prior.end + delta
        );
      })
    )
      return null;
    return { index, turnId, from, to, claim, wording, value, links };
  }
  // Search is local to this scan. Include both sides of a correction and
  // display-name changes. Exclude private annotations and register contents.
  function searchRows(rows, ctx, query) {
    const phrase = query.trim().toLowerCase();
    if (!phrase) return rows;
    const has = (s) => !!s && s.toLowerCase().includes(phrase);
    return rows.filter(({ i, mark }) => {
      const turn = ctx.doc.captions[i];
      return (
        has(turn.text) ||
        has(turn.rawSpeakerLabel) ||
        has(ctx.speakers.get(turn.speakerId)?.displayName) ||
        has(mark?.text) ||
        has(evidence(ctx, i).wording)
      );
    });
  }
  const templates = {
    recap: {
      order: [
        "decision",
        "action",
        "register",
        "question",
        "completed",
        "negated",
        "proposal",
        "discussion",
      ],
      subject: "Meeting recap",
      intro: "Here’s what I took away from our meeting.",
      closing: "Please flag any corrections or missing details. Thank you.",
    },
    team: {
      order: [
        "action",
        "register",
        "completed",
        "question",
        "decision",
        "negated",
        "proposal",
        "discussion",
      ],
      headings: {
        action: "Next steps",
        completed: "Progress reported",
        question: "Questions for the team",
      },
      subject: "Team update",
      intro: "Here are the latest updates and next steps from our meeting.",
      closing:
        "Please confirm any changes to responsibilities or timing before our next check-in.",
    },
    client: {
      order: [
        "decision",
        "negated",
        "action",
        "register",
        "question",
        "proposal",
        "completed",
        "discussion",
      ],
      headings: {
        negated: "Exceptions and exclusions",
        question: "Points to clarify",
        proposal: "Options for consideration",
      },
      subject: "Follow-up",
      intro:
        "Thank you for your time. Here’s my understanding of our conversation.",
      closing:
        "Does this match your understanding? Please let me know what you’d like to clarify.",
    },
    interview: {
      order: [
        "question",
        "discussion",
        "negated",
        "proposal",
        "decision",
        "completed",
        "action",
        "register",
      ],
      headings: {
        question: "Questions raised",
        discussion: "Topics discussed",
        negated: "Exceptions and qualifications",
      },
      subject: "Interview follow-up",
      intro:
        "Thank you for speaking with me. I’d like to check my notes with you.",
      closing:
        "Is there any context I should add or anything I’ve misunderstood?",
    },
    study: {
      order: [
        "discussion",
        "question",
        "negated",
        "proposal",
        "action",
        "register",
        "decision",
        "completed",
      ],
      headings: {
        discussion: "Key points",
        question: "Questions to revisit",
        negated: "Exceptions and limits",
        proposal: "Ideas to explore",
      },
      subject: "Study notes",
      intro: "Here are the points I noted for review.",
      closing: "Which points should we revisit or work through together?",
    },
    "one-on-one": {
      order: [
        "completed",
        "discussion",
        "action",
        "register",
        "question",
        "decision",
        "proposal",
        "negated",
      ],
      headings: {
        completed: "Progress discussed",
        discussion: "What we covered",
        question: "For our next conversation",
      },
      subject: "Our one-on-one",
      intro: "Thanks for taking the time to meet. Here’s what I noted.",
      closing:
        "What would you like to revisit next time, and where could I help?",
    },
  };
  function emailDefaults(style) {
    const template = Object.hasOwn(templates, style)
      ? templates[style]
      : templates.recap;
    return {
      greeting: style === "team" ? "Hi team," : "Hello,",
      opening: template.intro,
      closing: template.closing,
    };
  }
  function structure(style, options) {
    const template = Object.hasOwn(templates, style)
      ? templates[style]
      : templates.recap;
    const headings = {
      decision: "Decisions",
      action: "Commitments",
      question: "Questions to check",
      completed: "Reported completions",
      negated: "Negations and exceptions",
      proposal: "Proposals",
      discussion: "Discussion",
      register: "Selected register entries",
      ...template.headings,
    };
    // An arrangement can rename and order categories, never omit evidence
    // or change the classification of a finding.
    const layout = options.layout;
    const custom = layout?.order;
    const baseOrder =
      Array.isArray(custom) &&
      custom.length === template.order.length &&
      template.order.every((key) => custom.includes(key))
        ? custom
        : template.order;
    for (const kind of template.order) {
      const heading = layout?.names?.[kind];
      if (
        typeof heading === "string" &&
        heading.trim() &&
        heading.length <= 80 &&
        !/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(heading)
      )
        headings[kind] = heading.trim();
    }
    const order = baseOrder.includes(options.lead)
      ? [options.lead, ...baseOrder.filter((k) => k !== options.lead)]
      : baseOrder;
    return { template, order, headings };
  }
  function sectionLabels(options) {
    const { order, headings } = structure(options.base, options);
    return order.map((kind) => ({ kind, heading: headings[kind] }));
  }
  function renderText(style, template, title, warning, groups, options) {
    const defaults = emailDefaults(style);
    const phrase = (key) =>
      (typeof options[key] === "string" && options[key].trim()) ||
      defaults[key];
    const minutes =
      options.output === "email"
        ? ""
        : [title, warning, ...groups].join("\n\n");
    const email =
      options.output === "minutes"
        ? ""
        : [
            "Subject — " +
              ((typeof options.subject === "string" &&
                options.subject.trim()) ||
                template.subject) +
              " · " +
              title,
            phrase("greeting"),
            phrase("opening") + " " + warning,
            ...groups,
            phrase("closing"),
          ].join("\n\n");
    return { minutes, email };
  }
  function sampleSections(options) {
    const { template, order, headings } = structure(options.base, options);
    const sections = order.filter(
      (key) =>
        key === options.lead ||
        !!options.layout?.names?.[key] ||
        !!options.layout?.order?.length ||
        ["decision", "question", "action"].includes(key),
    );
    return { template, sections, headings };
  }
  function sampleOrder(options) {
    const { sections, headings } = sampleSections(options);
    return sections.map((key) => headings[key]);
  }
  // Use the exact formatter with explicitly fictional examples. Never read a
  // meeting to demonstrate what changing a preference would do.
  function sampleStyle(options) {
    const style = options.base;
    const { template, sections, headings } = sampleSections(options);
    const examples = {
      decision: "The workshop will be online.",
      action: "Alex will send the invitation.",
      question: "Should we add a practice session?",
      proposal: "Consider a shorter opening.",
      discussion: "The group discussed timing.",
      completed: "The slides are ready.",
      negated: "The date is still undecided.",
      register: "Check access · Lee · Friday · Open",
    };
    const groups = sections.map(
      (key) => headings[key] + "\n- " + examples[key],
    );
    const result = renderText(
      style,
      template,
      "Workshop",
      "This recap covers selected points only.",
      groups,
      options,
    );
    return options.output === "minutes" ? result.minutes : result.email;
  }
  function compose(r, doc, actions = [], style = "recap", options = {}) {
    demand(
      current(r, doc) && isEnded(doc),
      "The meeting changed. Review the updated source first.",
    );
    const picks = approved(r, doc).filter((item) => item.included);
    const { reviewedCount, gaps, unconfirmed } = coverage(r, doc);
    demand(
      picks.length || actions.length,
      "Choose at least one approved finding or register entry.",
    );
    const warning =
      reviewedCount < r.total || gaps.length || unconfirmed
        ? "Check coverage. Some material may be missing or awaiting review."
        : "This recap covers selected points only.";
    const { template, order, headings } = structure(style, options);
    const groups = [];
    for (const kind of order) {
      const rows =
        kind === "register"
          ? actions.map(
              (a) =>
                "- " +
                [
                  a.text || a.description,
                  a.owner || "Unassigned",
                  a.due
                    ? a.due + (a.zone ? " (" + a.zone + ")" : "")
                    : "No due date",
                  a.status,
                ]
                  .filter(Boolean)
                  .join(" · "),
            )
          : picks
              .filter((item) => item.kind === kind)
              .map((item) => "- " + item.text + " " + citation(doc, item));
      if (rows.length) groups.push(headings[kind] + "\n" + rows.join("\n"));
    }
    const zone = typeof options.zone === "string" ? options.zone.trim() : "";
    const date = new Date(doc.startedAt);
    const title =
      (doc.title || "Meeting") +
      " · " +
      (zone
        ? date.toLocaleDateString(undefined, { timeZone: zone }) +
          " (" +
          zone +
          ")"
        : date.toLocaleDateString());
    const { minutes, email } = renderText(
      style,
      template,
      title,
      warning,
      groups,
      options,
    );
    demand(
      minutes.length <= limits.draft && email.length <= limits.draft,
      "Choose fewer findings for this draft. No text was truncated.",
    );
    return { minutes, email };
  }
  function saveDraft(r, doc, { minutes, email }, approve = false) {
    const edit = next(r, doc);
    const draft = {
      minutes,
      email,
      stale: false,
      approved: approve,
      updatedAt: Date.now(),
    };
    demand(
      validDraft(draft) && (minutes.trim() || email.trim()),
      "Enter minutes or a follow-up draft within the displayed limit.",
    );
    edit.priorDraft = r.draft;
    edit.draft = draft;
    return capacity(edit);
  }
  function undoDraft(r, doc) {
    demand(r.priorDraft, "No earlier draft is available.");
    return capacity({
      ...next(r, doc),
      draft: r.priorDraft,
      priorDraft: r.draft,
    });
  }
  root.MinutesMeetingReview = Object.freeze({
    labels,
    styles,
    highlights,
    searchRows,
    limits,
    flags,
    classify,
    validate,
    remap,
    empty,
    current,
    prepare,
    context,
    evidence,
    tag,
    reasons,
    scanChunk,
    scan,
    decide,
    undo,
    approved,
    coverage,
    reviewRows,
    suggestionKey,
    wordingKey,
    shortlist,
    acceptSelection,
    citation,
    draftPassages,
    checkLine,
    quoteSource,
    quoteRestore,
    emailDefaults,
    sampleStyle,
    sampleOrder,
    sectionLabels,
    compose,
    saveDraft,
    undoDraft,
  });
})(/** @type {any} */ (globalThis));
