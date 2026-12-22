/* Local transcript intake. Sources are inert text, never tracks, markup or backup
 * documents. Only the reviewed v2 copy crosses the private archive channel. */
(function attachTranscriptImport(root) {
  "use strict";

  const S = root.MinutesSession;
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_TURNS = 10000;
  const MAX_TEXT = 16000;
  const MAX_LABELS = 512;
  const MAX_LINES = 60000;
  const PAGE_SIZE = 20;
  const REVIEW_SIZE = 3;
  const formats = Object.freeze({ vtt: "WebVTT", srt: "SRT", txt: "TXT" });
  const unsafe = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069\ufeff\ufffe\uffff]/u;

  // Errors can identify a line and the expected syntax, never file contents.
  class ImportIssue extends Error {}
  function reject(message, line = 0) {
    throw new ImportIssue((line ? "Line " + line + " · " : "") + message);
  }
  function validText(value) {
    return /\P{White_Space}/u.test(
      value.replace(/\p{Default_Ignorable_Code_Point}/gu, ""),
    );
  }

  // Scan before splitting. A small file can contain millions of empty lines.
  function* lines(text) {
    let start = 0;
    let line = 1;
    for (let i = 0; i <= text.length; i++) {
      const code = text.charCodeAt(i);
      if (i < text.length && code !== 13 && code !== 10) continue;
      if (i === text.length && i === start) break;
      if (line > MAX_LINES) reject("Use at most 60,000 lines.");
      if (i - start > MAX_TEXT)
        reject("A line exceeds 16,000 characters.", line);
      const value = text.slice(start, i);
      if (unsafe.test(value.replaceAll("\t", "")))
        reject(
          "Remove binary data, control characters or direction overrides.",
          line,
        );
      yield { value, line };
      if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
      line++;
    }
  }

  const vttClock = /^(?:(\d{2,3}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
  const srtClock = /^(\d{2,3}):([0-5]\d):([0-5]\d),(\d{3})$/;
  function clock(value, format, line) {
    const parts = (format === "vtt" ? vttClock : srtClock).exec(value);
    if (!parts)
      reject(
        format === "vtt"
          ? "Expected [hh:]mm:ss.mmm."
          : "Expected hh:mm:ss,mmm.",
        line,
      );
    return (
      (Number(parts[1] || 0) * 3600 +
        Number(parts[2]) * 60 +
        Number(parts[3])) *
        1000 +
      Number(parts[4])
    );
  }

  // A bounded subset of WebVTT cue placement. Unknown trailing text must
  // never disappear into a loosely parsed timestamp or unused setting.
  const settings = {
    align: /^(start|center|end|left|right)$/,
    vertical: /^(lr|rl)$/,
    line: /^(auto|-?\d{1,5}|(?:\d{1,2}(?:\.\d+)?|100(?:\.0+)?)%)(?:,(?:start|center|end))?$/,
    position:
      /^(?:\d{1,2}(?:\.\d+)?|100(?:\.0+)?)%(?:,(?:line-left|center|line-right|auto))?$/,
    size: /^(?:\d{1,2}(?:\.\d+)?|100(?:\.0+)?)%$/,
    region: /^[\w.-]+$/,
  };
  function timing(value, format, line, skipped) {
    const [start, arrow, end, ...options] = value.trim().split(/[ \t]+/);
    if (arrow !== "-->" || !end || (format === "srt" && options.length))
      reject("Expected a start and end time separated by -->.", line);
    const from = clock(start, format, line);
    const to = clock(end, format, line);
    if (from >= to) reject("A cue must end after it starts.", line);
    const used = new Set();
    for (const option of options) {
      const [key, val, extra] = option.split(":");
      if (
        !Object.hasOwn(settings, key) ||
        used.has(key) ||
        !val ||
        extra !== undefined ||
        !settings[key].test(val)
      )
        reject("Unsupported or repeated WebVTT setting.", line);
      used.add(key);
      skipped.settings++;
    }
    return { from, to };
  }

  const entities = {
    amp: "&",
    lt: "<",
    gt: ">",
    nbsp: "\u00a0",
    lrm: "\u200e",
    rlm: "\u200f",
    quot: '"',
    apos: "'",
  };
  function decode(value, line) {
    return value.replace(/&([#\w]+);/g, (_match, name) => {
      if (Object.hasOwn(entities, name)) return entities[name];
      if (/^#(?:\d{1,7}|x[\da-f]{1,6})$/i.test(name)) {
        const n = Number(
          name[1].toLowerCase() === "x" ? "0" + name.slice(1) : name.slice(1),
        );
        if (n <= 0x10ffff && !unsafe.test(String.fromCodePoint(n)))
          return String.fromCodePoint(n);
      }
      reject("Unsupported character reference. Use plain UTF-8 text.", line);
    });
  }
  function validLabel(label) {
    return validText(label) && label.length <= 180 && !/[<>\n]/.test(label);
  }
  function labelFor(value, line) {
    const label = value.trim();
    if (!validLabel(label))
      reject("Use a single speaker label up to 180 characters.", line);
    return label;
  }

  // WebVTT permits an unclosed voice span covering an entire cue. Splitting
  // multiple voices into individual timed remarks would invent their offsets.
  function caption(value, format, line, skipped) {
    let speaker = "";
    let body = value.trim();
    if (format === "vtt") {
      const voice = /^<v((?:\.[^\s.<>]+)*)[ \t]+([^\s<>][^<>\n]*)>/.exec(body);
      if (voice) {
        speaker = labelFor(decode(voice[2], line), line);
        body = body.slice(voice[0].length).replace(/<\/v>$/, "");
        if (voice[1]) skipped.styles++;
      }
    }
    if (/<\/?v(?:[\s.>]|$)/i.test(body))
      reject("Use one WebVTT voice covering the entire cue.", line);
    const stack = [];
    body = body.replace(/<([^<>]*)>/g, (_tag, raw) => {
      const close = raw.startsWith("/");
      const kind = close ? raw.slice(1) : raw.split(".", 1)[0];
      if (!/^(?:i|b|u)$/.test(kind) && !(format === "vtt" && kind === "c"))
        reject("Unsupported caption markup. Export plain captions.", line);
      if (close) {
        if (stack.pop() !== kind) reject("Mismatched caption tags.", line);
      } else {
        if (
          raw !== kind &&
          (format !== "vtt" || !/^[ibuc](?:\.[^\s.<>]+)+$/.test(raw))
        )
          reject("Unsupported caption styling.", line);
        stack.push(kind);
        skipped.styles++;
      }
      return "";
    });
    if (stack.length || body.includes("<"))
      reject(
        "Incomplete caption tag. Use &lt; for a literal less-than sign.",
        line,
      );
    const text = decode(body, line).trim();
    if (!validText(text)) reject("A cue has no visible text.", line);
    if (/^\s*\{\s*"/.test(text))
      reject("Choose the caption track instead of JSON metadata.", line);
    return { speaker, text };
  }

  function parse(text, format) {
    // read() and pasted() have checked their source byte counts.
    const turns = [];
    const skipped = {
      metadata: 0,
      settings: 0,
      identifiers: 0,
      styles: 0,
      blanks: 0,
    };
    let end = 0;
    let previousIndex;
    let header = format === "vtt";
    let block = [];
    let size = 0;

    function add(turn) {
      if (turns.length >= MAX_TURNS)
        reject("An import can contain at most 10,000 turns.", turn.line);
      if (turn.from < (turns.at(-1)?.from || 0))
        reject("Cue starts must be in time order.", turn.line);
      turns.push(turn);
      end = Math.max(end, turn.to);
    }

    function consume() {
      if (!block.length) return;
      const { value, line } = block[0];
      if (header) {
        if (!/^WEBVTT(?:[ \t].*)?$/.test(value) || value.includes("-->"))
          reject("Expected WEBVTT on the first line.", line);
        if (value.slice(6).trim()) skipped.metadata++;
        for (const entry of block.slice(1)) {
          if (
            !/^(?:Kind:[ \t]*(?:captions|subtitles)|Language:[ \t]*[a-z\d-]+)[ \t]*$/i.test(
              entry.value,
            )
          )
            reject(
              "Check the WebVTT header and the blank line before the first cue.",
              entry.line,
            );
          skipped.metadata++;
        }
        header = false;
        return;
      }
      if (
        format === "vtt" &&
        /^(?:NOTE(?:[ \t]|$)|(?:STYLE|REGION)[ \t]*$)/.test(value)
      ) {
        if (block.some((entry) => entry.value.includes("-->")))
          reject(
            "Separate WebVTT metadata from each cue with a blank line.",
            line,
          );
        skipped.metadata++;
        return;
      }

      const identified = !value.includes("-->");
      if (format === "srt") {
        const index = Number(value.trim());
        if (
          !/^\d{1,9}$/.test(value.trim()) ||
          (previousIndex !== undefined && index !== previousIndex + 1)
        )
          reject("Expected a consecutive SRT cue number.", line);
        previousIndex = index;
      }
      if (identified) skipped.identifiers++;
      const position = identified ? 1 : 0;
      const at = block[position];
      if (!at) reject("A cue is missing its timing line.", line);
      const times = timing(at.value, format, at.line, skipped);
      const payload = block.slice(position + 1);
      if (!payload.length) reject("A cue is missing its text.", line);
      for (const entry of payload)
        if (entry.value.includes("-->"))
          reject("Check for a missing blank line between cues.", entry.line);
      const body = caption(
        payload.map((entry) => entry.value).join("\n"),
        format,
        payload[0].line,
        skipped,
      );
      add({ line, ...times, ...body });
    }

    for (const entry of lines(text)) {
      const { value, line } = entry;
      if (format === "txt") {
        if (!value.trim()) {
          skipped.blanks++;
          continue;
        }
        if (!validText(value))
          reject("A line contains only invisible text.", line);
        if (
          (!turns.length &&
            /^(?:WEBVTT(?:[ \t]|$)|\{|\[\s*(?:\[|\{|"|\]$|$)|%PDF-|<!DOCTYPE|<html|<\?xml)/i.test(
              value.trim(),
            )) ||
          /\d{2}:\d{2}[.,]\d+\s*-->/.test(value)
        )
          reject(
            "Choose plain notes or use the original subtitle or backup format.",
            line,
          );
        add({ line, from: 0, to: 0, speaker: "", text: value });
      } else if (!value.trim()) {
        if (header && !block.length)
          reject("Expected WEBVTT on the first line.", line);
        consume();
        block = [];
        size = 0;
      } else {
        size += value.length + 1;
        if (size > MAX_TEXT + 1)
          reject("A cue or metadata block exceeds 16,000 characters.", line);
        block.push(entry);
      }
    }
    consume();
    if (!turns.length)
      reject("No turns found. Include at least one line of visible text.");
    return { format, turns, end, skipped };
  }

  // Only the selected convention may interpret names or elapsed time in TXT.
  // The literal reader above remains the fallback for unknown layouts. Never
  // skip a header or a malformed line, infer speaker continuity or invent an
  // end time. Each explicit marker in a Docs extract covers a block of lines.
  const platforms = Object.freeze({
    plain: "General",
    meet: "Google Meet",
    zoom: "Zoom",
  });
  function importLayout(source, platform) {
    if (typeof platform !== "string" || !Object.hasOwn(platforms, platform))
      reject("Choose a transcript source.");
    if (platform === "plain") return source;
    if (source.format !== "txt") return { ...source, platform };
    const turns = [];
    const fail = (line) =>
      reject(
        "Check the speaker and elapsed time. Choose General to keep every line as text.",
        line,
      );
    const time = (value, line) => {
      const parts =
        /^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(value);
      if (!parts) fail(line);
      return (
        (Number(parts[1] || 0) * 3600 +
          Number(parts[2]) * 60 +
          Number(parts[3])) *
          1000 +
        Number((parts[4] || "").padEnd(3, "0"))
      );
    };
    let block = null;
    let unusedMarker = 0;
    let timed;
    let previous = 0;
    for (let i = 0; i < source.turns.length; i++) {
      const { line, text } = source.turns[i];
      const value = text.trim();
      const marker = /^(\d{1,3}:\d{2}:\d{2})$/.exec(value);
      if (marker && platform === "meet") {
        if (unusedMarker) fail(unusedMarker);
        block = time(marker[1], line);
        unusedMarker = line;
        continue;
      }
      // [00:14] Ari: Hello  •  00:01:32 Ari: Hello
      const before = /^(?:\[([\d:.,]{4,13})\]|([\d:.,]{4,13}))[ \t]+(.+)$/.exec(
        value,
      );
      // Ari (00:14): Hello  •  Ari 00:01:32: Hello
      const after =
        /^([^:]{1,180}?)[ \t]+(?:\(([\d:.,]{4,13})\)|([\d:.,]{4,13})):[ \t]+(.+)$/.exec(
          value,
        );
      // [Ari] 00:01:32 followed by one line of speech.
      const separate = /^\[([^\]]{1,180})\][ \t]+([\d:.,]{4,13})$/.exec(value);
      let offset = block;
      let speaker, body;
      if (separate && platform === "zoom") {
        offset = time(separate[2], line);
        speaker = labelFor(separate[1], line);
        const next = source.turns[i + 1];
        if (!next || /^\s*\[.+?\][ \t]+\d+:\d+/.test(next.text)) fail(line);
        body = next.text;
        i++;
      } else if (after) {
        offset = time(after[2] || after[3], line);
        speaker = labelFor(after[1], line);
        body = after[4].trim();
      } else {
        if (before) offset = time(before[1] || before[2], line);
        const prefix = prefixFor(before ? before[3] : value);
        if (prefix.issue) fail(line);
        speaker = prefix.speaker;
        body = prefix.text;
      }
      if (!validText(body) || (block !== null && (before || after))) fail(line);
      const hasOffset = offset !== null;
      if (timed !== undefined && timed !== hasOffset) fail(line);
      timed = hasOffset;
      if (offset < previous) fail(line);
      previous = offset ?? 0;
      unusedMarker = 0;
      turns.push({ line, speaker, text: body, from: previous, to: previous });
    }
    if (unusedMarker) fail(unusedMarker);
    return {
      ...source,
      turns,
      end: previous,
      platform,
      timed,
      grouped: block !== null,
    };
  }

  async function read(file, platform = "plain") {
    const format =
      typeof file?.name === "string" &&
      file.name.length <= 512 &&
      !unsafe.test(file.name)
        ? /\.(vtt|srt|txt)$/i.exec(file.name)?.[1].toLowerCase()
        : null;
    if (!format) reject("Choose one .vtt, .srt or .txt file.");
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 1 ||
      file.size > MAX_BYTES
    )
      reject("Choose a non-empty UTF-8 file up to 2 MiB.");
    let buffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      reject("Could not read this file. Choose the original file again.");
    }
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== file.size)
      reject("The file changed during reading. Select it again.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      reject("Save a copy as UTF-8 and select it again.");
    }
    return importLayout(parse(text, format), platform);
  }

  // The caller supplies a textarea value deliberately submitted for preview.
  // Check UTF-16 length before allocating an encoded copy. For smaller text
  // even the largest possible UTF-8 representation is within the budget.
  function pasted(text, format = "txt", platform = "plain") {
    if (typeof format !== "string" || !Object.hasOwn(formats, format))
      reject("Choose plain text, WebVTT or SRT.");
    if (typeof text !== "string" || !text.length)
      reject("Paste your notes or transcript before previewing.");
    if (
      text.length > MAX_BYTES ||
      (text.length > MAX_BYTES / 3 &&
        new TextEncoder().encode(text).length > MAX_BYTES)
    )
      reject("Pasted text exceeds 2 MiB. Replace it with a smaller selection.");
    const source = importLayout(
      parse(text.replace(/^\ufeff/, ""), format),
      platform,
    );
    return { ...source, pasted: true };
  }

  // No punctuation heuristics. Opting in explicitly declares a strict
  // "Name: text" convention for *every* cue without a WebVTT voice tag.
  function prefixFor(text) {
    const parts = /^([^:\n]{1,180}):[ \t]+([\s\S]+)$/.exec(text.trim());
    if (!parts || !validText(parts[2]))
      return { issue: "Expected “Name: text”" };
    if (/\n[^:\n]{1,180}:[ \t]+\S/.test(parts[2]))
      return { issue: "This cue may have multiple speakers" };
    const speaker = parts[1].trim();
    if (!validLabel(speaker))
      return { issue: "Use a single speaker label up to 180 characters" };
    return { speaker, text: parts[2].trim() };
  }
  function preview(source, named = false) {
    const labels = new Map();
    // Index source positions once. Editing a name never scans the transcript
    // or makes a second copy of a speaker's turns.
    const spans = new Map();
    let anonymous = 0;
    const turns = source.turns.map((turn, index) => {
      let current = turn;
      if (named && !turn.speaker) {
        const prefix = prefixFor(turn.text);
        if (prefix.issue)
          reject(
            prefix.issue + ". Turn off speaker prefixes to keep the full text.",
            turn.line,
          );
        current = { ...turn, speaker: prefix.speaker, text: prefix.text };
      }
      if (!current.speaker) anonymous++;
      else {
        const span = spans.get(current.speaker);
        if (span) {
          span.count++;
          span.last = index;
        } else {
          if (labels.size >= MAX_LABELS)
            reject(
              "An import can have at most 512 distinct speaker labels.",
              current.line,
            );
          labels.set(current.speaker, "label-" + (labels.size + 1));
          spans.set(current.speaker, { count: 1, first: index, last: index });
        }
      }
      return current;
    });
    return { ...source, turns, named, labels, spans, anonymous };
  }

  // Starts are ordered. The latest end catches nested overlaps in one pass,
  // even if all 10,000 cues coincide. Keep references, never copies of speech.
  function reviewItems(info, checkPrefixes) {
    const items = [];
    let longest;
    for (const [index, turn] of info.turns.entries()) {
      const reasons = [];
      if (longest && turn.from < longest.to)
        reasons.push("Overlaps line " + longest.line);
      if (!longest || turn.to >= longest.to) longest = turn;
      if (!turn.speaker) {
        const issue = checkPrefixes && prefixFor(turn.text).issue;
        if (issue) reasons.push(issue);
        else if (info.labels.size) reasons.push("No speaker label");
      }
      if (reasons.length)
        items.push({
          index,
          reason: "Line " + turn.line + " · " + reasons.join(" · "),
        });
    }
    return items;
  }

  function startTime(value, utc = false) {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value))
      reject("Enter the meeting date and start time.");
    const iso = value + (value.length === 16 ? ":00" : "") + ".000Z";
    const wall = Date.parse(iso);
    if (!Number.isFinite(wall) || new Date(wall).toISOString() !== iso)
      reject("Enter a valid date and time.");
    const time = utc ? wall : Date.parse(value);
    if (!Number.isFinite(time) || time < 0)
      reject("Enter a start on or after January 1, 1970 UTC.");
    if (!utc) {
      const offset = new Date(time).getTimezoneOffset();
      if (time - offset * 60000 !== wall)
        reject(
          "This local time does not exist. Enter the start in UTC instead.",
        );
      // A clock change may give the same date and time two meanings.
      const next = new Date(time + 86400000).getTimezoneOffset();
      const other = time + (next - offset) * 60000;
      if (other > time && new Date(other).getTimezoneOffset() === next)
        reject("This local time occurs twice. Enter the start in UTC instead.");
    }
    return time;
  }

  const quantity = (count, noun) =>
    count.toLocaleString() + " " + noun + (count === 1 ? "" : "s");
  function elapsed(ms) {
    return S.formatClock(ms) + "." + String(ms % 1000).padStart(3, "0");
  }
  function cueTime(turn) {
    if (turn.from === turn.to) return elapsed(turn.from);
    return elapsed(turn.from) + " – " + elapsed(turn.to);
  }
  function excerpt(text) {
    if (text.length <= 120) return text;
    return text.slice(0, 120).replace(/[\ud800-\udbff]$/, "") + "…";
  }
  function scope(info) {
    const skipped = info.skipped;
    const excluded = [
      [skipped.blanks, "blank line"],
      [skipped.identifiers, "cue ID"],
      [skipped.settings, "layout setting"],
      [skipped.metadata, "metadata item"],
      [skipped.styles, "style"],
    ]
      .filter(([n]) => n)
      .map(([n, label]) => quantity(n, label));
    const span = info.timed
      ? (info.grouped
          ? "Block offsets shared by speakers. "
          : "Elapsed times. ") +
        "Last offset " +
        elapsed(info.end) +
        ". Duration unknown."
      : info.format === "txt"
        ? "Untimed lines share the entered start. Duration unknown."
        : "Cue offsets " +
          elapsed(info.turns[0].from) +
          " – " +
          elapsed(info.end) +
          ".";
    return (
      span + (excluded.length ? " Excluded " + excluded.join(", ") + "." : "")
    );
  }

  function displayName(value) {
    const name = value.trim();
    if (!validText(name) || unsafe.test(value) || value.length > 180)
      reject(
        "Use a display name up to 180 characters or reset to the original.",
      );
    return name;
  }

  function prepare(info, title, value, utc = false, edits = new Map()) {
    if (!validText(title) || unsafe.test(title) || title.length > 180)
      reject("Enter a meeting title up to 180 characters.");
    title = title.trim();
    const startedAt = startTime(value, utc);
    const endedAt = startedAt + info.end;
    if (endedAt > 253402300799999)
      reject("The last cue extends past year 9999.");
    const id = "transcript-" + crypto.randomUUID();
    const doc = S.createDocument({ id, now: startedAt, title });
    // The detected Teams title normalizer is inappropriate for file imports.
    doc.title = doc.rawTitle = title;
    doc.titleSource = "custom";
    doc.captureStatus = "ended";
    doc.endedAt = endedAt;
    doc.revision = 1;
    doc.updatedAt = Date.now();
    doc.captureHealth.currentState = "ended";
    doc.captureHealth.timeline = [];
    let edited = 0;
    for (const [label, speakerId] of info.labels) {
      const name = edits.has(label) ? displayName(edits.get(label)) : label;
      if (name !== label) edited++;
      doc.speakers.push({
        id: speakerId,
        kind: "unknown",
        rawLabels: [label],
        displayName: name,
      });
    }
    const origin =
      "Imported " +
      (info.platform ? platforms[info.platform] + " · " : "") +
      formats[info.format] +
      (info.pasted ? " from pasted text" : "") +
      " · " +
      quantity(info.turns.length, "turn") +
      ". User-entered start " +
      new Date(startedAt).toISOString() +
      ". " +
      scope(info) +
      (info.named ? " Speaker prefixes enabled." : "") +
      (edited
        ? " " +
          quantity(edited, "display name") +
          " edited. Original labels retained."
        : "") +
      " Coverage and identity unverified. Keep the original " +
      (info.pasted ? "text" : "file") +
      " separately.";
    doc.annotations.push({
      id: "source-" + id,
      kind: "bookmark",
      text: origin,
      turnIds: [],
      done: false,
      createdAt: doc.updatedAt,
      updatedAt: doc.updatedAt,
    });
    doc.captions = info.turns.map(({ from, to, line, speaker, text }, i) => ({
      id: "turn-" + id + "-" + (i + 1),
      // Original positions are unambiguous even with repeated IDs and speech.
      sourceTurnId:
        id +
        (info.pasted ? ":paste:" : ":") +
        info.format +
        ":line-" +
        line +
        (info.timed
          ? ":offset-" + from
          : info.format === "txt"
            ? ""
            : ":ms-" + from + "-" + to),
      rawSpeakerLabel: speaker,
      ...(speaker ? { speakerId: info.labels.get(speaker) } : {}),
      text,
      at: startedAt + from,
      updatedAt: startedAt + from,
    }));
    const checked = S.inspectV2Document(doc, doc.captions, {
      validateOnly: true,
    });
    if (!checked.ok || checked.addedFields.length)
      reject("The preview could not be validated. Keep the original file.");
    const data = {
      document: doc,
      operationId: "import-" + crypto.randomUUID(),
    };
    // Leave headroom below the existing 8 MiB private message ceiling.
    if (
      new TextEncoder().encode(JSON.stringify(data)).length >
      7.5 * 1024 * 1024
    )
      reject(
        "This archive exceeds the import limit. Choose a smaller transcript.",
      );
    return data;
  }

  function mount({ request, canUse, onImported, videoTools }) {
    function el(parent, tag, text = "", name = "", className = "") {
      const node = document.createElement(tag);
      if (name) node.id = "transcript-import-" + name;
      if (className) node.className = className;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    function button(parent, label, name, action) {
      const node = el(parent, "button", label, name, "button button-quiet");
      node.type = "button";
      node.addEventListener("click", action);
      return node;
    }
    function field(parent, caption, name, type) {
      const check = type === "checkbox";
      const row = el(parent, "label", "", "", check ? "ti-check" : "ti-field");
      const input = el(row, "input", "", name);
      input.type = type;
      input.autocomplete = "off";
      input.spellcheck = false;
      el(row, "span", caption);
      if (!check) {
        row.append(input);
        input.required = true;
      }
      return input;
    }
    function select(parent, caption, name) {
      const row = el(parent, "label", "", "", "ti-field");
      el(row, "span", caption);
      return el(row, "select", "", name);
    }

    const dialog = el(
      document.getElementById("workspace") || document.body,
      "dialog",
      "",
      "dialog",
      "editor-dialog transcript-import",
    );
    const content = el(dialog, "div", "", "", "ti-content");
    const head = el(content, "header");
    const heading = el(head, "h2", "Import transcript", "heading");
    const fileDescription =
      "Add a new, unassigned meeting to your local vault. No upload. Keep the original separately.";
    const pasteDescription =
      "No upload. Keep your original text until Minutes confirms the save. Closing this dialog or losing vault access clears your draft.";
    const description = el(
      head,
      "p",
      fileDescription,
      "description",
      "ti-muted",
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", description.id);

    const sourceOptions = el(content, "div", "", "", "ti-setup");
    const platform = select(sourceOptions, "Transcript source", "platform");
    for (const [key, name] of Object.entries(platforms))
      el(platform, "option", name).value = key;
    const guidance = el(sourceOptions, "p", "", "source-help", "ti-muted");
    platform.setAttribute("aria-describedby", guidance.id);
    const guide = el(sourceOptions, "a", "Import guide", "", "guide-link");
    guide.target = "_blank";
    guide.rel = "noopener noreferrer";
    function showSourceHint() {
      const zoom = platform.value === "zoom";
      const meet = platform.value === "meet";
      guidance.textContent = zoom
        ? "Use an authorized saved transcript or cloud recording VTT. Temporary captions cannot be retained here. For VTT or SRT, select speaker labels in the preview if every cue names a speaker."
        : meet
          ? "Select just the spoken lines from an authorized Google Docs transcript. Use TXT or paste below. Keep separate transcript files separate."
          : "Keep TXT lines as written. Choose Google Meet or Zoom to read speaker labels and elapsed times from an authorized transcript.";
      guide.textContent = zoom
        ? "Zoom import guide"
        : meet
          ? "Google Meet import guide"
          : "Import guide";
      guide.href = zoom
        ? "guide.html#t09"
        : meet
          ? "guide.html#t08"
          : "guide.html#t11";
    }

    const sourceRow = el(content, "div", "", "", "ti-source");
    const file = el(sourceRow, "input", "", "file");
    file.type = "file";
    file.accept = ".vtt,.srt,.txt";
    file.hidden = true;
    file.setAttribute("aria-label", "Transcript file");
    const choose = button(sourceRow, "Choose file", "choose", () =>
      file.click(),
    );
    choose.dataset.icon = "file-up";
    const paste = button(sourceRow, "Paste text", "paste", editText);
    paste.dataset.icon = "clipboard-list";
    const editPaste = button(sourceRow, "Edit text", "edit-text", editText);
    const filename = el(sourceRow, "bdi", "", "filename");
    const pasteBox = el(content, "div", "", "paste-box", "ti-setup");
    const format = select(pasteBox, "Text format", "format");
    for (const [key, caption] of [
      ["txt", "Plain text · One turn per line"],
      ["vtt", "WebVTT · Timed captions"],
      ["srt", "SRT · Numbered subtitles"],
    ])
      el(format, "option", caption).value = key;
    const pasteRow = el(pasteBox, "label", "", "", "ti-field");
    el(pasteRow, "span", "Paste notes or a transcript");
    const pasteInput = el(pasteRow, "textarea", "", "text");
    pasteInput.rows = 6;
    pasteInput.autocomplete = "off";
    pasteInput.spellcheck = false;
    pasteInput.autocapitalize = "off";
    pasteInput.dir = "auto";
    // An oversized paste remains over the limit, including a split surrogate
    // pair at the native cutoff. It can never be silently accepted as a prefix.
    pasteInput.maxLength = MAX_BYTES + 4;
    const pasteHint = el(pasteBox, "p", "", "text-help", "ti-muted");
    pasteInput.setAttribute(
      "aria-describedby",
      description.id + " " + pasteHint.id,
    );
    const previewText = button(
      pasteBox,
      "Preview text",
      "preview-text",
      previewPaste,
    );
    previewText.className = "button button-primary";
    const help = el(content, "details");
    el(help, "summary", "Supported formats and limits");
    el(
      help,
      "p",
      "WebVTT and numbered SRT require ordered cues separated by blank lines. WebVTT accepts one optional <v Name> voice per cue. Use a comma before milliseconds in SRT.",
    );
    el(
      help,
      "p",
      "General keeps each nonblank TXT line intact. Use speaker labels only if every turn without a voice tag starts with a speaker.",
    );
    el(
      help,
      "p",
      "Meet and Zoom TXT accept “Ari: Hello” or “[00:14] Ari: Hello”. Use elapsed times from the meeting start throughout, never clock times. Meet also accepts an hh:mm:ss marker above a block of named lines. Zoom accepts “[Ari] 00:00:14” above one line of speech. Check every name and offset before saving.",
    );
    el(
      help,
      "p",
      "Up to 10,000 turns, 512 labels and 60,000 lines. A line or cue can hold 16,000 UTF-16 units. Use only files you have permission to import.",
    );
    if (videoTools) {
      const trim = button(help, "Trim a video", "video", () => {
        if (
          !canUse() ||
          !dialog.open ||
          held ||
          pending ||
          reading ||
          saving ||
          help.hidden ||
          !help.open
        )
          return;
        videoTools.open({
          ready: () =>
            dialog.open &&
            !held &&
            !pending &&
            !reading &&
            !saving &&
            !help.hidden,
          onClose() {
            if (dialog.open && !held && canUse()) trim.focus();
          },
        });
      });
      trim.className = "text-button";
      trim.setAttribute("aria-haspopup", "dialog");
      el(
        help,
        "p",
        "Choose a local WebM or MP4 for a silent clip. To check wording with the video, import SRT or WebVTT first and open Subtitles.",
        "",
        "ti-muted",
      );
    }
    const status = el(content, "p", "", "status", "ti-muted");
    status.setAttribute("role", "status");
    const setup = el(content, "div", "", "", "ti-setup");
    const titleGroup = el(setup, "div", "", "", "ti-field");
    const titleLine = el(titleGroup, "div", "", "", "ti-pair");
    const titleLabel = el(titleLine, "label", "Meeting title");
    const useName = button(titleLine, "Use file name", "use-filename", () => {
      title.value = suggestedTitle;
      title.focus();
    });
    useName.className = "text-button";
    const title = el(titleGroup, "input", "", "title");
    titleLabel.htmlFor = title.id;
    title.type = "text";
    title.placeholder = "e.g. Design review";
    title.autocomplete = "off";
    title.spellcheck = false;
    title.required = true;
    title.dir = "auto";
    // Leave room for an over-limit surrogate pair so a long paste fails visibly.
    title.maxLength = 184;
    const start = field(setup, "Meeting start", "start", "datetime-local");
    start.step = "1";
    const timeOptions = el(setup, "div", "", "", "ti-pair");
    const utc = field(timeOptions, "Enter time in UTC", "utc", "checkbox");
    const now = button(timeOptions, "Use now", "now", () => {
      const at = new Date();
      const offset = utc.checked ? 0 : at.getTimezoneOffset() * 60000;
      start.value = new Date(at.getTime() - offset).toISOString().slice(0, 19);
      zone();
      start.focus();
    });
    now.className = "text-button";
    const dateHint = el(setup, "p", "", "zone", "ti-muted");
    start.setAttribute("aria-describedby", dateHint.id);
    const prefixes = el(setup, "div", "", "prefixes");
    const names = field(
      prefixes,
      "Use speaker labels like “Alex: Hello”",
      "labels",
      "checkbox",
    );
    const previewBox = el(content, "div", "", "preview");
    const nameEditor = el(previewBox, "details", "", "names", "ti-names");
    const editNames = el(
      nameEditor,
      "summary",
      "Edit speaker names",
      "edit-names",
    );
    const nameFields = el(nameEditor, "div", "", "", "ti-setup");
    const filterBox = el(nameFields, "div");
    const filter = field(filterBox, "Find a label", "filter", "search");
    filter.required = false;
    const speaker = select(nameFields, "Original label", "speaker");
    const alias = field(
      nameFields,
      "Name in this transcript",
      "display-name",
      "text",
    );
    alias.dir = "auto";
    alias.maxLength = 184;
    const matchBox = el(nameFields, "div", "", "", "ti-name-match");
    const nameMatch = el(matchBox, "p", "", "name-match");
    nameMatch.setAttribute("role", "status");
    const compare = button(
      matchBox,
      "Compare labels",
      "compare",
      toggleComparison,
    );
    compare.className = "text-button";
    compare.setAttribute("aria-describedby", nameMatch.id);
    const nameActions = el(nameFields, "div", "", "", "ti-pair");
    const nameCount = el(nameActions, "strong", "", "name-count");
    nameCount.setAttribute("role", "status");
    const resetName = button(
      nameActions,
      "Reset name",
      "reset-name",
      resetAlias,
    );
    resetName.className = "text-button";
    const nameSource = el(
      nameFields,
      "bdi",
      "",
      "name-source",
      "ti-source-label",
    );
    const nameCues = el(nameFields, "div", "", "name-cues", "ti-name-cues");
    const comparison = el(nameFields, "div", "", "comparison", "ti-setup");
    compare.setAttribute("aria-controls", comparison.id);
    const otherPicker = el(comparison, "div");
    const otherLabel = select(otherPicker, "Compare with", "other-label");
    const otherHeader = el(comparison, "div", "", "", "ti-pair");
    otherHeader.setAttribute("role", "status");
    const otherSource = el(
      otherHeader,
      "bdi",
      "",
      "other-source",
      "ti-source-label",
    );
    const otherCount = el(otherHeader, "strong", "", "other-count");
    const otherCues = el(comparison, "div", "", "other-cues", "ti-name-cues");
    nameCues.setAttribute("role", "group");
    nameCues.setAttribute(
      "aria-labelledby",
      nameSource.id + " " + nameCount.id,
    );
    otherCues.setAttribute("role", "group");
    otherCues.setAttribute(
      "aria-labelledby",
      otherSource.id + " " + otherCount.id,
    );
    const nameHelp = el(
      nameFields,
      "p",
      "Only the display name changes. Original labels stay in People.",
      "name-help",
      "ti-muted",
    );
    const nameError = el(previewBox, "p", "", "name-error", "ti-error");
    nameError.setAttribute("role", "alert");
    alias.setAttribute(
      "aria-describedby",
      [nameCount.id, nameMatch.id, nameError.id, nameHelp.id].join(" "),
    );
    const totals = el(previewBox, "p", "", "totals", "ti-totals");
    const details = el(previewBox, "p", "", "scope", "ti-muted");
    const review = el(previewBox, "details", "", "review", "ti-review");
    const reviewTitle = el(review, "summary", "", "review-title");
    const reviewList = el(review, "ol", "", "review-list");
    const reviewNav = el(review, "div", "", "", "ti-pair");
    const reviewPrev = button(reviewNav, "Previous", "review-previous", () =>
      showReview(reviewPage - 1),
    );
    const reviewRange = el(reviewNav, "span", "", "review-range");
    reviewRange.setAttribute("role", "status");
    const reviewNext = button(reviewNav, "Next", "review-next", () =>
      showReview(reviewPage + 1),
    );
    reviewPrev.className = reviewNext.className = "text-button";
    reviewPrev.setAttribute("aria-label", "Previous review items");
    reviewNext.setAttribute("aria-label", "Next review items");
    const list = el(previewBox, "ol", "", "turns", "ti-turns");
    list.tabIndex = 0;
    list.setAttribute("aria-label", "Transcript preview");
    const paging = el(previewBox, "div", "", "", "ti-actions");
    const prev = button(paging, "Previous", "previous", () =>
      showPage(page - 1),
    );
    const pageText = el(paging, "span");
    pageText.setAttribute("role", "status");
    const next = button(paging, "Next", "next", () => showPage(page + 1));
    el(
      previewBox,
      "p",
      "Includes an import bookmark. Coverage and speaker identities are unverified.",
      "",
      "ti-muted",
    );
    const errorText = el(content, "p", "", "error", "ti-error");
    errorText.setAttribute("role", "alert");
    const reviewOriginal = button(
      content,
      "Turn off prefixes and review",
      "review-original",
      () => {
        if (
          reviewOriginal.hidden ||
          held ||
          pending ||
          !dialog.open ||
          !canUse()
        )
          return;
        names.checked = false;
        paint(true);
        if (!review.hidden) {
          review.open = true;
          reviewTitle.focus();
        }
      },
    );
    const footer = el(dialog, "div", "", "", "ti-footer");
    const summary = el(footer, "p", "", "summary", "ti-muted");
    const actions = el(footer, "div", "", "", "ti-actions");
    const cancel = button(actions, "Cancel", "cancel", () => {
      if (!saving) clear();
    });
    const confirm = button(actions, "Import meeting", "confirm", save);
    confirm.className = "button button-primary";

    let attempt = 0;
    let source = null;
    let info = null;
    let pending = null;
    let page = 0;
    let checks = [];
    let reviewPage = 0;
    let saving = false;
    let reading = false;
    let suggestedTitle = "";
    const edits = new Map();
    const visibleNames = new Map();
    let nameTarget = null;
    let matches = [];
    function current(n) {
      if (n !== attempt || !dialog.open) return false;
      if (canUse()) return true;
      clear();
      return false;
    }

    function editedLabel(label) {
      return edits.has(label) ? edits.get(label) + " (" + label + ")" : label;
    }
    function nameKey(label) {
      return (edits.get(label) ?? label)
        .normalize("NFKC")
        .replace(/\s+/g, " ")
        .toLowerCase();
    }
    function summarizeNames() {
      // Similar display names are a cue to check attribution, never an
      // identity key. Keep all exact labels and their speaker IDs separate.
      const counts = new Map();
      const currentLabel = speaker.value;
      const currentKey = currentLabel && nameKey(currentLabel);
      const others = [];
      let count = 0,
        shared = false;
      if (info && (currentLabel || edits.size))
        for (const label of info.labels.keys()) {
          const edited = edits.has(label);
          if (edited) count++;
          const key = nameKey(label);
          if (key === currentKey && label !== currentLabel) others.push(label);
          const group = counts.get(key) || { count: 0, edited: false };
          group.count++;
          group.edited ||= edited;
          if (group.count > 1 && group.edited) shared = true;
          counts.set(key, group);
        }
      setMatches(others);
      editNames.textContent =
        "Edit speaker names" +
        (count ? " · " + count + " changed" : "") +
        (shared ? " · Shared name" : "");
    }
    function clearNameTarget() {
      if (nameTarget) {
        nameTarget.line.hidden = true;
        nameTarget.row.className = "";
        nameTarget = null;
      }
    }
    // Compare original labels from the full preview, including labels outside
    // the editor's search results. Never change the active edit or the filter.
    function setMatches(labels) {
      if (
        matches.length !== labels.length ||
        labels.some((label, i) => label !== matches[i])
      )
        closeComparison();
      matches = labels;
      matchBox.hidden = !matches.length;
      const message = matches.length
        ? quantity(matches.length + 1, "label") +
          " share this name. They will stay separate."
        : "";
      if (nameMatch.textContent !== message) nameMatch.textContent = message;
    }
    function closeComparison() {
      if (nameTarget?.other) clearNameTarget();
      comparison.hidden = nameSource.hidden = true;
      compare.setAttribute("aria-expanded", "false");
      compare.textContent = "Compare labels";
      nameSource.textContent =
        otherSource.textContent =
        otherCount.textContent =
          "";
      otherLabel.replaceChildren();
      otherLabel.value = "";
      otherCues.replaceChildren();
    }
    function toggleComparison() {
      if (
        !info ||
        held ||
        pending ||
        !dialog.open ||
        !nameEditor.open ||
        !canUse() ||
        !matches.length
      )
        return;
      if (!comparison.hidden) return closeComparison();
      comparison.hidden = nameSource.hidden = false;
      compare.setAttribute("aria-expanded", "true");
      compare.textContent = "Hide comparison";
      nameSource.textContent = speaker.value;
      otherPicker.hidden = matches.length === 1;
      for (const label of matches)
        el(otherLabel, "option", label).value = label;
      otherLabel.value = matches[0];
      showComparison();
      alias.scrollIntoView({ block: "start" });
    }
    function showComparison() {
      if (
        comparison.hidden ||
        !info ||
        held ||
        pending ||
        !dialog.open ||
        !nameEditor.open ||
        !canUse() ||
        !matches.includes(otherLabel.value)
      )
        return;
      if (nameTarget?.other) clearNameTarget();
      const label = otherLabel.value;
      const span = info.spans.get(label);
      otherSource.textContent = label;
      otherCount.textContent = quantity(span.count, "turn");
      otherCues.replaceChildren();
      showCues(otherCues, span);
    }
    function clearNameCues() {
      clearNameTarget();
      closeComparison();
      nameCount.textContent = "";
      nameCues.replaceChildren();
      nameCues.hidden = true;
    }
    function showAlias() {
      if (
        !info ||
        pending ||
        held ||
        !dialog.open ||
        !nameEditor.open ||
        nameError.textContent ||
        !canUse()
      )
        return;
      const label = speaker.value;
      const span = info.spans.get(label);
      alias.disabled = resetName.disabled = !span;
      alias.value = edits.get(label) ?? label;
      clearNameCues();
      summarizeNames();
      if (!span) return;
      nameCount.textContent = "Applies to " + quantity(span.count, "turn");
      nameCues.hidden = false;
      showCues(nameCues, span);
    }
    function showCues(container, span) {
      const indexes = span.count === 1 ? [span.first] : [span.first, span.last];
      for (const [i, index] of indexes.entries()) {
        const turn = info.turns[index];
        const reason =
          (span.count === 1 ? "" : i ? "Last · " : "First · ") +
          "Line " +
          turn.line;
        const jump = button(container, "", "", () => {
          if (nameEditor.open && container.children[i] === jump && !pending)
            showPage(Math.floor(index / PAGE_SIZE), {
              index,
              reason,
              fromName: true,
              other: container === otherCues ? jump : null,
            });
        });
        jump.className = "text-button ti-name-cue";
        jump.setAttribute("aria-controls", list.id);
        const location = el(jump, "span", "", "", "ti-pair");
        el(location, "span", reason);
        if (info.timed || info.format !== "txt")
          el(location, "span", cueTime(turn));
        el(jump, "span", excerpt(turn.text), "", "ti-excerpt").dir = "auto";
      }
    }
    // Populate only when opened. A single editable field and a filter keep
    // all 512 distinct labels usable without rendering 512 separate inputs.
    function showLabels() {
      if (
        !nameEditor.open ||
        !info?.labels.size ||
        pending ||
        held ||
        !dialog.open ||
        !canUse() ||
        nameError.textContent
      )
        return;
      const term = filter.value.trim().toLocaleLowerCase();
      const prior = speaker.value;
      const labels = [...info.labels.keys()].filter(
        (label) =>
          !term ||
          label.toLocaleLowerCase().includes(term) ||
          edits.get(label)?.toLocaleLowerCase().includes(term),
      );
      speaker.replaceChildren();
      if (!labels.length)
        el(speaker, "option", "No matching labels").value = "";
      for (const label of labels) el(speaker, "option", label).value = label;
      speaker.value = labels.includes(prior) ? prior : labels[0] || "";
      speaker.disabled = !labels.length;
      showAlias();
    }
    function changeAlias() {
      const label = speaker.value;
      if (
        !info?.labels.has(label) ||
        held ||
        pending ||
        !dialog.open ||
        !nameEditor.open ||
        !canUse()
      )
        return;
      let value;
      try {
        value = alias.value === label ? label : displayName(alias.value);
      } catch (error) {
        setMatches([]);
        nameError.textContent = error.message;
        alias.setAttribute("aria-invalid", "true");
        filter.disabled =
          names.disabled =
          speaker.disabled =
          confirm.disabled =
            true;
        return;
      }
      nameError.textContent = "";
      alias.setAttribute("aria-invalid", "false");
      filter.disabled =
        names.disabled =
        speaker.disabled =
        confirm.disabled =
          false;
      if (value === label) edits.delete(label);
      else edits.set(label, value);
      for (const [node, raw] of visibleNames)
        if (raw === label) node.textContent = editedLabel(label);
      summarizeNames();
    }
    function resetAlias() {
      if (
        pending ||
        held ||
        !dialog.open ||
        !nameEditor.open ||
        !canUse() ||
        resetName.disabled
      )
        return;
      alias.value = speaker.value;
      changeAlias();
      alias.focus();
    }

    function setRange(offset, size, count, back, range, forward) {
      const focused = document.activeElement;
      back.disabled = offset === 0;
      forward.disabled = offset + size >= count;
      range.textContent =
        offset + 1 + "–" + Math.min(offset + size, count) + " of " + count;
      if (focused === back && back.disabled) forward.focus();
      if (focused === forward && forward.disabled) back.focus();
    }
    function showReview(position) {
      const offset = position * REVIEW_SIZE;
      if (
        !info ||
        held ||
        !dialog.open ||
        !canUse() ||
        offset < 0 ||
        offset >= checks.length
      )
        return;
      reviewPage = position;
      reviewList.replaceChildren();
      reviewList.start = offset + 1;
      for (const [i, item] of checks
        .slice(offset, offset + REVIEW_SIZE)
        .entries()) {
        const jump = button(el(reviewList, "li"), item.reason, "", () => {
          if (review.open && checks[offset + i] === item)
            showPage(Math.floor(item.index / PAGE_SIZE), item);
        });
        jump.className = "text-button";
        jump.setAttribute("aria-controls", list.id);
      }
      reviewNav.hidden = checks.length <= REVIEW_SIZE;
      setRange(
        offset,
        REVIEW_SIZE,
        checks.length,
        reviewPrev,
        reviewRange,
        reviewNext,
      );
    }
    function showPage(position, selected = null) {
      if (!info || held || !dialog.open || !canUse()) return;
      const count = info.turns.length;
      const offset = position * PAGE_SIZE;
      if (offset < 0 || offset >= count) return;
      page = position;
      list.replaceChildren();
      nameTarget = null;
      visibleNames.clear();
      let target;
      for (const [i, turn] of info.turns
        .slice(offset, offset + PAGE_SIZE)
        .entries()) {
        const row = el(list, "li");
        if (selected?.index === offset + i) {
          target = row;
          row.tabIndex = -1;
          row.className = "ti-selected-turn";
          if (selected.fromName) {
            const line = el(row, "div", "", "", "ti-pair");
            el(line, "strong", selected.reason);
            const back = button(
              line,
              selected.other ? "Back to comparison" : "Back to name",
              "",
              () => {
                if (
                  nameTarget?.row !== row ||
                  pending ||
                  held ||
                  !dialog.open ||
                  !canUse()
                )
                  return;
                nameEditor.open = true;
                (selected.other || alias).focus();
              },
            );
            back.className = "text-button";
            back.setAttribute(
              "aria-controls",
              selected.other ? otherCues.id : alias.id,
            );
            nameTarget = { row, line, back, other: selected.other };
          } else el(row, "strong", selected.reason);
        }
        const byline = el(row, "div", "", "", "ti-byline");
        const label = el(
          byline,
          "bdi",
          editedLabel(turn.speaker) || "Unlabelled",
        );
        if (turn.speaker) visibleNames.set(label, turn.speaker);
        el(
          byline,
          "span",
          info.format === "txt" && !info.timed
            ? "Line " + turn.line
            : cueTime(turn),
        );
        const text = el(row, "p", turn.text);
        text.dir = "auto";
      }
      paging.hidden = count <= PAGE_SIZE;
      setRange(offset, PAGE_SIZE, count, prev, pageText, next);
      list.scrollTop = target?.offsetTop || 0;
      if (target) {
        target.focus({ preventScroll: true });
        list.scrollIntoView({ block: "nearest" });
      }
    }

    function zone() {
      dateHint.textContent = utc.checked
        ? "Using UTC."
        : "Local time · " + Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (info && (info.timed || info.format !== "txt"))
        dateHint.textContent += " Cue offsets start here.";
    }
    function lockFields(locked) {
      if (locked && nameTarget) nameTarget.back.hidden = true;
      for (const control of [
        choose,
        platform,
        file,
        paste,
        editPaste,
        format,
        pasteInput,
        previewText,
        useName,
        title,
        now,
        start,
        names,
        utc,
        filter,
        speaker,
        alias,
        resetName,
        compare,
        otherLabel,
        ...Array.from(otherCues.children),
        ...Array.from(nameCues.children),
      ])
        control.disabled = locked;
    }
    function resetPreview() {
      info = null;
      checks = [];
      review.open = false;
      review.hidden = reviewOriginal.hidden = true;
      reviewList.replaceChildren();
      reviewTitle.textContent = reviewRange.textContent = "";
      visibleNames.clear();
      nameEditor.open = false;
      clearNameCues();
      speaker.replaceChildren();
      alias.value = speaker.value = filter.value = "";
      alias.setAttribute("aria-invalid", "false");
      filter.disabled = speaker.disabled = names.disabled = false;
      nameError.textContent = summary.textContent = "";
      summarizeNames();
      previewBox.hidden = confirm.hidden = true;
      confirm.disabled = true;
      list.replaceChildren();
      pageText.textContent = totals.textContent = details.textContent = "";
      errorText.textContent = "";
    }
    function resetMeetingDetails() {
      // These fields belong to a single source. Even an identical filename
      // and file size do not identify the same meeting.
      title.value = start.value = suggestedTitle = dateHint.textContent = "";
      names.checked = utc.checked = false;
      edits.clear();
    }
    let held = false;
    function hold() {
      if (held || !dialog.open) return;
      held = true;
      attempt++;
      if (saving) {
        saving = false;
        cancel.disabled = confirm.disabled = false;
        status.textContent = "";
        errorText.textContent =
          "Save interrupted. Retry to check the same copy.";
        confirm.textContent = "Retry import";
      }
      if (reading) {
        finishFileCheck();
        status.textContent = "Open the file again to finish checking it.";
      }
      file.value = "";
    }
    function resume() {
      held = false;
    }
    function clear() {
      held = false;
      attempt++;
      source = pending = null;
      resetMeetingDetails();
      saving = reading = false;
      setup.hidden = pasteBox.hidden = editPaste.hidden = true;
      description.hidden = choose.hidden = paste.hidden = help.hidden = false;
      description.textContent = fileDescription;
      sourceRow.className = "ti-source";
      content.scrollTop = 0;
      help.open = false;
      lockFields(false);
      cancel.disabled = false;
      cancel.textContent = "Cancel";
      confirm.textContent = "Import meeting";
      file.value = pasteInput.value = "";
      format.value = "txt";
      platform.value = "plain";
      sourceOptions.hidden = false;
      showSourceHint();
      filename.textContent = "VTT, SRT or TXT · UTF-8 · Up to 2 MiB";
      choose.textContent = "Choose file";
      choose.className = "button button-primary";
      status.className = "ti-muted";
      status.textContent = "";
      resetPreview();
      if (dialog.open) dialog.close();
    }
    function paint(checkPrefixes = false, checked = null) {
      if (!source || held || pending || !dialog.open || !canUse()) return;
      resetPreview();
      status.textContent = "";
      try {
        info = checked ?? preview(source, names.checked);
      } catch (error) {
        errorText.textContent =
          error instanceof ImportIssue
            ? error.message
            : "Could not preview this file.";
        if (names.checked && error instanceof ImportIssue)
          reviewOriginal.hidden = !source.turns.some(
            (turn) => !turn.speaker && prefixFor(turn.text).issue,
          );
        return;
      }
      zone();
      previewBox.hidden = confirm.hidden = confirm.disabled = false;
      nameEditor.hidden = !info.labels.size;
      filterBox.hidden = info.labels.size <= PAGE_SIZE;
      summarizeNames();
      summary.textContent =
        quantity(info.turns.length, "turn") +
        " · New local meeting · Unassigned";
      totals.textContent =
        formats[info.format] +
        " · " +
        quantity(info.turns.length, "turn") +
        (info.labels.size ? " · " + quantity(info.labels.size, "label") : "") +
        (info.anonymous
          ? " · " + info.anonymous.toLocaleString() + " unlabelled"
          : "");
      details.textContent = scope(info);
      checks = reviewItems(info, checkPrefixes);
      if (checks.length) {
        review.hidden = false;
        reviewTitle.textContent =
          "Review " + quantity(checks.length, "flagged turn");
        showReview(0);
      }
      showPage(0);
      status.className = "ti-muted ti-announcement";
      status.textContent = "Preview ready. " + summary.textContent;
    }
    function reviewSource(parsed, name, checked = null) {
      source = parsed;
      sourceOptions.hidden = true;
      sourceRow.className = "ti-source ti-selected";
      setup.hidden = false;
      pasteBox.hidden = paste.hidden = help.hidden = true;
      description.hidden = !parsed.pasted;
      help.open = false;
      filename.textContent = name;
      choose.hidden = Boolean(parsed.pasted);
      editPaste.hidden = !parsed.pasted;
      choose.textContent = "Change file";
      suggestedTitle = parsed.pasted ? "" : name.slice(0, -4).trim();
      useName.hidden =
        !validText(suggestedTitle) || suggestedTitle.length > 180;
      prefixes.hidden = parsed.turns.every((turn) => turn.speaker);
      paint(false, checked);
      title.focus({ preventScroll: true });
      content.scrollTop = 0;
    }
    function showPasteHint() {
      const plain = format.value === "txt";
      if (plain && platform.value !== "plain") {
        pasteInput.placeholder =
          "[00:14] Ari: Is the date set?\n[00:18] Jo: Yes, Friday.";
        pasteHint.textContent =
          "Use named lines throughout. Include elapsed times on every line or omit them all. Choose General to keep other layouts as written.";
        return;
      }
      pasteInput.placeholder = plain
        ? "Alex: Is the date set?\nSam: Yes, Friday."
        : format.value === "vtt"
          ? "WEBVTT\n\n00:01.000 --> 00:03.000\n<v Alex>Welcome</v>"
          : "1\n00:00:01,000 --> 00:00:03,000\nWelcome";
      pasteHint.textContent = plain
        ? "Nonblank lines stay as written. You can select speaker prefixes in the preview."
        : "Include timing lines. Separate cues with a blank line.";
    }
    function editText() {
      if (pending || !dialog.open || !canUse()) return;
      attempt++;
      reading = false;
      if (!source?.pasted) resetMeetingDetails();
      source = null;
      resetPreview();
      description.textContent = pasteDescription;
      sourceOptions.hidden = false;
      setup.hidden = editPaste.hidden = paste.hidden = true;
      pasteBox.hidden =
        description.hidden =
        choose.hidden =
        help.hidden =
          false;
      sourceRow.className = "ti-source ti-selected";
      choose.className = "button button-quiet";
      choose.textContent = "Choose file";
      filename.textContent = "Paste up to 2 MiB";
      status.textContent = "";
      showPasteHint();
      pasteInput.focus();
    }
    function changeText() {
      if (pending || !dialog.open || !canUse()) return;
      if (source?.pasted) editText();
      if (pasteBox.hidden) return;
      edits.clear();
      names.checked = false;
      errorText.textContent = "";
      showPasteHint();
    }
    function previewPaste() {
      if (pending || pasteBox.hidden || !dialog.open || !canUse()) return;
      cancelFileCheck();
      try {
        const parsed = pasted(pasteInput.value, format.value, platform.value);
        reviewSource(parsed, "Pasted " + formats[parsed.format]);
      } catch (error) {
        errorText.textContent =
          error instanceof ImportIssue
            ? error.message
            : "Could not preview this text.";
        errorText.scrollIntoView({ block: "nearest" });
      }
    }
    function restorePickerFocus() {
      if (held || pending || !dialog.open || !canUse() || choose.hidden) return;
      // Some pickers return focus to the document. Leave any field the user
      // has already returned to alone, including the paste editing position.
      const active = document.activeElement;
      if (
        !active ||
        active === document.body ||
        active === dialog ||
        active === file
      )
        choose.focus({ preventScroll: true });
    }
    function finishFileCheck() {
      reading = false;
      confirm.disabled = !info || Boolean(nameError.textContent);
    }
    // Editing the current draft supersedes a file that is still being read.
    function cancelFileCheck() {
      if (!reading) return;
      attempt++;
      finishFileCheck();
      status.textContent = "File check canceled. You can keep editing.";
    }
    function hasDraftEdits() {
      return Boolean(
        pasteInput.value ||
        title.value ||
        start.value ||
        start.validity?.badInput ||
        utc.checked ||
        names.checked ||
        edits.size ||
        nameError.textContent,
      );
    }
    async function selectFile() {
      const selected = file.files?.[0];
      const count = file.files?.length;
      // A picker may return after a lock cleared and closed the dialog.
      file.value = "";
      if (held || pending || !dialog.open || !canUse()) return;
      if (!count) return restorePickerFocus();
      const token = ++attempt;
      reading = confirm.disabled = true;
      status.className = "ti-muted";
      status.textContent = "Checking file on this device…";
      try {
        if (count !== 1) reject("Choose one file at a time.");
        const parsed = await read(selected, platform.value);
        if (!current(token)) return;
        // A syntactically valid file may still exceed the speaker limit.
        // Validate the new preview before asking to drop the current one.
        const checked = preview(parsed);
        if (
          hasDraftEdits() &&
          !window.confirm(
            "Use this file and discard your unsaved text, meeting details and speaker edits?",
          )
        ) {
          if (!current(token)) return;
          status.textContent = "Kept your current draft.";
          restorePickerFocus();
          return;
        }
        if (!current(token)) return;
        resetMeetingDetails();
        pasteInput.value = "";
        format.value = "txt";
        description.textContent = fileDescription;
        choose.className = "button button-quiet";
        reviewSource(parsed, selected.name, checked);
      } catch (error) {
        if (!current(token)) return;
        const message =
          error instanceof ImportIssue
            ? error.message
            : "Could not preview this file.";
        if (source || !pasteBox.hidden) {
          // Preserve the current preview's own validation and recovery controls.
          status.className = "ti-error";
          status.textContent = "Kept your draft. " + message;
        } else {
          status.textContent = "";
          errorText.textContent = message;
        }
        restorePickerFocus();
      } finally {
        if (token === attempt) finishFileCheck();
      }
    }

    async function save() {
      if (
        held ||
        reading ||
        saving ||
        !info ||
        !dialog.open ||
        !canUse() ||
        confirm.disabled
      )
        return;
      errorText.textContent = "";
      if (!pending) {
        if (!title.reportValidity() || !start.reportValidity()) return;
        try {
          pending = prepare(info, title.value, start.value, utc.checked, edits);
        } catch (error) {
          errorText.textContent =
            error instanceof ImportIssue
              ? error.message
              : "Cannot prepare this meeting. Keep the original separately.";
          errorText.scrollIntoView({ block: "nearest" });
          return;
        }
      }
      const token = attempt;
      saving = true;
      lockFields(true);
      cancel.disabled = confirm.disabled = true;
      status.className = "ti-muted";
      status.textContent =
        "Saving and verifying one meeting. Keep this panel open.";
      status.scrollIntoView({ block: "nearest" });
      let data;
      try {
        const response = await request("archive:import", pending, true);
        if (!current(token)) return;
        data = response?.data;
        if (
          !response?.ok ||
          !data?.id ||
          data.id !== data.document?.id ||
          (data.id !== pending.document.id && data.conflict !== true) ||
          data.document.captureStatus !== "ended" ||
          data.originalId !== pending.document.id ||
          data.document?.captions?.length !== info.turns.length
        )
          throw new Error();
      } catch (error) {
        if (!current(token)) return;
        saving = false;
        status.textContent = "";
        const stopped = [
          "import-target-deleted",
          "import-operation-conflict",
          "payload-too-large",
        ].includes(error?.code);
        errorText.textContent = stopped
          ? "This import cannot continue. Close the preview and check the Library before starting another copy."
          : "Save unconfirmed. Retry here to check the same copy. Closing loses this retry. Check the Library before importing again.";
        cancel.disabled = false;
        cancel.textContent = "Close";
        confirm.hidden = confirm.disabled = stopped;
        confirm.textContent = "Retry import";
        errorText.scrollIntoView({ block: "nearest" });
        (stopped ? cancel : confirm).focus();
        return;
      }
      // A later navigation/refresh error cannot make this a failed import.
      const result = {
        id: data.id,
        title: data.document.title,
        count: info.turns.length,
      };
      clear();
      await onImported(result);
    }

    file.addEventListener("change", selectFile);
    file.addEventListener("cancel", (event) => {
      // The file input's cancel event bubbles to its ancestor dialog.
      event.stopPropagation();
      restorePickerFocus();
    });
    for (const field of [title, start, alias, pasteInput])
      field.addEventListener("input", cancelFileCheck);
    for (const field of [names, utc, format, platform])
      field.addEventListener("change", cancelFileCheck);
    platform.addEventListener("change", () => {
      showSourceHint();
      if (pasteBox.hidden) errorText.textContent = "";
      else changeText();
    });
    for (const action of [useName, now, resetName, reviewOriginal])
      action.addEventListener("click", cancelFileCheck);
    pasteInput.addEventListener("input", changeText);
    format.addEventListener("change", changeText);
    names.addEventListener("change", () => paint());
    nameEditor.addEventListener("toggle", () => {
      if (nameEditor.open) showLabels();
      else closeComparison();
    });
    filter.addEventListener("input", showLabels);
    speaker.addEventListener("change", showAlias);
    otherLabel.addEventListener("change", showComparison);
    alias.addEventListener("input", changeAlias);
    utc.addEventListener("change", zone);
    dialog.addEventListener("cancel", (event) => {
      if (event.target !== dialog) return;
      event.preventDefault();
      if (!saving) clear();
    });
    dialog.addEventListener("close", () => {
      // A queued close from the last preview cannot erase a new selection.
      if (!held && !dialog.open) clear();
    });
    function open() {
      if (!canUse() || dialog.open || document.querySelector("dialog[open]"))
        return;
      clear();
      dialog.showModal();
      choose.focus();
    }
    clear();
    return Object.freeze({
      open,
      clear,
      hold,
      resume,
      isDirty: () =>
        Boolean(
          source ||
          pending ||
          reading ||
          pasteInput.value ||
          title.value ||
          start.value,
        ),
    });
  }

  root.MinutesTranscriptImport = Object.freeze({
    mount,
    read,
    pasted,
    preview,
    prepare,
    startTime,
  });
})(typeof self !== "undefined" ? self : globalThis);
