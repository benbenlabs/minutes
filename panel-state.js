/* Small, testable routing rules for side-panel session updates. */
(function attachMinutesPanelState(root) {
  "use strict";

  /** Text inputs remove CR/LF on display. Keep exact imported formatting when
   * its displayed value has not changed (for example, only source type changed).
   * @param {string} value @param {string} original */
  function singleLineEditValue(value, original) {
    return value === original.replace(/[\r\n]/g, "") ? original : value;
  }

  /**
   * Local form drafts are independent of incoming transcript revisions. An
   * acknowledgement clears only the exact submitted edit, never newer typing.
   * Call accept only after a successful durable response, not on a broadcast.
   */
  function createDraftStore() {
    /** @typedef {{id:string, startedAt:number, title:string, overview:string}} BriefSource */
    /** @typedef {{value:string, source?:BriefSource}} LocalEdit */
    /** @type {Map<string, LocalEdit>} */
    const drafts = new Map();
    return {
      hasDrafts: () => drafts.size > 0,
      clear: () => drafts.clear(),
      /** Move held drafts to an explicitly restored copy, never over another draft.
       * @param {Array<[string, string]>} pairs */
      rekey(pairs) {
        const moving = pairs.filter(
          ([from, to]) => from !== to && drafts.has(from),
        );
        const targets = new Set();
        for (const [, to] of moving) {
          if (drafts.has(to) || targets.has(to))
            throw new Error(
              "A recovered draft would overwrite other unfinished work.",
            );
          targets.add(to);
        }
        for (const [from, to] of moving) {
          drafts.set(to, drafts.get(from));
          drafts.delete(from);
        }
      },
      /** @param {string} key @param {string} saved */
      value(key, saved) {
        return drafts.get(key)?.value ?? saved;
      },
      /** Remember the saved text at the very first change. A transcript
       * update or a new keystroke must never silently move that baseline.
       * @param {string} key @param {string} value @param {BriefSource} [source] */
      edit(key, value, source) {
        const base = drafts.get(key)?.source || source;
        drafts.set(key, base ? { value, source: base } : { value });
      },
      /** Only a typing event can undo an edit. A remote overwrite, a
       * restored copy and a pending write can all make the displayed text
       * a misleading baseline. None of those should discard a draft.
       * @param {string} key @param {string} value @param {BriefSource} saved @param {boolean} saving */
      typeBrief(key, value, saved, saving) {
        const original = drafts.get(key)?.source || saved;
        if (
          !saving &&
          briefKey(saved) === key &&
          briefKey(original) === key &&
          original.overview === value &&
          saved.overview === value
        ) {
          drafts.delete(key);
          return;
        }
        drafts.set(key, { value, source: original });
      },
      notes: () => [...drafts].filter(([, draft]) => draft.source),
      /** Update a reviewed draft only if it is still the one displayed.
       * @param {string} key @param {LocalEdit} expected @param {BriefSource} source @param {string} value */
      rebase(key, expected, source, value) {
        if (!expected?.source || drafts.get(key) !== expected) return false;
        drafts.set(key, { source, value });
        return true;
      },
      /** @param {string} key */
      snapshot(key) {
        return drafts.get(key);
      },
      /** @param {string} key @param {LocalEdit|undefined} submitted */
      accept(key, submitted) {
        const current = drafts.get(key);
        if (!submitted || !current) return;
        if (current === submitted) drafts.delete(key);
        else if (submitted.source && submitted.source === current.source) {
          // Keep typing made during a successful save based on that save.
          drafts.set(key, {
            value: current.value,
            source: { ...submitted.source, overview: submitted.value },
          });
        }
      },
      /** Explicit discard only: never clear newer typing or another form.
       * @param {string} key @param {{value:string}|undefined} expected */
      discard(key, expected) {
        if (!expected || drafts.get(key) !== expected) return false;
        drafts.delete(key);
        return true;
      },
    };
  }

  function briefKey(doc) {
    return "brief:" + JSON.stringify([doc.id, doc.startedAt]);
  }
  function briefSource(doc) {
    return {
      id: doc.id,
      startedAt: doc.startedAt,
      title: doc.title,
      overview: doc.meetingBrief?.overview || "",
    };
  }
  function briefConflict(draft, doc) {
    if (!draft?.source || !doc) return false;
    const latest = doc.meetingBrief?.overview || "";
    return (
      briefKey(draft.source) !== briefKey(doc) ||
      (latest !== draft.source.overview && latest !== draft.value)
    );
  }
  // Reuse a common beginning only when both writers appended to the same
  // complete saved text. Never guess which sentences to remove from a rewrite.
  function combineBrief(draft, saved) {
    const base = draft.source.overview;
    const local = draft.value;
    if (local === saved || local === base) return saved;
    if (saved === base) return local;
    const extra =
      base && saved.startsWith(base) && local.startsWith(base)
        ? local.slice(base.length)
        : local;
    if (!saved || !extra) return saved || extra;
    return (
      saved + (/\n$/.test(saved) || /^\n/.test(extra) ? "" : "\n\n") + extra
    );
  }

  /** An obsolete asynchronous read must not change the latest view or errors. */
  // Multiple user actions may run in one unlocked lifetime. Invalidation revokes
  // every older disclosure without letting a later unlock renew its permission.
  function createDisclosureGate() {
    let lifetime = {};
    return {
      capture() {
        const captured = lifetime;
        return () => captured === lifetime;
      },
      invalidate() {
        lifetime = {};
      },
    };
  }

  function createRequestGate() {
    let generation = 0;
    return {
      begin() {
        const requestGeneration = ++generation;
        return () => requestGeneration === generation;
      },
      invalidate() {
        generation += 1;
      },
    };
  }

  // A successful note edit can arrive over either private channel first.
  // Never advance across a missing caption, accept an edit for a different
  // meeting, or reapply a buffered change over a fresh baseline. A null
  // result tells the panel to re-subscribe for a complete document.
  function applyNoteEdit(doc, edit) {
    if (
      !doc ||
      !edit ||
      !doc.id ||
      doc.id !== edit.sessionId ||
      doc.startedAt !== edit.startedAt ||
      !Number.isSafeInteger(edit.revision) ||
      edit.base + 1 !== edit.revision ||
      edit.captureHealth?.lastSavedRevision !== edit.revision ||
      !Number.isFinite(edit.captureHealth.lastSavedAt)
    )
      return null;
    if (doc.revision >= edit.revision) return { changed: false, affected: [] };
    if (
      doc.revision !== edit.base ||
      doc.captions.length !== edit.turnCount ||
      (doc.captions.at(-1)?.id || null) !== edit.lastTurnId ||
      doc.annotations.length !== edit.previousCount ||
      [edit.meetingBrief, edit.annotation, edit.removedId].filter(Boolean)
        .length !== 1
    )
      return null;

    const affected = new Set();
    if (edit.meetingBrief) {
      if (typeof edit.meetingBrief.overview !== "string") return null;
      doc.meetingBrief = edit.meetingBrief;
    } else {
      const id = edit.annotation?.id || edit.removedId;
      if (!id) return null;
      const position = doc.annotations.findIndex((item) => item.id === id);
      const notes = doc.annotations.slice();
      if (position >= 0)
        for (const turnId of notes[position].turnIds) affected.add(turnId);
      if (edit.annotation) {
        if (
          edit.position !== (position < 0 ? notes.length : position) ||
          !Array.isArray(edit.annotation.turnIds)
        )
          return null;
        notes[edit.position] = edit.annotation;
        for (const turnId of edit.annotation.turnIds) affected.add(turnId);
      } else {
        if (position < 0) return null;
        notes.splice(position, 1);
      }
      // Array identity invalidates the per-turn badge and archive filter caches.
      doc.annotations = notes;
    }
    pendingCaptureRevisions.delete(doc);
    doc.revision = edit.revision;
    doc.updatedAt = edit.updatedAt;
    doc.captureHealth = edit.captureHealth;
    doc.saveStatus = "saved";
    return { changed: true, affected: [...affected] };
  }

  // A full document replacement gets a fresh array and therefore a new index.
  // A late speech-only final may also insert into the last 40 rows.
  // Old documents stay collectable on meeting switch or vault lock.
  const turnPositions = new WeakMap();
  function mergeTurns(captions, updates, changed, insertion = null) {
    let positions = turnPositions.get(captions);
    if (!positions) {
      positions = new Map(captions.map((turn, index) => [turn.id, index]));
      turnPositions.set(captions, positions);
    }
    if (insertion) {
      const { index, beforeId, length } = insertion;
      const turn = updates[0];
      if (
        updates.length !== 1 ||
        !turn?.id ||
        !Number.isInteger(index) ||
        index < 0 ||
        !(index < length) ||
        length - index > 40
      )
        return false;
      // A snapshot may already contain a buffered delivery of the same
      // revision. Never double-count it or apply it to an unrelated position.
      if (positions.has(turn.id)) {
        return (
          positions.get(turn.id) === index &&
          captions[index + 1]?.id === beforeId
        );
      }
      if (length !== captions.length || captions[index]?.id !== beforeId)
        return false;
      captions.splice(index, 0, turn);
      for (let i = index; i < captions.length; i++)
        positions.set(captions[i].id, i);
      changed(undefined, turn, index, true);
      return true;
    }
    for (const turn of updates) {
      const index = positions.get(turn.id) ?? captions.length;
      const previous = captions[index];
      positions.set(turn.id, index);
      captions[index] = turn;
      changed(previous, turn, index, false);
    }
    return true;
  }

  // The worker replaces snapshots and review overlays. Caption batches alone
  // are sparse and address stable positions. Keep only the current selection
  // of matching positions, never a second transcript or a table per query.
  function createTurnView(textResolver) {
    let cached = null;
    function clear() {
      cached = null;
    }
    function lookup(doc) {
      if (
        cached?.doc !== doc ||
        cached.captions !== doc.captions ||
        cached.annotations !== doc.annotations ||
        cached.corrections !== doc.corrections ||
        cached.glossary !== doc.glossary
      ) {
        const byTurn = new Map();
        for (const item of doc.annotations || []) {
          for (const id of new Set(item.turnIds)) {
            if (!byTurn.has(id)) byTurn.set(id, []);
            byTurn.get(id).push(item);
          }
        }
        cached = {
          doc,
          captions: doc.captions,
          annotations: doc.annotations,
          corrections: doc.corrections,
          glossary: doc.glossary,
          resolve: textResolver(doc),
          byTurn,
          filter: null,
        };
      }
      if (cached.filter && cached.filter.speakers !== doc.speakers)
        cached.filter = null;
      return cached;
    }
    function select(doc, query, speakerId) {
      const state = lookup(doc);
      const value = query.trim().toLocaleLowerCase();
      if (!value && !speakerId) {
        state.filter = null;
        return doc.captions;
      }
      if (
        state.filter?.value !== value ||
        state.filter?.speakerId !== speakerId
      ) {
        const hits = [];
        const speakers = new Map(
          (doc.speakers || []).map((p) => [p.id, p.displayName]),
        );
        const contains = (text) => text.toLocaleLowerCase().includes(value);
        const accepts = (turn) =>
          (!speakerId || turn.speakerId === speakerId) &&
          (!value ||
            contains(
              speakers.get(turn.speakerId) ??
                (turn.rawSpeakerLabel || "Unknown speaker"),
            ) ||
            contains(turn.text) ||
            contains(state.resolve(turn)) ||
            state.byTurn.get(turn.id)?.some((a) => contains(a.text)));
        for (let index = 0; index < doc.captions.length; index++)
          if (accepts(doc.captions[index])) hits.push(index);
        state.filter = {
          value,
          speakerId,
          accepts,
          hits,
          speakers: doc.speakers,
        };
      }
      const positions = state.filter.hits;
      return {
        length: positions.length,
        slice: (start, end) =>
          positions.slice(start, end).map((i) => doc.captions[i]),
      };
    }
    function update(doc, index, inserted = false) {
      if (cached?.doc !== doc) return;
      const filter = lookup(doc).filter;
      if (!filter) return;
      const { hits, accepts } = filter;
      if (inserted) {
        for (let i = hits.length - 1; i >= 0 && hits[i] >= index; i--)
          hits[i]++;
      }
      const accepted = accepts(doc.captions[index]);
      if (!hits.length || index > hits[hits.length - 1]) {
        if (accepted) hits.push(index);
        return;
      }
      // Edits to older rows can remove a hit, add one or change the displayed
      // text while retaining the same place in the chronological result.
      let lo = 0,
        hi = hits.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (hits[mid] < index) lo = mid + 1;
        else hi = mid;
      }
      if (accepted && hits[lo] !== index) hits.splice(lo, 0, index);
      else if (!accepted && hits[lo] === index) hits.splice(lo, 1);
    }
    return Object.freeze({
      clear,
      select,
      update,
      resolve: (doc, turn) => lookup(doc).resolve(turn),
      annotations: (doc, id) => lookup(doc).byTurn.get(id) || [],
    });
  }

  // Snapshot just the checked display rows, once, on demand. Later captions
  // must not change the wording when the reader toggles names or times.
  function prepareExcerpt(captions, selected, describe, limit) {
    if (!selected.size)
      return { error: "Select at least one turn to copy an excerpt." };
    const unavailable = {
      error: "Some selected turns are unavailable. Check your selection again.",
    };
    const rows = [];
    const seen = new Set();
    let last = -1,
      length = 0,
      gaps = false;
    for (const [index, turn] of captions.entries()) {
      if (!selected.has(turn.id)) continue;
      if (seen.has(turn.id)) return unavailable;
      seen.add(turn.id);
      const { text, name, time } = describe(turn);
      if (!text?.trim()) return unavailable;
      const gap = last >= 0 && index !== last + 1;
      const separator = last < 0 ? "" : gap ? "\n[…]\n" : "\n";
      gaps ||= gap;
      last = index;
      length += separator.length + text.length;
      if (length > limit)
        return { error: "This excerpt is too long. Select fewer turns." };
      rows.push({ separator, text, name, time });
    }
    if (rows.length !== selected.size) return unavailable;
    const hasNames = rows.every((row) => row.name?.trim());
    const hasTimes = rows.every((row) => row.time);
    return {
      count: rows.length,
      gaps,
      hasNames,
      hasTimes,
      matches: (ids) =>
        ids.size === seen.size && [...ids].every((id) => seen.has(id)),
      format(names, times) {
        if ((names && !hasNames) || (times && !hasTimes))
          return {
            error: "That detail is unavailable for some selected turns.",
          };
        let value = "";
        for (const { separator, text, name, time } of rows) {
          const prefix =
            separator +
            (times ? "[" + time + "] " : "") +
            (names ? name + ": " : "");
          if (value.length + prefix.length + text.length > limit)
            return {
              error:
                "This excerpt is too long. Turn off names or times, or select fewer turns.",
            };
          value += prefix + text;
        }
        return { text: value };
      },
    };
  }

  // Keep the first expansion for context. Further reading moves a window
  // instead of growing the live DOM up to the size of the complete meeting.
  // Resolve a position only on demand. Imported captions can share the same
  // timestamp or be out of order. Keep the first turn for an exact second.
  function locateTurn(captions, origin, input) {
    const value = input.trim();
    if (/^\d{1,9}$/.test(value)) return captions[Number(value) - 1] || null;
    const at = /^(?:(\d{1,5}):)?(\d{1,6}):(\d{2})$/.exec(value);
    if (
      !at ||
      Number(at[3]) > 59 ||
      (at[1] && (at[2].length !== 2 || Number(at[2]) > 59))
    )
      return null;
    const second =
      Number(at[1] || 0) * 3600 + Number(at[2]) * 60 + Number(at[3]);
    let closest = null,
      distance = Infinity,
      latest = -1;
    for (const turn of captions) {
      const t = Math.max(0, Math.floor((turn.at - origin) / 1000));
      if (t === second) return turn;
      if (t > latest) latest = t;
      if (Math.abs(t - second) < distance) {
        closest = turn;
        distance = Math.abs(t - second);
      }
    }
    return second <= latest ? closest : null;
  }
  const turnPageSize = 300;
  function turnRange(total, limit, anchor, follow) {
    const capacity = Math.max(turnPageSize, Math.min(limit, turnPageSize * 2));
    const requested = follow ? total : (anchor ?? capacity);
    const end = Math.min(total, Math.max(capacity, requested));
    const start = Math.max(0, end - capacity);
    return { start, end, before: start, after: total - end, capacity };
  }

  // Keep just the matching turn IDs for the active library query. The
  // worker still owns full-vault search. This tracks its live result while
  // the open document advances through ordered sparse edits.
  function createArchiveFilter(session) {
    let state = null;
    function clear() {
      state = null;
    }
    function update(doc, index) {
      if (state?.doc !== doc || state.metadataMatch) return;
      const turn = doc.captions[index];
      if (state.matches(turn)) state.hits.add(turn.id);
      else state.hits.delete(turn.id);
    }
    function test(doc, query) {
      const value = session.archiveSearchQuery(query).toLocaleLowerCase();
      if (!value) {
        clear();
        return true;
      }
      // Panel delta merges edit the caption array in place. All other
      // searchable fields are replaced when their contents change.
      if (
        state?.doc !== doc ||
        state.value !== value ||
        state.captions !== doc.captions ||
        state.speakers !== doc.speakers ||
        state.corrections !== doc.corrections ||
        state.glossary !== doc.glossary ||
        state.annotations !== doc.annotations ||
        state.brief !== doc.meetingBrief?.overview ||
        state.title !== doc.title ||
        state.rawTitle !== doc.rawTitle
      ) {
        const metadataMatch = session.searchDocument(
          { ...doc, captions: [] },
          value,
        ).match;
        const resolve = session.createTextResolver(doc);
        const speaker = session.createSpeakerResolver(doc);
        const contains = (text) => text.toLocaleLowerCase().includes(value);
        state = {
          doc,
          value,
          metadataMatch,
          captions: doc.captions,
          speakers: doc.speakers,
          corrections: doc.corrections,
          glossary: doc.glossary,
          annotations: doc.annotations,
          brief: doc.meetingBrief?.overview,
          title: doc.title,
          rawTitle: doc.rawTitle,
          hits: new Set(),
          matches: (turn) =>
            contains(turn.text) ||
            contains(resolve(turn)) ||
            contains(speaker(turn)),
        };
        if (!metadataMatch)
          for (let i = 0; i < doc.captions.length; i++) update(doc, i);
      }
      return state.metadataMatch || state.hits.size > 0;
    }
    return Object.freeze({ test, update, clear });
  }

  // An archive pinned beside live capture receives a stream of notices.
  // Give each read time to finish and apply before starting the next timer.
  // Explicit refreshes (e.g. after a delete) bypass the timer but must still
  // see a read started after the action. Concurrent requests share that read.
  function createIndexRefresh(
    read,
    schedule = setTimeout,
    cancel = clearTimeout,
  ) {
    let timer = null;
    let running = null;
    let queued = null;
    let dirty = false;
    let hidden = false;
    function setHidden(next) {
      hidden = next;
      if (hidden && timer !== null) {
        cancel(timer);
        timer = null;
        dirty = true;
      } else if (!hidden && dirty && !running) {
        void refresh();
      }
    }
    function stopNotices() {
      if (timer !== null) cancel(timer);
      timer = null;
      dirty = false;
    }
    function notice() {
      if (hidden || running) {
        dirty = true;
      } else if (timer === null) {
        timer = schedule(() => {
          timer = null;
          void refresh();
        }, 5_000);
      }
    }
    function refresh() {
      stopNotices();
      if (running) {
        if (!queued) {
          const followUp = running.then(() => {
            if (queued !== followUp) return false;
            queued = null;
            return refresh();
          });
          queued = followUp;
        }
        return queued;
      }
      running = read().finally(() => {
        running = null;
        if (dirty) notice();
      });
      return running;
    }
    function reset() {
      stopNotices();
      queued = null;
    }
    return { refresh, notice, stopNotices, setHidden, reset };
  }

  // Controls (pause, stop and retry) must target even an in-flight write.
  // An editor may claim only a version already delivered with its contents.
  // Neither the extra revision nor these references are serialized.
  const pendingCaptureRevisions = new WeakMap();
  function captureRevision(doc) {
    if (!doc) return undefined;
    return Math.max(doc.revision, pendingCaptureRevisions.get(doc) ?? 0);
  }
  function canReceiveDelta(doc, message) {
    // A just-installed full snapshot may already contain this exact edit.
    // Its buffered pre-save notice must not put a saved meeting back in Saving.
    return (
      (message.startedAt === undefined ||
        message.startedAt === doc.startedAt) &&
      (message.delta?.replace?.startedAt === undefined ||
        message.delta.replace.startedAt === doc.startedAt) &&
      message.revision >= doc.revision &&
      (message.delta?.pendingRevision ?? message.revision) >=
        captureRevision(doc)
    );
  }
  function advanceRevision(doc, revision, delta) {
    // Partial speech and transport notices can arrive from timers outside
    // the write queue. They never carry saved changes to the meeting.
    if (delta.live) return;
    if (Number.isSafeInteger(delta.pendingRevision)) {
      pendingCaptureRevisions.set(
        doc,
        Math.max(captureRevision(doc), delta.pendingRevision),
      );
      return;
    }
    if (revision < captureRevision(doc)) return;
    pendingCaptureRevisions.delete(doc);
    doc.revision = revision;
  }

  /** Keep a newer same-meeting revision when a delayed full snapshot arrives. */
  function newestDocument(current, incoming) {
    return current?.id === incoming?.id &&
      current?.startedAt === incoming?.startedAt &&
      captureRevision(current) > incoming?.revision
      ? current
      : incoming;
  }

  // A worker restart can discard an in-memory revision whose write failed.
  // Only the new subscription's first complete, documented durable snapshot
  // can rebase it, and only if nothing changed during this particular read.
  function pendingBaseline(current, sessionId) {
    const revision = current?.revision;
    const pending = captureRevision(current);
    const status = current?.saveStatus;
    const receipt = current?.captureHealth?.lastSavedRevision;
    const savedAt = current?.captureHealth?.lastSavedAt;
    const startedAt = current?.startedAt;
    return (view, incoming, responseRevision) =>
      Boolean(
        sessionId &&
        current &&
        view === current &&
        current.id === sessionId &&
        incoming?.id === sessionId &&
        Number.isFinite(startedAt) &&
        startedAt === incoming.startedAt &&
        startedAt === current.startedAt &&
        (status === "saving" || status === "error") &&
        status === current.saveStatus &&
        Number.isSafeInteger(revision) &&
        revision === current.revision &&
        pending === captureRevision(current) &&
        Number.isSafeInteger(pending) &&
        Number.isSafeInteger(receipt) &&
        receipt >= 0 &&
        receipt === current.captureHealth?.lastSavedRevision &&
        savedAt === current.captureHealth?.lastSavedAt &&
        incoming.saveStatus === "saved" &&
        Number.isSafeInteger(incoming.revision) &&
        responseRevision === incoming.revision &&
        receipt <= incoming.revision &&
        incoming.revision < pending &&
        incoming.captureHealth?.lastSavedRevision === incoming.revision &&
        Number.isFinite(incoming.captureHealth.lastSavedAt) &&
        incoming.captureHealth.lastSavedAt >= (savedAt ?? 0),
      );
  }

  function validCaptureConnection(value, expected) {
    if (
      !value ||
      !Number.isInteger(expected?.tabId) ||
      !expected?.sessionId ||
      value.tabId !== expected.tabId ||
      value.sessionId !== expected.sessionId ||
      value.generation !== expected.generation ||
      !Number.isFinite(value.observedAt)
    )
      return false;
    if (value.lastHeartbeatAt === null) return value.expiresAt === null;
    return (
      Number.isFinite(value.lastHeartbeatAt) &&
      Number.isFinite(value.expiresAt) &&
      value.lastHeartbeatAt <= value.observedAt &&
      value.expiresAt >= value.lastHeartbeatAt &&
      value.expiresAt - value.lastHeartbeatAt <= 30_000
    );
  }

  /** A delayed read or another tab/generation must not replace newer evidence. */
  function newestCaptureConnection(current, incoming, expected) {
    const previous = validCaptureConnection(current, expected) ? current : null;
    if (!validCaptureConnection(incoming, expected)) return previous;
    return previous && previous.observedAt > incoming.observedAt
      ? previous
      : incoming;
  }

  function captureConnectionFresh(value, expected, now) {
    return (
      validCaptureConnection(value, expected) &&
      value.lastHeartbeatAt !== null &&
      Number.isFinite(now) &&
      now >= value.observedAt &&
      now <= value.expiresAt
    );
  }

  function captureDeliveryWarning(value, expected) {
    if (
      !validCaptureConnection(value, expected) ||
      value.delivery === undefined
    )
      return null;
    const delivery = value.delivery;
    if (delivery?.state === "clear" && delivery.count === 0) return null;
    // A count that is still settling is not a warning. The worker escalates it
    // to "unconfirmed" once it persists or its reporting frame is gone.
    if (
      delivery?.state === "settling" &&
      Number.isSafeInteger(delivery.count) &&
      delivery.count > 0
    )
      return null;
    if (
      delivery?.state === "unconfirmed" &&
      Number.isSafeInteger(delivery.count) &&
      delivery.count > 0
    )
      return { state: "unconfirmed", count: delivery.count };
    return { state: "unavailable", count: 0 };
  }

  /**
   * Decide how the panel should react to a session delta without coupling the
   * decision to DOM rendering. An explicitly opened archive stays stable;
   * otherwise the panel follows a new live lifecycle for the active Teams tab.
   *
   * @param {{activeTabId:number|null, activeSessionId:string|null, viewedSessionId:string|null, archiveViewPinned:boolean}} state
   * @param {{tabId?:number, sessionId?:string}} message
   * @returns {"ignore"|"apply-viewed"|"follow-active"|"offer-active"}
   */
  function routeSessionDelta(state, message) {
    if (
      !message ||
      typeof message.sessionId !== "string" ||
      !message.sessionId
    ) {
      return "ignore";
    }
    // The currently viewed archive may not have a live tab owner (imports and
    // combined copies deliberately do not). Exact session identity is enough
    // to apply its trusted background delta without exposing another meeting.
    if (message.sessionId === state.viewedSessionId) return "apply-viewed";
    if (
      !Number.isInteger(state.activeTabId) ||
      message.tabId !== state.activeTabId
    ) {
      return "ignore";
    }
    if (message.sessionId === state.activeSessionId) return "ignore";
    return state.archiveViewPinned ? "offer-active" : "follow-active";
  }

  /**
   * A combined archive is created after the meetings it contains, even though
   * its transcript keeps the earliest source timestamp. Use that creation time
   * for archive recency so a result does not disappear between its originals.
   *
   * @param {{startedAt?:number,provenance?:{kind?:string,combinedAt?:number}}} meeting
   * @returns {number}
   */
  function meetingActivityAt(meeting) {
    const combinedAt = Number(meeting?.provenance?.combinedAt);
    if (
      meeting?.provenance?.kind === "combined" &&
      Number.isFinite(combinedAt)
    ) {
      return combinedAt;
    }
    const startedAt = Number(meeting?.startedAt);
    return Number.isFinite(startedAt) ? startedAt : 0;
  }

  /**
   * @param {Array<any>} meetings
   * @param {"newest"|"oldest"|"title"|string} order
   * @returns {Array<any>}
   */
  function sortMeetingSummaries(meetings, order) {
    return [...meetings].sort((left, right) => {
      if (order === "title") {
        return String(left?.title || "").localeCompare(
          String(right?.title || ""),
        );
      }
      const difference = meetingActivityAt(left) - meetingActivityAt(right);
      if (difference) return order === "oldest" ? difference : -difference;
      return String(left?.id || "").localeCompare(String(right?.id || ""));
    });
  }

  /** Compatibility boundary only, not validation or permission to import.
   * Never reinterpret an unsupported collection as an individual document.
   * @param {any} value */
  function archiveCompatibilityError(value) {
    if (
      !["minutes-archive", "sureminutes-archive", "byline-archive"].includes(
        value?.format,
      )
    )
      return null;
    const hasEditorCopies =
      Array.isArray(value.reviewLibrary?.state?.archives) &&
      value.reviewLibrary.state.archives.some(
        (entry) => entry && Object.hasOwn(entry, "recoveredEditorDraft"),
      );
    if (
      Object.hasOwn(value, "reviewEvidence") ||
      Object.hasOwn(value, "reviewEvidenceChecksum")
    ) {
      if (
        value.formatVersion === 3 &&
        Object.hasOwn(value, "reviewEvidence") &&
        Object.hasOwn(value, "reviewEvidenceChecksum") &&
        !Object.hasOwn(value, "reviewLibrary") &&
        !Object.hasOwn(value, "reviewDraftFields") &&
        !Object.hasOwn(value, "reviewDraftFieldsChecksum")
      )
        return null;
      return "This backup's version does not match its retained-original data. Keep the original file; nothing was imported.";
    }
    if (value.formatVersion === 1 && !hasEditorCopies) return null;
    if (
      [2, 4, 5].includes(value.formatVersion) &&
      Object.hasOwn(value, "reviewLibrary")
    )
      return null; // Full original verification and durable retention are required.
    if (
      value.formatVersion === 2 ||
      (value.formatVersion === 1 && hasEditorCopies)
    )
      return "This backup's version or review-library metadata does not match its unfinished editor data. Keep the original file and restore it in the Minutes review app using Meetings → Restore backup. Nothing was imported.";
    return "This backup uses an unsupported collection version. Keep the original file and use a compatible Minutes version. Nothing was imported.";
  }

  /** Predict each copy identity without changing or deduplicating source order.
   * @param {Array<{id:string}>} documents
   * @param {Array<string>} existingIds */
  function importIdentitySummary(documents, existingIds) {
    const existing = new Set(existingIds);
    const seen = new Set();
    let existingCount = 0;
    let repeatedCount = 0;
    let copyCount = 0;
    for (const document of documents) {
      const stored = existing.has(document.id);
      const repeated = seen.has(document.id);
      if (stored) existingCount += 1;
      if (repeated) repeatedCount += 1;
      if (stored || repeated) copyCount += 1;
      seen.add(document.id);
    }
    return { existingCount, repeatedCount, copyCount };
  }

  /** Fixed capacity is not an unknown save result. Only a confirmed retained
   * source can support the direct-original recovery action.
   * @param {string | undefined} code
   * @param {string | null | undefined} sourceId
   * @param {number} pendingOriginalCount */
  function canRecoverImportOriginal(code, sourceId, pendingOriginalCount) {
    return (
      (code === "backup-too-large" || code === "backup-launch-capacity") &&
      typeof sourceId === "string" &&
      /^[a-f0-9]{64}$/.test(sourceId) &&
      pendingOriginalCount === 0
    );
  }

  root.MinutesPanelState = Object.freeze({
    singleLineEditValue,
    createDraftStore,
    briefKey,
    briefSource,
    briefConflict,
    combineBrief,
    createRequestGate,
    createIndexRefresh,
    applyNoteEdit,
    mergeTurns,
    createTurnView,
    prepareExcerpt,
    createArchiveFilter,
    turnPageSize,
    turnRange,
    locateTurn,
    createDisclosureGate,
    newestDocument,
    captureRevision,
    canReceiveDelta,
    advanceRevision,
    pendingBaseline,
    newestCaptureConnection,
    captureConnectionFresh,
    captureDeliveryWarning,
    meetingActivityAt,
    routeSessionDelta,
    sortMeetingSummaries,
    importIdentitySummary,
    archiveCompatibilityError,
    canRecoverImportOriginal,
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
