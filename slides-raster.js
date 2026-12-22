/* Shared panel/worker boundary for Minutes stills. Read the container and
 * dimensions before using the native decoder. Never dereference an image URL. */
(function (root) {
  "use strict";
  const thumbBytes = 48 * 1024;
  const fullBytes = 3 * 1024 * 1024;
  function need(ok) {
    if (!ok)
      throw Object.assign(
        new Error("Invalid, damaged or oversized slide image."),
        {
          code: "slide-unavailable",
          retryable: false,
        },
      );
  }
  function dimensions(w, h, small) {
    const side = small ? 240 : 8192;
    need(w > 0 && h > 0 && w <= side && h <= side && w * h <= 12000000);
  }
  const table = Uint32Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let n = 0; n < 8; n++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    return c;
  });
  function crc(bytes, start, end) {
    let n = 0xffffffff;
    for (let i = start; i < end; i++)
      n = table[(n ^ bytes[i]) & 255] ^ (n >>> 8);
    return (n ^ 0xffffffff) >>> 0;
  }
  function ascii(bytes, i) {
    return String.fromCharCode(
      bytes[i],
      bytes[i + 1],
      bytes[i + 2],
      bytes[i + 3],
    );
  }

  // Canvas emits a single 8-bit, non-interlaced bitmap. Only allow fixed
  // layout color/scale descriptors, never text, EXIF, APNG or extra frames.
  function png(bytes, small) {
    const v = new DataView(bytes.buffer);
    need(v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a);
    const w = v.getUint32(16),
      h = v.getUint32(20);
    dimensions(w, h, small);
    const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[bytes[25]];
    need(channels && bytes[24] === 8 && !bytes[26] && !bytes[27] && !bytes[28]);
    const color = { sRGB: 1, pHYs: 9, gAMA: 4, cHRM: 32, sBIT: channels };
    const seen = new Set(),
      chunks = [];
    for (let i = 8, n = 0; i + 12 <= bytes.length && n < 2048; n++) {
      const length = v.getUint32(i),
        type = ascii(bytes, i + 4),
        limit = i + 8 + length;
      need(
        limit + 4 <= bytes.length &&
          crc(bytes, i + 4, limit) === v.getUint32(limit),
      );
      if (i === 8) need(type === "IHDR" && length === 13);
      else if (type === "IDAT") chunks.push(bytes.subarray(i + 8, limit));
      else if (type === "IEND") {
        need(length === 0 && chunks.length && limit + 4 === bytes.length);
        return {
          w,
          h,
          channels,
          chunks,
          alpha: channels === 2 || channels === 4,
        };
      } else {
        need(
          !chunks.length &&
            Object.hasOwn(color, type) &&
            color[type] === length &&
            !seen.has(type),
        );
        seen.add(type);
      }
      i = limit + 4;
    }
    need(false);
  }

  // RIFF lengths include padding only at the container level. Read the coded
  // frame dimensions too, instead of trusting a VP8X canvas declaration.
  function webp(bytes, small) {
    const v = new DataView(bytes.buffer);
    need(
      ascii(bytes, 0) === "RIFF" &&
        v.getUint32(4, true) === bytes.length - 8 &&
        ascii(bytes, 8) === "WEBP",
    );
    const u24 = (i) => v.getUint16(i, true) + (bytes[i + 2] << 16);
    let xw,
      xh,
      at = 12;
    if (ascii(bytes, at) === "VP8X") {
      need(
        bytes.length >= 44 &&
          v.getUint32(16, true) === 10 &&
          v.getUint32(20, true) === 0,
      );
      xw = 1 + u24(24);
      xh = 1 + u24(27);
      dimensions(xw, xh, small);
      at = 30;
    }
    const type = ascii(bytes, at),
      len = v.getUint32(at + 4, true);
    const data = at + 8,
      limit = data + len;
    need(
      limit + (len & 1) === bytes.length && (!(len & 1) || bytes[limit] === 0),
    );
    let w, h;
    if (type === "VP8 ") {
      need(
        len > 10 &&
          bytes[data + 3] === 157 &&
          bytes[data + 4] === 1 &&
          bytes[data + 5] === 42,
      );
      const tag = u24(data);
      need(!(tag & 1) && tag & 16 && !(tag & 8) && tag >>> 5 <= len - 10);
      w = v.getUint16(data + 6, true);
      h = v.getUint16(data + 8, true);
    } else {
      need(type === "VP8L" && len > 5 && bytes[data] === 47);
      const bits = v.getUint32(data + 1, true);
      need(bits >>> 28 === 0);
      w = (bits & 16383) + 1;
      h = ((bits >>> 14) & 16383) + 1;
    }
    dimensions(w, h, small);
    if (at !== 12) need(w === xw && h === xh);
    return { w, h, alpha: type === "VP8L", chunks: null, channels: 0 };
  }

  function inspect(value, small) {
    const bound = small ? thumbBytes : fullBytes;
    need(
      typeof value === "string" &&
        value.length <= 4 * Math.ceil(bound / 3) + 32,
    );
    const prefix = /^data:(image\/(?:webp|png));base64,/.exec(value);
    need(prefix);
    const body = value.slice(prefix[0].length);
    let raw;
    try {
      raw = atob(body);
    } catch {
      need(false);
    }
    need(raw.length >= 30 && raw.length <= bound && btoa(raw) === body);
    const bytes = new Uint8Array(raw.length);
    for (let n = 0; n < bytes.length; n++) bytes[n] = raw.charCodeAt(n);
    const type = prefix[1];
    const info = type === "image/png" ? png(bytes, small) : webp(bytes, small);
    return {
      bytes,
      type,
      info,
      meta: { w: info.w, h: info.h, bytes: bytes.length },
    };
  }

  function pixels(value, small = false) {
    return inspect(value, small).meta;
  }

  async function checkRows({ chunks, w, h, channels }) {
    // Cap inflation to the exact number of scanline bytes. Some native
    // decoders will render a partial PNG or ignore extraneous image data.
    const stride = w * channels + 1;
    const reader = new Blob(chunks)
      .stream()
      .pipeThrough(new DecompressionStream("deflate"))
      .getReader();
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        need(total + value.length <= stride * h);
        for (
          let i = (stride - (total % stride)) % stride;
          i < value.length;
          i += stride
        )
          need(value[i] <= 4);
        total += value.length;
      }
      need(total === stride * h);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  function opaque(bitmap, w, h) {
    // At most one MiB per strip, even at the largest supported dimensions.
    const rows = Math.min(h, Math.floor(262144 / w));
    const canvas = new OffscreenCanvas(w, rows);
    try {
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      for (let y = 0; y < h; y += rows) {
        const count = Math.min(rows, h - y);
        ctx.clearRect(0, 0, w, count);
        ctx.drawImage(bitmap, 0, y, w, count, 0, 0, w, count);
        const data = ctx.getImageData(0, 0, w, count).data;
        for (let i = 3; i < data.length; i += 4) need(data[i] === 255);
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  async function decode(value, small, read) {
    let bitmap;
    try {
      const { bytes, type, meta, info } = inspect(value, small);
      if (info.chunks) await checkRows(info);
      bitmap = await createImageBitmap(new Blob([bytes], { type }));
      need(bitmap.width === meta.w && bitmap.height === meta.h);
      if (info.alpha) opaque(bitmap, meta.w, meta.h);
      return await read(bitmap, meta);
    } catch {
      need(false);
    } finally {
      bitmap?.close();
    }
  }
  async function validate(value, small = false) {
    return decode(value, small, (_bitmap, meta) => meta);
  }
  async function thumbnail(full) {
    return decode(full, false, async (bitmap, { w, h }) => {
      const scale = Math.min(1, 240 / Math.max(w, h));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(w * scale)),
        Math.max(1, Math.round(h * scale)),
      );
      try {
        canvas
          .getContext("2d", { alpha: false })
          .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        async function checked(image) {
          need(image.size > 0 && image.size <= thumbBytes);
          const bytes = new Uint8Array(await image.arrayBuffer());
          let raw = "";
          for (let i = 0; i < bytes.length; i += 8192)
            raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
          const uri = "data:" + image.type + ";base64," + btoa(raw);
          const meta = pixels(uri, true);
          need(meta.w === canvas.width && meta.h === canvas.height);
          return uri;
        }
        const image = await canvas.convertToBlob({ type: "image/png" });
        if (image.size <= thumbBytes) return await checked(image);
        try {
          return await checked(
            await canvas.convertToBlob({
              type: "image/webp",
              quality: 0.82,
            }),
          );
        } catch {
          // A noisy original can exceed the PNG budget, and browser encoders
          // can add metadata our WebP reader excludes. Re-render the verified
          // bitmap once at a size where even raw RGBA fits inside 48 KiB.
          const fit = Math.min(1, 96 / Math.max(w, h));
          canvas.width = Math.max(1, Math.round(w * fit));
          canvas.height = Math.max(1, Math.round(h * fit));
          canvas
            .getContext("2d", { alpha: false })
            .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          return await checked(
            await canvas.convertToBlob({ type: "image/png" }),
          );
        }
      } finally {
        canvas.width = canvas.height = 0;
      }
    });
  }
  root.MinutesSlideRaster = Object.freeze({ pixels, validate, thumbnail });
})(/** @type {any} */ (globalThis));
