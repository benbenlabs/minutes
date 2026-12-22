(() => {
  "use strict";
  const Theme = /** @type {any} */ (globalThis).MinutesTheme;
  const root = document.documentElement;
  let settled = false;
  let changed = false;
  // Read the v2 key first; the v1 key covers a profile not yet saved since
  // the format v2 upgrade. The worker writes only the v2 key.
  const APPEARANCE_KEY = "minutes:appearance";
  const LEGACY_APPEARANCE_KEY = "sureminutes:appearance";
  function apply(value) {
    root.dataset.smTheme = Theme.normalize(value);
    root.removeAttribute("data-sm-theme-pending");
    document.dispatchEvent(new Event("minutes:appearance"));
  }
  // A failed/slow preference read must never leave the recovery UI invisible.
  const fallback = setTimeout(() => {
    if (!settled) apply("system");
  }, 1000);
  Promise.resolve()
    .then(() =>
      chrome.storage.local.get([APPEARANCE_KEY, LEGACY_APPEARANCE_KEY]),
    )
    .then((values) => {
      if (changed) return;
      settled = true;
      clearTimeout(fallback);
      apply(values[APPEARANCE_KEY] ?? values[LEGACY_APPEARANCE_KEY]);
    })
    .catch(() => {
      if (changed) return;
      settled = true;
      clearTimeout(fallback);
      apply("system");
    });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[APPEARANCE_KEY]) return;
    changed = true;
    settled = true;
    clearTimeout(fallback);
    apply(changes[APPEARANCE_KEY].newValue);
  });
})();
