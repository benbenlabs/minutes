/* A local file stays in its panel and disposable codec worker. The trusted
 * vault service only sees authorized project snapshots and staged records. */
(function (root) {
  "use strict";
  const modes = Object.freeze({
    backup: "Back up project",
    verify: "Verify backup",
    restore: "Restore project",
  });
  const downloadName = "Minutes-project.mnproject";
  const reasons = {
    "project-file-version":
      "Choose a Minutes .mnproject file. Open meeting, library or slide files in their original recovery tools. A newer format needs a compatible version of Minutes.",
    "project-file-limit":
      "The file exceeds a supported limit. Keep the original project and backups. The project payload limit is 768 MiB. A meeting can use up to 32 MiB across its records.",
    "project-file-damaged":
      "The file is incomplete or could not be authenticated. Keep the original and try another backup.",
    "project-file-source":
      "The source changed during export. Finish saving and start a new preview.",
    "project-file-password":
      "Check the separate backup passphrase and try the original project file. The vault recovery key cannot open it.",
    "project-file-pass-rule":
      "Use a valid passphrase of at least 12 characters and no more than 1,024 UTF-8 bytes. Spaces count.",
    "project-file-stopped":
      "The file process stopped. Check the project, then try again.",
    "project-file-storage":
      "Storage appears too low for this backup operation. Free space without deleting original records, then retry.",
    "project-unavailable":
      "Unlock your vault and check that the project and its saved records are available.",
    "project-changed":
      "The project changed. Review the latest saved version and start again.",
    "project-busy":
      "Capture has priority. Wait for pending saves to finish, then try again.",
    "project-limit":
      "The project exceeds a size, item or storage limit. Keep all originals. Check the available space or restore into a fresh vault.",
    "project-invalid":
      "Some records could not be verified. Check membership and linked originals before trying again.",
    "project-conflict":
      "Project identities conflict. Inspect the originals and use a separate copy where possible.",
    "vault-locked": "Unlock the vault before working with project files.",
    "vault-lock-pending": "The vault is locking. Reopen it before continuing.",
  };
  const fail = (code) => Object.assign(new Error(reasons[code]), { code });
  function description(error) {
    const code = error?.code;
    if (
      [
        "project-unavailable",
        "project-changed",
        "project-busy",
        "project-limit",
        "project-invalid",
        "project-conflict",
      ].includes(code) &&
      typeof error.message === "string" &&
      error.message.length > 0 &&
      error.message.length <= 400
    )
      return error.message;
    if (Object.hasOwn(reasons, code)) return reasons[code];
    return "The result could not be confirmed. Check your project before retrying and keep the original file.";
  }
  const date = (n) =>
    new Date(n).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const countLabel = (n, singular, plural = singular + "s") =>
    n.toLocaleString() + " " + (n === 1 ? singular : plural);
  const amount = (n) =>
    n < 1048576
      ? n.toLocaleString() + " bytes"
      : (n / 1048576).toFixed(2) + " MiB (" + n.toLocaleString() + " bytes)";
  // Keep the exact sizes in the inventory. Round up when reserving space.
  const size = (n) =>
    n >= 1048576
      ? (Math.ceil((n * 10) / 1048576) / 10).toLocaleString() + " MiB"
      : n >= 1024
        ? Math.ceil(n / 1024).toLocaleString() + " KiB"
        : amount(n);
  function el(parent, tag, text = "", className = "", id = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (id) node.id = id;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  function action(parent, label, id, click, primary = false) {
    const b = el(
      parent,
      "button",
      label,
      "button " + (primary ? "button-primary" : "button-quiet"),
      id,
    );
    b.type = "button";
    b.addEventListener("click", click);
    return b;
  }
  function field(parent, label, type, id) {
    const holder = el(parent, "label", "", "project-file-field");
    const input = el(holder, "input", "", "", id);
    input.type = type;
    if (type === "password") {
      input.autocomplete = "new-password";
      input.maxLength = 1024;
      input.spellcheck = false;
    }
    const caption = el(holder, "span", label);
    if (type !== "checkbox") holder.prepend(caption);
    else holder.classList.add("project-file-check");
    return input;
  }
  function summary(parent, m, fileBytes, matchesVault = null) {
    parent.replaceChildren();
    el(parent, "h3", m.name);
    const allowance = m.bytes + 8 * 1048576;
    el(
      parent,
      "p",
      (fileBytes ? "Created " : "") +
        date(m.createdAt) +
        " · " +
        (fileBytes
          ? size(fileBytes) + " encrypted"
          : "Allow " + size(allowance) + " for download"),
      "project-file-meta",
    );
    const checked = matchesVault !== null;
    if (checked)
      el(
        parent,
        "h4",
        matchesVault ? "Matched in this vault" : "Contents of this file",
        "project-file-coverage",
        "project-file-coverage",
      );
    const counts = el(parent, "dl", "", "project-file-counts");
    if (checked)
      counts.setAttribute("aria-labelledby", "project-file-coverage");
    const entries = [
      ["Meetings", m.counts.meetings],
      ["Slides", m.counts.slides],
      ["Actions", m.counts.actions],
      ["Decisions", m.counts.decisions],
      ["Reviews", m.counts.reviews],
      ["All records", m.records.length],
    ];
    for (const [label, value] of entries) {
      const pair = el(counts, "div");
      el(pair, "dt", label);
      el(pair, "dd", value.toLocaleString());
    }
    const excluded =
      "Other projects, unsaved changes, personal styles, saved filters, setup preferences, account credentials, permissions and spending history.";
    if (checked) {
      const note = el(parent, "p", "", "project-file-exclusions");
      el(note, "strong", "Excluded by design");
      note.append(" · " + excluded);
    }
    if (m.meetings.length) {
      const meetings = m.meetings
        .slice()
        .sort((a, b) => a.startedAt - b.startedAt);
      const group = el(parent, "details");
      el(group, "summary", "Included meetings (" + meetings.length + ")");
      if (meetings.length > 1)
        el(
          group,
          "p",
          date(meetings[0].startedAt) + " – " + date(meetings.at(-1).startedAt),
          "project-file-meta",
        );
      const list = el(group, "ol");
      const bar = el(group, "div", "", "project-file-actions");
      let start = 0;
      const back = action(bar, "Previous", "", () => show(start - 20));
      const next = action(bar, "Next", "", () => show(start + 20));
      function show(from) {
        start = from;
        list.replaceChildren();
        list.start = from + 1;
        for (const m of meetings.slice(from, from + 20)) {
          const item = el(list, "li", date(m.startedAt) + " · " + m.title);
          el(item, "div", "Meeting ID · " + m.id, "project-file-id");
        }
        back.disabled = !from;
        next.disabled = from + 20 >= meetings.length;
        bar.hidden = meetings.length <= 20;
      }
      show(0);
    }
    const kinds = new Map();
    for (const record of m.records) {
      const info = kinds.get(record.kind) || { count: 0, bytes: 0 };
      info.count++;
      info.bytes += record.bytes;
      kinds.set(record.kind, info);
    }
    const detail = el(parent, "details");
    el(
      detail,
      "summary",
      checked ? "Record details" : "Records and exclusions",
    );
    el(detail, "p", "Project ID · " + m.projectId, "project-file-id");
    el(
      detail,
      "p",
      amount(m.bytes) +
        " of project data. " +
        (fileBytes
          ? "Encrypted file size · " + amount(fileBytes) + "."
          : "Allow at least " + amount(allowance) + " for download."),
    );
    el(
      detail,
      "p",
      "Includes saved meetings, vocabulary, reviews and linked evidence for this project.",
    );
    if (!checked) el(detail, "p", "Excluded by design · " + excluded);
    const list = el(detail, "ul");
    const labels = {
      project: "Project and vocabulary",
      board: "Action and decision history",
      meeting: "Meeting details",
      turns: "Transcript segments",
      review: "Meeting reviews",
      analysis: "Assistant revisions",
      speech: "Speech comparisons",
      comparison: "Comparison segments",
      gallery: "Slide collections",
      image: "Slide originals",
    };
    for (const [kind, info] of kinds)
      el(
        list,
        "li",
        (Object.hasOwn(labels, kind) ? labels[kind] : kind) +
          " · " +
          info.count.toLocaleString() +
          " · " +
          amount(info.bytes),
      );
    el(
      detail,
      "p",
      "Use this file and its passphrase to restore into another Minutes vault. Minutes can rebuild thumbnails and search data.",
    );
    el(
      parent,
      "p",
      "Keep this file private. It can include earlier wording and original slides, even parts hidden in a report.",
      "project-file-notice",
    );
  }

  function restoreNeeds(dialog) {
    const needs = el(dialog, "div", "", "", "project-restore-needs");
    el(needs, "h3", "To restore on another device");
    const list = el(needs, "ul");
    const file = el(list, "li");
    file.dataset.icon = "file-down";
    const label = el(file, "span", "Verify the finished download ");
    el(label, "span", downloadName, "project-file-name");
    el(
      list,
      "li",
      "Keep your project backup passphrase separate from the file. Enter it exactly, including spaces.",
    ).dataset.icon = "lock-keyhole";
    el(
      list,
      "li",
      "Set up or unlock Minutes. Open Projects and choose Restore project. If a project is open, look in Overview.",
    ).dataset.icon = "folder-open";
    return needs;
  }

  /** @param {any} options */
  function mount(options) {
    const { host, ask, projectId, onRestore, onVerified, limited } = options;
    const controls = el(host, "div", "", "project-file-actions");
    const dialog = el(
      document.body,
      "dialog",
      "",
      "project-file-dialog",
      "project-file-dialog",
    );
    dialog.setAttribute("aria-labelledby", "project-file-title");
    const step = el(dialog, "p", "", "project-file-step", "project-file-step");
    const heading = el(dialog, "h2", "", "", "project-file-title");
    heading.tabIndex = -1;
    const intro = el(dialog, "p", "", "project-file-intro");
    const preview = el(
      dialog,
      "div",
      "",
      "project-file-preview",
      "project-file-preview",
    );
    const helper = el(
      dialog,
      "p",
      "",
      "project-file-helper",
      "project-file-pass-help",
    );
    const file = field(
      dialog,
      "Encrypted project file",
      "file",
      "project-backup-file",
    );
    file.accept = ".mnproject";
    const pass = field(
      dialog,
      "Project backup passphrase",
      "password",
      "project-backup-pass",
    );
    pass.setAttribute("aria-describedby", helper.id);
    dialog.insertBefore(helper, pass.parentElement);
    const twice = field(
      dialog,
      "Confirm project backup passphrase",
      "password",
      "project-backup-repeat",
    );
    const copy = field(
      dialog,
      "Restore as a separate copy with new IDs",
      "checkbox",
      "project-backup-copy",
    );
    const ack = field(dialog, "", "checkbox", "project-backup-ack");
    const issue = el(
      dialog,
      "p",
      "",
      "project-file-issue",
      "project-backup-error",
    );
    issue.setAttribute("role", "alert");
    const meter = el(dialog, "progress", "", "", "project-backup-progress");
    meter.setAttribute("aria-label", "Project file progress");
    const status = el(dialog, "p", "", "", "project-backup-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-atomic", "true");
    const needs = restoreNeeds(dialog);
    const bar = el(dialog, "div", "", "project-file-actions");
    const proceed = action(
      bar,
      "",
      "project-backup-proceed",
      () => void execute(),
      true,
    );
    const cancel = action(bar, "Cancel", "project-backup-cancel", () =>
      clear(),
    );
    let current,
      exclusive = false;
    const links = new Map();
    for (const [mode, label] of Object.entries(modes)) {
      const trigger = action(controls, label, "project-" + mode + "-open", () =>
        open(mode),
      );
      trigger.setAttribute("aria-haspopup", "dialog");
    }

    function clearIssue() {
      issue.textContent = "";
      for (const control of [file, pass, twice, copy, ack]) {
        control.removeAttribute("aria-invalid");
        control.removeAttribute("aria-errormessage");
      }
    }
    dialog.addEventListener("input", clearIssue);

    const active = (job) => current === job && !job.controller.signal.aborted;
    function ensure(job) {
      if (!active(job)) throw new DOMException("Canceled", "AbortError");
      if (limited?.()) throw fail("project-busy");
      if (job.mode === "backup" && job.projectId !== projectId())
        throw fail("project-changed");
    }
    function discard(token) {
      if (token)
        void Promise.resolve()
          .then(() => ask("project:discard", { token }))
          .catch(() => {});
    }
    function release(job) {
      if (!job) return;
      job.controller.abort();
      job.blob = null;
      discard(job.token);
      job.token = null;
    }
    function revoke(url) {
      if (!links.has(url)) return;
      clearTimeout(links.get(url));
      links.delete(url);
      URL.revokeObjectURL(url);
    }
    function clear() {
      const previous = current;
      current = null;
      release(previous);
      for (const url of links.keys()) revoke(url);
      if (dialog.open) dialog.close();
      file.value = pass.value = twice.value = "";
      preview.replaceChildren();
      status.textContent = intro.textContent = helper.textContent = "";
      clearIssue();
      copy.checked = ack.checked = false;
      meter.hidden = true;
      if (previous?.focus?.isConnected) previous.focus.focus();
    }
    function destroy() {
      clear();
      controls.remove();
      dialog.remove();
      window.removeEventListener("pagehide", destroy);
    }
    window.addEventListener("pagehide", destroy);
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      clear();
    });
    dialog.addEventListener("close", () => {
      if (!dialog.open) clear();
    });

    function form(job, phase, label, show = []) {
      job.phase = phase;
      clearIssue();
      dialog.dataset.phase = phase;
      const stage = {
        prepare: "Step 1 of 3 · Prepare",
        save: "Step 2 of 3 · Save",
        verify: "Step 3 of 3 · Verify",
        read:
          job.mode === "restore"
            ? "Step 1 of 2 · Choose a file"
            : job.afterSave
              ? "Step 3 of 3 · Verify"
              : "",
        publish: "Step 2 of 2 · Confirm",
      };
      step.textContent = stage[phase] || "";
      step.hidden = !step.textContent;
      if (step.hidden) heading.removeAttribute("aria-describedby");
      else heading.setAttribute("aria-describedby", step.id);
      intro.hidden = phase !== "read";
      helper.hidden = !show.includes(pass);
      preview.hidden = !["prepare", "publish", "done"].includes(phase);
      dialog.insertBefore(
        status,
        phase === "publish" ? copy.parentElement : preview,
      );
      for (const control of [file, pass, twice, copy, ack]) {
        control.parentElement.hidden = !show.includes(control);
        control.disabled = !show.includes(control);
      }
      proceed.hidden = !label;
      proceed.disabled = !label;
      proceed.textContent = label;
      needs.hidden = phase !== "save" && phase !== "verify";
      if (needs.hidden) proceed.removeAttribute("aria-describedby");
      else proceed.setAttribute("aria-describedby", needs.id);
      cancel.textContent = ["done", "verify", "retry"].includes(phase)
        ? "Close"
        : "Cancel";
      meter.hidden = phase !== "busy";
      if (!meter.hidden) meter.removeAttribute("value");
      status.textContent = "";
      if (!show.includes(pass)) pass.value = twice.value = "";
      if (!show.includes(file)) file.value = "";
      dialog.scrollTop = 0;
    }
    function problem(job, error) {
      if (!active(job)) return;
      release(job);
      job.manifest = null;
      preview.replaceChildren();
      form(job, "retry", "Start again");
      heading.textContent = job.publishing
        ? "Check your projects"
        : "Couldn’t finish this " +
          (job.mode === "verify" ? "check" : job.mode);
      status.textContent =
        description(error) +
        (job.publishing
          ? " Publication was requested. Check Projects before retrying."
          : "");
      proceed.focus();
    }
    async function begin(job, kind, fields) {
      ensure(job);
      const reply = await ask(kind, fields);
      if (!active(job)) {
        discard(reply?.token);
        return;
      }
      if (!reply?.token) throw fail("project-file-stopped");
      job.token = reply.token;
      ensure(job);
      return reply;
    }
    async function plan(job) {
      status.textContent = "Checking saved meetings and linked records…";
      if (!job.projectId)
        throw Object.assign(
          new Error("Choose a project before backing it up."),
          { code: "project-unavailable" },
        );
      const reply = await begin(job, "project:plan", {
        projectId: job.projectId,
      });
      ensure(job);
      job.manifest = reply.manifest;
      const capacity = await navigator.storage?.estimate?.().catch(() => null);
      ensure(job);
      if (
        capacity?.quota &&
        Number.isFinite(capacity.usage) &&
        capacity.quota - capacity.usage < job.manifest.bytes
      )
        throw fail("project-file-storage");
      summary(preview, job.manifest, 0);
      el(
        preview,
        "p",
        reply.lastVerified
          ? "Last verified " +
              date(reply.lastVerified) +
              (reply.stale
                ? ". New changes need another backup."
                : ". Keep the original file safe.")
          : "No verified project backup yet.",
        "project-file-meta",
      );
      ack.nextElementSibling.textContent =
        "I checked the contents and will store the passphrase separately.";
      form(job, "prepare", "Prepare encrypted file", [pass, twice, ack]);
      status.textContent =
        "Ready to protect this project in one .mnproject file.";
      heading.focus();
    }
    function open(mode = "backup", afterSave = false) {
      if (exclusive || !Object.hasOwn(modes, mode)) return;
      clear();
      const job = {
        mode,
        afterSave,
        projectId: projectId(),
        controller: new AbortController(),
        focus: document.activeElement,
      };
      current = job;
      heading.textContent = modes[mode];
      helper.textContent =
        mode === "backup"
          ? "Choose a separate passphrase of at least 12 characters. Spaces count. There’s no reset. Your vault recovery key can’t open this file."
          : "Use the separate passphrase you chose when you saved this file. Your vault recovery key can’t open it.";
      intro.textContent =
        mode === "restore"
          ? "Select a .mnproject file to review before restoring. Existing projects stay intact."
          : "Select a saved .mnproject file. Minutes checks each record and its links on this device without importing anything.";
      if (mode === "backup") {
        form(job, "busy", "");
        void plan(job).catch((error) => problem(job, error));
      } else {
        form(
          job,
          "read",
          mode === "restore" ? "Preview restore" : "Verify file",
          [file, pass],
        );
      }
      dialog.showModal();
      heading.focus();
    }

    async function stage(job, manifest) {
      // Storage estimates are advisory. The vault worker checks exact domain
      // limits and authoritative quotas and cleans staged writes on failure.
      const estimate = await navigator.storage?.estimate?.().catch(() => null);
      if (
        estimate?.quota &&
        Number.isFinite(estimate.usage) &&
        estimate.quota - estimate.usage < manifest.bytes
      )
        throw fail("project-file-storage");
      await begin(job, "project:stage", { manifest, mode: job.mode });
      ensure(job);
      job.manifest = manifest;
    }
    function runCodec(job, input) {
      return new Promise((resolve, reject) => {
        ensure(job);
        const worker = new Worker(chrome.runtime.getURL("project-file.js"));
        const signal = job.controller.signal;
        let finished = false,
          timer,
          step = -1;
        function stop(error, value = null) {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          worker.terminate();
          if (error) reject(error);
          else resolve(value);
        }
        function abort() {
          stop(new DOMException("Canceled", "AbortError"));
        }
        function timeout() {
          clearTimeout(timer);
          timer = setTimeout(() => stop(fail("project-file-stopped")), 180000);
        }
        signal.addEventListener("abort", abort, { once: true });
        worker.onerror = (e) => {
          e.preventDefault();
          stop(fail("project-file-stopped"));
        };
        worker.onmessageerror = () => stop(fail("project-file-stopped"));
        worker.onmessage = async ({ data }) => {
          if (finished) return;
          try {
            ensure(job);
            timeout();
            if (data.type === "failed") throw fail(data.code);
            if (data.type === "sealed" || data.type === "opened") {
              stop(null, data.blob);
              return;
            }
            if (data.type === "progress") {
              const { done, total, bytes } = data.info;
              meter.max = total;
              meter.value = done;
              const next = Math.floor((10 * done) / total);
              if (next !== step) {
                step = next;
                status.textContent =
                  (job.mode === "backup" ? "Protecting " : "Checking ") +
                  done.toLocaleString() +
                  " of " +
                  total.toLocaleString() +
                  " records · " +
                  size(bytes);
              }
              return;
            }
            let record;
            if (data.type === "stage") await stage(job, data.manifest);
            else if (data.type === "read") {
              const reply = await ask("project:read", {
                token: job.token,
                index: data.index,
              });
              record = reply.record;
            } else if (data.type === "put") {
              await ask("project:put", {
                token: job.token,
                index: data.index,
                record: data.record,
              });
            } else throw fail("project-file-stopped");
            ensure(job);
            if (!finished)
              worker.postMessage({ type: "reply", seq: data.seq, record });
          } catch (error) {
            stop(error);
          }
        };
        timeout();
        try {
          worker.postMessage(input);
        } catch {
          stop(fail("project-file-stopped"));
        } finally {
          input.passphrase = "";
        }
      });
    }
    async function readFile(job, input) {
      await runCodec(job, input);
      ensure(job);
      status.textContent = "Checking project relationships and destination…";
      const previewData = await ask("project:check", { token: job.token });
      ensure(job);
      const manifest = job.manifest;
      if (job.mode === "verify") {
        const receipt = await ask("project:verified", { manifest });
        ensure(job);
        discard(job.token);
        job.token = null;
        form(job, "done", "");
        heading.textContent = "Backup file verified";
        const matched = Boolean(receipt?.verified);
        el(
          status,
          "strong",
          matched
            ? "Matches the current saved project."
            : "No exact match in this vault.",
          "project-file-match",
        ).dataset.icon = matched ? "circle-check" : "info";
        el(
          status,
          "span",
          "Nothing was imported. To restore, choose Restore project.",
        );
        el(
          status,
          "span",
          "Verified on " + date(Date.now()),
          "project-file-meta",
        );
        summary(preview, manifest, input.blob.size, matched);
        el(
          preview,
          "p",
          "Keep the project backup passphrase separate from the file.",
        );
        heading.focus();
        if (receipt?.verified) {
          try {
            await onVerified?.({ projectId: manifest.projectId });
          } catch {
            if (active(job))
              el(status, "span", "Reopen the project to refresh the status.");
          }
        }
        return;
      }
      summary(preview, manifest, input.blob.size);
      const { identical, conflicts, match } = previewData;
      if (!Array.isArray(conflicts)) throw fail("project-invalid");
      if (identical && match?.name && match?.projectId) {
        el(
          preview,
          "p",
          "Matching project · " + match.name + " · ID " + match.projectId,
          "project-file-id",
        );
      }
      if (conflicts.length) {
        const details = el(preview, "details", "", "project-file-conflicts");
        details.open = true;
        el(details, "summary", "Conflicts (" + conflicts.length + ")");
        const list = el(details, "ul");
        const pages = el(details, "div", "", "project-file-actions");
        let cursor = 0;
        const back = action(pages, "Earlier conflicts", "", () =>
          show(cursor - 20),
        );
        const next = action(pages, "More conflicts", "", () =>
          show(cursor + 20),
        );
        function show(from) {
          cursor = from;
          list.replaceChildren();
          for (const conflict of conflicts.slice(from, from + 20))
            el(list, "li", String(conflict));
          back.disabled = !from;
          next.disabled = from + 20 >= conflicts.length;
          pages.hidden = conflicts.length <= 20;
        }
        show(0);
      }
      job.copyRequired = !identical && conflicts.length > 0;
      job.identical = identical;
      heading.textContent = "Review restore";
      ack.nextElementSibling.textContent =
        "I checked the contents and the destination.";
      form(
        job,
        "publish",
        identical
          ? "Skip identical snapshot"
          : job.copyRequired
            ? "Confirm separate copy"
            : "Confirm restore",
        [copy, ack],
      );
      copy.checked = job.copyRequired;
      copy.disabled = job.copyRequired;
      destination(job);
      heading.focus();
    }
    function destination(job) {
      status.textContent = job.copyRequired
        ? "A separate copy is required. Existing projects will stay intact."
        : copy.checked
          ? "Minutes will add a new copy in this vault. Existing projects will stay intact."
          : job.identical
            ? "This project is already here. Skip the duplicate or choose a separate copy."
            : "Add this project to this vault. Restoring won’t start capture or connect a provider.";
    }
    copy.addEventListener("change", () => {
      if (current?.phase !== "publish") return;
      ack.checked = false;
      destination(current);
      proceed.textContent = copy.checked
        ? "Confirm separate copy"
        : current.identical
          ? "Skip identical snapshot"
          : "Confirm restore";
    });
    async function publish(job) {
      ensure(job);
      const separate = copy.checked;
      form(job, "busy", "");
      status.textContent =
        "Checking and saving to your vault. If interrupted, check Projects before retrying.";
      job.publishing = true;
      cancel.textContent = "Stop if possible";
      cancel.focus();
      exclusive = true;
      let receipt;
      try {
        receipt = await ask("project:publish", {
          token: job.token,
          copy: separate,
        });
      } finally {
        exclusive = false;
      }
      if (!active(job)) return;
      if (!receipt?.verified && !receipt?.skipped)
        throw fail("project-file-stopped");
      job.token = null;
      job.publishing = false;
      form(job, "done", "");
      heading.textContent = receipt.skipped
        ? "Project already here"
        : separate
          ? "Copy restored"
          : "Project restored";
      status.textContent = receipt.skipped
        ? "Already restored. No duplicate was created for “" +
          receipt.name +
          "”."
        : "Restored and verified “" + receipt.name + "”.";
      if (!receipt.skipped)
        el(
          status,
          "span",
          [
            countLabel(receipt.counts.meetings, "meeting"),
            countLabel(receipt.counts.slides, "slide"),
            countLabel(receipt.counts.actions, "action"),
            countLabel(receipt.counts.decisions, "decision"),
            countLabel(receipt.counts.reviews, "review"),
            countLabel(receipt.remapped, "identity", "identities") +
              " remapped",
          ].join(" · ") + ".",
        );
      el(
        status,
        "span",
        "Project ID · " + receipt.projectId,
        "project-file-id",
      );
      // The original and a restored copy can have different IDs. Keep the
      // source available for comparison, separate from the destination receipt.
      const source = document.createElement("details");
      el(source, "summary", "Original backup contents");
      source.append(...Array.from(preview.childNodes));
      preview.append(source);
      el(
        preview,
        "p",
        "Check the project’s links and keep your original backup.",
      );
      heading.focus();
      // A workspace refresh can fail after a confirmed commit. Preserve the
      // receipt so the user can reopen the project without repeating import.
      try {
        await onRestore?.(receipt);
      } catch {
        if (active(job))
          el(status, "span", "Reopen Projects to refresh the list.");
      }
    }
    async function prepare(job, passphrase) {
      const sealing = runCodec(job, {
        type: "seal",
        manifest: job.manifest,
        passphrase,
      });
      passphrase = "";
      const blob = await sealing;
      ensure(job);
      status.textContent = "Checking that the saved project has not changed…";
      await ask("project:finish", { token: job.token });
      ensure(job);
      job.token = null;
      job.blob = blob;
      form(job, "save", "Save encrypted file");
      heading.textContent = "Save your backup";
      status.textContent =
        "Prepared “" +
        job.manifest.name +
        "” (" +
        size(blob.size) +
        "). Nothing has been downloaded yet.";
      proceed.focus();
    }
    function save(job) {
      ensure(job);
      const url = URL.createObjectURL(job.blob);
      links.set(
        url,
        setTimeout(() => revoke(url), 60_000),
      );
      const a = el(dialog, "a");
      a.href = url;
      a.download = downloadName;
      try {
        a.click();
      } finally {
        a.remove();
      }
      job.blob = null;
      form(job, "verify", "Verify saved file");
      heading.textContent = "Check the download";
      status.textContent =
        "Download requested. When it finishes, choose Verify saved file. Select the file and enter its separate project backup passphrase. If the download stops, start a new backup.";
      proceed.focus();
    }
    function needed(what, message) {
      clearIssue();
      dialog.insertBefore(issue, what.parentElement);
      issue.textContent = message;
      what.setAttribute("aria-invalid", "true");
      what.setAttribute("aria-errormessage", issue.id);
      what.focus();
    }
    pass.addEventListener("keydown", (event) => {
      if (
        current?.phase === "read" &&
        event.key === "Enter" &&
        !event.isComposing &&
        !event.repeat
      ) {
        event.preventDefault();
        void execute();
      }
    });
    async function execute() {
      const job = current;
      if (!job || job.phase === "busy" || job.phase === "done") return;
      try {
        if (job.phase === "retry") return open(job.mode, job.afterSave);
        if (job.phase === "verify") return open("verify", true);
        ensure(job);
        if (job.phase === "save") return save(job);
        if (job.phase === "publish") {
          if (job.copyRequired && !copy.checked)
            return needed(copy, "Choose a separate copy to avoid a conflict.");
          if (!ack.checked)
            return needed(
              ack,
              "Confirm that you checked the contents and destination.",
            );
          await publish(job);
          return;
        }
        const exporting = job.phase === "prepare";
        const blob = file.files?.[0];
        if (!exporting && !blob)
          return needed(file, "Choose the encrypted project file.");
        if (!pass.value)
          return needed(pass, "Enter the separate backup passphrase.");
        if (exporting && Array.from(pass.value).length < 12)
          return needed(pass, "Use at least 12 characters. Spaces count.");
        if (exporting && pass.value !== twice.value)
          return needed(twice, "Enter the same backup passphrase twice.");
        if (exporting && !ack.checked)
          return needed(ack, "Confirm that you reviewed the contents.");
        let secret = pass.value;
        form(job, "busy", "");
        status.textContent = exporting
          ? "Encrypting this project…"
          : "Opening the encrypted file…";
        cancel.focus();
        const result = exporting
          ? prepare(job, secret)
          : readFile(job, { type: "open", blob, passphrase: secret });
        secret = "";
        await result;
      } catch (error) {
        problem(job, error);
      }
    }
    return Object.freeze({ open, clear, destroy });
  }
  root.MinutesProjectFileUI = Object.freeze({ mount });
})(typeof self !== "undefined" ? self : globalThis);
