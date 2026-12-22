export type ReviewFieldDraft = { label: string; value: string };

/** Explicit, local backup of this app's unfinished forms; never traverse another page. */
export function collectReviewFieldDrafts(container: HTMLElement | null): ReviewFieldDraft[] {
  if (!container) return [];
  return [
    ...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'textarea, select, input:not([type]), input[type="text"], input[type="search"], input[type="checkbox"], input[type="radio"]',
    ),
  ].map((field, index) => ({
    label:
      field.getAttribute("aria-label") ||
      [...(field.labels || [])].map((label) => label.textContent?.trim()).join(" · ") ||
      field.name ||
      `Review field ${index + 1}`,
    value:
      field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)
        ? `${field.checked ? "Selected" : "Not selected"}: ${field.value}`
        : field.value,
  }));
}
