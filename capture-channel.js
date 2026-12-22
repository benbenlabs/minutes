/* Caption bodies travel only as replies to an exact worker-targeted frame pull. */
(function (root) {
  "use strict";
  const READY = "capture:request";
  const PULL = "capture:pull";
  const PAYLOAD = "capture:payload";
  const MAX_BYTES = 32 * 1024;
  const encoder = new TextEncoder();
  const validId = (value) =>
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  const error = (code, message) =>
    Object.assign(new Error(message), { code, retryable: true });
  function validMetadata(message, type) {
    return Boolean(
      message &&
      message.type === type &&
      message.version === 2 &&
      validId(message.requestId) &&
      Object.keys(message).length === 3,
    );
  }
  function isWorkerSender(sender, extensionId) {
    return Boolean(
      sender &&
      sender.id === extensionId &&
      !sender.tab &&
      !sender.documentId &&
      (!sender.url ||
        sender.url === `chrome-extension://${extensionId}/background.js`) &&
      (!sender.origin || sender.origin === `chrome-extension://${extensionId}`),
    );
  }
  function createClient(options) {
    const pending = new Map();
    const schedule = options.schedule || setTimeout;
    const cancel = options.cancel || clearTimeout;
    let closed = false;
    function request(message) {
      return new Promise((resolve, reject) => {
        if (closed || pending.size >= 32) {
          reject(
            error(
              "capture-request-unconfirmed",
              "The caption response was not confirmed.",
            ),
          );
          return;
        }
        let requestId, payload;
        try {
          payload = JSON.stringify(message);
          if (
            typeof payload !== "string" ||
            encoder.encode(payload).byteLength > MAX_BYTES
          )
            throw error(
              "payload-too-large",
              "Caption request exceeds its safety limit.",
            );
          requestId = options.id();
          if (!validId(requestId) || pending.has(requestId))
            throw error(
              "capture-request-unconfirmed",
              "A new caption request could not be identified.",
            );
        } catch (cause) {
          reject(cause);
          return;
        }
        const item = { payload, pulled: false, timer: null, finish: null };
        function finish(cause, response) {
          if (pending.get(requestId) !== item) return;
          pending.delete(requestId);
          cancel(item.timer);
          item.payload = null;
          if (cause) reject(cause);
          else resolve(response);
        }
        item.finish = finish;
        pending.set(requestId, item);
        item.timer = schedule(
          () =>
            finish(
              error(
                "capture-request-unconfirmed",
                "The caption response was not confirmed.",
              ),
            ),
          options.timeoutMs || 30_000,
        );
        // The shared bus never carries a title, label, caption, session ID or
        // command. The retained source-observation queue owns all retry policy.
        Promise.resolve()
          .then(() => {
            if (pending.get(requestId) !== item) return;
            return options.send({ type: READY, version: 2, requestId });
          })
          .then(
            (response) => {
              if (
                response?.ok === false &&
                [
                  "capture-request-unconfirmed",
                  "capture-request-unavailable",
                  "private-transport-required",
                ].includes(response.code)
              )
                finish(
                  error(
                    response.code,
                    "The caption response was not confirmed.",
                  ),
                );
              else finish(null, response);
            },
            (cause) => finish(cause),
          );
      });
    }
    function receive(message, sender, respond) {
      if (!validMetadata(message, PULL) || !options.trusted(sender))
        return false;
      const item = pending.get(message.requestId);
      if (!item || item.pulled) {
        respond({ ok: false, code: "capture-request-unavailable" });
        return false;
      }
      item.pulled = true;
      respond({
        type: PAYLOAD,
        version: 2,
        requestId: message.requestId,
        payload: item.payload,
      });
      // One-time retrieval is not a durable save acknowledgement. Keep waiting
      // for the worker's original request reply; a timeout never clears speech.
      item.payload = null;
      return false;
    }
    function close() {
      closed = true;
      for (const item of [...pending.values()])
        item.finish(
          error(
            "capture-request-unconfirmed",
            "The caption response was not confirmed.",
          ),
        );
    }
    return Object.freeze({ request, receive, close });
  }
  function createReceiver(options) {
    const inflight = new Set();
    const schedule = options.schedule || setTimeout;
    const cancel = options.cancel || clearTimeout;
    return async function receive(message, sender) {
      if (
        !options.trusted(sender) ||
        !Number.isInteger(sender?.frameId) ||
        sender.frameId < 0 ||
        typeof sender?.documentId !== "string" ||
        !sender.documentId
      )
        throw error(
          "untrusted-sender",
          "The caption document could not be verified.",
        );
      if (!validMetadata(message, READY))
        throw error("invalid-message", "Invalid caption request envelope.");
      const key = `${sender.tab.id}:${sender.frameId}:${sender.documentId}:${message.requestId}`;
      if (inflight.has(key) || inflight.size >= 256)
        throw error(
          "capture-request-unconfirmed",
          "The caption request is already pending or unavailable.",
        );
      inflight.add(key);
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve()
            .then(() =>
              options.pull(
                sender.tab.id,
                { type: PULL, version: 2, requestId: message.requestId },
                { frameId: sender.frameId, documentId: sender.documentId },
              ),
            )
            .catch(() => {
              throw error(
                "capture-request-unconfirmed",
                "The caption document did not respond.",
              );
            }),
          new Promise((_, reject) => {
            timer = schedule(
              () =>
                reject(
                  error(
                    "capture-request-unconfirmed",
                    "The caption document did not respond.",
                  ),
                ),
              options.pullTimeoutMs || 5000,
            );
          }),
        ]);
        cancel(timer);
        if (
          !result ||
          result.type !== PAYLOAD ||
          result.version !== 2 ||
          result.requestId !== message.requestId ||
          Object.keys(result).length !== 4 ||
          typeof result.payload !== "string" ||
          encoder.encode(result.payload).byteLength > MAX_BYTES
        )
          throw error(
            "capture-request-unconfirmed",
            "The exact caption request was not available.",
          );
        let body;
        try {
          body = JSON.parse(result.payload);
        } catch {
          throw error("invalid-message", "Invalid caption request payload.");
        }
        // Dispatch the original, bounded message and browser-owned sender through
        // the normal serialized generation/revision/consent/lock/storage checks.
        return await options.dispatch(body, sender);
      } finally {
        cancel(timer);
        inflight.delete(key);
      }
    };
  }
  // Source adapters supply observations, never consent or a destination.
  // Keep this in the channel loader so every isolated frame uses the same
  // contract. Only the worker can accept a message or make it durable.
  function createAdapter(source) {
    const { platform, detect, readRows, replaced, slides } = source;
    if (
      typeof platform !== "string" ||
      !/^[a-z][a-z0-9-]{0,31}$/.test(platform) ||
      ![detect, readRows, replaced, slides].every(
        (method) => typeof method === "function",
      )
    )
      throw new TypeError("Invalid capture source");

    function transition(identity, next) {
      return {
        sessionChanged: Boolean(
          identity && next.sessionId && identity.sessionId !== next.sessionId,
        ),
        generationChanged: Boolean(
          identity && Number(next.generation) !== Number(identity.generation),
        ),
      };
    }
    function authorized(identity, state, elected, locked, invalidated) {
      return Boolean(
        identity?.sessionId &&
        elected &&
        !locked &&
        !invalidated &&
        state.captureAllowed === true &&
        state.captureStatus !== "ended" &&
        state.captureStatus !== "paused",
      );
    }
    // Same-row text changes are revisions. Exact repeats on distinct rows
    // remain distinct turns. An adapter without finality emits partials only.
    function classify(record, item) {
      if (!record) return "new";
      if (record.pendingResetCount) return "pending";
      if (
        (record.sent || record.suppressUntilReplacement) &&
        item.text === record.lastText &&
        item.rawSpeakerLabel === record.rawSpeakerLabel
      )
        return "duplicate";
      if (record.suppressUntilReplacement) return "private";
      return item.final === true ? "final" : "partial";
    }
    function health(now, lastBeat, queue, ack, retries, fullSince) {
      const first = queue.values().next().value;
      return {
        queued: queue.size,
        age: first ? Math.max(0, now - first.at) : 0,
        lag: lastBeat ? Math.max(0, now - lastBeat - 2000) : 0,
        ack,
        retries,
        full: Boolean(fullSince),
        blockedMs: fullSince ? Math.max(0, now - fullSince) : 0,
      };
    }
    return Object.freeze({
      platform,
      detect,
      readRows,
      replaced,
      slides,
      authorized,
      transition,
      classify,
      health,
      // Reports contain counts and generation IDs only. Retain unconfirmed
      // evidence across a transition without replaying it into the next call.
      recovery(reporter, pending, retained, released, now, grace) {
        return reporter(
          [
            ...[...pending.values()].filter((item) => now - item.at >= grace),
            ...retained.values(),
          ],
          [...released.values()],
        );
      },
      issue(available, error) {
        return !available ||
          /extension context invalidated/i.test(error?.message || "")
          ? "invalidated"
          : "retrying";
      },
    });
  }
  function teams(session) {
    return createAdapter({
      platform: "teams",
      readRows: (rows, visible) => session.scrapeCaptionRows(rows, visible),
      replaced: (before, after, privateRow) =>
        session.isLikelyRowReset(before, after, privateRow),
      slides: (surface) => surface === "presentation",
      detect({
        captionRootCount,
        captionTextCount,
        captionPanelCount,
        callControlCount,
      }) {
        const captions =
          captionRootCount > 0 || captionTextCount > 0 || captionPanelCount > 0;
        return {
          present: captions || callControlCount > 0,
          captionControlState: captions
            ? "on"
            : callControlCount > 0
              ? "off"
              : "unknown",
        };
      },
    });
  }
  root.MinutesCaptureChannel = Object.freeze({
    createAdapter,
    teams,
    READY,
    PULL,
    PAYLOAD,
    MAX_BYTES,
    validMetadata,
    isWorkerSender,
    createClient,
    createReceiver,
  });
})(typeof self !== "undefined" ? self : globalThis);
