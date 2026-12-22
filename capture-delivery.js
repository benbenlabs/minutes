/* Metadata-only delivery evidence. Never stores speech or treats liveness as a save. */
(function (root) {
  "use strict";
  const KEY = "minutes:vault:capture-delivery";
  // Chrome's JSON storage does not promise object insertion order. Compare
  // exact values canonically while preserving every array position.
  const canonical = (value) =>
    JSON.stringify(value, (_key, item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, item[key]]),
          )
        : item,
    );
  const failure = () =>
    Object.assign(
      new Error(
        "Caption delivery status could not be verified. Keep Teams open and preserve pending recovery copies.",
      ),
      { code: "capture-delivery-unavailable", retryable: true },
    );
  const fields = (value, names) =>
    Boolean(
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === names.length &&
      names.every((name) => Object.hasOwn(value, name)),
    );
  const validGroup = (group) =>
    fields(group, ["sessionId", "generation", "count"]) &&
    typeof group.sessionId === "string" &&
    group.sessionId.length > 0 &&
    group.sessionId.length <= 1024 &&
    Number.isSafeInteger(group.generation) &&
    group.generation > 0 &&
    Number.isSafeInteger(group.count) &&
    group.count > 0 &&
    group.count <= 1_000_000;
  function validReport(value) {
    return (
      fields(value, ["sequence", "groups"]) &&
      Number.isSafeInteger(value.sequence) &&
      value.sequence >= 0 &&
      Array.isArray(value.groups) &&
      value.groups.length <= 128 &&
      value.groups.every(validGroup) &&
      new Set(
        value.groups.map((group) =>
          JSON.stringify([group.sessionId, group.generation]),
        ),
      ).size === value.groups.length
    );
  }
  function createReporter() {
    let sequence = 0,
      previous = "[]";
    return (observations, releasedRecovery = []) => {
      const grouped = new Map();
      for (const item of observations) {
        const key = JSON.stringify([item.sessionId, item.generation]);
        if (!grouped.has(key))
          grouped.set(key, {
            sessionId: item.sessionId,
            generation: item.generation,
            count: 0,
          });
        grouped.get(key).count++;
      }
      // Explicitly clearing an exported recovery queue does not save that
      // speech into its original meeting. Preserve counts, not discarded text.
      for (const item of releasedRecovery) {
        if (!validGroup(item)) throw failure();
        const key = JSON.stringify([item.sessionId, item.generation]);
        if (!grouped.has(key)) grouped.set(key, { ...item, count: 0 });
        grouped.get(key).count += item.count;
      }
      const groups = [...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, group]) => group);
      const serialized = JSON.stringify(groups);
      if (serialized !== previous) {
        sequence++;
        previous = serialized;
      }
      const result = { sequence, groups };
      if (!validReport(result)) throw failure();
      return result;
    };
  }
  function createLedger(area) {
    let entries = null;
    const unverified = new Map();
    const sourceKey = (source) =>
      JSON.stringify([source.tabId, source.frameId, source.documentId]);
    const sameSource = (a, b) =>
      a.tabId === b.tabId &&
      a.frameId === b.frameId &&
      a.documentId === b.documentId;
    const validSource = (source) =>
      Number.isInteger(source?.tabId) &&
      source.tabId >= 0 &&
      Number.isInteger(source.frameId) &&
      source.frameId >= 0 &&
      typeof source.documentId === "string" &&
      source.documentId.length > 0 &&
      source.documentId.length <= 128;
    async function load() {
      try {
        const raw = (await area.get(KEY))[KEY];
        if (raw === undefined) {
          entries = [];
          return;
        }
        if (
          !fields(raw, ["version", "entries"]) ||
          raw.version !== 1 ||
          !Array.isArray(raw.entries) ||
          raw.entries.length > 4096 ||
          new TextEncoder().encode(JSON.stringify(raw)).length >
            2 * 1024 * 1024 ||
          raw.entries.some(
            (entry) =>
              !fields(entry, ["tabId", "frameId", "documentId", "report"]) ||
              !validSource(entry) ||
              !validReport(entry.report),
          ) ||
          new Set(
            raw.entries.map(({ tabId, frameId, documentId }) =>
              JSON.stringify([tabId, frameId, documentId]),
            ),
          ).size !== raw.entries.length
        )
          throw failure();
        entries = raw.entries;
      } catch {
        entries = null;
        throw failure();
      }
    }
    // The caller serializes this whole operation with normal capture events.
    async function accept(
      source,
      report,
      authorize,
      beforeCommit = /** @type {(sessionIds: string[]) => Promise<void>} */ (
        async () => {}
      ),
    ) {
      if (!validSource(source) || !validReport(report)) throw failure();
      if (!entries) await load();
      const previous = entries.find((entry) => sameSource(entry, source));
      if (previous && report.sequence <= previous.report.sequence) {
        if (
          report.sequence === previous.report.sequence &&
          canonical(report) !== canonical(previous.report)
        )
          throw failure();
        return false;
      }
      // A positive empty report can arrive before an older nonempty one. Retain
      // its sequence tombstone; only never-pending (sequence 0) frames are free.
      if (!previous && !report.groups.length && report.sequence === 0)
        return false;
      for (const group of report.groups)
        if (
          !(await authorize(
            group,
            Boolean(
              previous?.report.groups.some(
                (prior) =>
                  prior.sessionId === group.sessionId &&
                  prior.generation === group.generation,
              ),
            ),
          ))
        )
          throw failure();
      const next = [
        ...entries.filter((entry) => !sameSource(entry, source)),
        {
          tabId: source.tabId,
          frameId: source.frameId,
          documentId: source.documentId,
          report: JSON.parse(JSON.stringify(report)),
        },
      ];
      const value = { version: 1, entries: next };
      // Exact read-back also handles an API rejection after a committed write.
      const key = sourceKey(source);
      unverified.set(key, {
        tabId: source.tabId,
        sessions: new Set([
          ...(previous?.report.groups || []).map((group) => group.sessionId),
          ...report.groups.map((group) => group.sessionId),
        ]),
      });
      if (
        next.length > 4096 ||
        new TextEncoder().encode(JSON.stringify(value)).length > 2 * 1024 * 1024
      )
        throw failure();
      // Commit encrypted meeting evidence first. If this fails, retain the old
      // journal version so the same report retries the unfinished durable work.
      await beforeCommit([...unverified.get(key).sessions]);
      try {
        await area.set({ [KEY]: value });
      } catch {
        /* Verify, never assume. */
      }
      let confirmed;
      try {
        confirmed = (await area.get(KEY))[KEY];
      } catch {
        throw failure();
      }
      if (canonical(confirmed) !== canonical(value)) throw failure();
      entries = next;
      unverified.delete(key);
      return true;
    }
    function summary(tabId, sessionId) {
      if (!entries) return { state: "unavailable", count: 0 };
      let count = 0;
      for (const entry of entries)
        if (entry.tabId === tabId)
          for (const group of entry.report.groups)
            if (group.sessionId === sessionId) count += group.count;
      const unavailable = [...unverified.values()].some(
        (item) => item.tabId === tabId && item.sessions.has(sessionId),
      );
      return {
        state: unavailable ? "unavailable" : count ? "unconfirmed" : "clear",
        count,
      };
    }
    return Object.freeze({ load, accept, summary });
  }
  /** Pure projection into an encrypted meeting record; browser IDs stay internal. */
  function updateRecord(record, source, report, now) {
    if (
      !validReport(report) ||
      !Number.isInteger(source?.frameId) ||
      source.frameId < 0 ||
      typeof source.documentId !== "string" ||
      !source.documentId.length ||
      source.documentId.length > 128 ||
      !Number.isFinite(now) ||
      now < 0 ||
      now > 8.64e15
    )
      throw failure();
    const previousSources = record.internal.deliverySources ?? [];
    if (
      !Array.isArray(previousSources) ||
      previousSources.length > 4096 ||
      previousSources.some(
        (entry) =>
          !fields(entry, ["frameId", "documentId", "sequence", "count"]) ||
          !Number.isInteger(entry.frameId) ||
          entry.frameId < 0 ||
          typeof entry.documentId !== "string" ||
          !entry.documentId.length ||
          entry.documentId.length > 128 ||
          !Number.isSafeInteger(entry.sequence) ||
          entry.sequence < 0 ||
          !Number.isSafeInteger(entry.count) ||
          entry.count < 0,
      ) ||
      new Set(
        previousSources.map((entry) =>
          JSON.stringify([entry.frameId, entry.documentId]),
        ),
      ).size !== previousSources.length
    )
      throw failure();
    const same = (entry) =>
      entry.frameId === source.frameId &&
      entry.documentId === source.documentId;
    const previous = previousSources.find(same);
    const count = report.groups
      .filter((group) => group.sessionId === record.document.id)
      .reduce((total, group) => total + group.count, 0);
    if (previous && report.sequence <= previous.sequence) {
      if (report.sequence === previous.sequence && count !== previous.count)
        throw failure();
      return false;
    }
    const next = [
      ...previousSources.filter((entry) => !same(entry)),
      {
        frameId: source.frameId,
        documentId: source.documentId,
        sequence: report.sequence,
        count,
      },
    ];
    const unconfirmedCount = next.reduce(
      (total, entry) => total + entry.count,
      0,
    );
    if (next.length > 4096 || !Number.isSafeInteger(unconfirmedCount))
      throw failure();
    record.internal.deliverySources = next;
    if (
      record.document.captionDelivery?.unconfirmedCount !== unconfirmedCount
    ) {
      record.document.captionDelivery = { unconfirmedCount, updatedAt: now };
      record.document.revision++;
      record.document.updatedAt = now;
    }
    return true;
  }
  root.MinutesCaptureDelivery = Object.freeze({
    KEY,
    validReport,
    createReporter,
    createLedger,
    updateRecord,
  });
})(typeof self !== "undefined" ? self : globalThis);
