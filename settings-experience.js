// Local jumps leave the panel URL and all preference values untouched.
(() => {
  "use strict";
  const settings = document.getElementById("view-settings");
  const jump = document.getElementById("settings-jump");
  if (!settings || !(jump instanceof HTMLDetailsElement)) return;

  settings.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button[data-settings-target]");
    if (!(button instanceof HTMLButtonElement)) return;
    const target = document.getElementById(button.dataset.settingsTarget);
    if (!target || !settings.contains(target)) return;
    jump.open = false;
    if (target instanceof HTMLDetailsElement) target.open = true;
    const heading = target.querySelector(":scope > summary") || target;
    if (!(heading instanceof HTMLElement)) return;
    heading.focus({ preventScroll: true });
    if (heading.id === "settings-title") window.scrollTo({ top: 0 });
    else heading.scrollIntoView({ block: "start" });
  });

  jump.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !jump.open) return;
    event.preventDefault();
    jump.open = false;
    jump.querySelector("summary").focus();
  });
})();
