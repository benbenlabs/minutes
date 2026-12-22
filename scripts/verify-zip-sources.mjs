import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Verify the deliberately restricted ZIP format emitted by package-extension. */
export function verifyZipSources(zip, sources) {
  assert.ok(zip.length >= 22, "Truncated release ZIP");
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, "Invalid ZIP end record");
  assert.equal(zip.readUInt16LE(end + 4), 0, "Multi-disk ZIP is not supported");
  assert.equal(zip.readUInt16LE(end + 6), 0, "Multi-disk ZIP is not supported");
  assert.equal(zip.readUInt16LE(end + 20), 0, "ZIP comments are not permitted");
  const names = Object.keys(sources).sort();
  const count = zip.readUInt16LE(end + 10);
  assert.equal(
    count,
    names.length,
    "ZIP entry count differs from source allowlist",
  );
  assert.equal(zip.readUInt16LE(end + 8), count);
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(directory + zip.readUInt32LE(end + 12), end);
  let offset = directory;
  let localOffset = 0;
  for (const name of names) {
    const source = sources[name];
    assert.ok(offset + 46 <= end, "Truncated ZIP directory");
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const nameBytes = Buffer.from(name, "utf8");
    const size = zip.readUInt32LE(offset + 20);
    const crc = crc32(source);
    assert.equal(zip.readUInt16LE(offset + 8), 0x0800, "Unexpected ZIP flags");
    assert.equal(
      zip.readUInt16LE(offset + 10),
      8,
      "Expected deflated ZIP entry",
    );
    assert.equal(
      zip.readUInt32LE(offset + 16),
      crc,
      "ZIP CRC differs from source",
    );
    assert.equal(zip.readUInt32LE(offset + 24), source.length);
    assert.equal(zip.readUInt16LE(offset + 28), nameBytes.length);
    assert.equal(
      zip.readUInt16LE(offset + 30),
      0,
      "ZIP extra fields are not permitted",
    );
    assert.equal(
      zip.readUInt16LE(offset + 32),
      0,
      "Entry comments are not permitted",
    );
    assert.equal(zip.readUInt16LE(offset + 34), 0);
    assert.equal(zip.readUInt32LE(offset + 42), localOffset);
    assert.ok(
      zip
        .subarray(offset + 46, offset + 46 + nameBytes.length)
        .equals(nameBytes),
      "ZIP source filename mismatch",
    );
    assert.ok(
      localOffset + 30 + nameBytes.length + size <= directory,
      "Truncated ZIP local entry",
    );
    assert.equal(zip.readUInt32LE(localOffset), 0x04034b50);
    assert.equal(zip.readUInt16LE(localOffset + 6), 0x0800);
    assert.equal(zip.readUInt16LE(localOffset + 8), 8);
    assert.equal(zip.readUInt32LE(localOffset + 14), crc);
    assert.equal(zip.readUInt32LE(localOffset + 18), size);
    assert.equal(zip.readUInt32LE(localOffset + 22), source.length);
    assert.equal(zip.readUInt16LE(localOffset + 26), nameBytes.length);
    assert.equal(zip.readUInt16LE(localOffset + 28), 0);
    assert.ok(
      zip
        .subarray(localOffset + 30, localOffset + 30 + nameBytes.length)
        .equals(nameBytes),
      "ZIP local filename mismatch",
    );
    const start = localOffset + 30 + nameBytes.length;
    const inflated = inflateRawSync(zip.subarray(start, start + size), {
      maxOutputLength: Math.max(1, source.length),
      info: true,
    });
    assert.equal(
      inflated.engine.bytesWritten,
      size,
      "Unexpected trailing compressed bytes",
    );
    assert.ok(
      inflated.buffer.equals(source),
      "ZIP payload differs from canonical source: " + name,
    );
    localOffset = start + size;
    offset += 46 + nameBytes.length;
  }
  assert.equal(localOffset, directory, "Unlisted bytes before ZIP directory");
  assert.equal(offset, end, "Unlisted bytes in ZIP directory");
}
