/* Connection UI only. Credentials use private worker RPC, never page fetch. */
(function (root) {
  "use strict";
  /** @param {{request:(message:any)=>Promise<any>,canUse:()=>boolean,onStatus?:(state:{connected?:boolean,granted?:boolean,unknown?:boolean})=>void}} options */
  function createConnectionUI(options) {
    const element = (id) => /** @type {any} */ (document.getElementById(id));
    const key = element("ai-key-input"),
      status = element("ai-connection-state"),
      feedback = element("ai-connection-feedback"),
      cancel = element("ai-connect-cancel");
    const origin = "https://openrouter.ai/*";
    let attempt = 0,
      checking = 0,
      busy = false;
    function controls(pending) {
      busy = pending;
      for (const id of [
        "ai-connect-oauth",
        "ai-connect-key",
        "ai-disconnect",
        "ai-connection-refresh",
        "ai-key-clear",
      ])
        element(id).disabled = pending;
      key.disabled = pending;
      cancel.hidden = !pending;
    }
    function current(token) {
      return token === attempt && options.canUse();
    }
    function note(message) {
      feedback.textContent = message;
    }
    async function request(type, fields = {}) {
      let response;
      try {
        response = await options.request({ version: 2, type, ...fields });
      } catch {
        /* An uncertain operation is never automatically retried. */
      }
      if (!response?.ok)
        throw new Error(
          response?.message ||
            "The connection response was not confirmed. Check connection status before trying again. Nothing will retry automatically.",
        );
      return response.data;
    }
    async function refresh() {
      if (busy || !options.canUse()) return;
      const observed = ++checking,
        token = attempt;
      status.textContent = "Checking saved connection…";
      try {
        const data = await request("ai:status");
        const granted = await chrome.permissions.contains({
          origins: [origin],
        });
        if (observed !== checking || !current(token)) return;
        status.textContent = data.connected
          ? granted
            ? "OpenRouter connection saved in this vault."
            : "Connection saved; OpenRouter access is not allowed. Connect again to allow access."
          : "Not connected. AI-ready copy is still available.";
        options.onStatus?.({ connected: Boolean(data.connected), granted });
      } catch {
        if (observed === checking && current(token)) {
          status.textContent =
            "Connection status could not be checked. Keep this panel open and check again.";
          options.onStatus?.({ unknown: true });
        }
      }
    }
    async function connect(method) {
      if (busy || !options.canUse()) return;
      const value = key.value;
      if (method === "key" && !/^sk-or-v1-[A-Za-z0-9_-]{16,256}$/.test(value)) {
        note(
          "Enter an OpenRouter API key exactly as supplied, without extra spaces. Your entry has been kept.",
        );
        key.focus();
        return;
      }
      const token = ++attempt;
      checking++;
      controls(true);
      note(
        "Waiting for your permission. No meeting text is sent by connecting.",
      );
      try {
        // Must run directly in the click/submit gesture, before any await.
        let granted;
        try {
          granted = await chrome.permissions.request({
            origins: [origin],
            ...(method === "oauth" ? { permissions: ["identity"] } : {}),
          });
        } catch {
          throw new Error(
            "Chrome could not confirm permission. Your entry has been kept; check connection status before trying again.",
          );
        }
        if (!current(token)) return;
        if (!granted) {
          note(
            "OpenRouter access was not allowed. Capture and AI-ready copy still work; your entry is unchanged.",
          );
          return;
        }
        note(
          method === "oauth"
            ? "Finish authorization in the OpenRouter window. Your meeting stays here."
            : "Checking and encrypting the connection…",
        );
        await request(method === "oauth" ? "ai:oauth" : "ai:key", {
          requestId: crypto.randomUUID(),
          ...(method === "key" ? { key: value } : {}),
        });
        if (!current(token)) return;
        if (method === "key" && key.value === value) key.value = "";
        status.textContent = "OpenRouter connection saved in this vault.";
        options.onStatus?.({ connected: true, granted: true });
        note(
          "Connection saved. No meeting text was sent. API usage has separate charges.",
        );
      } catch (error) {
        if (current(token)) note(error.message);
      } finally {
        if (token === attempt) controls(false);
      }
    }
    async function disconnect() {
      if (busy || !options.canUse()) return;
      const token = ++attempt;
      checking++;
      controls(true);
      cancel.hidden = true; // A durable deletion cannot be promised cancellable.
      note("Removing the saved connection…");
      try {
        await request("ai:disconnect", { requestId: crypto.randomUUID() });
        if (!current(token)) return;
        status.textContent = "Not connected. AI-ready copy is still available.";
        options.onStatus?.({ connected: false, granted: false });
        let removed = false;
        try {
          removed = await chrome.permissions.remove({
            origins: [origin],
            permissions: ["identity"],
          });
        } catch {
          /* Credential deletion already succeeded; keep its truthful result. */
        }
        if (current(token))
          note(
            removed
              ? "Saved credential and optional access removed. Revoke the key in OpenRouter if you no longer need it there."
              : "Saved credential removed. Chrome access removal was not confirmed; review extension permissions. Revoke the key in OpenRouter if needed.",
          );
      } catch (error) {
        if (current(token)) note(error.message);
      } finally {
        if (token === attempt) controls(false);
      }
    }
    function suspend() {
      attempt++;
      checking++;
      if (busy) {
        void options
          .request({ version: 2, type: "ai:cancel" })
          .catch(() => undefined);
        note(
          "Connection attempt stopped. Check connection status after returning; a save may already have completed. You may close any OpenRouter authorization window.",
        );
      }
      controls(false);
    }
    element("ai-connect-oauth").addEventListener(
      "click",
      () => void connect("oauth"),
    );
    element("ai-key-form").addEventListener("submit", (event) => {
      event.preventDefault();
      void connect("key");
    });
    element("ai-disconnect").addEventListener("click", () => void disconnect());
    element("ai-connection-refresh").addEventListener(
      "click",
      () => void refresh(),
    );
    element("ai-key-clear").addEventListener("click", () => {
      key.value = "";
      note("Unsubmitted key cleared. The saved connection is unchanged.");
      key.focus();
    });
    cancel.addEventListener("click", suspend);
    root.addEventListener("pagehide", suspend);
    return Object.freeze({
      refresh,
      suspend,
      hasDrafts: () => Boolean(key.value),
    });
  }
  /** @type {any} */ (root).MinutesAIConnections = Object.freeze({
    createConnectionUI,
  });
})(typeof self !== "undefined" ? self : globalThis);
