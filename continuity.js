/* Project-scoped, revisioned records. Persist accepted facts separately from
 * machine candidates. This module performs no I/O and never schedules work. */
(function (root) {
  "use strict";
  const states = ["open", "in progress", "blocked", "completed", "canceled"];
  const decisionStates = ["agreed", "disputed", "superseded", "withdrawn"];
  const uuid = (v) =>
    typeof v === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
  const time = (t) => Number.isSafeInteger(t) && t >= 0 && t < 8640000000000000;
  const text = (v, n, required = false) =>
    typeof v === "string" &&
    v.length <= n &&
    (!required || !!v.trim()) &&
    !v.includes("\u0000");
  const fields = (v, names) =>
    v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).length === names.length &&
    names.every((k) => Object.hasOwn(v, k));
  const size = (v) => new TextEncoder().encode(JSON.stringify(v)).byteLength;
  function check(
    ok,
    message = "The project record is invalid. Keep the original.",
    code = "project-invalid",
  ) {
    if (!ok)
      throw Object.assign(new Error(message), { code, retryable: false });
  }
  function changed(ok) {
    check(
      ok,
      "This project or meeting changed. Reopen it to review the latest copy.",
      "project-changed",
    );
  }
  const validZones = new Set();
  function validZone(zone) {
    if (validZones.has(zone)) return true;
    if (!text(zone, 80, true)) return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      if (validZones.size < 64) validZones.add(zone);
      return true;
    } catch {
      return false;
    }
  }
  function day(at, zone) {
    const parts = new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: zone,
    }).formatToParts(at);
    const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return values.year + "-" + values.month + "-" + values.day;
  }
  function dateOnly(v) {
    if (!/^\d{4}-\d\d-\d\d$/.test(v)) return false;
    const d = new Date(v + "T12:00:00Z");
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }
  // Only unambiguous calendar expressions are suggestions. A weekday with
  // no explicit date stays unresolved, even if the caller has a default zone.
  function suggestDate(raw, at, zone) {
    const value = raw.trim().toLowerCase();
    if (dateOnly(value)) return value;
    if (!validZone(zone) || !time(at)) return "";
    const m = /^(?:in )?(\d{1,3}) (?:calendar )?days?$/.exec(value);
    const plus =
      value === "today"
        ? 0
        : value === "tomorrow"
          ? 1
          : m && /^in /.test(value)
            ? Number(m[1])
            : null;
    if (plus === null) return "";
    const d = new Date(day(at, zone) + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + plus);
    return d.toISOString().slice(0, 10);
  }
  function overdue(v, now = Date.now()) {
    return (
      !!v.due &&
      states.slice(0, 3).includes(v.status) &&
      v.due < day(now, v.zone)
    );
  }
  function directory() {
    return { version: 1, revision: 0, links: [], archived: [] };
  }
  function board(projectId) {
    return {
      version: 1,
      projectId,
      revision: 0,
      actions: [],
      decisions: [],
      agenda: "",
      agendaHistory: [],
    };
  }
  const latest = (item) => item.events[item.events.length - 1];
  const linkValid = (r) =>
    fields(r, ["sessionId", "startedAt", "projectId", "zone", "assignedAt"]) &&
    text(r.sessionId, 512, true) &&
    time(r.startedAt) &&
    uuid(r.projectId) &&
    validZone(r.zone) &&
    time(r.assignedAt);
  function validateDirectory(d) {
    check(
      fields(d, ["version", "revision", "links", "archived"]) &&
        d.version === 1 &&
        time(d.revision) &&
        Array.isArray(d.links) &&
        d.links.length <= 5000 &&
        d.links.every(linkValid) &&
        new Set(d.links.map((l) => l.sessionId)).size === d.links.length &&
        Array.isArray(d.archived) &&
        d.archived.length <= 48 &&
        d.archived.every(uuid) &&
        new Set(d.archived).size === d.archived.length,
    );
    return d;
  }
  const sourceValid = (r) =>
    fields(r, [
      "sessionId",
      "startedAt",
      "turnId",
      "slideId",
      "sourceRevision",
      "slideRevision",
    ]) &&
    text(r.sessionId, 512, true) &&
    time(r.startedAt) &&
    text(r.turnId, 512) &&
    text(r.slideId, 64) &&
    (!r.slideId || uuid(r.slideId)) &&
    time(r.sourceRevision) &&
    text(r.slideRevision, 64) &&
    !!(r.turnId || r.slideId);
  function validateBoard(b) {
    check(
      fields(b, [
        "version",
        "revision",
        "projectId",
        "actions",
        "decisions",
        "agenda",
        "agendaHistory",
      ]) &&
        b.version === 1 &&
        time(b.revision) &&
        uuid(b.projectId) &&
        text(b.agenda, 16000) &&
        Array.isArray(b.agendaHistory) &&
        b.agendaHistory.length <= 200 &&
        b.agendaHistory.every(
          (a) => fields(a, ["at", "text"]) && time(a.at) && text(a.text, 16000),
        ),
    );
    const ids = new Set();
    for (const kind of ["actions", "decisions"]) {
      const items = b[kind];
      check(Array.isArray(items) && items.length <= 2000);
      for (const item of items) {
        check(
          fields(item, ["id", "events"]) &&
            uuid(item.id) &&
            !ids.has(item.id) &&
            Array.isArray(item.events) &&
            item.events.length > 0 &&
            item.events.length <= 500,
        );
        ids.add(item.id);
        for (const e of item.events) {
          check(
            fields(e, [
              "at",
              "operation",
              "text",
              "owner",
              "due",
              "rawDue",
              "zone",
              "status",
              "note",
              "source",
              "related",
              "opId",
            ]) &&
              time(e.at) &&
              text(e.operation, 50, true) &&
              text(e.text, 2000, true) &&
              text(e.owner, 180) &&
              text(e.rawDue, 200) &&
              text(e.due, 10) &&
              (!e.due || dateOnly(e.due)) &&
              validZone(e.zone) &&
              (kind === "actions" ? states : decisionStates).includes(
                e.status,
              ) &&
              text(e.note, 1500, true) &&
              (e.source === null || sourceValid(e.source)) &&
              uuid(e.opId) &&
              (!e.related || uuid(e.related)) &&
              typeof e.related === "string" &&
              e.related !== item.id,
          );
        }
      }
      const relatedIds = new Map(items.map((i) => [i.id, i]));
      const checked = new Set();
      for (const item of items)
        for (const event of item.events)
          if (event.related) check(relatedIds.has(event.related));
      for (const item of items) {
        const seen = new Set();
        let r = item;
        while (r && !checked.has(r.id)) {
          check(!seen.has(r.id), "Related items would form a loop.");
          seen.add(r.id);
          const next = latest(r).related;
          r = next && relatedIds.get(next);
        }
        for (const link of seen) checked.add(link);
      }
    }
    check(
      size(b) <= 4 * 1024 * 1024,
      "This register is at capacity. Back up the project before continuing.",
      "project-limit",
    );
    return b;
  }
  // Parse locally. Only the identifier ever enters an action event.
  function issueKey(value) {
    if (typeof value !== "string" || value.length > 4096) return "";
    const raw = value.trim();
    if (/[\s\\\p{Cc}\p{Cf}]/u.test(raw)) return "";
    const url =
      /^https:\/\/linear\.app\/[a-z0-9][a-z0-9_-]{0,79}\/issue\/([^/?#]+)(?:\/[^/?#]*)?(?:[?#].*)?$/i.exec(
        raw,
      );
    const key = url ? url[1] : raw;
    return /^[A-Za-z][A-Za-z0-9]{0,15}-[1-9][0-9]{0,9}$/.test(key)
      ? key.toUpperCase()
      : "";
  }
  const issueMarker = "\nIssue key · ";
  const issueLine = (key) => issueMarker + key;
  function issueReference(item) {
    // Undo restores the event two positions back. Only a dedicated operation
    // with a canonical final line counts, never a key in an ordinary note.
    const note = latest(item).note;
    let current = item.events.length - 1;
    for (let i = current; i >= 0; i--) {
      const event = item.events[i];
      const operation = event.operation.replace(/ · source removed$/, "");
      if (operation === "undo") {
        if (current === i) current -= 2;
        i--;
      } else if (operation === "issue unlinked") break;
      else if (operation === "issue linked") {
        const original = item.events[i - 1]?.note;
        if (!original) break;
        const key = issueKey(
          event.note.slice(original.length + issueMarker.length),
        );
        if (!key || event.note !== original + issueLine(key)) break;
        return {
          key,
          note: current === i && note === event.note ? original : note,
        };
      }
    }
    return { key: "", note };
  }
  function actionNote(item) {
    const { key, note } = issueReference(item);
    return key ? note + issueLine(key) : note;
  }
  function issueProblem(items, item, key) {
    if (!key || key !== issueKey(key))
      return "Enter a key like WEB-42 or a secure Linear issue URL.";
    if (
      items.some(
        (other) =>
          other.id !== item.id &&
          states.slice(0, 3).includes(latest(other).status) &&
          issueReference(other).key === key,
      )
    )
      return key + " is already linked to another active task in this project.";
    if (latest(item).note.length + issueLine(key).length > 1500)
      return "This note has no room for an issue key. Add a shorter note in Edit first.";
    return "";
  }
  // One accepted line per task. Write a normal board in one transaction,
  // so an invalid line can never leave part of a set saved. Replays must
  // match every original receipt, never just the first operation ID.
  const manualLimit = 25;
  function noteLines(value) {
    if (typeof value !== "string" || value.length > 52000) return [];
    const lines = value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.length > 1 &&
      lines.length <= manualLimit &&
      lines.every((line) => text(line, 2000, true))
      ? lines
      : [];
  }
  function manualActions(original, input, at) {
    check(
      fields(input, [
        "manualActions",
        "confirmed",
        "expectedRevision",
        "zone",
      ]) &&
        input.confirmed === true &&
        time(input.expectedRevision) &&
        validZone(input.zone) &&
        Array.isArray(input.manualActions) &&
        input.manualActions.length > 0 &&
        input.manualActions.length <= manualLimit,
    );
    const ids = new Set();
    const entries = input.manualActions.map((row) => {
      check(
        fields(row, ["text", "owner", "due", "opId", "distinct"]) &&
          text(row.text, 2000, true) &&
          text(row.owner, 180) &&
          text(row.due, 10) &&
          (!row.due || dateOnly(row.due)) &&
          uuid(row.opId) &&
          !ids.has(row.opId) &&
          typeof row.distinct === "boolean",
      );
      ids.add(row.opId);
      return {
        at,
        opId: row.opId,
        operation: "confirmed",
        text: row.text.trim(),
        owner: row.owner.trim(),
        due: row.due,
        rawDue: "",
        zone: input.zone,
        status: "open",
        note: "Entered manually.",
        source: null,
        related: "",
      };
    });
    const prior = new Map();
    for (const item of [...original.actions, ...original.decisions]) {
      for (const event of item.events)
        if (ids.has(event.opId)) {
          changed(
            !prior.has(event.opId) &&
              event === item.events[0] &&
              original.actions.includes(item),
          );
          prior.set(event.opId, event);
        }
    }
    if (prior.size) {
      changed(
        original.revision === input.expectedRevision + 1 &&
          entries.every((entry) => {
            const old = prior.get(entry.opId);
            return (
              old &&
              Object.keys(entry).every((k) => k === "at" || entry[k] === old[k])
            );
          }),
      );
      return original;
    }
    changed(original.revision === input.expectedRevision);
    check(
      original.actions.length + entries.length <= 2000,
      "The register is full.",
      "project-limit",
    );
    const existing = new Set(
      original.actions.map((item) => fold(latest(item).text)),
    );
    for (const [i, entry] of entries.entries()) {
      const key = fold(entry.text);
      check(
        !existing.has(key) || input.manualActions[i].distinct,
        "Check the matching descriptions before confirming.",
      );
      existing.add(key);
    }
    const next = structuredClone(original);
    for (const entry of entries)
      next.actions.push({ id: crypto.randomUUID(), events: [entry] });
    next.revision++;
    return validateBoard(next);
  }
  function change(original, input, at = Date.now()) {
    if (input && Object.hasOwn(input, "manualActions"))
      return manualActions(original, input, at);
    const { kind, id, opId } = input;
    check(kind === "actions" || kind === "decisions");
    check(uuid(opId));
    if (original[kind].some((item) => item.events.some((e) => e.opId === opId)))
      return original;
    changed(original.revision === input.expectedRevision);
    const b = structuredClone(original);
    const items = b[kind];
    const item = items.find((i) => i.id === id);
    if (id) changed(!!item);
    let event;
    if (input.undo) {
      check(item?.events.length >= 2, "There is no prior state to restore.");
      event = {
        ...structuredClone(item.events.at(-2)),
        at,
        operation: "undo",
        opId,
      };
    } else if (Object.hasOwn(input, "issueKey")) {
      const key = input.issueKey;
      check(
        kind === "actions" &&
          item &&
          input.confirmed === true &&
          typeof key === "string",
      );
      const old = latest(item);
      const reference = issueReference(item);
      changed(
        states.slice(0, 3).includes(old.status) &&
          !old.related &&
          Boolean(key) !== Boolean(reference.key),
      );
      if (key) {
        const problem = issueProblem(items, item, key);
        check(!problem, problem);
      }
      // Copy the saved action, including any blocker and its citation. No
      // caller-supplied action fields can change during this operation.
      event = {
        ...structuredClone(old),
        opId,
        at,
        operation: key ? "issue linked" : "issue unlinked",
        note: key ? old.note + issueLine(key) : reference.note,
      };
    } else {
      const v = input.value;
      check(
        v?.confirmed === true,
        "Review the details and confirm this change.",
      );
      const link = v.related || "";
      check(
        !link || items.some((i) => i.id === link && i.id !== id),
        "Select a different, existing related item.",
      );
      if (link)
        check(
          kind === "actions"
            ? v.status === "canceled"
            : v.status === "superseded",
          "Resolve the earlier item before linking it.",
        );
      const operation = link
        ? kind === "actions"
          ? "merged into"
          : "superseded by"
        : item
          ? "updated"
          : "confirmed";
      event = {
        at,
        opId,
        operation,
        text: v.text.trim(),
        owner: v.owner.trim(),
        due: v.due,
        rawDue: v.rawDue.trim(),
        zone: v.zone,
        status: v.status,
        note:
          v.note.trim() ||
          (v.source ? "Confirmed from meeting evidence." : "Entered manually."),
        source: v.source || null,
        related: link,
      };
      check(
        !event.due || dateOnly(event.due),
        "Enter a calendar date or leave it unknown.",
      );
      if (event.status === "completed" || event.status === "blocked")
        check(
          v.note.trim() || v.source,
          "Add a note or meeting source for this change.",
        );
    }
    if (item) item.events.push(event);
    else items.push({ id: crypto.randomUUID(), events: [event] });
    b.revision++;
    return validateBoard(b);
  }
  function saveAgenda(original, m) {
    changed(m.expectedRevision === original.revision);
    const b = structuredClone(original);
    if (b.agenda === m.text) return b;
    b.agendaHistory.push({ text: b.agenda, at: Date.now() });
    b.agenda = m.text;
    b.revision++;
    return validateBoard(b);
  }
  // A move or deletion removes the affected evidence from every event.
  // Slide removal can leave a valid turn citation. Issue links and Undo
  // depend on the operation history even after all evidence is gone.
  function unlink(original, ids, slideId = null) {
    let n = 0;
    const b = structuredClone(original);
    for (const item of [...b.actions, ...b.decisions])
      for (const e of item.events)
        if (
          e.source &&
          ids.has(e.source.sessionId) &&
          (slideId === null || e.source.slideId === slideId)
        ) {
          const preserve = ["issue linked", "issue unlinked", "undo"].includes(
            e.operation,
          );
          if (slideId !== null && e.source.turnId) {
            e.source = { ...e.source, slideId: "", slideRevision: "" };
            if (!preserve) e.operation = "slide removed";
          } else {
            e.source = null;
            e.operation = preserve
              ? e.operation + " · source removed"
              : "source removed";
          }
          n++;
        }
    if (n) b.revision++;
    return { board: b, n };
  }
  function remapBoard(original, pid, meetings, slides) {
    const b = structuredClone(original);
    b.projectId = pid;
    const items = [...b.actions, ...b.decisions];
    const ids = new Map(items.map((i) => [i.id, crypto.randomUUID()]));
    const ops = new Map();
    for (const item of items) {
      item.id = ids.get(item.id);
      for (const e of item.events) {
        if (!ops.has(e.opId)) ops.set(e.opId, crypto.randomUUID());
        e.opId = ops.get(e.opId);
        if (e.related) e.related = ids.get(e.related);
        if (!e.source) continue;
        if (e.source.slideId)
          e.source.slideId = slides
            .get(e.source.sessionId)
            ?.get(e.source.slideId);
        e.source.sessionId = meetings.get(e.source.sessionId);
      }
    }
    return validateBoard(b);
  }
  const fold = (s) =>
    String(s || "")
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  // Short, observed strings only. Segment each turn independently so a
  // sentence break, a skipped word or a speaker change cannot form a phrase.
  // Keep the original spelling for display and use the same key as search.
  const topicLimits = Object.freeze({
    meetings: 12,
    turns: 100,
    characters: 24000,
    perTurn: 4096,
    phrases: 512,
    length: 48,
    suggestions: 6,
    excerpt: 144,
  });
  // Visit the three anchor turns first, then their neighbors. Interleave
  // regions so a text or vocabulary limit cannot favor just the opening.
  // All positions belong to at most three distinct storage chunks.
  function topicPositions(total, chunkSize) {
    check(
      time(total) &&
        time(chunkSize) &&
        chunkSize > 0 &&
        chunkSize <= topicLimits.turns,
    );
    const positions = new Set();
    const middle = Math.floor(total / 2),
      last = total - 1;
    const chunk = (i) => Math.floor(i / chunkSize);
    function take(index, anchor) {
      if (
        index >= 0 &&
        index < total &&
        chunk(index) === chunk(anchor) &&
        positions.size < topicLimits.turns
      )
        positions.add(index);
    }
    for (
      let i = 0;
      i < chunkSize && positions.size < Math.min(total, topicLimits.turns);
      i++
    ) {
      take(i, 0);
      take(middle - i, middle);
      take(last - i, last);
      take(middle + i, middle);
    }
    return [...positions];
  }
  function topicSample(lines, positions = []) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
    const phrases = new Map();
    let scanned = 0,
      characters = 0;
    scan: for (const line of lines) {
      if (
        scanned === topicLimits.turns ||
        line.length > topicLimits.perTurn ||
        characters + line.length > topicLimits.characters
      )
        break;
      characters += line.length;
      const pending = new Map();
      const position = positions[scanned] ?? scanned;
      let additions = 0,
        priorStart = 0;
      let previous = "",
        separated = false;
      for (const { segment, index, isWordLike } of segmenter.segment(line)) {
        if (/^[ \t]+$/u.test(segment)) {
          separated = true;
          continue;
        }
        // Short acronyms and uncased scripts can carry meaning in just
        // two letters. Avoid relying on a language-specific word list.
        if (
          !isWordLike ||
          segment.length > topicLimits.length ||
          !/^[\p{L}\p{M}]+$/u.test(segment) ||
          (segment.length < 4 &&
            !/^[\p{Lu}\p{Lo}][\p{Lu}\p{Lo}\p{M}]+$/u.test(segment))
        ) {
          previous = "";
          continue;
        }
        const key = fold(segment);
        const pair =
          previous &&
          separated &&
          index + segment.length - priorStart <= topicLimits.length &&
          fold(previous) !== key
            ? previous + " " + segment
            : "";
        for (const value of [segment, pair]) {
          if (!value || value.length > topicLimits.length) continue;
          const k = fold(value);
          const earlier = phrases.get(k);
          if (
            k.length > topicLimits.length ||
            earlier?.position <= position ||
            pending.has(k)
          )
            continue;
          if (!earlier) additions++;
          if (phrases.size + additions > topicLimits.phrases) break scan;
          pending.set(k, {
            value,
            position,
            hit: [
              scanned,
              value === pair ? priorStart : index,
              index + segment.length,
            ],
          });
        }
        previous = segment;
        priorStart = index;
        separated = false;
      }
      for (const [key, value] of pending) phrases.set(key, value);
      scanned++;
    }
    const entries = [...phrases.values()];
    return {
      scanned,
      phrases: entries.map((e) => e.value),
      hits: entries.map((e) => e.hit),
    };
  }
  // Use original offsets, not offsets into case-folded or normalized text.
  function topicExcerpt(page, phrase) {
    const key = fold(phrase);
    const i = page.phrases.findIndex((p) => fold(p) === key);
    if (i < 0) return null;
    const [source, start, end] = page.hits[i];
    const row = page.sources[source];
    changed(
      time(source) &&
        row &&
        time(start) &&
        time(end) &&
        start < end &&
        end <= row.text.length &&
        end - start <= topicLimits.length &&
        fold(row.text.slice(start, end)) === key,
    );
    const { position, at, reviewed, text } = row;
    const spare = Math.max(0, topicLimits.excerpt - (end - start));
    let left = Math.max(0, start - Math.floor(spare / 2));
    let right = Math.min(text.length, end + spare - (start - left));
    left = Math.min(left, Math.max(0, right - topicLimits.excerpt));
    if (left && /[\uDC00-\uDFFF]/u.test(text[left])) left++;
    if (right < text.length && /[\uDC00-\uDFFF]/u.test(text[right])) right--;
    return {
      position,
      at,
      reviewed,
      before: (left ? "…" : "") + text.slice(left, start),
      match: text.slice(start, end),
      after: text.slice(end, right) + (right < text.length ? "…" : ""),
    };
  }
  function sharedTopics(samples) {
    check(samples.length <= topicLimits.meetings);
    const counts = new Map();
    for (const sample of samples) {
      check(Array.isArray(sample) && sample.length <= topicLimits.phrases);
      const seen = new Set();
      for (const phrase of sample) {
        check(
          text(phrase, topicLimits.length, true) &&
            /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)?$/u.test(phrase),
        );
        const key = fold(phrase);
        check(key.length <= topicLimits.length);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!counts.has(key)) counts.set(key, { phrase, count: 0 });
        counts.get(key).count++;
      }
    }
    const choices = [...counts.values()].filter(({ count }) => count >= 2);
    choices.sort(
      (a, b) =>
        b.count - a.count ||
        Number(b.phrase.includes(" ")) - Number(a.phrase.includes(" ")) ||
        b.phrase.length - a.phrase.length,
    );
    const result = [],
      covered = new Set();
    for (const entry of choices) {
      // At equal coverage keep one specific phrase instead of filling
      // every slot with its components and overlapping pairs.
      const tokens = fold(entry.phrase)
        .split(" ")
        .map((t) => entry.count + ":" + t);
      if (tokens.some((t) => covered.has(t))) continue;
      for (const t of tokens) covered.add(t);
      result.push(entry);
      if (result.length === topicLimits.suggestions) break;
    }
    return result;
  }
  const words = (v) =>
    new Set(
      fold(v)
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter(
          (w) =>
            w.length > 2 &&
            ![
              "the",
              "and",
              "from",
              "for",
              "this",
              "send",
              "with",
              "our",
              "will",
              "that",
              "who",
              "what",
              "when",
              "where",
              "did",
              "was",
              "has",
              "any",
              "have",
              "can",
              "would",
              "they",
            ].includes(w),
        ) || [],
    );
  // Undo and citation removal can replace the operation label. The canceled
  // action still points to its survivor. Decisions use a different status.
  function isMergedAction(item) {
    const event = latest(item);
    return (
      event.operation === "merged into" ||
      (event.status === "canceled" && !!event.related)
    );
  }
  function similar(items, value, skip = "") {
    const input = words(value);
    if (!input.size) return [];
    return items
      .filter((i) => i.id !== skip && !isMergedAction(i))
      .map((i) => {
        const set = words(latest(i).text);
        const score =
          [...input].filter((t) => set.has(t)).length /
          Math.max(input.size, set.size);
        return { item: i, score };
      })
      .filter((r) => r.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((r) => r.item);
  }
  function filter(items, f, now = Date.now()) {
    return items.filter((i) => {
      const e = latest(i);
      return (
        (!f.status || e.status === f.status) &&
        (!f.owner || fold(e.owner).includes(fold(f.owner))) &&
        (!f.sessionId ||
          i.events.some((v) => v.source?.sessionId === f.sessionId)) &&
        (!f.overdue || overdue(e, now)) &&
        (!f.from || e.due >= f.from) &&
        (!f.to || (e.due && e.due <= f.to)) &&
        (!f.query ||
          fold([e.text, e.note, e.owner].join(" ")).includes(fold(f.query)))
      );
    });
  }
  function csvRows(rows) {
    const cell = (v) => {
      const raw = String(v ?? "");
      return (
        '"' +
        (/^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]|^[\t\n\r]/u.test(raw) ? "'" : "") +
        raw.replaceAll('"', '""') +
        '"'
      );
    };
    return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
  }
  function csv(items) {
    return csvRows([
      [
        "Action",
        "Owner",
        "Due date",
        "Original expression",
        "Time zone",
        "Status",
        "Overdue",
        "Updated UTC",
        "Note",
        "Meeting",
        "Turn",
        "Slide",
      ],
      ...items.map((i) => {
        const v = latest(i);
        return [
          v.text,
          v.owner,
          v.due,
          v.rawDue,
          v.zone,
          v.status,
          overdue(v) ? "yes" : "no",
          new Date(v.at).toISOString(),
          actionNote(i),
          v.source?.sessionId,
          v.source?.turnId,
          v.source?.slideId,
        ];
      }),
    ]);
  }
  // A register search can match any event. A handoff uses one meeting only,
  // following the most recent citation through subsequent manual edits.
  function taskGroups(items, meetings, sessionId = "") {
    const groups = new Map(
      meetings.map((meeting) => [meeting.id, { meeting, items: [] }]),
    );
    const unlinked = { meeting: null, items: [] };
    for (const item of items) {
      const e = latest(item);
      if (!states.slice(0, 3).includes(e.status) || e.related) continue;
      const source = item.events.findLast(
        (v) => v.source || v.operation.endsWith("source removed"),
      )?.source;
      if (sessionId && source?.sessionId !== sessionId) continue;
      if (!source) unlinked.items.push(item);
      else {
        const group = groups.get(source.sessionId);
        if (group?.meeting.startedAt === source.startedAt)
          group.items.push(item);
      }
    }
    return [...groups.values(), unlinked].filter((g) => g.items.length);
  }
  // Keep the shareable fields independent of the full register schema.
  // A pasted newline in a title or name must not start a second task.
  function handoff(items, { owners = false, dates = true, csv = false } = {}) {
    const line = (v) => v.replace(/[\s\p{Cc}]+/gu, " ").trim();
    const rows = items.map((item) => {
      const e = latest(item);
      const fields = [line(e.text)];
      if (owners) fields.push(line(e.owner) || (csv ? "" : "Unassigned"));
      if (dates)
        fields.push(csv ? e.due : e.due ? "Due " + e.due : "No confirmed date");
      return fields;
    });
    if (!csv) return rows.map((row) => "- [ ] " + row.join(" · ")).join("\n");
    const header = ["Task"];
    if (owners) header.push("Owner");
    if (dates) header.push("Due date");
    return csvRows([header, ...rows]);
  }
  function citation(doc, turnId = "", slide = null) {
    return {
      sessionId: doc.id,
      startedAt: doc.startedAt,
      sourceRevision: doc.revision,
      turnId: turnId || slide?.turnId || "",
      slideId: slide?.id || "",
      slideRevision: slide?.revision || "",
    };
  }
  function verifySource(source, doc, slides) {
    check(
      sourceValid(source) &&
        doc?.id === source.sessionId &&
        doc.startedAt === source.startedAt,
      "Source meeting is unavailable.",
    );
    const turn =
      source.turnId && doc.captions.find((t) => t.id === source.turnId);
    const slide = source.slideId && slides.find((s) => s.id === source.slideId);
    check(
      (!source.turnId || turn) && (!source.slideId || slide),
      "The cited source is unavailable. Repair its link.",
    );
    return {
      stale:
        source.sourceRevision !== doc.revision ||
        !!(slide && source.slideRevision !== slide.revision),
      turn,
      slide,
    };
  }
  root.MinutesContinuity = Object.freeze({
    states,
    decisionStates,
    day,
    dateOnly,
    validZone,
    overdue,
    suggestDate,
    linkValid,
    directory,
    board,
    latest,
    validateDirectory,
    validateBoard,
    change,
    noteLines,
    saveAgenda,
    unlink,
    remapBoard,
    words,
    fold,
    topicLimits,
    topicPositions,
    topicSample,
    topicExcerpt,
    sharedTopics,
    isMergedAction,
    similar,
    filter,
    csv,
    taskGroups,
    handoff,
    issueKey,
    issueReference,
    issueProblem,
    actionNote,
    sourceValid,
    citation,
    verifySource,
    check,
    changed,
    time,
    uuid,
    fields,
    size,
    text,
  });
})(/** @type {any} */ (globalThis));
