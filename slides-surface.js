/* Isolated world, top frame only. No pixels, words or URLs cross this boundary.
 * No observers, intervals or DOM scans run during ordinary caption capture. */
(function () {
  "use strict";
  if (window !== window.top) return;
  const id = crypto.randomUUID();
  const ids = new WeakMap();
  let seq = 0,
    revision = 0;
  function key(object) {
    if (!object) return 0;
    if (!ids.has(object)) ids.set(object, ++seq);
    return ids.get(object);
  }
  // Even a round trip to a different scroll position or back from bfcache
  // invalidates approval. Ignore unrelated scrolls inside the captions list.
  for (const type of [
    "pagehide",
    "resize",
    "scroll",
    "hashchange",
    "popstate",
    "visibilitychange",
    "fullscreenchange",
  ])
    window.addEventListener(
      type,
      () => {
        revision++;
      },
      { passive: true },
    );
  window.visualViewport?.addEventListener(
    "scroll",
    () => {
      revision++;
    },
    { passive: true },
  );
  function geometry() {
    const v = window.visualViewport;
    const media = new Set();
    const w = window.innerWidth,
      h = window.innerHeight;
    // Include small presenters between the grid points and media with hit
    // testing disabled. Bound the number of elements and fail closed if the
    // page is too complex. Never enumerate caption rows.
    const direct = new Set();
    for (const tag of ["video", "canvas", "iframe"]) {
      const nodes = document.getElementsByTagName(tag);
      for (let i = 0; nodes[i]; i++) {
        if (direct.size >= 64) return "";
        direct.add(nodes[i]);
        media.add(nodes[i]);
      }
    }
    // The grid also discovers surrounding presentation UI and large images.
    for (let i = 1; i < 8; i++)
      for (let j = 1; j < 6; j++) {
        const layers = document.elementsFromPoint((w * i) / 8, (h * j) / 6);
        for (const layer of layers.slice(0, 8)) {
          const item = layer.closest(
            "video,canvas,iframe,img,[data-tid*='screen-share'],[data-tid*='presentation']",
          );
          if (item) media.add(item);
        }
      }
    const stamps = [];
    for (const item of media) {
      const r = item.getBoundingClientRect();
      if (
        r.width <= 0 ||
        r.height <= 0 ||
        r.right <= 0 ||
        r.bottom <= 0 ||
        r.left >= w ||
        r.top >= h ||
        (!direct.has(item) &&
          (r.width < Math.min(216, w * 0.2) ||
            r.height < Math.min(125, h * 0.18)))
      )
        continue;
      const style = getComputedStyle(item);
      const mark = [
        key(item),
        ...["x", "y", "width", "height"].map((k) => Math.round(r[k] * 16)),
        Number(style.visibility === "visible"),
        Number(style.opacity),
        Number(style.pointerEvents !== "none"),
      ];
      // An opaque overlay can leave the same video further down the hit
      // stack. Stamp what is actually on top at five points within each
      // media rectangle. Dynamic content drawn into one canvas remains
      // the user's responsibility to review.
      if (direct.has(item)) {
        for (const [x, y] of [
          [0.5, 0.5],
          [0.2, 0.2],
          [0.8, 0.2],
          [0.2, 0.8],
          [0.8, 0.8],
        ]) {
          const top = document.elementFromPoint(
            r.x + r.width * x,
            r.y + r.height * y,
          );
          mark.push(key(top));
        }
        if (item instanceof HTMLCanvasElement)
          mark.push(item.width, item.height);
      }
      if (item instanceof HTMLVideoElement) {
        const stream = item.srcObject;
        const track =
          stream instanceof MediaStream
            ? stream.getVideoTracks()[0]
            : undefined;
        mark.push(
          key(stream),
          key(track),
          item.videoWidth,
          item.videoHeight,
          Number(track?.readyState === "ended"),
          Number(!!track?.muted),
          Number(item.ended),
        );
      }
      stamps.push(mark);
    }
    stamps.sort((a, b) => a[0] - b[0]);
    return JSON.stringify([
      id,
      revision,
      w,
      h,
      scrollX,
      scrollY,
      devicePixelRatio,
      v?.scale,
      v?.width,
      v?.height,
      v?.offsetLeft,
      v?.offsetTop,
      key(document.getElementById("hangup-button")),
      stamps,
    ]);
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (
      msg?.type !== "slides:surface" ||
      msg.version !== 1 ||
      sender.id !== chrome.runtime.id ||
      sender.url?.split(/[?#]/, 1)[0] !== chrome.runtime.getURL("panel.html")
    )
      return;
    const stamp = document.visibilityState === "visible" ? geometry() : "";
    // A fresh preview can identify the same document after its layout changes.
    // Keep the full stamp mandatory for every active capture check.
    reply({ stamp, documentId: stamp ? id : "" });
  });
})();
