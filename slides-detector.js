/* Local-only visual change detection. Inputs are a 320 × 180 sample of the
 * explicitly approved rectangle. No full frames, text, URLs or timestamps
 * from other meetings are retained. */
(function (root) {
  "use strict";
  const width = 320,
    height = 180,
    columns = width / 2,
    rows = height / 2;
  const interval = 1500,
    cooldown = 3600,
    recentLimit = 8;
  function digest(rgba) {
    if (
      !(rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4
    )
      throw new RangeError("Invalid slide sample");
    // One RGB565 feature per 2 × 2 cell. Keep chroma for changed map layers.
    const grid = new Uint16Array(columns * rows),
      stride = width * 4;
    for (let y = 0, p = 0; y < height; y += 2) {
      for (let x = 0, i = y * stride; x < width; x += 2, i += 8) {
        const j = i + stride;
        const r = rgba[i] + rgba[i + 4] + rgba[j] + rgba[j + 4];
        const g = rgba[i + 1] + rgba[i + 5] + rgba[j + 1] + rgba[j + 5];
        const b = rgba[i + 2] + rgba[i + 6] + rgba[j + 2] + rgba[j + 6];
        grid[p++] = ((r >> 5) << 11) | ((g >> 4) << 5) | (b >> 5);
      }
    }
    return grid;
  }
  // Ignore tiny disconnected pointer islands, but keep a persistent change
  // concentrated in a few adjacent cells, such as a revised permit number.
  function difference(a, b) {
    let n = 0,
      left = columns,
      right = 0,
      topN = 0,
      bottomN = 0;
    const spots = [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i],
        y = b[i];
      if (
        x === y ||
        (Math.abs((x >> 11) - (y >> 11)) < 4 &&
          Math.abs(((x >> 5) & 63) - ((y >> 5) & 63)) < 8 &&
          Math.abs((x & 31) - (y & 31)) < 4)
      )
        continue;
      const col = i % columns,
        row = Math.floor(i / columns);
      if (n < 32) spots.push([col, row]);
      n++;
      left = Math.min(left, col);
      right = Math.max(right, col);
      if (row <= 7) topN++;
      else if (row >= rows - 13) bottomN++;
    }
    if (n < 6) return 0;
    // Wide changes confined to the top/bottom control or caption strips.
    // A small edited number at the margin is still eligible.
    if (
      n - topN - bottomN < 6 &&
      (topN >= 24 || bottomN >= 24) &&
      right - left >= columns * 0.3
    )
      return 0;
    if (n >= 80) return 2;
    if (n > 32) return 1;
    for (const [col, row] of spots) {
      let nearby = 0;
      for (const [x, y] of spots)
        if (Math.abs(col - x) <= 3 && Math.abs(row - y) <= 3 && ++nearby >= 6)
          return 1;
    }
    return 0;
  }
  function create() {
    const recent = [];
    let candidate,
      first = 0,
      hits = 0,
      last = -Infinity;
    function reset() {
      candidate = undefined;
      first = hits = 0;
    }
    function commit(signature, at) {
      recent.unshift(signature);
      if (recent.length > recentLimit) recent.pop();
      last = at;
      reset();
    }
    function inspect(signature, at) {
      const change = recent.length ? difference(recent[0], signature) : 2;
      if (!change) {
        reset();
        return "repeat";
      }
      if (!candidate || at < first || difference(candidate, signature)) {
        candidate = signature;
        first = at;
        hits = 1;
        return "settling";
      }
      hits++;
      const required = change === 1 ? 3 : 2;
      if (hits < required || at - first < interval * (required - 1))
        return "settling";
      if (recent.slice(1).some((value) => difference(value, signature) === 0))
        return "revisit";
      if (at - last < cooldown) return "cooldown";
      return "save";
    }
    function clear() {
      recent.length = 0;
      last = -Infinity;
      reset();
    }
    return Object.freeze({ inspect, commit, clear });
  }
  root.MinutesSlideDetector = Object.freeze({
    width,
    height,
    interval,
    cooldown,
    recentLimit,
    digest,
    create,
  });
})(/** @type {any} */ (self));
