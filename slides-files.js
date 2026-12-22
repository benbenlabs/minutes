/* Selected evidence has an independent encrypted file, with a fresh vault
 * key and passphrase. It is never added to portable transcript formats. */
(function (root) {
  "use strict";
  const V = root.MinutesVaultCore,
    B = root.MinutesVaultBackup;
  const MAX = 24 * 1024 * 1024;
  function mount(o) {
    const {
      host,
      el,
      button,
      field,
      selected,
      draw,
      release,
      download,
      ask,
      image,
      doc,
      epoch,
      title,
      clock,
    } = o;
    const modal = el(document.body, "dialog", "", "slide-viewer");
    modal.id = "slide-files";
    modal.setAttribute("aria-labelledby", "slide-files-title");
    const start = button(host, "Export or back up", open, "slides-export");
    el(
      host,
      "p",
      "Keep the matching transcript too. Check a slide backup with its own passphrase in Restore into this meeting.",
      "legal-note",
    );
    const heading = el(modal, "h2", "Export & recovery");
    heading.id = "slide-files-title";
    const mode = el(
      el(modal, "label", "Choose a file", "slide-field"),
      "select",
    );
    mode.id = "slide-format";
    const report = root.MinutesSlideReport;
    for (const [value, label] of [
      ...(report ? report.formats : []),
      ["image", "Original image · unmasked"],
      ["backup", "Encrypted backup · selected originals"],
      ["restore", "Restore into this meeting"],
    ])
      mode.add(new Option(label, value));
    const note = el(modal, "p");
    const file = field(modal, "Encrypted slide backup", "slide-file", "file");
    const pass = field(
      modal,
      "Separate backup passphrase · 12+ characters",
      "slide-pass",
      "password",
    );
    const twice = field(
      modal,
      "Confirm backup passphrase",
      "slide-repeat",
      "password",
    );
    pass.autocomplete = twice.autocomplete = "new-password";
    const preview = el(modal, "div");
    preview.id = "slide-file-preview";
    preview.tabIndex = -1;
    preview.setAttribute("role", "region");
    preview.setAttribute("aria-label", "File preview");
    const consent = field(
      modal,
      "I reviewed the contents and sensitivity",
      "slide-file-consent",
      "checkbox",
    );
    const status = el(modal, "p", "", "legal-note");
    status.setAttribute("role", "status");
    const bar = el(modal, "div", "", "slide-row");
    const next = button(
      bar,
      "Preview",
      () => void prepare(),
      "slide-file-preview-button",
    );
    const write = button(
      bar,
      "Download",
      () => void finish(),
      "slide-file-confirm",
    );
    const cancel = button(bar, "Cancel", clear, "slide-file-close");
    next.className = write.className = "button button-primary";
    write.setAttribute("data-icon", "download");
    let control,
      ready,
      busy = false;
    function reset() {
      control?.abort();
      control = null;
      ready = null;
      busy = false;
      consent.checked = false;
      consent.disabled = file.disabled = pass.disabled = twice.disabled = false;
      write.disabled = true;
      consent.parentElement.hidden = write.hidden = true;
      next.disabled = false;
      next.hidden = false;
      mode.disabled = false;
      preview.querySelectorAll("canvas").forEach(release);
      preview.replaceChildren();
      status.textContent = "";
    }
    let reviewText = "",
      reviewCheck = null;
    function clear() {
      reviewText = "";
      reviewCheck = null;
      if (modal.open) modal.close();
      reset();
      pass.value = twice.value = file.value = "";
    }
    modal.addEventListener("close", () => {
      if (!modal.open) clear();
    });
    function describe() {
      reset();
      pass.value = twice.value = file.value = "";
      const k = mode.value;
      file.parentElement.hidden = k !== "restore";
      pass.parentElement.hidden = !["backup", "restore"].includes(k);
      twice.parentElement.hidden = k !== "backup";
      note.textContent =
        (doc()?.title || "") +
        " · " +
        selected().length +
        " selected. " +
        (k === "restore"
          ? "Use the original meeting and project. Preview checks the file without saving slides. Restore keeps existing IDs and saves one slide at a time."
          : k === "backup"
            ? "Includes selected original pixels, thumbnails, titles, notes, timestamps, links and scope. No masks, transcript, AI history or keys. Keep this separate passphrase safe. Up to 24 MiB per selection."
            : k === "image"
              ? "Plaintext original. Includes every pixel saved in this slide, without later masks. Keep it private."
              : "Plaintext. Check every displayed word and pixel. Keep the downloaded file private.");
      write.textContent =
        k === "restore" ? "Restore selected originals" : "Download";
      write.setAttribute("data-icon", k === "restore" ? "check" : "download");
    }
    for (const input of [file, pass, twice])
      input.addEventListener("input", reset);
    mode.addEventListener("change", describe);
    consent.addEventListener(
      "change",
      () => (write.disabled = busy || !ready || !consent.checked),
    );
    function open(minutes = "", verify = null) {
      if (!doc() || modal.open) return;
      reviewText = typeof minutes === "string" ? minutes : "";
      reviewCheck = verify;
      mode.value = report
        ? reviewText || selected().length
          ? "illustrated"
          : "minutes"
        : selected().length === 1
          ? "image"
          : "backup";
      describe();
      modal.showModal();
    }
    function refresh() {
      start.textContent = selected().length
        ? "Export or back up (" + selected().length + ")"
        : "Export or restore";
    }
    async function prepare() {
      if (busy) return;
      reset();
      busy = true;
      next.disabled = true;
      const c = (control = new AbortController()),
        stamp = epoch(),
        meeting = doc(),
        k = mode.value;
      const { id: sessionId, startedAt } = meeting;
      const picks = selected();
      const bindings = picks.map(({ id, revision }) => ({ id, revision }));
      const alive = () =>
        control === c && !c.signal.aborted && epoch() === stamp && modal.open;
      // Compare with the original ordered selection, including the ID. Restore
      // can reuse an ID, but every replacement receives a fresh revision.
      const valid = () => {
        if (
          !alive() ||
          mode.value !== k ||
          doc()?.id !== sessionId ||
          doc()?.startedAt !== startedAt
        )
          return false;
        const current = selected();
        return (
          current.length === bindings.length &&
          bindings.every(
            ({ id, revision }, i) =>
              current[i].id === id && current[i].revision === revision,
          )
        );
      };
      const requireCurrent = () => {
        if (!valid())
          throw new Error("Meeting or selection changed. Preview again.");
      };
      async function verifySaved() {
        requireCurrent();
        const result = await ask("list", { sessionId });
        requireCurrent();
        if (
          bindings.some(
            ({ id, revision }) =>
              !result.items.some(
                (item) => item.id === id && item.revision === revision,
              ),
          )
        )
          throw Error("Slide changed. Reopen before exporting.");
        return result;
      }
      try {
        let run;
        if (k === "image") {
          if (picks.length !== 1)
            throw Error("Select exactly one slide in the gallery.");
          const item = picks[0],
            data = await image(item.id);
          requireCurrent();
          const canvas = el(preview, "canvas");
          canvas.setAttribute("aria-label", title(item));
          await draw(canvas, data, valid);
          const mime = data.startsWith("data:image/png;")
            ? "image/png"
            : "image/webp";
          run = async () =>
            download(
              Uint8Array.from(atob(data.split(",")[1]), (c) => c.charCodeAt(0)),
              "minutes-slide." + mime.slice(6),
              mime,
            );
        } else if (k === "backup" || k === "restore") {
          const restore = k === "restore";
          let list, recoverProject, projectConsent;
          if (restore) {
            const f = file.files[0];
            if (
              f &&
              (/\.mnproject$/i.test(f.name) ||
                /^MNPRJ[0-9]{3}$/.test(
                  new TextDecoder().decode(await f.slice(0, 8).arrayBuffer()),
                ))
            )
              throw Error(
                "Use Restore project in the Project workspace to open a .mnproject backup. Keep the original file and its separate passphrase.",
              );
            requireCurrent();
            if (!f || f.size > 64 * 1024 * 1024)
              throw Error("Choose a slide backup of up to 64 MiB.");
            let data;
            try {
              data = JSON.parse(
                await B.openText(await f.text(), pass.value, "passphrase", {
                  signal: c.signal,
                }),
              );
            } catch {
              throw Error(
                "Cannot open this file. Check the passphrase and the original backup.",
              );
            }
            requireCurrent();
            if (
              data?.format !== "minutes-slide-evidence" ||
              data.version !== 1 ||
              data.sessionId !== sessionId ||
              data.startedAt !== meeting.startedAt ||
              !Array.isArray(data.slides) ||
              !data.slides.length ||
              data.slides.length > 180 ||
              !data.slides.every(
                (i) =>
                  i.sessionId === sessionId &&
                  i.projectId === data.slides[0].projectId,
              ) ||
              new Set(data.slides.map((i) => i.id)).size !== data.slides.length
            )
              throw Error(
                "Open the original meeting and its project. This file does not match.",
              );
            list = data.slides;
            const destination = o.projectId() || o.project()?.id || null;
            const id = list[0].projectId;
            if (id !== destination && (destination || !id || o.all().length))
              throw Error(
                "Select the original project. Slides cannot move between projects.",
              );
            // Removing the last slide preserves the gallery project ID. That
            // project may subsequently have been deleted from Vocabulary.
            if (id && !o.all().length) {
              const value = (await o.request("projects:get", {}, true))
                .data || { version: 1, revision: 0, projects: [] };
              requireCurrent();
              if (value.projects.some((p) => p.id === id)) {
                if (id !== destination)
                  throw Error(
                    "Select the saved project in Vocabulary before restoring.",
                  );
              } else {
                const name = "Recovered project " + String(id).slice(0, 12);
                value.projects.push({ id, name, enabled: [], profiles: {} });
                value.revision++;
                recoverProject =
                  root.MinutesLiveProjects.validateRegistry(value);
                projectConsent = field(
                  preview,
                  "Create " +
                    name +
                    " with its original ID and no terms. Reload projects in Vocabulary after restore.",
                  "slide-recover-project",
                  "checkbox",
                );
                projectConsent.addEventListener("change", () => {
                  consent.checked = false;
                  write.disabled = true;
                });
              }
            }
          } else {
            if (!picks.length || picks.reduce((s, i) => s + i.bytes, 0) > MAX)
              throw Error(
                "Select slides up to 24 MiB. Split large sets into several backups.",
              );
            if (
              pass.value !== twice.value ||
              Array.from(pass.value).length < 12
            )
              throw Error(
                "Enter a matching passphrase of at least 12 characters.",
              );
            list = picks;
          }
          const skip = new Set(o.all().map((i) => i.id));
          const chosen = [];
          for (const item of list) {
            const label =
              (item.title || "Slide") +
              " · " +
              clock(item.at) +
              " · " +
              item.crop.width +
              " × " +
              item.crop.height +
              " · " +
              item.notes;
            if (restore) {
              const checkbox = field(
                preview,
                label + (skip.has(item.id) ? " · Existing ID · skipped" : ""),
                "restore-" + chosen.length,
                "checkbox",
              );
              checkbox.disabled = skip.has(item.id);
              checkbox.checked = !checkbox.disabled;
              checkbox.addEventListener("change", () => {
                consent.checked = false;
                write.disabled = true;
              });
              chosen.push({ checkbox, item, existing: skip.has(item.id) });
            } else el(preview, "p", label);
            // A portable file could pair a harmless preview with another
            // image. Always derive a fresh preview from its bounded original.
            if (restore) {
              requireCurrent();
              item.thumbnail = await root.MinutesSlideRaster.thumbnail(
                item.image,
              );
            }
            const thumb = restore
              ? item.thumbnail
              : await ask("thumb", { sessionId, id: item.id });
            requireCurrent();
            if (typeof thumb !== "string" || thumb.length > 66000)
              throw Error("Invalid thumbnail.");
            const canvas = el(preview, "canvas");
            canvas.style.maxWidth = "240px";
            canvas.setAttribute("aria-label", "Thumbnail");
            await draw(canvas, thumb, valid);
          }
          if (restore) {
            const galleryId = o.projectId() || null;
            const selectedProject = o.project()?.id || null;
            run = async () => {
              let completed = 0;
              const restoring = chosen.filter(
                ({ checkbox, existing }) => checkbox.checked && !existing,
              );
              if (!restoring.length)
                throw Error(
                  "No new slides selected. Existing evidence was kept.",
                );
              if (recoverProject && !projectConsent.checked)
                throw Error("Confirm creation of the empty project first.");
              const fresh = await verifySaved();
              if (
                (fresh.projectId || null) !== galleryId ||
                (o.project()?.id || null) !== selectedProject ||
                (recoverProject && fresh.items.length) ||
                restoring.some(({ item }) =>
                  fresh.items.some((row) => row.id === item.id),
                )
              )
                throw Error(
                  "Gallery or project changed. Reopen before restoring.",
                );
              if (recoverProject) {
                requireCurrent();
                await o.request(
                  "projects:save",
                  { value: recoverProject },
                  true,
                );
                requireCurrent();
              }
              for (const { item } of restoring) {
                requireCurrent();
                await ask("restore", {
                  id: item.id,
                  source: item.source,
                  crop: item.crop,
                  at: item.at,
                  auto: item.auto,
                  title: item.title,
                  notes: item.notes,
                  turnId: item.turnId,
                  brief: item.brief,
                  projectId: item.projectId,
                  image: item.image,
                  thumbnail: item.thumbnail,
                  startedAt: meeting.startedAt,
                  sessionId,
                  confirm: true,
                });
                completed++;
                if (valid()) status.textContent = completed + " restored.";
              }
              requireCurrent();
              await o.reload();
              return completed + " slides restored.";
            };
          } else
            run = async () => {
              const slides = [];
              for (const i of picks) {
                const full = await image(i.id);
                requireCurrent();
                const thumbnail = await ask("thumb", { sessionId, id: i.id });
                requireCurrent();
                slides.push({ ...i, image: full, thumbnail });
              }
              const prepared = await V.createVault(pass.value);
              try {
                requireCurrent();
                const key = await V.importDataKey(prepared.dataKey);
                const text = await B.sealText(
                  prepared.header,
                  key,
                  JSON.stringify({
                    format: "minutes-slide-evidence",
                    version: 1,
                    sessionId,
                    startedAt: meeting.startedAt,
                    slides,
                  }),
                  { signal: c.signal },
                );
                // A second panel may change or replace a slide while the
                // encrypted file is being assembled. Don't publish a stale mix.
                await verifySaved();
                requireCurrent();
                download(
                  text,
                  "minutes-slides.mnevidence",
                  "application/octet-stream",
                );
              } finally {
                prepared.dataKey.fill(0);
              }
              return "Download requested. Keep the slide backup passphrase separate from the file.";
            };
        } else {
          const verify = reviewCheck;
          const checkReview = async () => {
            if (!(await verify?.()))
              throw Error(
                "Approval has changed or could not be checked. Reopen Meeting review before exporting.",
              );
            requireCurrent();
          };
          if (reviewText && k === "illustrated") await checkReview();
          run = await report.prepare(
            reviewText && k === "illustrated"
              ? {
                  ...o,
                  checkReview,
                  vision: {
                    ...o.vision,
                    revision: () => reviewText,
                    revisionExhibits: () => [],
                  },
                }
              : o,
            k,
            preview,
            valid,
          );
        }
        requireCurrent();
        ready = async () => {
          requireCurrent();
          if (k !== "restore" && picks.length) await verifySaved();
          requireCurrent();
          return run();
        };
        next.hidden = true;
        consent.parentElement.hidden = write.hidden = false;
        write.disabled = true;
        preview.focus();
        modal.scrollTop = 0;
      } catch (e) {
        if (alive()) {
          reset();
          status.textContent = e.message;
        }
      } finally {
        if (alive()) busy = false;
      }
    }
    async function finish() {
      if (!consent.checked || busy || !ready) return;
      // Consume the preview exactly once and freeze every choice before the
      // first async check. Closing the dialog still aborts subsequent steps.
      const mine = control,
        commit = ready;
      ready = null;
      busy = mode.disabled = write.disabled = true;
      consent.disabled = file.disabled = pass.disabled = twice.disabled = true;
      for (const input of preview.querySelectorAll("input"))
        input.disabled = true;
      status.textContent =
        mode.value === "restore"
          ? "Restoring. Cancel stops further slides. A save already in progress may finish."
          : "Preparing the download…";
      cancel.focus();
      try {
        const message = await commit();
        if (control !== mine) return;
        clear();
        o.notify(message || "Local download requested.");
      } catch (e) {
        if (control === mine) {
          const partial = /^\d+ restored\.$/.test(status.textContent)
            ? status.textContent + " "
            : "";
          reset();
          status.textContent = partial + e.message;
          if (mode.value === "restore") await o.reload().catch(() => {});
        }
      }
    }
    return { open, refresh, clear };
  }
  root.MinutesSlideFiles = Object.freeze({ mount });
})(/** @type {any} */ (self));
