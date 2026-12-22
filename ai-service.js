/* Optional worker-only coordination. No background listeners or network at load. */
(function (root) {
  "use strict";
  const messages = {
    "ai-busy":
      "Finish or cancel the current AI request before starting another.",
    "ai-cancelled":
      "This AI operation was cancelled. A sent request may still be billed; check OpenRouter activity before retrying.",
    "ai-disconnected":
      "Connect OpenRouter before sending text. Nothing was sent.",
    "ai-price":
      "Choose a priced model and refresh the catalogue before sending. Nothing was sent.",
    "ai-budget":
      "Check the selected meeting and the request, meeting and monthly spending limits. A reservation could not be confirmed. Nothing was sent.",
    "ai-access":
      "Unlock the vault and allow the OpenRouter connection before trying again.",
    "ai-save":
      "The connection change could not be confirmed. Check connection status before retrying. Your meetings are unchanged.",
    "ai-key": "Use an OpenRouter API key, not a password or management key.",
    "ai-auth":
      "OpenRouter rejected the connection. Check or reconnect your key.",
    "ai-credit":
      "OpenRouter reports insufficient credits. Check your account before trying again.",
    "ai-rate":
      "OpenRouter is limiting requests. Nothing will retry automatically.",
    "ai-input": "Check the selected evidence and model. Nothing was sent.",
    "ai-consent":
      "Confirm the exact text and recipient before sending. Nothing was sent.",
    "ai-oauth":
      "The connection attempt expired, was cancelled, or did not match. Start Connect OpenRouter again.",
    "ai-unconfirmed":
      "The response could not be confirmed. A sent request may still be billed; check OpenRouter activity before retrying.",
    "ai-response":
      "The provider response could not be safely read. Check OpenRouter activity before retrying.",
    "ai-provider":
      "OpenRouter did not complete this request. Check its activity before retrying.",
  };
  function failure(code) {
    return Object.assign(new Error(messages[code]), { code, retryable: false });
  }

  /**
   * Private worker capability, never a content/page API. The integration must
   * validate the sender before invoking it. authorize rechecks the current lock
   * barrier and optional network permission; it must not hold the capture queue
   * while this service awaits a provider response.
   * @param {{vault:any,client:any,authorize:(network:boolean,scope?:string)=>Promise<void>,launchOAuth:(url:string)=>Promise<string>,redirectOrigin:()=>string}} options
   */
  function createService(options) {
    const { vault, client, authorize, launchOAuth, redirectOrigin } = options;
    let current = null;
    let revision = 0;
    function invalidate() {
      revision++;
      const previous = current;
      current = null;
      previous?.controller.abort();
      previous?.oauth?.cancel();
    }
    function check(operation) {
      if (current !== operation || operation.controller.signal.aborted)
        throw failure("ai-cancelled");
    }
    async function guard(operation, network) {
      check(operation);
      try {
        await vault.requireUnlocked();
        check(operation);
        await authorize(network, operation.scope);
      } catch {
        check(operation);
        throw failure("ai-access");
      }
      check(operation);
    }
    // Cancellation settles the UI promptly even if an underlying dependency
    // ignores AbortSignal. That dependency still has a rejection handler, and
    // every continuation checks its identity before committing/returning data.
    async function run(
      kind,
      work,
      replace = false,
      scope = undefined,
      requestId = undefined,
    ) {
      if (replace) invalidate();
      if (current) throw failure("ai-busy");
      const operation = {
        kind,
        scope,
        requestId,
        controller: new AbortController(),
        oauth: null,
      };
      current = operation;
      let abort;
      const cancelled = new Promise((_resolve, reject) => {
        abort = () => reject(failure("ai-cancelled"));
        operation.controller.signal.addEventListener("abort", abort, {
          once: true,
        });
      });
      try {
        return await Promise.race([work(operation), cancelled]);
      } catch (cause) {
        if (operation.controller.signal.aborted) throw failure("ai-cancelled");
        // Never relay dependency/provider error messages (which may echo keys).
        throw failure(
          Object.hasOwn(messages, cause?.code) ? cause.code : "ai-unconfirmed",
        );
      } finally {
        operation.controller.signal.removeEventListener("abort", abort);
        operation.oauth?.cancel();
        if (current === operation) current = null;
      }
    }
    async function save(operation, key) {
      await guard(operation, true);
      const budget = await client.validateKey(key, operation.controller.signal);
      await guard(operation, true);
      try {
        await vault.saveAIConnection(
          { schemaVersion: 1, provider: "openrouter", key },
          { signal: operation.controller.signal },
        );
        revision++;
      } catch {
        check(operation);
        throw failure("ai-save");
      }
      await guard(operation, true);
      return {
        connected: true,
        provider: "openrouter",
        limit: budget.limit,
        remaining: budget.remaining,
      };
    }
    return Object.freeze({
      invalidate,
      cancel(scope, target = undefined) {
        if (
          !current ||
          current.scope !== scope ||
          (target && target !== current.requestId)
        )
          return { cancelled: false };
        invalidate();
        return { cancelled: true };
      },
      async status(scope) {
        const observed = revision;
        try {
          await vault.requireUnlocked();
          await authorize(false, scope);
          const connection = await vault.readAIConnection();
          await vault.requireUnlocked();
          await authorize(false, scope);
          if (observed !== revision) throw failure("ai-cancelled");
          return {
            connected: Boolean(connection),
            provider: connection ? "openrouter" : null,
            busy: current?.kind || null,
          };
        } catch {
          if (observed !== revision) throw failure("ai-cancelled");
          throw failure("ai-access");
        }
      },
      connectKey(key, scope) {
        return run(
          "connecting",
          async (operation) => {
            try {
              return await save(operation, key);
            } finally {
              key = "";
            }
          },
          true,
          scope,
        );
      },
      connectOAuth(scope) {
        return run(
          "connecting",
          async (operation) => {
            let key = "";
            try {
              await guard(operation, true);
              operation.oauth = await client.beginOAuth(redirectOrigin());
              check(operation);
              const returned = await launchOAuth(
                operation.oauth.authorizationUrl,
              );
              await guard(operation, true);
              key = await operation.oauth.complete(returned);
              check(operation);
              return await save(operation, key);
            } finally {
              key = "";
              operation.oauth?.cancel();
            }
          },
          true,
          scope,
        );
      },
      disconnect(scope) {
        return run(
          "disconnecting",
          async (operation) => {
            await guard(operation, false);
            try {
              await vault.removeAIConnection();
              revision++;
            } catch {
              check(operation);
              throw failure("ai-save");
            }
            await guard(operation, false);
            return { connected: false, provider: null };
          },
          true,
          scope,
        );
      },
      models(scope) {
        return run(
          "loading-models",
          async (operation) => {
            let connection;
            try {
              await guard(operation, true);
              connection = await vault.readAIConnection();
              await guard(operation, true);
              if (!connection) throw failure("ai-disconnected");
              const models = await client.listModels(
                connection.key,
                operation.controller.signal,
              );
              await guard(operation, true);
              return { models };
            } finally {
              connection = null;
            }
          },
          false,
          scope,
        );
      },
      generate(input, scope, reserve = undefined) {
        // Snapshot exact preview fields before yielding. Never accept a caller's
        // credential, endpoint, output cap, routing policy or hidden messages.
        const preview = {
          text: input?.text,
          model: input?.model,
          confirmed: input?.confirmed,
        };
        return run(
          "generating",
          async (operation) => {
            let connection;
            try {
              await guard(operation, true);
              connection = await vault.readAIConnection();
              await guard(operation, true);
              if (!connection) throw failure("ai-disconnected");
              // Charge the same durable meeting ledger as speech. Do this
              // inside the cancellable operation, before any paid network I/O.
              // Lock, credential, panel and permission must still be current.
              const { budget, vision } =
                (await reserve?.(operation.controller.signal)) || {};
              await guard(operation, true);
              const result = await client.generate({
                ...preview,
                ...(vision ? { vision } : {}),
                key: connection.key,
                signal: operation.controller.signal,
              });
              await guard(operation, true);
              return {
                text: result.text,
                truncated: result.truncated,
                ...(budget ? { budget } : {}),
              };
            } finally {
              connection = null;
              preview.text = "";
            }
          },
          false,
          scope,
          input?.requestId,
        );
      },
    });
  }
  /** @type {any} */ (root).MinutesAIService = Object.freeze({ createService });
})(typeof self !== "undefined" ? self : globalThis);
