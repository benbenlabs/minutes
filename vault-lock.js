/* Two-phase lock barrier. It carries counts/booleans, never transcript text. */
(function (root) {
  "use strict";
  const STATE_KEY = "minutes:vault:lock-state";
  function lockError(code, message) {
    return Object.assign(new Error(message), { code, retryable: true });
  }
  function createBarrier(options) {
    let state = { version: 1, revision: 0, phase: "cancelled" };
    let restored = false;
    let check = null;
    let timer = null;
    const emit = (type, nonce) =>
      options.broadcast({ type, version: 2, nonce, ...snapshot() });
    function snapshot() {
      return { lockRevision: state.revision, lockPhase: state.phase };
    }
    async function restore() {
      if (restored) return;
      try {
        await options.session.setAccessLevel({
          accessLevel: "TRUSTED_CONTEXTS",
        });
        const stored = (await options.session.get(STATE_KEY))[STATE_KEY];
        if (stored !== undefined) {
          if (
            !stored ||
            stored.version !== 1 ||
            !Number.isSafeInteger(stored.revision) ||
            stored.revision < 1 ||
            !["preparing", "cancelled", "locked"].includes(stored.phase) ||
            Object.keys(stored).length !== 3
          )
            throw new Error();
          state = stored;
        } else state = { version: 1, revision: 0, phase: "cancelled" };
        restored = true;
      } catch {
        throw lockError(
          "vault-lock-state-failed",
          "Chrome could not verify the pending lock. Keep Teams and Minutes open and check the vault again. No lock or cancellation was confirmed.",
        );
      }
    }
    async function commit(phase) {
      await restore();
      const next = { version: 1, revision: state.revision + 1, phase };
      if (!Number.isSafeInteger(next.revision))
        throw lockError(
          "vault-lock-state-failed",
          "The lock revision could not be advanced. Keep your data and retry.",
        );
      try {
        try {
          await options.session.set({ [STATE_KEY]: next });
        } catch {
          /* Verify ambiguous completion. */
        }
        const actual = (await options.session.get(STATE_KEY))[STATE_KEY];
        if (
          !actual ||
          actual.version !== next.version ||
          actual.revision !== next.revision ||
          actual.phase !== next.phase ||
          Object.keys(actual).length !== 3
        )
          throw new Error();
        state = next;
      } catch {
        restored = false;
        throw lockError(
          "vault-lock-state-failed",
          "Chrome could not confirm the lock-state update. Keep Teams and Minutes open and check the vault again before retrying.",
        );
      }
    }
    async function afterUnlock() {
      await restore();
      // Recovery after a completed lock is distinct from unfinished locking.
      // If the key vanished during a pending lock, preserve the drain barrier.
      if (state.phase === "locked") await commit("cancelled");
    }
    function acknowledge(message, sender) {
      if (
        !check ||
        !options.isPanel(sender) ||
        message?.type !== "vault:panel-ready" ||
        message.version !== 2 ||
        message.nonce !== check.nonce ||
        !check.expected.has(sender.documentId) ||
        typeof message.dirty !== "boolean"
      )
        return false;
      check.responses.set(sender.documentId, message.dirty);
      if (check.responses.size === check.expected.size) check.resolve();
      return true;
    }
    async function cancel() {
      // Persist first. A missed notification is repaired by revisioned status /
      // heartbeat reads; a failed write must not release any collector.
      await commit("cancelled");
      clearTimeout(timer);
      timer = null;
      check = null;
      await Promise.allSettled([
        emit("vault:cancel-lock"),
        options.cancelFrames(),
      ]);
    }
    async function prepare() {
      // Write before freezing any UI or collector, so sleep cannot forget it.
      await commit("preparing");
      const nonce = crypto.randomUUID();
      try {
        const contexts = await options.panelContexts();
        const expected = new Set(contexts.map((context) => context.documentId));
        if (expected.has(undefined))
          throw lockError(
            "vault-panel-unavailable",
            "A Minutes panel could not be identified. Close that extra panel and retry locking.",
          );
        if (expected.size) {
          const ready = new Promise((resolve, reject) => {
            check = { nonce, expected, responses: new Map(), resolve };
            timer = setTimeout(
              () =>
                reject(
                  lockError(
                    "vault-panel-unavailable",
                    "A Minutes panel did not confirm its unsaved edits. Return to that panel or close it before locking.",
                  ),
                ),
              2000,
            );
          });
          await emit("vault:prepare-lock", nonce);
          await ready;
          clearTimeout(timer);
          timer = null;
          if ([...check.responses.values()].some(Boolean))
            throw lockError(
              "vault-unsaved-edits",
              "Save or cancel unfinished edits in every Minutes panel before locking.",
            );
          check = null;
        }
        const frames = await options.freezeFrames(nonce);
        if (
          frames.some(
            (frame) =>
              !frame ||
              frame.nonce !== nonce ||
              !Number.isSafeInteger(frame.pendingCount) ||
              frame.pendingCount < 0,
          )
        )
          throw lockError(
            "vault-capture-unavailable",
            "A Teams capture frame did not confirm its pending captions. Keep Teams open and retry locking.",
          );
        if (frames.some((frame) => frame.pendingCount > 0)) {
          // Leave collectors frozen while their existing queue drains through
          // ordinary revisioned writes. The caller retries this explicit result.
          throw lockError(
            "vault-lock-pending",
            "Finishing pending caption saves before locking. Capture is paused while these saves finish.",
          );
        }
        await options.flushAndPause();
      } catch (error) {
        if (error.code !== "vault-lock-pending") await cancel();
        throw error;
      }
    }
    async function finish() {
      try {
        await commit("locked");
      } finally {
        clearTimeout(timer);
        timer = null;
        check = null;
        // Key invalidation already happened. Journal I/O must not retain caches.
        await options.clearCaches();
        await Promise.allSettled([emit("vault:locked"), options.lockFrames()]);
      }
    }
    return Object.freeze({
      prepare,
      cancel,
      finish,
      acknowledge,
      restore,
      afterUnlock,
      snapshot,
      isPreparing: () => state.phase === "preparing",
    });
  }
  root.MinutesVaultLock = Object.freeze({ createBarrier, STATE_KEY });
})(typeof self !== "undefined" ? self : globalThis);
