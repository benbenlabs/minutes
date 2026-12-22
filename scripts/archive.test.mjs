import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { packageExtension } from "./package-extension.mjs";
import { verifyZipSources } from "./verify-zip-sources.mjs";

const version = "8.0.7";
const archiveName = "minutes-chrome-v8.0.7.zip";
const hashesName = "minutes-extension-sources.sha256.json";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "minutes-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sources = {
    "manifest.json": Buffer.from(JSON.stringify({ version, manifest_version: 3 })),
    "icons/test.png": Buffer.from([0, 13, 10, 255, 9, 0]),
    "widget.js": Buffer.from("/* café */\r\n".repeat(250)),
    "empty.css": Buffer.alloc(0),
  };
  mkdirSync(join(root, "icons"));
  for (const [name, bytes] of Object.entries(sources)) {
    writeFileSync(join(root, name), bytes);
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
  writeFileSync(join(root, "unlisted.txt"), "exclude");
  const dist = join(root, "dist");
  return { root, sources, names: Object.keys(sources), dist };
}

test("the archive contains exactly the listed bytes and matches both sets of hashes", (t) => {
  const { root, sources, names, dist } = fixture(t);
  packageExtension(root, Object.freeze(names));
  const zip = readFileSync(join(dist, archiveName));
  const inventory = readFileSync(join(dist, hashesName));
  verifyZipSources(zip, sources);
  const record = JSON.parse(inventory);
  assert.equal(record.version, version);
  assert.equal(record.zipSha256, hash(zip));
  assert.deepEqual(record.files, Object.fromEntries(names.map((n) => [n, hash(sources[n])])));

  utimesSync(join(root, "widget.js"), 1, 1);
  packageExtension(root, names.toReversed());
  assert.deepEqual(readFileSync(join(dist, archiveName)), zip);
  assert.deepEqual(readFileSync(join(dist, hashesName)), inventory);

  writeFileSync(join(root, "widget.js"), "updated");
  packageExtension(root, names);
  assert.notEqual(JSON.parse(readFileSync(join(dist, hashesName))).zipSha256, hash(zip));
});

test("invalid names, collisions and missing inputs fail before writing", (t) => {
  const { root, names, dist } = fixture(t);
  for (const name of [
    "../unlisted.txt", "/absolute", "C:/absolute", "icons\\test.png",
    "widget.js", "WIDGET.js", "icons/./test.png", "NUL.js", "x.js.",
    "x.js:stream", "icons", "missing.js",
  ]) {
    assert.throws(() => packageExtension(root, [...names, name]), undefined, name);
  }
  assert.throws(() => packageExtension(root, ["widget.js"]));
  assert.equal(existsSync(dist), false);
});

test("an unsafe or inconsistent version cannot change an earlier build", (t) => {
  const { root, names, dist } = fixture(t);
  packageExtension(root, names);
  const snapshot = () => readdirSync(dist).sort().map((n) => [n, hash(readFileSync(join(dist, n)))]);
  const original = snapshot();
  for (const invalid of ["8.0.8", "../escape", "8.0.7-beta", 807]) {
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: invalid }));
    assert.throws(() => packageExtension(root, names));
    assert.deepEqual(snapshot(), original);
  }
});

test("refuses redirected input directories and redirected output", (t) => {
  const { root, names, dist } = fixture(t);
  symlinkSync(join(root, "icons"), join(root, "linked"), "junction");
  assert.throws(() => packageExtension(root, [...names, "linked/test.png"]));
  assert.equal(existsSync(dist), false);
  symlinkSync(join(root, "icons"), dist, "junction");
  assert.throws(() => packageExtension(root, names));
  assert.deepEqual(readdirSync(join(root, "icons")), ["test.png"]);
});
