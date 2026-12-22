import { createHash } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { EXTENSION_RUNTIME_FILES } from "./extension-runtime-files.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function checkList(names) {
  if (!names.includes("manifest.json") || names.length >= 0xffff) {
    throw new Error("Expected a ZIP32 file list containing manifest.json");
  }
  const seen = new Set();
  for (const name of names) {
    if (typeof name !== "string" || name.length > 0xffff ||
        !/^(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9_.-]*$/i.test(name) ||
        name.endsWith(".") ||
        /(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$)/i.test(name)) {
      throw new Error("Unsafe extension filename: " + name);
    }
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error("Duplicate extension filename: " + name);
    seen.add(key);
  }
}

// Reject redirected parent directories as well as links at the final path.
function checkPath(path, directory, optional = false) {
  const info = lstatSync(path, { throwIfNoEntry: !optional });
  if (!info) return;
  const valid = directory ? info.isDirectory() : info.isFile() && info.nlink === 1;
  if (!valid || realpathSync(path) !== path) {
    throw new Error("Unsafe packaging path: " + path);
  }
}

function readSource(root, name) {
  let path = root;
  const parts = name.split("/");
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    checkPath(path, index < parts.length - 1);
  }
  return readFileSync(path);
}

// ZIP32 reserves the all-ones value as an indicator of ZIP64 extensions.
function zipSize(n) {
  if (n >= 0xffffffff) throw new Error("Archive exceeds ZIP32 limits");
  return n;
}

// The two headers share the fields from "version needed" through "extra
// length". Write those once, with a constant DOS date of January 1, 1980.
function encodeArchive(sources) {
  const payload = [];
  const directory = [];
  let offset = 0;
  let indexSize = 0;
  for (const [name, raw] of sources) {
    const filename = Buffer.from(name);
    const compressed = deflateRawSync(raw, { level: 9 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // raw DEFLATE
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(zipSize(compressed.length), 18);
    local.writeUInt32LE(zipSize(raw.length), 22);
    local.writeUInt16LE(filename.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    payload.push(local, filename, compressed);
    directory.push(central, filename);
    offset = zipSize(offset + local.length + filename.length + compressed.length);
    indexSize = zipSize(indexSize + central.length + filename.length);
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sources.size, 8);
  end.writeUInt16LE(sources.size, 10);
  end.writeUInt32LE(indexSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...payload, ...directory, end], zipSize(offset + indexSize + end.length));
}

function saveOutputs(root, outputs) {
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  checkPath(dist, true);
  for (const name of outputs.keys()) checkPath(join(dist, name), false, true);

  // Complete both writes before replacing any files. Publish the inventory last.
  const scratch = mkdtempSync(join(dist, ".package-"));
  try {
    for (const [name, bytes] of outputs) {
      writeFileSync(join(scratch, name), bytes, { flag: "wx" });
    }
    for (const name of outputs.keys()) renameSync(join(scratch, name), join(dist, name));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function packageExtension(directory, names = EXTENSION_RUNTIME_FILES) {
  checkList(names);
  const root = realpathSync(directory);
  const sources = new Map(names.toSorted().map((name) => [name, readSource(root, name)]));
  const { version } = JSON.parse(sources.get("manifest.json"));
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version) ||
      JSON.parse(readSource(root, "package.json")).version !== version) {
    throw new Error("Expected matching numeric extension and package versions");
  }
  const zip = encodeArchive(sources);
  const files = Object.fromEntries(Array.from(sources, ([name, bytes]) => [name, digest(bytes)]));
  const record = { version, zipSha256: digest(zip), files };
  saveOutputs(root, new Map([
    ["minutes-chrome-v" + version + ".zip", zip],
    ["minutes-extension-sources.sha256.json", JSON.stringify(record, null, 2) + "\n"],
  ]));
  return record;
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw new Error("No packaging arguments expected");
  const record = packageExtension(join(import.meta.dirname, ".."));
  console.log("Packaged Minutes", record.version, "SHA-256", record.zipSha256);
}
