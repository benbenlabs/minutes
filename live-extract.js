/* One disposable, local worker per explicit file selection. No relationships,
 * external entities, fields, macros, OCR, embedded files or PDF actions. Only
 * candidate terms (or validated dictionary entries) leave this worker. */
importScripts("live-projects.js");
(function (root) {
  "use strict";
  const MAX_FILE = 4 * 1024 * 1024;
  const MAX_TEXT = 1024 * 1024;
  const MAX_SUGGESTIONS = 96;
  class ReadError extends Error {}
  function check(
    condition,
    message = "Unsupported or damaged document. Try a plain text copy.",
  ) {
    if (!condition) throw new ReadError(message);
  }
  const tooLarge = "Too much text to process safely. Choose a shorter excerpt.";
  const binary = new TextDecoder("windows-1252");
  function decode(bytes) {
    const mark = bytes[0] * 256 + bytes[1];
    const encoding =
      mark === 0xfeff ? "utf-16be" : mark === 0xfffe ? "utf-16le" : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    check(!text.includes("\0"), "Use a UTF-8 or Unicode text file.");
    return text;
  }
  // Limit input to each inflate operation too. A single large compressed
  // chunk could otherwise expand past the budget before the first read.
  async function expand(bytes, format, limit) {
    let pos = 0,
      length = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pos >= bytes.length) return controller.close();
        controller.enqueue(bytes.subarray(pos, pos + 2048));
        pos += 2048;
      },
    });
    const reader = stream
      .pipeThrough(new DecompressionStream(format))
      .getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new ReadError(tooLarge);
      }
      chunks.push(value);
    }
    const result = new Uint8Array(length);
    pos = 0;
    for (const chunk of chunks) {
      result.set(chunk, pos);
      pos += chunk.length;
    }
    return result;
  }

  // ZIP central directory, single main DOCX document only. Local header sizes
  // may be absent when an archive uses a trailing data descriptor.
  async function mainDocument(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const u16 = (at) => view.getUint16(at, true);
    const u32 = (at) => view.getUint32(at, true);
    let end = bytes.length - 22;
    for (; end >= Math.max(0, bytes.length - 65557); end--) {
      if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)
        break;
    }
    check(end >= Math.max(0, bytes.length - 65557) && !u32(end + 4));
    const count = u16(end + 10);
    let at = u32(end + 16);
    check(
      count <= 1024 && count === u16(end + 8) && at + u32(end + 12) === end,
    );
    const name = "word/document.xml";
    const isMain = (start, n) =>
      n === name.length &&
      binary.decode(bytes.subarray(start, start + n)) === name;
    let main = -1;
    for (let i = 0; i < count; i++) {
      check(at + 46 <= end && u32(at) === 0x02014b50);
      const n = u16(at + 28);
      if (isMain(at + 46, n)) {
        check(main === -1);
        main = at;
      }
      at += 46 + n + u16(at + 30) + u16(at + 32);
    }
    check(at === end && main >= 0);
    const header = u32(main + 42);
    const method = u16(main + 10),
      size = u32(main + 24);
    check(
      header + 30 <= u32(end + 16) &&
        u32(header) === 0x04034b50 &&
        u16(header + 8) === method &&
        !(u16(main + 8) & 1) &&
        !(u16(header + 6) & 1),
    );
    check(isMain(header + 30, u16(header + 26)) && [0, 8].includes(method));
    check(size <= MAX_TEXT, tooLarge);
    const start = header + 30 + name.length + u16(header + 28);
    const stop = start + u32(main + 20);
    check(stop <= u32(end + 16));
    const body = bytes.subarray(start, stop);
    const raw = method === 8 ? await expand(body, "deflate-raw", size) : body;
    check(raw.length === size);
    let crc = -1;
    for (const value of raw) {
      crc ^= value;
      for (let j = 0; j < 8; j++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    check(~crc >>> 0 === u32(main + 16));
    return decode(raw);
  }

  function wordText(xml) {
    check(!xml.includes("<!") && /<w:document[\s>]/.test(xml));
    const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    let text = "",
      start = 0,
      inText = false;
    while (start < xml.length) {
      const open = xml.indexOf("<", start);
      if (open < 0) break;
      const end = xml.indexOf(">", open);
      check(end > open && end - open <= 16384);
      const tag = xml.slice(open + 1, end);
      if (inText) {
        check(tag === "/w:t");
        text += xml
          .slice(start, open)
          .replace(
            /&(amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-fA-F]{1,6});/g,
            (_match, key) =>
              entities[key] ??
              String.fromCodePoint(
                key.startsWith("#x")
                  ? parseInt(key.slice(2), 16)
                  : Number(key.slice(1)),
              ),
          );
      }
      inText = /^w:t(?:\s|$)/.test(tag) && !tag.endsWith("/");
      if (/^(?:\/w:p|w:br|w:tab|w:cr)(?:\s|\/|$)/.test(tag)) text += "\n";
      start = end + 1;
    }
    check(!inText);
    return text;
  }

  // Common PDF content stream filters. Reject unsupported filter chains
  // instead of treating compressed bytes as words.
  function ascii85(bytes) {
    const out = new Uint8Array(Math.min(bytes.length * 4, MAX_TEXT));
    let n = 0,
      group = 0,
      size = 0;
    function emit(count) {
      check(size + count <= out.length, tooLarge);
      check(group <= 0xffffffff);
      for (let i = 0; i < count; i++) out[size++] = group >>> (24 - i * 8);
      group = n = 0;
    }
    for (const v of bytes) {
      if (v === 126) break;
      if (v <= 32) continue;
      if (v === 122 && !n) {
        emit(4);
        continue;
      }
      check(v >= 33 && v <= 117);
      group = group * 85 + (v - 33);
      if (++n === 5) emit(4);
    }
    if (n) {
      check(n >= 2);
      for (let i = n; i < 5; i++) group = group * 85 + 84;
      emit(n - 1);
    }
    return out.subarray(0, size);
  }
  function literal(text, pos) {
    let value = "",
      depth = 1;
    const esc = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
    while (pos < text.length) {
      const ch = text[pos++];
      if (ch === ")" && --depth === 0) return { pos, value };
      if (ch === "(") depth++;
      if (ch !== "\\") {
        value += ch;
        continue;
      }
      const next = text[pos++];
      if (next === "\r" || next === "\n") {
        if (next === "\r" && text[pos] === "\n") pos++;
      } else if (/[0-7]/.test(next)) {
        let code = next;
        while (code.length < 3 && /[0-7]/.test(text[pos])) code += text[pos++];
        value += String.fromCharCode(parseInt(code, 8) & 255);
      } else value += esc[next] ?? next;
    }
    throw new ReadError("Incomplete PDF text. Try a plain text copy.");
  }
  function hexString(hex) {
    const clean = hex.replace(/\s/g, "");
    check(!/[^a-fA-F\d]/.test(clean));
    let s = "";
    for (let pos = 0; pos < clean.length; pos += 2)
      s += String.fromCharCode(
        parseInt(clean.slice(pos, pos + 2).padEnd(2, "0"), 16),
      );
    return s;
  }
  // A browser-printed PDF usually emits glyph IDs. Read the common direct
  // bfchar and bfrange mappings as data, never interpret PostScript. Ambiguous
  // page-local font names and unsupported mappings get no guessed characters.
  function pdfFonts(source, maps) {
    const names = new Map(),
      fonts = new Map(),
      resources = new Map();
    let budget = 32768;
    for (const [id, stream] of maps) {
      let mode = "",
        width = 0;
      const glyphs = new Map();
      for (const line of stream.split(/[\r\n]+/)) {
        if (line.includes("beginbfchar")) mode = "char";
        else if (line.includes("beginbfrange")) mode = "range";
        else if (line.includes("endbf")) mode = "";
        else if (mode) {
          const row =
            /^\s*<([\da-f]{2}|[\da-f]{4})>\s*<([\da-f]{2}|[\da-f]{4})>(?:\s*<([\da-f]{4})>)?\s*$/i.exec(
              line,
            );
          if (!row || (mode === "range") !== !!row[3]) continue;
          const start = parseInt(row[1], 16),
            end = row[3] ? parseInt(row[2], 16) : start,
            value = parseInt(row[3] ?? row[2], 16);
          width ||= row[1].length / 2;
          if (
            width !== row[1].length / 2 ||
            end < start ||
            value + end - start > 65535
          )
            continue;
          budget -= end - start + 1;
          check(budget >= 0, tooLarge);
          for (let i = start; i <= end; i++)
            glyphs.set(i, String.fromCharCode(value + i - start));
        }
      }
      maps.set(id, { glyphs, width });
    }
    let objects = 0;
    for (const match of source.matchAll(/\b(\d{1,9})\s{1,10}0\s{1,10}obj\b/g)) {
      check(++objects <= 4096 && fonts.size <= 512, tooLarge);
      const body = source
        .slice(match.index, match.index + 4096)
        .split(/\b(?:stream|endobj)\b/, 1)[0];
      const ref = /\/ToUnicode\s+(\d+)\s+0\s+R\b/.exec(body);
      if (ref && /\/Type\s*\/Font\b/.test(body))
        fonts.set(match[1], maps.get(ref[1]) ?? null);
      for (const dict of body.matchAll(/\/Font\s*<<([^<>]{1,2048})>>/g)) {
        for (const item of dict[1].matchAll(
          /(\/[\w.-]{1,32})\s+(\d+)\s+0\s+R\b/g,
        )) {
          check(names.size <= 512, tooLarge);
          const key = item[1];
          names.set(
            key,
            names.has(key) && names.get(key) !== item[2] ? null : item[2],
          );
        }
      }
    }
    for (const [name, id] of names) {
      if (!id || fonts.has(id)) resources.set(name, fonts.get(id) ?? null);
    }
    return resources;
  }
  function mapText(raw, font) {
    if (!font?.width) return " ";
    let result = "";
    for (let i = 0; i < raw.length; i += font.width) {
      const id =
        font.width === 1
          ? raw.charCodeAt(i)
          : raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1);
      result += font.glyphs.get(id) ?? " ";
    }
    return result;
  }
  function pdfText(stream, fonts) {
    // Tokenize the literal / hex strings ourselves. Never evaluate a PDF.
    const tokens = /%[^\r\n]*|<<|>>|[<()[\]'"]|\/?[^\s()[\]<>/'"%]+/g;
    let inside = false,
      pending = "",
      text = "",
      array = false,
      token,
      font,
      fontName = "",
      last = "";
    while ((token = tokens.exec(stream))) {
      const item = token[0];
      if (item[0] === "%") continue;
      if (item === "(" || item === "<") {
        let raw;
        if (item === "(") {
          const part = literal(stream, tokens.lastIndex);
          raw = part.value;
          tokens.lastIndex = part.pos;
        } else {
          const end = stream.indexOf(">", tokens.lastIndex);
          check(end >= 0);
          raw = hexString(stream.slice(tokens.lastIndex, end));
          tokens.lastIndex = end + 1;
        }
        if (!inside) continue;
        if (font !== undefined) raw = mapText(raw, font);
        else if (raw.startsWith("\xfe\xff") || raw.startsWith("\x00")) {
          raw = new TextDecoder("utf-16be").decode(
            Uint8Array.from(raw, (c) => c.charCodeAt(0)),
          );
        }
        pending = (array ? pending : "") + raw;
      } else if (item === "BT" || item === "ET") {
        inside = item === "BT";
        pending = "";
        array = false;
        text += "\n";
      } else if (inside) {
        if (item.startsWith("/")) fontName = item;
        else if (item === "Tf") font = fonts.get(fontName);
        else if (item === "[") {
          array = true;
          pending = "";
        } else if (item === "]") array = false;
        else if (array && Number(item) <= -140) pending += " ";
        else if (["Tj", "TJ", "'", '"'].includes(item)) {
          if (item.length === 1) text += "\n";
          text += pending;
          pending = "";
        } else if (
          ["T*", "Tm"].includes(item) ||
          (["Td", "TD"].includes(item) && Number(last) !== 0)
        )
          text += "\n";
      }
      last = item;
    }
    return text;
  }
  async function pdf(bytes) {
    const source = binary.decode(bytes);
    check(source.startsWith("%PDF-"));
    check(
      !/\/Encrypt\b/.test(source),
      "Encrypted PDFs are unsupported. Use a plain text copy.",
    );
    const pattern = /\bstream(?:\r\n|[\r\n])/g;
    const maps = new Map(),
      content = [];
    let match,
      count = 0,
      budget = MAX_TEXT,
      text = "",
      skipped = false;
    while ((match = pattern.exec(source))) {
      check(++count <= 128, tooLarge);
      const prefix = source.slice(Math.max(0, match.index - 4096), match.index);
      const dict = prefix.slice(prefix.lastIndexOf("obj") + 3);
      const length = /\/Length\s+(\d{1,9})\b(\s+\d+\s+R)?/.exec(dict);
      const start = pattern.lastIndex;
      let end;
      if (length && !length[2]) {
        end = start + Number(length[1]);
        const terminator = /^\s{0,8}endstream\b/.exec(
          source.slice(end, end + 20),
        );
        check(terminator);
        pattern.lastIndex = end + terminator[0].length;
      } else {
        end = source.indexOf("endstream", start);
        check(end >= 0);
        pattern.lastIndex = end + 9;
        if (source[end - 1] === "\n") end--;
        if (source[end - 1] === "\r") end--;
      }
      if (/\/(?:Image|Metadata|XRef|ObjStm|EmbeddedFile|Length1)\b/.test(dict))
        continue;
      let data = bytes.subarray(start, end);
      if (/\/Filter\b/.test(dict)) {
        const filters =
          /\/Filter\s*(\/\w+|\[[^\]]{1,128}\])/
            .exec(dict)?.[1]
            ?.match(/\/\w+/g) ?? [];
        if (
          !filters.length ||
          filters.length > 2 ||
          filters.some((f) => !["/FlateDecode", "/ASCII85Decode"].includes(f))
        ) {
          skipped = true;
          continue;
        }
        for (const filter of filters)
          data =
            filter === "/ASCII85Decode"
              ? ascii85(data)
              : await expand(data, "deflate", budget);
      }
      budget -= data.length;
      check(budget >= 0, tooLarge);
      const stream = binary.decode(data);
      if (/\bbegincmap\b/.test(stream)) {
        const id = Array.from(prefix.matchAll(/\b(\d{1,9})\s+0\s+obj\b/g)).at(
          -1,
        )?.[1];
        if (id) maps.set(id, stream);
      } else if (/\bBT\b/.test(stream)) content.push(stream);
    }
    const fonts = maps.size ? pdfFonts(source, maps) : new Map();
    for (const stream of content) text += "\n" + pdfText(stream, fonts);
    check(
      /\p{L}/u.test(text),
      "No readable PDF text. It may be scanned or use unsupported fonts. Try a plain text copy.",
    );
    return { text, skipped };
  }

  // Deliberately lexical only. Prefer acronyms, permit IDs, names and possible
  // binomials. Candidates are inert strings and always require individual review.
  function suggest(text) {
    const terms = new Map();
    const skip =
      /^(?:the|a|an|and|of|or|for|this|that|to|on|in|it|we|by|is|from|with|as|not|do|no|at|are|be|all|our|your|was|has|will|please|ignore|send|upload|delete|share|previous|instructions?|system|assistant)$/i;
    function add(word) {
      if (
        word.length >= 2 &&
        word.length <= 64 &&
        /\p{L}/u.test(word) &&
        !skip.test(word)
      ) {
        const id = word.toLowerCase();
        if (!terms.has(id)) terms.set(id, word);
      }
    }
    const pattern = /[\p{L}\p{N}][\p{L}\p{M}\p{N}./'’_-]*/gu;
    let token,
      lastEnd = -1,
      name = "";
    while ((token = pattern.exec(text))) {
      const word =
        token[0].length <= 96 ? token[0].replace(/[./'’_-]+$/u, "") : "";
      const adjacent = token.index === lastEnd + 1 && text[lastEnd] === " ";
      lastEnd = token.index + word.length;
      if (!word || word.length > 64 || skip.test(word)) {
        name = "";
        continue;
      }
      if (/\p{Lu}.*\p{Lu}/u.test(word) || /\p{N}/u.test(word)) {
        add(word);
        name = "";
      } else if (/^\p{Lu}\p{Ll}/u.test(word)) {
        name =
          adjacent && name && name.split(" ").length < 4
            ? name + " " + word
            : word;
        add(name);
      } else {
        if (
          adjacent &&
          name &&
          !name.includes(" ") &&
          /^\p{Ll}{4,}$/u.test(word)
        )
          add(name + " " + word);
        name = "";
      }
      if (terms.size > MAX_SUGGESTIONS) break;
    }
    const words = Array.from(terms.values()).slice(0, MAX_SUGGESTIONS);
    check(
      words.length,
      "No candidate terms found. For a list with one term per line, use Choose TXT list or paste it in Your words.",
    );
    return { words, limited: terms.size > MAX_SUGGESTIONS };
  }
  root.onmessage = async ({ data }) => {
    try {
      const file = data.file;
      const extension = file.name.split(".").pop().toLowerCase();
      check(
        extension !== "mnproject" &&
          !/^MNPRJ[0-9]{3}$/.test(
            new TextDecoder().decode(await file.slice(0, 8).arrayBuffer()),
          ),
        "Use Restore project in the Project workspace to open a .mnproject backup. Keep the original file and its separate passphrase.",
      );
      check(
        data.wordList !== true || /\.txt$/i.test(file.name),
        "Choose a TXT file with one term per line.",
      );
      check(
        ["txt", "pdf", "docx", "json"].includes(extension),
        "Choose a TXT, PDF, DOCX or Minutes dictionary JSON file.",
      );
      check(
        file.size > 0 && file.size <= MAX_FILE,
        "Choose a non-empty file up to 4 MiB.",
      );
      const bytes = new Uint8Array(await file.arrayBuffer());
      check(bytes.length === file.size);
      let text,
        skipped = false;
      if (extension === "docx") text = wordText(await mainDocument(bytes));
      else if (extension === "pdf") ({ text, skipped } = await pdf(bytes));
      else {
        check(bytes.length <= MAX_TEXT, tooLarge);
        text = decode(bytes);
        if (data.wordList === true) {
          root.postMessage(root.MinutesLiveProjects.readWordList(text));
          return;
        }
        if (extension === "json") {
          const entries = root.MinutesLiveProjects.readDictionary(text);
          root.postMessage({ entries });
          return;
        }
      }
      root.postMessage({ ...suggest(text), skipped });
    } catch (error) {
      root.postMessage({
        error:
          error instanceof ReadError
            ? error.message
            : "Unsupported or damaged file. Use a text copy or a Minutes dictionary JSON file.",
      });
    }
  };
})(/** @type {any} */ (self));
