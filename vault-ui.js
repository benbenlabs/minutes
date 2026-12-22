(() => {
  "use strict";
  const byId = (id) => /** @type {any} */ (document.getElementById(id));
  const views = [
    "setup",
    "abandoned",
    "key",
    "unlock",
    "recover",
    "change",
    "migration",
    "ready",
    "locking",
  ];
  let prepared = null;
  let pendingResetToken = null;
  let busy = false;
  let focusAfterBusy = null;
  function focusControl(id) {
    if (busy) focusAfterBusy = id;
    else byId(id).focus();
  }
  const preview = byId("vault-preview");
  const sampleButton = byId("vault-sample");
  const customize = byId("vault-customize");
  const returning = byId("vault-returning");
  const filePath = byId("vault-file-path");
  let useBackup = false;
  const formats = /** @type {any} */ (self).MinutesMeetingReview?.styles;
  const setupReady =
    "Try a sample, start a note or import a transcript. For live captions, open Minutes in your Teams tab.";
  // Carry only a built-in format ID through this page's own setup. The
  // sample conversation and draft never leave the practice dialog.
  let sampleFormat = "";
  function clearSampleFormat() {
    sampleFormat = "";
    if (customize.hidden) return;
    customize.hidden = true;
    byId("vault-open-panel").classList.replace(
      "button-quiet",
      "button-primary",
    );
    customize.removeAttribute("href");
    customize.textContent = "";
    byId("vault-description").textContent = setupReady;
  }
  const practice = /** @type {any} */ (self).MinutesPractice?.mount({
    trigger: sampleButton,
    base: () => {
      clearSampleFormat();
      return "recap";
    },
    active: () =>
      !preview.hidden && !byId("vault-setup").hidden && !busy && !prepared,
    backToSetup: (id) => {
      if (
        !useBackup &&
        typeof id === "string" &&
        formats &&
        Object.hasOwn(formats, id)
      )
        sampleFormat = id;
      focusControl("setup-passphrase");
    },
  });
  function guide(value) {
    if (value) clearSampleFormat();
    useBackup = value;
    filePath.hidden = !value;
    returning.setAttribute("aria-expanded", String(value));
    returning.textContent = value ? "Back to new setup" : "I have a backup";
  }
  returning.addEventListener("click", () => {
    if (preview.hidden || busy || prepared || byId("vault-setup").hidden)
      return;
    guide(!useBackup);
    if (useBackup) filePath.scrollIntoView({ block: "nearest" });
  });
  let setupRevision = 0;
  let paperRevision = -1;
  const secretInputs = Array.from(
    document.querySelectorAll('input[type="password"]'),
  );
  for (const input of secretInputs) {
    input.setAttribute("spellcheck", "false");
    input.setAttribute("autocapitalize", "off");
  }
  function resetForm(form) {
    form.reset();
    // form.reset() resets checkbox state, but not a revealed input's dynamic type.
    for (const input of secretInputs)
      if (form.contains(input))
        /** @type {HTMLInputElement} */ (input).type = "password";
  }
  function show(view, heading, description) {
    practice?.clear();
    preview.hidden = true;
    if (view !== "key") {
      clearSampleFormat();
      guide(false);
    }
    byId("vault-restore-reminder").hidden = view !== "key" || !useBackup;
    closeRecoveryPaper();
    closeRecoveryCheck();
    if (!byId("vault-recover").hidden) resetForm(byId("vault-recover"));
    resetRecoveryFile();
    for (const name of views) byId(`vault-${name}`).hidden = name !== view;
    resetKeyFeedback();
    byId("vault-general-help").hidden = view === "key";
    byId("vault-transfer-help").hidden = view !== "key";
    byId("vault-steps").hidden = view !== "setup" && view !== "key";
    for (const step of ["setup", "key"])
      byId(`vault-step-${step}`).setAttribute(
        "aria-current",
        step === view ? "step" : "false",
      );
    byId("vault-heading").textContent = heading;
    byId("vault-description").textContent = description;
  }
  function showKey() {
    show(
      "key",
      "Save your recovery key",
      "Copy the key into a private password manager outside Chrome, then check your saved copy below. You can also save a file or print it.",
    );
    focusControl("vault-heading");
  }
  function feedback(text) {
    byId("vault-feedback").textContent = text;
  }
  function error(cause) {
    if (cause?.code === "vault-setup-expired" && !byId("vault-key").hidden) {
      prepared = null;
      resetForm(byId("vault-key"));
      show(
        null,
        "This setup is no longer active",
        "Check your vault again before continuing.",
      );
    } else if (views.every((name) => byId(`vault-${name}`).hidden))
      show(
        null,
        "We couldn’t check your vault",
        "Your meetings stay hidden until Minutes can check this Chrome profile.",
      );
    let field = cause?.field;
    let message = cause?.message;
    if (cause?.code === "vault-unlock-failed" && !byId("vault-unlock").hidden) {
      field = "unlock-passphrase";
      message =
        "Couldn’t unlock this vault. Check spaces and Caps Lock, or use your recovery key. Keep this Chrome profile intact.";
    } else if (!byId("vault-recover").hidden) {
      if (cause?.code === "vault-recovery-invalid") {
        field = "recovery-input";
        message =
          "This key is incomplete or has a typing error. Clear the key, then choose your original key file or paste the complete key.";
      }
      if (cause?.code === "vault-unlock-failed") {
        field = "recovery-input";
        message =
          "This key couldn’t unlock the vault. Check that you used the key for this Chrome profile. Keep the original data.";
      }
    }
    byId("vault-error-message").textContent =
      message ||
      "This action could not be confirmed. Keep this panel and your original data. Retry when ready.";
    byId("vault-retry").hidden = Boolean(field);
    byId("vault-error").hidden = false;
    if (field) {
      const input = byId(field);
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-errormessage", "vault-error-message");
    }
    focusControl(field || "vault-error-message");
  }
  function clearError() {
    byId("vault-error").hidden = true;
    byId("vault-success").hidden = true;
    for (const input of secretInputs) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-errormessage");
    }
  }
  function setBusy(value) {
    busy = value;
    for (const control of Array.from(
      document.querySelectorAll("button, input, textarea, select"),
    ))
      /** @type {HTMLInputElement} */ (control).disabled = value;
    document.querySelector("main").setAttribute("aria-busy", String(value));
    document
      .querySelector(".vault-destinations")
      .toggleAttribute("inert", value);
  }
  async function request(type, fields = {}) {
    let response;
    try {
      response = await /** @type {any} */ (self).MinutesRequestChannel.request({
        type,
        version: 2,
        ...fields,
      });
    } catch {
      throw new Error(
        "Minutes could not confirm the response. Check the vault again. Do not reset or reinstall the extension.",
      );
    }
    if (!response?.ok)
      throw Object.assign(
        new Error(
          response?.message ||
            "The vault response was not confirmed. Check its state before retrying.",
        ),
        { code: response?.code },
      );
    return response.data;
  }
  function render(state, entry = "") {
    const restoring = entry === "setup" && useBackup;
    const starter =
      entry === "setup" && !restoring && !state?.plaintextCopiesRemain
        ? sampleFormat
        : "";
    if (state?.state !== "setup-required") {
      prepared = null;
      byId("recovery-key").value = "";
    }
    const descriptions = {
      "setup-required": [
        "setup",
        "Welcome to Minutes",
        "Write a note, import a transcript or use live captions in Teams on the web. Minutes encrypts your notes in this Chrome profile.",
      ],
      locked: [
        "unlock",
        "Unlock your vault",
        "Open your saved notes in this Chrome profile. Minutes can’t collect new captions while locked.",
      ],
      "migration-pending": [
        "migration",
        "Finish protecting your meetings",
        "Your original data has not been removed.",
      ],
      unlocked: [
        "ready",
        entry === "setup" ? "Your vault is ready" : "Your vault is unlocked",
        entry === "setup"
          ? restoring
            ? "Choose the type of backup you have. You’ll see what’s inside before anything is imported."
            : setupReady
          : "You’re unlocked for this Chrome session. Capture follows your consent settings. Paused meetings stay paused until you resume.",
      ],
      locking: [
        "locking",
        "Finishing saves before locking",
        "Your key remains available until pending work is safe.",
      ],
    };
    const item = descriptions[state?.state];
    if (!item)
      throw new Error(
        "The vault state could not be verified. Keep your data and retry.",
      );
    if (state.state === "setup-required" && prepared) showKey();
    else show(item[0], item[1], item[2]);
    if (state.state === "locked") focusControl("unlock-passphrase");
    if (state.state === "unlocked") {
      // An explicit unlock returns to the panel, where live capture is
      // separately controlled. A visit from Settings keeps the library link.
      const continueToPanel = Boolean(entry);
      const proceed = byId("vault-open-panel");
      proceed.hidden = !continueToPanel;
      proceed.textContent = restoring ? "Continue to restore" : "Open Minutes";
      proceed.setAttribute(
        "href",
        restoring ? "panel.html?view=meetings&tools=backup" : "panel.html",
      );
      proceed.dataset.icon = restoring ? "folder-open" : "panel-right";
      if (starter) {
        byId("vault-description").textContent =
          "Edit the format you tried or start a new note. Only styles you save are kept in your vault.";
        customize.textContent = "Customize " + formats[starter];
        customize.setAttribute("href", "panel.html#starter=" + starter);
        customize.hidden = false;
        proceed.classList.replace("button-primary", "button-quiet");
      }
      byId("vault-open-backup").closest(".vault-backup-choice").hidden =
        restoring;
      const meetings = byId("vault-open-meetings");
      meetings.classList.toggle("button-primary", !continueToPanel);
      meetings.classList.toggle("button-quiet", continueToPanel);
    }
    byId("vault-plaintext-notice").hidden = !state.plaintextCopiesRemain;
    byId("vault-originals").hidden = !state.plaintextCopiesRemain;
    byId("vault-maintenance").hidden = !state.maintenancePending;
    byId("vault-recovery-copies").hidden = !state.recoveryCopiesRemain;
    byId("vault-setup-backup").hidden = !state.setupBackupRetained;
    byId("vault-upgrade-note").hidden = !(
      state.state === "locked" && state.formatUpgradePending
    );
    byId("vault-migration-text").textContent = state.formatUpgradePending
      ? "Upgrading the vault format was interrupted. Your meetings are unchanged in the previous format. Capture stays off until the verified copy finishes."
      : "The encrypted copy was interrupted. Your original meetings are still retained. Capture stays off until verification finishes.";
    byId("vault-legacy-changed").hidden = !state.legacyChangedAfterUpgrade;
    byId("vault-legacy-format").hidden = !(
      state.legacyFormatRetained && !state.legacyChangedAfterUpgrade
    );
    byId("vault-legacy-recovery-copies").hidden =
      !state.legacyRecoveryCopiesRemain;
    byId("finalize-vault-migration").hidden = Boolean(
      state.plaintextCopiesRemain,
    );
    byId("finalize-confirmation").hidden = Boolean(state.plaintextCopiesRemain);
  }
  async function check() {
    const revision = setupRevision;
    const state = await request("vault:status");
    pendingResetToken = null;
    // Verify even an in-memory key screen: another panel may have explicitly
    // cancelled it. Only its matching setup token may proceed to installation.
    if (state.state === "setup-required") {
      const pending = await request("vault:pending-setup", {
        setupId: prepared?.setupId,
      });
      if (prepared && pending.matchesSetup) paperRevision = revision;
      if (prepared && !pending.matchesSetup) {
        prepared = null;
        resetForm(byId("vault-key"));
      }
      if (pending.pending && !prepared) {
        pendingResetToken = pending.resetToken;
        resetForm(byId("vault-abandoned"));
        show(
          "abandoned",
          "Finish your vault setup",
          "If your recovery key is open in another Minutes panel, finish setup there. Then come back here.",
        );
        return;
      }
      if (!pending.pending) {
        // Setup may have completed in another panel between the two reads.
        const verified = await request("vault:status");
        render(verified);
        preview.hidden =
          !practice ||
          revision !== setupRevision ||
          verified.state !== "setup-required" ||
          verified.plaintextCopiesRemain;
        return;
      }
    }
    render(state);
  }
  async function perform(operation, statusText) {
    if (busy) return;
    closeRecoveryPaper();
    practice?.clear();
    if (recoveryCheck.open) closeRecoveryCheck();
    resetKeyFeedback();
    resetRecoveryFile();
    clearError();
    setBusy(true);
    feedback(statusText);
    try {
      await operation();
      feedback("");
    } catch (cause) {
      feedback("");
      error(cause);
    } finally {
      setBusy(false);
      if (focusAfterBusy) {
        byId(focusAfterBusy).focus();
        focusAfterBusy = null;
      }
    }
  }
  function matching(first, second) {
    if (byId(first).value !== byId(second).value)
      throw Object.assign(
        new Error("The passphrases do not match. Check both fields."),
        { field: second },
      );
  }
  document.querySelector(".vault-shell").addEventListener("input", () => {
    if (!byId("vault-error").hidden && byId("vault-retry").hidden) clearError();
  });
  for (const checkbox of Array.from(
    document.querySelectorAll("[data-show-password]"),
  )) {
    checkbox.addEventListener("change", () => {
      const input = /** @type {HTMLInputElement} */ (checkbox);
      for (const id of input.dataset.showPassword.split(" "))
        byId(id).type = input.checked ? "text" : "password";
    });
  }
  byId("vault-setup").addEventListener("submit", (event) => {
    event.preventDefault();
    void perform(async () => {
      matching("setup-passphrase", "setup-confirm");
      prepared = await request("vault:prepare", {
        passphrase: byId("setup-passphrase").value,
      });
      paperRevision = setupRevision;
      resetForm(byId("vault-setup"));
      byId("recovery-key").value = prepared.recoveryCode;
      byId("recovery-saved").checked = false;
      showKey();
    }, "Preparing your recovery key…");
  });
  const {
    recoveryKeyLabel,
    recoveryKeyFile,
    parseRecoveryCopy,
    read: readKeyFile,
  } = /** @type {any} */ (self).MinutesRecoveryCopy;
  const keyFeedback = byId("vault-key-feedback");
  const checkDownload = byId("check-downloaded-key");
  const keyFilename = "minutes-recovery-key.txt";
  const recoveryCheck = byId("recovery-check");
  const recoveryCheckMethod = byId("recovery-check-method");
  const checkMethod = recoveryCheckMethod.textContent;
  const recoveryCheckInput = byId("recovery-check-input");
  const recoveryCheckStatus = byId("recovery-check-status");
  const recoveryCheckHelp = recoveryCheckStatus.textContent.trim();
  const recoveryInput = byId("recovery-input");
  const recoveryFileStatus = byId("recovery-file-status");
  const clearRecoveryInput = byId("clear-recovery-input");
  let pendingChoice = null;
  let keyFeedbackRevision = 0;
  function resetKeyFeedback(download = false) {
    keyFeedbackRevision++;
    checkDownload.hidden = !download;
    recoveryCheckMethod.textContent = download
      ? "Check by pasting"
      : checkMethod;
    clearCopyStatus(keyFeedback);
  }
  function clearCopyStatus(status) {
    if (pendingChoice?.status === status) {
      pendingChoice.picker.value = "";
      pendingChoice.picker.remove();
      pendingChoice = null;
    }
    status.removeAttribute("data-result");
    status.textContent =
      status === recoveryCheckStatus
        ? recoveryCheckHelp
        : status === keyFeedback && !checkDownload.hidden
          ? `Download requested. Choose ${keyFilename}.`
          : "";
  }
  function resetRecoveryFile() {
    clearCopyStatus(recoveryFileStatus);
    clearRecoveryInput.hidden = !recoveryInput.value;
  }
  function closeRecoveryCheck() {
    recoveryCheckInput.value = "";
    clearCopyStatus(recoveryCheckStatus);
    recoveryCheck.open = false;
  }
  const paper = byId("recovery-paper");
  const paperStatus = byId("recovery-paper-status");
  const paperInput = byId("recovery-paper-input");
  const paperResult = byId("recovery-paper-result");
  const paperHelp = paperResult.textContent;
  let paperAttempt = 0;
  function invalidatePaperCheck() {
    paperAttempt++;
    paperResult.removeAttribute("data-result");
    if (paperResult.textContent !== paperHelp)
      paperResult.textContent = paperHelp;
  }
  function clearPaperReadback() {
    paperInput.value = "";
    invalidatePaperCheck();
  }
  const sheet = byId("recovery-sheet-template").content.firstElementChild;
  const printedKey = sheet.querySelector("pre");
  function clearRecoverySheet() {
    printedKey.textContent = "";
    sheet.remove();
  }
  function closeRecoveryPaper() {
    clearPaperReadback();
    clearRecoverySheet();
    paper.open = false;
    paperStatus.textContent = "";
  }
  window.addEventListener("pagehide", () => {
    paperRevision = -1;
    closeRecoveryPaper();
    practice?.clear();
    clearSampleFormat();
    closeRecoveryCheck();
    resetKeyFeedback();
    resetForm(byId("vault-recover"));
    resetRecoveryFile();
  });
  function keyVisible() {
    return prepared && !busy && !byId("vault-key").hidden;
  }
  function canCheckPaper() {
    return paper.open && !document.hidden && keyVisible() && !sheet.isConnected;
  }
  paperInput.addEventListener("input", () => {
    if (canCheckPaper()) invalidatePaperCheck();
    else clearPaperReadback();
  });
  // The field has no form owner. A vault reset must still discard the entry.
  byId("vault-key").addEventListener("reset", clearPaperReadback);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearPaperReadback();
  });
  paper.addEventListener("focusout", (event) => {
    if (!paper.contains(event.relatedTarget)) clearPaperReadback();
  });
  // A close and immediate reopen can coalesce into a single toggle event.
  new MutationObserver((changes) => {
    if (changes.some((change) => change.oldValue !== null))
      clearPaperReadback();
  }).observe(paper, { attributeFilter: ["open"], attributeOldValue: true });
  paper.addEventListener("keydown", (event) => {
    if (event.target === paperInput && event.key === "Enter")
      event.preventDefault();
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeRecoveryPaper();
    byId("recovery-paper-toggle").focus();
  });
  function verifyPaperSetup() {
    if (
      !byId("vault-error").hidden ||
      paperRevision !== setupRevision ||
      !prepared.setupId ||
      !Number.isFinite(prepared.expiresAt) ||
      prepared.expiresAt <= Date.now() ||
      !prepared.recoveryCode ||
      prepared.recoveryCode !== byId("recovery-key").value ||
      parseRecoveryCopy(prepared.recoveryCode) !== prepared.recoveryCode
    ) {
      error({
        message:
          "This key couldn’t be confirmed. Choose Check vault again before using it.",
      });
      return false;
    }
    return true;
  }
  byId("check-paper-key").addEventListener("click", (event) => {
    if (!event.isTrusted || !canCheckPaper()) return;
    // Keep only a boolean across the asynchronous setup check.
    const matches =
      parseRecoveryCopy(paperInput.value) === prepared.recoveryCode &&
      paperInput.value === prepared.recoveryCode;
    clearPaperReadback();
    if (!verifyPaperSetup()) return;
    if (!matches) {
      copyFeedback(paperResult, "mismatch");
      paperInput.focus();
      return;
    }
    const attempt = paperAttempt;
    const setupId = prepared.setupId;
    void confirmCopySetup(paperResult, setupId, () => {
      if (attempt !== paperAttempt) return false;
      if (
        !canCheckPaper() ||
        setupId !== prepared.setupId ||
        prepared.recoveryCode !== byId("recovery-key").value ||
        paperInput.value ||
        !byId("vault-error").hidden
      ) {
        clearPaperReadback();
        return false;
      }
      return true;
    });
  });
  byId("print-recovery-key").addEventListener("click", (event) => {
    if (!event.isTrusted || !paper.open || !keyVisible() || sheet.isConnected)
      return;
    clearPaperReadback();
    if (!verifyPaperSetup()) return;
    // Only this synchronous handoff may expose a sheet to print media.
    // Clear any existing selection so Chrome gets the complete guide.
    paperStatus.textContent = "";
    try {
      window.getSelection()?.removeAllRanges();
      document.body.append(sheet);
      printedKey.textContent = prepared.recoveryCode;
      window.print();
    } catch {
      if (paper.open && keyVisible())
        paperStatus.textContent =
          "Couldn’t open print preview. Try again or store your key another way.";
    } finally {
      clearRecoverySheet();
    }
  });
  function canCheckCopy(status = recoveryCheckStatus) {
    return (
      keyVisible() &&
      (status === keyFeedback
        ? !checkDownload.hidden && !recoveryCheck.open
        : recoveryCheck.open)
    );
  }
  recoveryCheck.addEventListener("toggle", () => {
    if (!canCheckCopy()) {
      closeRecoveryCheck();
      return;
    }
    resetKeyFeedback();
    recoveryCheckInput.focus();
  });
  recoveryCheck.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === recoveryCheckInput)
      event.preventDefault();
    if (event.key === "Escape") {
      event.preventDefault();
      closeRecoveryCheck();
      byId("recovery-check-toggle").focus();
    }
  });
  function copyFeedback(status, result) {
    status.dataset.result = result;
    if (status === paperResult) {
      status.textContent = {
        match:
          "The key you typed matches. Store the page safely, then confirm below.",
        mismatch:
          "That doesn’t match. Check letter case, hyphens and underscores, then type the full key again.",
        unconfirmed:
          "Couldn’t confirm this setup. Type the key again to retry.",
      }[result];
      return;
    }
    status.textContent = {
      match: "Your copy matches. Confirm below when it’s stored safely.",
      mismatch:
        status === keyFeedback
          ? "Different key. Choose the file you just saved."
          : "That’s a different key. Save the key above and check your new copy.",
      unconfirmed: "Couldn’t confirm this setup. Choose Check file to retry.",
      malformed:
        "Choose the original Minutes key file (.txt) or paste one complete recovery key.",
      large:
        "This file is too large. Choose the small recovery key file (.txt).",
      unreadable: "Can’t read this file. Try another copy or paste the key.",
      occupied: "Clear the key you entered before choosing a file.",
      loaded:
        "Key filled in. Minutes will check it when you choose Recover vault.",
    }[result];
  }
  function checkCopy(status, code) {
    copyFeedback(
      status,
      !code
        ? "malformed"
        : code === prepared.recoveryCode
          ? "match"
          : "mismatch",
    );
  }
  async function confirmCopySetup(status, setupId, active) {
    // A matching copy can belong to an expired or replaced setup.
    // The worker receives only the setup ID.
    const revision = setupRevision;
    status.textContent = "Checking this setup…";
    let pending;
    try {
      pending = await request("vault:pending-setup", { setupId });
    } catch {
      // A refused or lost reply cannot confirm a match.
    }
    if (!active()) return;
    if (pending?.matchesSetup === false || prepared.expiresAt <= Date.now()) {
      error({
        code: "vault-setup-expired",
        message:
          "This setup expired or changed in another panel. Don’t use this key.",
      });
      return;
    }
    copyFeedback(
      status,
      pending?.pending === true &&
        pending.matchesSetup === true &&
        prepared.expiresAt > Date.now() &&
        revision === setupRevision
        ? "match"
        : "unconfirmed",
    );
  }
  recoveryCheckInput.addEventListener("input", () => {
    const text = recoveryCheckInput.value;
    recoveryCheckInput.value = "";
    clearCopyStatus(recoveryCheckStatus);
    if (canCheckCopy()) checkCopy(recoveryCheckStatus, parseRecoveryCopy(text));
  });
  recoveryInput.addEventListener("input", resetRecoveryFile);
  clearRecoveryInput.addEventListener("click", () => {
    recoveryInput.value = "";
    resetRecoveryFile();
    clearError();
    recoveryInput.focus();
  });
  function chooseKeyFile(status) {
    const checking = status !== recoveryFileStatus;
    const setupId = prepared?.setupId;
    const available = () =>
      checking
        ? setupId === prepared?.setupId && canCheckCopy(status)
        : !busy && !byId("vault-recover").hidden;
    if (!available()) return;
    clearCopyStatus(status);
    if (!checking && recoveryInput.value) {
      clearRecoveryInput.hidden = false;
      copyFeedback(status, "occupied");
      clearRecoveryInput.focus();
      return;
    }
    // Each click owns its dialog and read. Discard late results even if the
    // user has since reopened the same form or cleared a newly pasted key.
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".txt,text/plain";
    picker.hidden = true;
    const choice = { picker, status };
    pendingChoice = choice;
    const active = () => pendingChoice === choice && available();
    picker.addEventListener("cancel", () => {
      if (pendingChoice === choice) clearCopyStatus(status);
    });
    picker.addEventListener("change", async () => {
      const file = picker.files[0];
      picker.value = "";
      picker.remove();
      if (pendingChoice !== choice) return;
      try {
        if (!file || !available()) return;
        status.textContent = "Reading the file on this device…";
        const copy = await readKeyFile(file, active);
        if (!copy || !active()) return;
        if (copy.problem) return copyFeedback(status, copy.problem);
        const code = copy.code;
        if (status === keyFeedback && code && code === prepared.recoveryCode) {
          await confirmCopySetup(keyFeedback, setupId, active);
          return;
        }
        if (checking) return checkCopy(status, code);
        if (!code) return copyFeedback(status, "malformed");
        if (recoveryInput.value) {
          clearRecoveryInput.hidden = false;
          return copyFeedback(status, "occupied");
        }
        clearError();
        recoveryInput.value = code;
        clearRecoveryInput.hidden = false;
        copyFeedback(status, "loaded");
        if (document.activeElement === byId("recovery-choose-file"))
          byId("recovery-passphrase").focus();
      } catch {
        if (active()) copyFeedback(status, "unreadable");
      } finally {
        if (pendingChoice === choice) pendingChoice = null;
      }
    });
    document.body.append(picker);
    picker.click();
  }
  checkDownload.addEventListener("click", () => {
    chooseKeyFile(keyFeedback);
  });
  checkDownload.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    resetKeyFeedback();
    byId("save-recovery-key").focus();
  });
  byId("recovery-check-file").addEventListener("click", () => {
    chooseKeyFile(recoveryCheckStatus);
  });
  byId("recovery-choose-file").addEventListener("click", () => {
    chooseKeyFile(recoveryFileStatus);
  });
  byId("copy-recovery-key").addEventListener("click", () => {
    if (!keyVisible()) return;
    resetKeyFeedback();
    clearCopyStatus(recoveryCheckStatus);
    const revision = keyFeedbackRevision;
    void navigator.clipboard.writeText(prepared.recoveryCode).then(
      () => {
        if (revision !== keyFeedbackRevision || !keyVisible()) return;
        keyFeedback.textContent = `Key copied. Save it in your password manager as “${recoveryKeyLabel}”.`;
      },
      () => {
        if (revision !== keyFeedbackRevision || !keyVisible()) return;
        error(
          new Error(
            "Clipboard access was denied. Select the recovery key and copy it manually, or save the key file.",
          ),
        );
      },
    );
  });
  byId("save-recovery-key").addEventListener("click", () => {
    if (!keyVisible()) return;
    closeRecoveryCheck();
    const blob = new Blob([recoveryKeyFile(prepared.recoveryCode)], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = keyFilename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    resetKeyFeedback(true);
    keyFeedback.parentElement.scrollIntoView({ block: "nearest" });
  });
  byId("vault-key").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!prepared) return;
    void perform(async () => {
      const state = await request("vault:install", {
        setupId: prepared.setupId,
        recoveryCode: prepared.recoveryCode,
        recoverySaved: byId("recovery-saved").checked,
      });
      prepared = null;
      byId("recovery-key").value = "";
      render(state, "setup");
      focusControl("vault-heading");
    }, "Encrypting and verifying your meetings. Keep this panel open…");
  });
  byId("cancel-vault-setup").addEventListener(
    "click",
    () =>
      void perform(async () => {
        await request("vault:cancel-setup", { setupId: prepared?.setupId });
        prepared = null;
        byId("recovery-key").value = "";
        await check();
        if (!byId("vault-setup").hidden) focusControl("setup-passphrase");
      }, "Cancelling temporary setup…"),
  );
  byId("vault-abandoned").addEventListener("submit", (event) => {
    event.preventDefault();
    void perform(async () => {
      if (!pendingResetToken || !byId("restart-setup-confirmed").checked)
        throw new Error("Confirm restarting the unfinished setup first.");
      await request("vault:cancel-setup", {
        resetToken: pendingResetToken,
        confirmed: true,
      });
      pendingResetToken = null;
      resetForm(byId("vault-setup"));
      await check();
      focusControl(
        byId("vault-setup").hidden ? "vault-heading" : "setup-passphrase",
      );
    }, "Clearing only unfinished setup. Your meetings stay unchanged…");
  });
  byId("recheck-vault-setup").addEventListener(
    "click",
    () => void perform(check, "Checking your vault…"),
  );
  byId("vault-unlock").addEventListener("submit", (event) => {
    event.preventDefault();
    void perform(async () => {
      const state = await request("vault:unlock", {
        passphrase: byId("unlock-passphrase").value,
      });
      resetForm(byId("vault-unlock"));
      render(state, "unlock");
      focusControl("vault-heading");
    }, "Unlocking your vault…");
  });
  byId("use-recovery-key").addEventListener("click", () => {
    clearError();
    resetForm(byId("vault-unlock"));
    show(
      "recover",
      "Recover your vault",
      "Use the key file you saved at setup or paste your key from a password manager. Never send your key to support.",
    );
    byId("recovery-input").focus();
  });
  byId("cancel-recovery").addEventListener("click", () => {
    resetForm(byId("vault-recover"));
    void perform(check, "Checking your vault…");
  });
  byId("vault-recover").addEventListener("submit", (event) => {
    event.preventDefault();
    void perform(async () => {
      matching("recovery-passphrase", "recovery-confirm");
      const state = await request("vault:recover", {
        recoveryCode: byId("recovery-input").value,
        newPassphrase: byId("recovery-passphrase").value,
      });
      resetForm(byId("vault-recover"));
      render(state, "unlock");
      if (state.state === "unlocked") {
        byId("vault-success").textContent =
          "New passphrase saved. Keep your existing recovery key.";
        byId("vault-success").hidden = false;
      }
      focusControl("vault-heading");
    }, "Verifying recovery and protecting your new passphrase…");
  });
  byId("resume-vault-migration").addEventListener(
    "click",
    () =>
      void perform(async () => {
        render(await request("vault:resume-migration"), "unlock");
        focusControl("vault-heading");
      }, "Resuming the verified encrypted copy…"),
  );
  byId("cleanup-vault-originals").addEventListener(
    "click",
    () =>
      void perform(async () => {
        if (!byId("cleanup-confirmed").checked)
          throw new Error(
            "Confirm removal of the verified unencrypted copies first.",
          );
        render(await request("vault:cleanup", { confirmed: true }));
      }, "Verifying and removing only matching unencrypted originals…"),
  );
  byId("finalize-vault-migration").addEventListener(
    "click",
    () =>
      void perform(async () => {
        if (!byId("finalize-confirmed").checked)
          throw new Error(
            "Confirm that you reviewed your meetings before retiring the setup backup.",
          );
        render(await request("vault:finalize-migration", { confirmed: true }));
      }, "Verifying every saved meeting before retiring the encrypted setup snapshot…"),
  );
  byId("remove-legacy-format").addEventListener(
    "click",
    () =>
      void perform(async () => {
        if (!byId("legacy-format-confirmed").checked)
          throw new Error("Confirm removal of the previous-format copy first.");
        render(
          await request("vault:remove-legacy-format", { confirmed: true }),
        );
        byId("legacy-format-confirmed").checked = false;
        byId("vault-success").textContent =
          "The previous-format copy was removed. Current meetings were verified and are unchanged.";
        byId("vault-success").hidden = false;
        focusControl("vault-heading");
      }, "Verifying every current meeting before removing the previous-format copy…"),
  );
  byId("retry-vault-maintenance").addEventListener(
    "click",
    () =>
      void perform(async () => {
        render(await request("vault:maintenance"));
        byId("vault-success").textContent =
          "Safe cleanup finished. Current meetings and unconfirmed recovery copies are unchanged.";
        byId("vault-success").hidden = false;
        focusControl("vault-heading");
      }, "Verifying saved data and removing only proven obsolete copies…"),
  );
  function showPassphraseChange() {
    clearError();
    resetForm(byId("vault-unlock"));
    resetForm(byId("vault-change"));
    show(
      "change",
      "Change your passphrase",
      "Capture stays paused and your vault stays locked until you unlock it with the new passphrase.",
    );
    focusControl("change-current");
  }
  byId("change-locked-passphrase").addEventListener(
    "click",
    showPassphraseChange,
  );
  byId("cancel-passphrase-change").addEventListener("click", () => {
    resetForm(byId("vault-change"));
    void perform(check, "Checking your vault…");
  });
  byId("vault-change").addEventListener("submit", (event) => {
    event.preventDefault();
    void perform(async () => {
      matching("change-next", "change-confirm");
      const state = await request("vault:change-passphrase", {
        currentPassphrase: byId("change-current").value,
        newPassphrase: byId("change-next").value,
      });
      resetForm(byId("vault-change"));
      render(state);
      byId("vault-success").textContent =
        "Passphrase saved. Unlock with your new passphrase, then resume any paused meeting. Your recovery key and older backup credentials are unchanged.";
      byId("vault-success").hidden = false;
      focusControl("unlock-passphrase");
    }, "Verifying and saving your new passphrase…");
  });
  async function lock(nextView = "unlock") {
    await perform(async () => {
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          render(await request("vault:lock"));
          if (nextView === "change") showPassphraseChange();
          return;
        } catch (cause) {
          if (cause.code !== "vault-lock-pending") throw cause;
          show(
            "locking",
            "Finishing saves before locking",
            "Capture is paused while existing saves finish.",
          );
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      throw new Error(
        "Caption saves are still pending. Keep Teams open and retry, or cancel this lock to address the save error.",
      );
    }, "Checking unsaved edits and finishing caption saves…");
  }
  byId("lock-vault").addEventListener("click", () => void lock());
  byId("change-unlocked-passphrase").addEventListener(
    "click",
    () => void lock("change"),
  );
  byId("retry-vault-lock").addEventListener("click", () => void lock());
  byId("show-caption-recovery").addEventListener(
    "click",
    () =>
      void perform(async () => {
        await request("vault:show-recovery");
        byId("vault-success").textContent =
          "Recovery controls requested. Switch to your open Teams tabs. Keep them open until you have checked the exported file.";
        byId("vault-success").hidden = false;
      }, "Showing pending caption recovery in Teams…"),
  );
  byId("cancel-vault-lock").addEventListener(
    "click",
    () =>
      void perform(
        async () => render(await request("vault:cancel-lock")),
        "Cancelling the lock…",
      ),
  );
  byId("vault-retry").addEventListener(
    "click",
    () => void perform(check, "Checking your vault…"),
  );
  // A peer can start setup while this page is still showing the welcome
  // screen. Watch for the change only, never read the stored values.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      !(
        area === "session" &&
        Object.hasOwn(changes, "minutes:vault:pending-setup")
      ) &&
      !(area === "local" && Object.hasOwn(changes, "minutes:vault:control"))
    )
      return;
    setupRevision++;
    closeRecoveryPaper();
    if (keyVisible() && keyFeedback.dataset.result === "match")
      clearCopyStatus(keyFeedback);
    if (preview.hidden) return;
    if (!busy) clearSampleFormat();
    const returnFocus =
      document.activeElement === sampleButton ||
      document.activeElement === returning ||
      document.querySelector("dialog.practice[open]");
    practice?.clear();
    preview.hidden = true;
    if (returnFocus && !busy)
      void perform(async () => {
        await check();
        focusControl(
          byId("vault-setup").hidden ? "vault-heading" : "setup-passphrase",
        );
      }, "Checking your vault…");
  });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (
      sender?.id !== chrome.runtime.id ||
      sender.tab ||
      message?.version !== 2
    )
      return;
    if (message.type === "vault:locked") {
      for (const form of Array.from(document.querySelectorAll("form")))
        resetForm(form);
      prepared = null;
      render({ state: "locked" });
    }
    if (
      message.type === "vault:maintenance-state" &&
      typeof message.data?.maintenancePending === "boolean"
    )
      byId("vault-maintenance").hidden = !message.data.maintenancePending;
  });
  void perform(check, "");
})();
