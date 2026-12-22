/* Pure agenda checks shared by the compact project read and the register.
 * No DOM, storage or transport. A saved line is reusable only at its
 * exact confirmed event, even when plain text looks similar. */
(function (root) {
  "use strict";
  const C = root.MinutesContinuity;
  const first = (s) => s[0].toUpperCase() + s.slice(1);
  const entry = (kind) => (kind === "actions" ? "action" : "decision");
  const active = (e) => ["open", "in progress", "blocked"].includes(e.status);

  function topicKey(s) {
    return s
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s+/u, "")
      .replace(/\s+/gu, " ")
      .toLowerCase();
  }
  // Compare with the versions actually on the agenda, not a meeting date.
  // Only one exact link can be advanced. Similar notes are never links.
  function agendaTaskReview(existing, items, snapshot) {
    const lines = existing.split("\n"),
      slots = new Map(),
      plain = new Map();
    lines.forEach((line, pos) => {
      const key = topicKey(line);
      const ref = /^\[action (\d+)\b(?:\.(\d+)\])?/.exec(key);
      if (!ref) {
        if (key && !plain.has(key)) plain.set(key, pos);
        return;
      }
      const index = Number(ref[1]) - 1;
      if (!slots.has(index)) slots.set(index, []);
      slots.get(index).push({ pos, version: Number(ref[2]) - 1 });
    });
    const additions = [],
      updates = [],
      manual = [];
    let current = 0,
      skipped = 0;
    items.forEach((item, index) => {
      const last = item.events.length - 1,
        task = item.events[last];
      const closed = !active(task) || !!task.related;
      const matches = slots.get(index);
      if (!matches) {
        if (closed) return;
        const pos = plain.get(topicKey(task.text));
        if (pos !== undefined) {
          skipped++;
          manual.push({ index, pos, reason: "Matches a plain note" });
          return;
        }
        additions.push({ index, after: snapshot(item, last, index) });
        return;
      }
      const { pos, version } = matches[0];
      const prior = item.events[version];
      if (
        matches.length !== 1 ||
        !prior ||
        snapshot(item, version, index) !== lines[pos]
      ) {
        if (!closed) skipped++;
        manual.push({
          index,
          pos,
          reason:
            matches.length > 1
              ? "Repeated reference · " + matches.length + " lines"
              : prior
                ? "Edited line"
                : "Unknown version",
        });
        return;
      }
      if (version === last) {
        if (!closed) current++;
        return;
      }
      updates.push({
        index,
        pos,
        version,
        closed,
        newlyClosed: closed && active(prior),
        ownerChanged: prior.owner !== task.owner,
        dueChanged:
          prior.due !== task.due || (!!task.due && prior.zone !== task.zone),
        after: snapshot(item, last, index),
      });
    });
    for (const [index, matches] of slots) {
      if (!items[index])
        manual.push({ index, pos: matches[0].pos, reason: "Unknown task" });
    }
    // The one-click path carries open tasks only. A review may also refresh
    // a closed status by explicit choice. Neither path removes a line.
    function apply(selected = null) {
      const next = lines.slice();
      const changed = [];
      for (const row of updates) {
        if (selected ? !selected.has(row) : row.closed) continue;
        changed.push({ before: lines[row.pos], after: row.after });
        next[row.pos] = row.after;
      }
      const extra = additions.filter((row) => !selected || selected.has(row));
      let draft = next.join("\n");
      if (extra.length)
        draft +=
          (draft && !draft.endsWith("\n") ? "\n" : "") +
          extra.map((row) => row.after).join("\n");
      return { draft, added: extra.length, updates: changed, current, skipped };
    }
    return { updates, additions, manual, current, apply };
  }

  function carryForward(existing, items, snapshot) {
    return agendaTaskReview(existing, items, snapshot).apply();
  }

  // Only offer direct copy for a saved agenda whose references are all
  // exact, unique and current. Plain topics need no register link. A newer
  // unlinked decision or closed task still merits a look before sharing.
  function canReuseAgenda(board, review, rows) {
    const at = board.agendaHistory.at(-1)?.at;
    if (
      !review ||
      !Number.isFinite(at) ||
      !board.agenda.trim() ||
      review.updates.length ||
      review.additions.length ||
      review.manual.length ||
      /[\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(board.agenda) ||
      board.actions.some((item) => item.events.at(-1).at > at) ||
      board.decisions.some((item) => item.events.at(-1).at > at)
    )
      return false;
    const markers = board.agenda.match(/\[\s*(?:action|decision)(?=\b|\d)/gi);
    if ((markers?.length || 0) !== rows.length) return false;
    const seen = new Set();
    for (const { item, category, index } of rows) {
      const event = item.events[index];
      if (
        seen.has(item) ||
        index !== item.events.length - 1 ||
        event.related ||
        (category === "actions" ? !active(event) : event.status !== "agreed")
      )
        return false;
      seen.add(item);
    }
    return true;
  }

  // Compare whole topics only. Keep the authored text, spacing and order for
  // insertion. A numbered template can match a plain or bulleted note.
  function agendaInsertion(existing, agenda) {
    const lines = agenda.split("\n");
    const keys = lines.map(topicKey);
    const wanted = new Set(keys.filter(Boolean));
    const found = new Set();
    // An overview can be a million characters. Scan it once on demand,
    // retaining only keys from the 16k agenda, never a list of all notes.
    for (const part of existing.matchAll(/[^\r\n]+/g)) {
      const topic = topicKey(part[0]);
      if (wanted.has(topic)) found.add(topic);
      if (found.size === wanted.size) break;
    }
    const seen = new Set();
    const highlights = [];
    const fresh = [];
    let inBrief = 0,
      inAgenda = 0,
      offset = 0;
    for (const [i, text] of lines.entries()) {
      const topic = keys[i];
      if (topic && (found.has(topic) || seen.has(topic))) {
        if (found.has(topic)) inBrief++;
        else inAgenda++;
        // A long list of one-letter lines must not create thousands of nodes.
        if (highlights.length < 48)
          highlights.push({ start: offset, end: offset + text.length });
      } else {
        fresh.push(text);
        if (topic) seen.add(topic);
      }
      offset += text.length + 1;
    }
    const tail = Array.from(existing.slice(-320))
      .slice(-160)
      .join("")
      .split("\n")
      .slice(-3)
      .join("\n");
    return {
      before: existing ? (tail === existing ? tail : "…" + tail) + "\n\n" : "",
      inBrief,
      inAgenda,
      highlights,
      withoutRepeats: fresh.join("\n"),
    };
  }
  function stateText(event, category, current = true) {
    const parts = [first(event.status)];
    if (category === "actions") {
      if (current && C.overdue(event)) parts.push("Overdue");
      parts.push(
        event.owner || "Unassigned",
        event.due ? "Due " + event.due : "Date unknown",
      );
    }
    return parts.join(" · ");
  }
  function agendaLine(
    board,
    item,
    category,
    eventIndex,
    position = board[category].indexOf(item),
  ) {
    const e = item.events[eventIndex];
    return (
      "[" +
      first(entry(category)) +
      " " +
      (position + 1) +
      "." +
      (eventIndex + 1) +
      "] " +
      e.text.replace(/\s+/g, " ") +
      " · " +
      stateText(e, category, false).replace(/\r\n?|\n/g, " ")
    );
  }
  function agendaLinks(board, text) {
    const rows = [];
    for (const [lineIndex, line] of text.split("\n").entries()) {
      const match = /^\[(Action|Decision) (\d+)\.(\d+)\] /.exec(line);
      if (!match) continue;
      const category = match[1] === "Action" ? "actions" : "decisions";
      const item = board[category][Number(match[2]) - 1],
        index = Number(match[3]) - 1;
      if (
        item?.events[index] &&
        agendaLine(board, item, category, index, Number(match[2]) - 1) === line
      )
        rows.push({ line, lineIndex, item, category, index });
    }
    return rows;
  }
  // A direct insert is only a reversible draft edit. Use precisely the
  // reference rules of the saved agenda, even if the project is not open.
  function canAppendAgenda(board, existing) {
    const value = board?.agenda;
    if (
      !value?.trim() ||
      existing.includes(value) ||
      existing.length + (existing ? 2 : 0) + value.length > 1_000_000
    )
      return false;
    const review = agendaTaskReview(
      value,
      board.actions,
      (item, version, index) =>
        agendaLine(board, item, "actions", version, index),
    );
    if (!canReuseAgenda(board, review, agendaLinks(board, value))) return false;
    const plan = agendaInsertion(existing, value);
    return !plan.inBrief && !plan.inAgenda;
  }

  root.MinutesAgendaRules = Object.freeze({
    first,
    entry,
    active,
    agendaTaskReview,
    carryForward,
    canReuseAgenda,
    agendaInsertion,
    stateText,
    agendaLine,
    agendaLinks,
    canAppendAgenda,
  });
})(/** @type {any} */ (globalThis));
