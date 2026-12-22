/* Avoid thousands of native editing transactions for one multiline insert.
 * The input event supplies plaintext. Never ask for clipboard access.
 * Leave ordinary typing, fitting short pastes, IME and native undo alone.
 */
(function attachLargeInput(root) {
  "use strict";
  const maxBytes = 2 * 1024 * 1024;
  function bulk(text) {
    if (typeof text !== "string" || text.length < 128) return false;
    if (text.length > 32768) return true;
    let lines = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if ((code === 10 || code === 13) && ++lines >= 128) return true;
    }
    return false;
  }

  function plan(field, data) {
    const {
      value,
      selectionStart: start,
      selectionEnd: end,
      maxLength,
    } = field;
    const transcript = field.id === "transcript-import-text";
    const limit = Math.min(maxBytes, maxLength < 0 ? maxBytes : maxLength);
    const tooLong = {
      error: transcript
        ? "Pasted text exceeds 2 MiB. Choose a smaller selection. Your text is unchanged."
        : "That selection is too long for this field. Your text is unchanged.",
    };
    if (data.length > limit * 2 || value.length - end + start > limit)
      return tooLong;
    // Text inputs strip line breaks. Textareas count Windows CRLF as one LF.
    const normalized =
      field.type === "text" || field.type === "search"
        ? data.replace(/[\r\n]/g, "")
        : data.includes("\r")
          ? data.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
          : data;
    if (value.length - end + start + normalized.length > limit) return tooLong;
    const next = value.slice(0, start) + normalized + value.slice(end);
    if (
      transcript &&
      next.length > maxBytes / 3 &&
      new TextEncoder().encode(next).length > maxBytes
    )
      return tooLong;
    // A paragraph is a layout object in a native textarea, even when hidden.
    let lines = 1;
    for (let i = 0; i < next.length; i++)
      if (next.charCodeAt(i) === 10 && ++lines > 60000)
        return {
          error: "Paste up to 60,000 lines at once. Your text is unchanged.",
        };
    return { next, caret: start + normalized.length };
  }

  // Chrome can clip even a short paste before the first input event. Leave
  // fitting edits native so they keep their input events and undo history.
  function preflight(field, data) {
    if (field.type === "textarea" && bulk(data)) return plan(field, data);
    if (field.maxLength < 0) return null;
    const selected = field.selectionEnd - field.selectionStart;
    if (field.value.length - selected + data.length <= field.maxLength)
      return null;
    const result = plan(field, data);
    return result.error ? result : null;
  }

  function install(canUse) {
    let active = null;
    const clear = () => {
      active?.notice.remove();
      active = null;
    };
    function usable(field) {
      return (
        (field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLInputElement &&
            (field.type === "text" || field.type === "search") &&
            field.maxLength >= 0 &&
            // Show passphrase changes the backup input's type to text.
            field.id !== "backup-credential")) &&
        canUse() &&
        field.isConnected &&
        !field.readOnly &&
        !field.disabled &&
        !field.closest("[hidden], [inert], dialog:not([open])")
      );
    }
    function undo() {
      const item = active;
      clear();
      if (!item?.prior || !usable(item.field) || item.field.value !== item.next)
        return;
      const { field, prior } = item;
      field.value = prior.value;
      field.setSelectionRange(prior.start, prior.end, prior.direction);
      field.focus({ preventScroll: true });
      field.scrollTop = prior.scroll;
      field.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "historyUndo" }),
      );
    }
    function insert(event) {
      const field = event.target;
      if (
        event.defaultPrevented ||
        !event.cancelable ||
        event.isComposing ||
        (event.type !== "paste" &&
          !["insertText", "insertFromPaste", "insertReplacementText"].includes(
            event.inputType,
          )) ||
        !usable(field)
      )
        return;
      const data =
        event.type === "paste"
          ? event.clipboardData?.getData("text/plain")
          : event.data;
      if (
        typeof data !== "string" ||
        !data ||
        (event.inputType === "insertText" && data.length === 1)
      )
        return;
      const result = preflight(field, data);
      if (!result) return;
      event.preventDefault();
      clear();
      const notice = document.createElement("div");
      notice.className = "large-input-message";
      const place = field.closest("label") || field;
      if (result.error) {
        // A matcher must not act on an older list after a rejected edit.
        field.dispatchEvent(new Event("minutes:paste-rejected"));
        notice.setAttribute("role", "alert");
        place.after(notice);
        notice.textContent = result.error;
        notice.scrollIntoView({ block: "nearest" });
        active = { field, notice };
        return;
      }
      const prior = {
        value: field.value,
        start: field.selectionStart,
        end: field.selectionEnd,
        direction: field.selectionDirection,
        scroll: field.scrollTop,
      };
      field.value = result.next;
      field.setSelectionRange(result.caret, result.caret);
      // Deliver the same single edit notification to the normal draft logic.
      field.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: event.inputType || "insertFromPaste",
        }),
      );
      if (
        !usable(field) ||
        field.value !== result.next ||
        document.activeElement !== field
      )
        return;
      const revert = document.createElement("button");
      revert.type = "button";
      revert.className = "text-button";
      revert.textContent = "Undo paste";
      revert.title =
        "Undo this paste before you leave the field or edit again (Ctrl+Z or ⌘+Z)";
      revert.addEventListener("click", () => {
        if (active?.notice === notice) undo();
      });
      notice.append(revert);
      place.after(notice);
      active = { field, prior, notice, next: result.next };
    }
    document.addEventListener("beforeinput", insert);
    document.addEventListener("paste", insert);
    document.addEventListener(
      "input",
      () => {
        if (active) clear();
      },
      true,
    );
    // Removing the notice on blur can move the next button between
    // pointerdown and click, causing the first activation to miss its target.
    function release(event) {
      if (
        active &&
        event.target !== active.field &&
        !active.notice.contains(event.target)
      )
        clear();
    }
    document.addEventListener("click", release, true);
    document.addEventListener("keyup", release, true);
    document.addEventListener("keydown", (event) => {
      if (
        !active?.prior ||
        event.target !== active.field ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "z"
      )
        return;
      event.preventDefault();
      undo();
    });
    document.addEventListener("close", clear, true);
    root.addEventListener("pagehide", clear);
    return { clear };
  }
  root.MinutesLargeInput = Object.freeze({ bulk, plan, preflight, install });
})(/** @type {any} */ (globalThis));
