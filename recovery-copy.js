/* The setup checker, vault reset and library restore share the two
 * printed key formats. This parser never verifies or remembers a key. */
(function (root) {
  "use strict";
  const recoveryKeyLabel = "Minutes local vault recovery key";
  /** @param {string} code */
  function recoveryKeyFile(code) {
    return `${recoveryKeyLabel}\n\n${code}\n\nReset your passphrase in the original Chrome profile.\nProject files need their own passphrase.\nUnencrypted. Keep outside Chrome. Never send to support.\n`;
  }
  /** @param {string} code */
  function previousRecoveryKeyFile(code) {
    return `Minutes recovery key\n\n${code}\n\nKeep this secret outside Chrome. This key file is not encrypted. Never send it to support.\n`;
  }
  /**
   * Accept one whole key or either exact download, with the key on line 3.
   * Both printed generations have a 43-character secret and an 8-character
   * checksum. Only the worker verifies credentials when recovery is submitted.
   * @param {string} text
   */
  function parseRecoveryCopy(text) {
    const normalized = text.replaceAll("\r\n", "\n");
    const copy = normalized.endsWith("\n")
      ? normalized.slice(0, -1)
      : normalized;
    const lines = copy.split("\n", 3);
    const code = lines.length === 1 ? lines[0] : lines[2];
    if (
      !code ||
      (copy !== code &&
        `${copy}\n` !== recoveryKeyFile(code) &&
        `${copy}\n` !== previousRecoveryKeyFile(code))
    )
      return null;
    // Avoid retaining the secret in the browser's RegExp match state.
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
    const looksLikeKey =
      (code.startsWith("MNRK2-") || code.startsWith("SMRK1-")) &&
      code.length === 58 &&
      code.at(-9) === "-" &&
      Array.from(code).every((character) => alphabet.includes(character));
    return looksLikeKey ? code : null;
  }

  async function read(file, active) {
    if (!file || !active()) return null;
    if (file.size > 512) return { problem: "large" };
    let data;
    try {
      data = await file.arrayBuffer();
      if (!active()) return null;
      const code = parseRecoveryCopy(
        new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(data),
      );
      return code ? { code } : { problem: "malformed" };
    } catch {
      return active() ? { problem: "unreadable" } : null;
    } finally {
      if (data) new Uint8Array(data).fill(0);
    }
  }
  // The chosen key belongs to the file being verified. A later keystroke,
  // method change, new backup or closed dialog invalidates a pending read.
  function library({ available, key, unmask, error, verify }) {
    const ui = (id) =>
      /** @type {any} */ (document.getElementById("backup-key-" + id));
    const tools = ui("tools"),
      choose = ui("choose"),
      note = ui("note"),
      clear = ui("empty");
    let pending = null;
    function cancel() {
      pending?.remove();
      pending = null;
      note.textContent = "";
    }
    function reset(show = false) {
      cancel();
      tools.hidden = !show;
      clear.hidden = true;
      key.type = "password";
      unmask.checked = false;
      if (!show) key.value = "";
    }
    key.addEventListener("input", () => {
      cancel();
      if (available()) clear.hidden = !key.value;
    });
    clear.addEventListener("click", () => {
      if (!available()) return;
      key.value = "";
      error.textContent = "";
      reset(true);
      key.focus();
    });
    choose.addEventListener("click", () => {
      if (!available()) return;
      cancel();
      const occupied = () => {
        clear.hidden = false;
        note.textContent = "Clear the current key before choosing a file.";
      };
      if (key.value) {
        occupied();
        clear.focus();
        return;
      }
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = ".txt,text/plain";
      picker.hidden = true;
      pending = picker;
      const active = () => pending === picker && available();
      function unchanged() {
        if (!active()) return false;
        // A password manager may fill the field without firing an input event.
        if (!key.value) return true;
        cancel();
        occupied();
        return false;
      }
      picker.addEventListener("cancel", () => {
        if (pending === picker) cancel();
      });
      picker.addEventListener("change", async () => {
        const file = picker.files[0];
        picker.value = "";
        picker.remove();
        if (!unchanged()) return;
        if (!file) return cancel();
        note.textContent = "Reading on this device…";
        const copy = await read(file, active);
        if (!copy || !unchanged()) return;
        pending = null;
        if (!copy.code) {
          note.textContent =
            copy.problem === "unreadable"
              ? "Can’t read this file. Try a different copy or paste the key."
              : "Choose the small recovery key file (.txt) from the original vault.";
          return;
        }
        error.textContent = "";
        key.type = "password";
        unmask.checked = false;
        key.value = copy.code;
        clear.hidden = false;
        note.textContent = "Key loaded. Choose Verify backup to check it.";
        if (document.activeElement === choose) verify.focus();
      });
      tools.append(picker);
      picker.click();
    });
    reset();
    return Object.freeze({ reset, cancel });
  }
  root.MinutesRecoveryCopy = Object.freeze({
    recoveryKeyLabel,
    recoveryKeyFile,
    parseRecoveryCopy,
    read,
    library,
  });
})(/** @type {any} */ (globalThis));
