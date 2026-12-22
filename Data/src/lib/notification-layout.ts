type Bounds = { top: number; bottom: number };

/** Choose a bounded stack without scrolling or altering the user's work. */
export function notificationLayout({
  viewportHeight,
  bottomOffset,
  heights,
  focus,
  margin = 16,
  gap = 14,
}: {
  viewportHeight: number;
  bottomOffset: number;
  heights: number[];
  focus?: Bounds;
  margin?: number;
  gap?: number;
}) {
  const bottom = Math.max(margin, viewportHeight - bottomOffset);
  let region = { top: margin, bottom };
  if (focus && focus.bottom > margin && focus.top < bottom) {
    const below = { top: Math.max(margin, focus.bottom + margin), bottom };
    const above = { top: margin, bottom: Math.min(bottom, focus.top - margin) };
    // Prefer the familiar bottom location if one full notice fits there.
    region =
      below.bottom - below.top >= (heights[0] || 64) ||
      below.bottom - below.top >= above.bottom - above.top
        ? below
        : above;
  }
  if (region.bottom - region.top < 64) region = { top: margin, bottom };
  // Below this minimum a readable message and its 44px dismiss control cannot
  // both fit. Keep the notice usable rather than concealing error/recovery text.
  const maxHeight = Math.max(64, region.bottom - region.top);
  let used = 0;
  let visibleToasts = 0;
  for (const height of heights.slice(0, 3)) {
    const next = Math.min(maxHeight, height) + (visibleToasts ? gap : 0);
    if (used + next > maxHeight + 0.5) break;
    used += next;
    visibleToasts++;
  }
  return {
    bottom: viewportHeight - region.bottom,
    maxHeight,
    visibleToasts: Math.max(1, visibleToasts),
  };
}
