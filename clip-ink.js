/* Plan one fixed caption band before playback. Every accepted frame uses
 * only measured lines and the output clock, including frame zero. */
(function attachClipInk(root) {
  "use strict";

  const crowded =
    "These captions won’t fit clearly. Try a shorter range or keep the .srt separate.";
  const missed = "A caption fell between video frames. Keep the .srt separate.";
  let words, characters;

  // Keep the original paragraph direction across soft wraps. Canvas does
  // the shaping and bidi ordering, including embedded numbers and names.
  function direction(text) {
    const first = text.match(/\p{Letter}/u)?.[0] || "";
    return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(
      first,
    )
      ? "rtl"
      : "ltr";
  }

  function wrap(text, lines, room, measure) {
    if (!text.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim())
      return false;
    const whole = measure(text);
    if (whole) {
      lines.push(whole);
      return true;
    }
    if (lines.length + 2 > room) return false;

    // A single long URL or unspaced script must not force a cut through
    // a combining sequence, flag or joined emoji.
    words ??= new Intl.Segmenter(undefined, { granularity: "word" });
    const breaks = [];
    for (const { index, isWordLike, segment } of words.segment(text)) {
      if (
        index &&
        (isWordLike || /\s|\p{Extended_Pictographic}/u.test(segment))
      )
        breaks.push(index);
    }
    breaks.push(text.length);
    let clusters;
    let start = 0;
    function longest(ends) {
      let low = 0;
      let high = ends.length - 1;
      let best;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const end = ends[mid];
        if (end <= start) {
          low = mid + 1;
          continue;
        }
        const row = measure(text.slice(start, end).trimEnd());
        if (row) {
          best = { end, row };
          low = mid + 1;
        } else high = mid - 1;
      }
      return best;
    }

    while (start < text.length) {
      if (lines.length >= room) return false;
      let fit = longest(breaks);
      if (!fit) {
        characters ??= new Intl.Segmenter();
        clusters ??= Array.from(
          characters.segment(text),
          ({ index, segment }) => index + segment.length,
        );
        fit = longest(clusters);
      }
      if (!fit) return false;
      lines.push(fit.row);
      start = fit.end;
      while (start < text.length && /\s/u.test(text[start])) start++;
    }
    return true;
  }

  function plan(pen, events, width, height, size, measure) {
    const font = "600 " + size + "px system-ui, sans-serif";
    pen.font = font;
    pen.textAlign = "center";
    pen.textBaseline = "alphabetic";
    const pad = Math.round(size * 0.45);
    const limit = Math.floor(height * 0.4);
    const room = Math.floor((limit - 2 * pad) / Math.ceil(size * 1.25));
    const active = new Set();
    const views = [];
    let above = size * 0.8;
    let below = size * 0.24;
    let rows = 0;
    let peak = 0;

    // Release endings before starts at the same millisecond. Snapshots
    // bound painting by the visible lines even for many nested cues.
    for (const { at, cue, opening } of events) {
      if (opening) {
        const lines = [];
        for (const paragraph of cue.text.split("\n")) {
          if (rows + lines.length >= room) return null;
          pen.direction = direction(paragraph);
          if (!wrap(paragraph, lines, room - rows, measure)) return null;
        }
        for (const line of lines) {
          above = Math.max(above, line.above);
          below = Math.max(below, line.below);
        }
        cue.lines = lines;
        active.add(cue);
        rows += lines.length;
        peak = Math.max(peak, rows);
      } else {
        active.delete(cue);
        rows -= cue.lines.length;
      }
      views.push({ at, rows, cues: [...active] });
    }
    const step = Math.ceil(Math.max(size * 1.25, above + below + size * 0.15));
    const band = Math.ceil((peak * step + 2 * pad) / 2) * 2;
    if (!(band <= limit)) return null;

    function paint(at) {
      let low = 0;
      let high = views.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (views[mid].at <= at) low = mid + 1;
        else high = mid;
      }
      const view = views[low - 1];
      pen.save();
      try {
        pen.fillStyle = "#12131c";
        pen.fillRect(0, height - band, width, band);
        if (!view?.rows) return;
        pen.fillStyle = "#fff";
        pen.font = font;
        pen.textAlign = "center";
        pen.textBaseline = "alphabetic";
        let y = Math.round(
          height - band / 2 + (above - below - (view.rows - 1) * step) / 2,
        );
        for (const cue of view.cues) {
          for (const line of cue.lines) {
            pen.direction = line.dir;
            pen.fillText(line.text, width / 2, y);
            y += step;
          }
          cue.seen = true;
        }
      } finally {
        pen.restore();
      }
    }
    return { top: 0, height: height - band, paint };
  }

  function layout(pen, { width, height }, cues, fail) {
    if (!Array.isArray(cues) || !cues.length || cues.length > 1500)
      throw fail(crowded);
    const events = [];
    let units = 0;
    for (const input of cues) {
      const { from, to, text } = input || {};
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to <= from ||
        to > 120000 ||
        typeof text !== "string" ||
        text.length > 4096 ||
        (units += text.length) > 64000 ||
        !text.trim()
      )
        throw fail(crowded);
      const cue = { text, seen: false };
      events.push(
        { at: from, opening: true, cue },
        { at: to, opening: false, cue },
      );
    }
    events.sort((a, b) => a.at - b.at || Number(a.opening) - Number(b.opening));

    // Bound synchronous canvas work independently of raw text length.
    // Use actual ink extents as well as advance width for overhanging marks.
    let budget = 24000;
    let measured = 0;
    function measure(text) {
      if (--budget < 0 || (measured += text.length) > 1000000)
        throw fail(crowded);
      const m = pen.measureText(text);
      const span = Math.max(
        m.width,
        2 * (m.actualBoundingBoxLeft ?? 0),
        2 * (m.actualBoundingBoxRight ?? 0),
      );
      if (!(span > 0 && span <= width * 0.92)) return null;
      return {
        text,
        dir: pen.direction,
        above: m.actualBoundingBoxAscent ?? 0,
        below: m.actualBoundingBoxDescent ?? 0,
      };
    }
    function complete() {
      if (events.some(({ cue }) => !cue.seen)) throw fail(missed);
    }

    // A wide recording still needs legible text on a narrow screen.
    const preferred = Math.max(
      12,
      Math.round(width / 28),
      Math.round(Math.min(width / 18, height / 16)),
    );
    const minimum = Math.max(
      12,
      Math.round(width / 40),
      Math.round(Math.min(width / 23, height / 24)),
    );
    pen.save();
    try {
      for (const size of new Set([
        preferred,
        Math.round((preferred + minimum) / 2),
        minimum,
      ])) {
        const result = plan(pen, events, width, height, size, measure);
        if (result) return { ...result, complete };
      }
      throw fail(crowded);
    } finally {
      pen.restore();
    }
  }

  root.MinutesClipInk = Object.freeze({ layout });
})(typeof self !== "undefined" ? self : globalThis);
