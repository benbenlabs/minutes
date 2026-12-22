/* Trusted worker protocol. No plaintext key or recovery code goes to content. */
(function (root) {
  "use strict";
  const V = root.MinutesVaultCore;
  const PENDING_KEY = "minutes:vault:pending-setup";
  const SETUP_LIFETIME_MS = 10 * 60 * 1000;
  const MESSAGE_LIMIT = 4096;
  const TYPES = new Set([
    "vault:status",
    "vault:prepare",
    "vault:pending-setup",
    "vault:cancel-setup",
    "vault:install",
    "vault:unlock",
    "vault:recover",
    "vault:change-passphrase",
    "vault:lock",
    "vault:cancel-lock",
    "vault:resume-migration",
    "vault:cleanup",
    "vault:finalize-migration",
    "vault:remove-legacy-format",
    "vault:maintenance",
    "vault:show-recovery",
  ]);

  function failure(code, message, retryable = false) {
    return Object.assign(new Error(message), { code, retryable });
  }

  /**
   * All methods are invoked inside the background's event transaction queue.
   * Hooks run before returning success, including durable repository hydration.
   */
  function createAccess(controller, session, hooks = {}) {
    async function pendingValue() {
      try {
        const values = await session.get(PENDING_KEY);
        return Object.hasOwn(values, PENDING_KEY)
          ? values[PENDING_KEY]
          : undefined;
      } catch {
        throw failure(
          "vault-session-failed",
          "Chrome could not read pending vault setup. Retry in this panel.",
          true,
        );
      }
    }
    async function pending() {
      return validatePending(await pendingValue());
    }
    function validatePending(value) {
      if (!value) return null;
      if (
        value.version !== 1 ||
        typeof value.setupId !== "string" ||
        !Number.isFinite(value.expiresAt) ||
        value.expiresAt > Date.now() + SETUP_LIFETIME_MS
      )
        throw failure(
          "vault-setup-invalid",
          "Pending setup is invalid. Cancel it and create a new recovery key.",
        );
      V.decode(value.setupId, 16);
      V.validateHeader(value.header);
      V.decode(value.key, 32).fill(0);
      return value;
    }
    async function clearPending() {
      try {
        await session.remove(PENDING_KEY);
        if (Object.hasOwn(await session.get(PENDING_KEY), PENDING_KEY))
          throw new Error();
      } catch {
        throw failure(
          "vault-session-failed",
          "Chrome could not clear temporary setup material. Reload the extension to clear its session memory.",
          true,
        );
      }
    }
    async function checkedPending(setupId) {
      const value = await pending();
      if (!value || value.setupId !== setupId || value.expiresAt <= Date.now())
        throw failure(
          "vault-setup-expired",
          "This setup expired or was replaced. Create a new recovery key; your original meetings have not been removed.",
          true,
        );
      return value;
    }
    async function status() {
      const result = await controller.status();
      await hooks.restoreLock?.();
      if (result.state === "unlocked") await hooks.afterKeyAvailable?.();
      // Never return pending keys, recovery codes or transcript-derived values.
      return {
        ...hooks.lockState?.(),
        state:
          result.state === "unlocked" && hooks.isLockPreparing?.()
            ? "locking"
            : result.state,
        plaintextCopiesRemain: result.plaintextCopiesRemain === true,
        migrationPending:
          result.migrationPending === true ||
          result.state === "migration-pending",
        maintenancePending: result.maintenancePending === true,
        recoveryCopiesRemain: result.recoveryCopiesRemain === true,
        setupBackupRetained: result.setupBackupRetained === true,
        formatUpgradePending: result.formatUpgradePending === true,
        legacyFormatRetained: result.legacyFormatRetained === true,
        legacyChangedAfterUpgrade: result.legacyChangedAfterUpgrade === true,
        legacyRecoveryCopiesRemain: result.legacyRecoveryCopiesRemain === true,
      };
    }
    async function requireUnlocked() {
      const result = await controller.requireUnlocked();
      await hooks.restoreLock?.();
      await hooks.afterKeyAvailable?.();
      return result;
    }
    async function afterUnlock() {
      await hooks.afterKeyAvailable?.();
      let result = await status();
      if (result.state === "unlocked") await hooks.afterUnlock?.();
      result = await status(); // Hydration may finish previously deferred cleanup.
      await hooks.onState?.(result);
      return result;
    }
    async function handle(message, isPanel) {
      if (!TYPES.has(message?.type)) return null;
      if (!isPanel)
        throw failure(
          "untrusted-sender",
          "Vault controls are available only in the Minutes panel.",
        );
      if (message.version !== 2)
        throw failure(
          "unsupported-version",
          "Reload Minutes to use the current vault protocol.",
        );
      let bytes;
      try {
        bytes = new TextEncoder().encode(JSON.stringify(message)).length;
      } catch {
        throw failure("invalid-message", "Vault message must be JSON.");
      }
      if (bytes > MESSAGE_LIMIT)
        throw failure(
          "payload-too-large",
          "Vault message exceeds its safety limit.",
        );
      const initial = await status(); // Also establishes TRUSTED_CONTEXTS first.
      if (
        initial.state === "locking" &&
        ![
          "vault:status",
          "vault:lock",
          "vault:cancel-lock",
          "vault:show-recovery",
        ].includes(message.type)
      )
        throw failure(
          "vault-lock-pending",
          "Finish or cancel the pending lock first.",
          true,
        );
      switch (message.type) {
        case "vault:status":
          return initial;
        case "vault:pending-setup": {
          if (initial.state !== "setup-required")
            return { pending: false, matchesSetup: false };
          const value = await pendingValue();
          let matchesSetup = false;
          try {
            const valid = validatePending(value);
            matchesSetup = Boolean(
              valid &&
              typeof message.setupId === "string" &&
              valid.setupId === message.setupId &&
              valid.expiresAt > Date.now(),
            );
          } catch {
            // A damaged temporary record is still eligible for explicit reset,
            // but cannot validate a key screen retained by another panel.
          }
          // A confirmation challenge, not the original setup token or key.
          // Hash the exact temporary value even when damaged so a reload can
          // safely discard it; a stale confirmation cannot clear its successor.
          return value === undefined
            ? { pending: false, matchesSetup: false }
            : {
                pending: true,
                matchesSetup,
                resetToken: await V.digestValue(value),
              };
        }
        case "vault:prepare": {
          if (initial.state !== "setup-required")
            throw failure(
              "vault-already-exists",
              "Unlock the existing vault instead of replacing it.",
            );
          const existing = await pending();
          if (existing && existing.expiresAt > Date.now())
            throw failure(
              "vault-setup-in-progress",
              "Vault setup is already open. Finish that panel, or select Check vault again to review and restart the unfinished setup.",
              true,
            );
          const prepared = await V.createVault(message.passphrase);
          try {
            const value = {
              version: 1,
              setupId: V.encode(crypto.getRandomValues(new Uint8Array(16))),
              expiresAt: Date.now() + SETUP_LIFETIME_MS,
              header: prepared.header,
              key: V.encode(prepared.dataKey),
            };
            try {
              await session.set({ [PENDING_KEY]: value });
              if (
                V.canonicalJson(
                  (await session.get(PENDING_KEY))[PENDING_KEY],
                ) !== V.canonicalJson(value)
              )
                throw new Error();
            } catch {
              throw failure(
                "vault-session-failed",
                "Chrome could not preserve setup while the worker sleeps. Retry; existing meetings are unchanged.",
                true,
              );
            }
            return {
              setupId: value.setupId,
              recoveryCode: prepared.recoveryCode,
              expiresAt: value.expiresAt,
            };
          } finally {
            prepared.dataKey.fill(0);
          }
        }
        case "vault:cancel-setup": {
          if (initial.state !== "setup-required")
            throw failure(
              "vault-already-exists",
              "The vault already exists. Unlock it instead; no saved meetings or keys were removed.",
            );
          const value = await pendingValue();
          if (Object.hasOwn(message, "resetToken")) {
            if (message.confirmed !== true)
              throw failure(
                "vault-setup-confirmation",
                "Confirm that the unfinished setup and its recovery key can be discarded. Existing meetings will not be removed.",
              );
            if (
              value === undefined ||
              typeof message.resetToken !== "string" ||
              message.resetToken !== (await V.digestValue(value))
            )
              throw failure(
                "vault-setup-expired",
                "The unfinished setup changed in another panel. Check the vault again before restarting setup.",
                true,
              );
          } else if (
            typeof message.setupId !== "string" ||
            value?.setupId !== message.setupId
          ) {
            throw failure(
              "vault-setup-expired",
              "This setup no longer exists. Check the vault again.",
              true,
            );
          }
          // Cancellation may clear expired/damaged temporary setup, but never
          // a newer panel's different token or the actual installed vault.
          await clearPending();
          return status();
        }
        case "vault:install": {
          if (initial.state !== "setup-required")
            throw failure(
              "vault-already-exists",
              "Unlock the existing vault instead of replacing it.",
            );
          if (message.recoverySaved !== true)
            throw failure(
              "vault-recovery-confirmation",
              "Save your recovery key somewhere safe and confirm before encrypting your meetings.",
            );
          const value = await checkedPending(message.setupId);
          const recovered = await V.recover(value.header, message.recoveryCode);
          try {
            if (V.encode(recovered) !== value.key)
              throw failure(
                "vault-setup-invalid",
                "The recovery key does not match this setup. Keep your original meetings and restart setup.",
              );
            await controller.install(value.header, recovered);
          } finally {
            recovered.fill(0);
          }
          await clearPending();
          return afterUnlock();
        }
        case "vault:unlock":
          await controller.unlock(message.passphrase);
          return afterUnlock();
        case "vault:recover":
          await controller.recover(message.recoveryCode, message.newPassphrase);
          return afterUnlock();
        case "vault:change-passphrase": {
          if (initial.state !== "locked")
            throw failure(
              "vault-change-requires-lock",
              "Pause and lock the vault before changing its passphrase.",
            );
          await controller.changePassphrase(
            message.currentPassphrase,
            message.newPassphrase,
          );
          // No post-commit storage read or automatic unlock can turn a confirmed
          // wrapper update into an ambiguous success or resume a paused meeting.
          const result = { ...initial, state: "locked" };
          await hooks.onState?.(result);
          return result;
        }
        case "vault:resume-migration":
          await controller.resumeMigration();
          await clearPending();
          return afterUnlock();
        case "vault:cleanup":
          await controller.removeVerifiedOriginals(message.confirmed === true);
          return afterUnlock();
        case "vault:finalize-migration":
          // A successful encrypted repository read is required before retiring
          // the setup snapshot; the UI supplies the separate owner confirmation.
          await requireUnlocked();
          await hooks.verifyRepository?.();
          await controller.finalizeMigration(message.confirmed === true);
          return afterUnlock();
        case "vault:remove-legacy-format":
          // The UI supplies the owner's separate confirmation; the controller
          // verifies every current record before removing any v1 copy.
          await requireUnlocked();
          await controller.removeLegacyFormat(message.confirmed === true);
          return afterUnlock();
        case "vault:maintenance":
          await requireUnlocked();
          try {
            await controller.compact();
          } catch (cause) {
            if (cause.code !== "vault-storage-failed") throw cause;
            throw failure(
              "vault-maintenance-pending",
              "Cleanup could not finish. Saved meetings remain in the vault; older encrypted copies are retained. Keep this browser profile and retry cleanup later.",
              true,
            );
          }
          return afterUnlock();
        case "vault:show-recovery":
          await hooks.showRecovery?.();
          return status();
        case "vault:lock":
          await requireUnlocked();
          await hooks.beforeLock?.();
          try {
            // Clear temporary setup even if key invalidation fails, but never
            // leave panels frozen if clearing that temporary record fails.
            await clearPending();
          } catch (cause) {
            await hooks.cancelLock?.();
            throw cause;
          }
          try {
            await controller.lock();
          } finally {
            await hooks.afterLock?.();
          }
          return status();
        case "vault:cancel-lock":
          await hooks.cancelLock?.();
          return status();
        default:
          return null;
      }
    }
    return Object.freeze({ status, requireUnlocked, handle });
  }
  root.MinutesVaultAccess = Object.freeze({
    PENDING_KEY,
    SETUP_LIFETIME_MS,
    createAccess,
  });
})(typeof self !== "undefined" ? self : globalThis);
