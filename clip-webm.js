/* One silent VP8 track. Only the caller's freshly encoded WebCodecs frame
 * payloads cross this boundary. No source container or metadata is read. */
(function attachClipWebM(root) {
  "use strict";

  const MAX_BYTES = 32 * 1024 * 1024;
  const MAX_KEY_GAP = 10000;
  const INFO = 0x1549a966;
  const TRACKS = 0x1654ae6b;
  const CUES = 0x1c53bb6b;
  const text = new TextEncoder();

  function uint(value) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value);
    let start = 0;
    while (start < 3 && bytes[start] === 0) start++;
    return bytes.subarray(start);
  }

  function length(parts) {
    return parts.reduce((total, part) => total + part.byteLength, 0);
  }

  // Each element is a flat list of Blob parts. Wrapping a block or a cluster
  // copies references only, leaving the payload in its original byte view.
  function element(id, ...children) {
    const parts = children.flat();
    const size = length(parts);
    if (size > MAX_BYTES) throw new RangeError("Clip exceeds 32 MiB.");
    // EBML sizes reserve the all-ones payload at each width for unknown
    // lengths. Ordinary unsigned values (timestamps, pixels, IDs) do not.
    let marker = 128;
    while (size >= marker - 1) marker *= 128;
    parts.unshift(uint(id), uint(marker + size));
    return parts;
  }

  function number(id, value) {
    return element(id, uint(value));
  }

  function header() {
    return element(
      0x1a45dfa3,
      number(0x4286, 1),
      number(0x42f7, 1),
      number(0x42f2, 4),
      number(0x42f3, 8),
      element(0x4282, text.encode("webm")),
      number(0x4287, 2),
      number(0x4285, 2),
    );
  }

  function info(durationMs) {
    const duration = new Uint8Array(8);
    new DataView(duration.buffer).setFloat64(0, durationMs);
    return element(
      INFO,
      number(0x2ad7b1, 1000000), // nanoseconds per tick
      element(0x4489, duration),
      element(0x4d80, text.encode("Minutes")),
      element(0x5741, text.encode("Minutes")),
    );
  }

  function tracks(width, height) {
    return element(
      TRACKS,
      element(
        0xae,
        number(0xd7, 1), // track number
        number(0x73c5, 1), // track UID
        number(0x83, 1), // video
        number(0x9c, 0), // no lacing
        element(0x86, text.encode("V_VP8")),
        element(0xe0, number(0xb0, width), number(0xba, height)),
      ),
    );
  }

  function block(bytes, key, relative, tail) {
    const prefix = Uint8Array.of(0x81, relative >> 8, relative & 255, 0);
    if (!tail) {
      if (key) prefix[3] = 0x80;
      return element(0xa3, prefix, bytes);
    }
    // Only the final frame has no following timestamp to imply its length.
    // BlockGroup marks a delta with ReferenceBlock (0 = dependency unknown).
    return element(
      0xa0,
      element(0xa1, prefix, bytes),
      number(0x9b, tail),
      key ? [] : number(0xfb, 0),
    );
  }

  function clusters(frames, durationMs) {
    const groups = [];
    let previous = -1;
    let total = 0;
    let group;
    for (let i = 0; i < frames.length; i++) {
      const { at, key, bytes } = frames[i] ?? {};
      if (
        !Number.isInteger(at) ||
        at <= previous ||
        at >= durationMs ||
        typeof key !== "boolean" ||
        (i === 0 && (at !== 0 || !key)) ||
        (group && at - group.at > MAX_KEY_GAP) ||
        !(bytes instanceof Uint8Array) ||
        !(bytes.buffer instanceof ArrayBuffer) ||
        !bytes.byteLength
      )
        throw new RangeError("Invalid clip frame.");
      total += bytes.byteLength;
      if (total > MAX_BYTES) throw new RangeError("Clip exceeds 32 MiB.");
      if (key) {
        group = { at, position: new Uint8Array(4), blocks: [] };
        groups.push(group);
      }
      const tail = i === frames.length - 1 ? durationMs - at : 0;
      group.blocks.push(block(bytes, key, at - group.at, tail));
      previous = at;
    }
    if (durationMs - group.at > MAX_KEY_GAP)
      throw new RangeError("Clip needs another keyframe.");
    return groups;
  }

  function encode({ width, height, durationMs, frames }) {
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 1280 ||
      height > 1280 ||
      width * height > 1280 * 720 ||
      !Number.isInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > 120000 ||
      !Array.isArray(frames) ||
      !frames.length ||
      frames.length > 2000
    )
      throw new RangeError("Invalid clip dimensions, duration or frame count.");

    const groups = clusters(frames, durationMs);
    const cues = element(
      CUES,
      ...groups.map(({ at, position }) =>
        element(
          0xbb,
          number(0xb3, at),
          element(0xb7, number(0xf7, 1), element(0xf1, position)),
        ),
      ),
    );
    // Fixed-width positions let us place SeekHead and Cues first. Fill them
    // relative to Segment data after all variable-length headers are known.
    const entries = [
      { id: INFO, parts: info(durationMs), position: new Uint8Array(4) },
      { id: TRACKS, parts: tracks(width, height), position: new Uint8Array(4) },
      { id: CUES, parts: cues, position: new Uint8Array(4) },
    ];
    const seek = element(
      0x114d9b74,
      ...entries.map(({ id, position }) =>
        element(0x4dbb, number(0x53ab, id), element(0x53ac, position)),
      ),
    );
    const body = [seek];
    let offset = length(seek);
    function append(position, parts) {
      new DataView(position.buffer).setUint32(0, offset);
      body.push(parts);
      offset += length(parts);
    }
    for (const entry of entries) append(entry.position, entry.parts);
    for (const group of groups)
      append(
        group.position,
        element(0x1f43b675, number(0xe7, group.at), ...group.blocks),
      );

    const parts = header().concat(element(0x18538067, ...body));
    if (length(parts) > MAX_BYTES) throw new RangeError("Clip exceeds 32 MiB.");
    return new Blob(parts, { type: "video/webm" });
  }

  root.MinutesClipWebM = Object.freeze({ encode });
})(typeof self !== "undefined" ? self : globalThis);
