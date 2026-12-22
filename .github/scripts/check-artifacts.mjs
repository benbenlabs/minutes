import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { EXTENSION_RUNTIME_FILES } from "../../scripts/extension-runtime-files.mjs";
import { verifyZipSources } from "../../scripts/verify-zip-sources.mjs";

const base = realpathSync(resolve(import.meta.dirname, "../.."));
const args = process.argv.slice(2);
const server = args[0] === "--server";
assert.deepEqual(args, server ? ["--server"] : []);
const read = (name) => {
  const file = resolve(base, name);
  assert.equal(realpathSync(file), file, "Refuse redirected inputs");
  assert.ok(lstatSync(file).isFile(), "Expected a regular file");
  return readFileSync(file);
};
const json = (name) => JSON.parse(read(name).toString("utf8"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const { version } = json("manifest.json");
assert.match(version, /^\d+\.\d+\.\d+(?:\.\d+)?$/);
assert.equal(json("package.json").version, version);
const inventory = json("dist/minutes-extension-sources.sha256.json");
assert.equal(inventory.version, version);
const files = [...EXTENSION_RUNTIME_FILES].sort();
assert.ok(files.includes("manifest.json"));
assert.deepEqual(Object.keys(inventory.files).sort(), files);
const sources = Object.create(null);
for (const name of files) {
  assert.match(name, /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/);
  sources[name] = read(name);
  assert.equal(sha(sources[name]), inventory.files[name], name);
}
const archive = read("dist/minutes-chrome-v" + version + ".zip");
const digest = sha(archive);
assert.equal(digest, inventory.zipSha256);
verifyZipSources(archive, sources);
for (const directory of ["Data/public", ...(server ? ["Data/.output/public", "Data/.output/static"] : [])]) {
  for (const name of readdirSync(resolve(base, directory), { recursive: true })) {
    const entry = lstatSync(resolve(base, directory, name));
    assert.ok(entry.isDirectory() || entry.isFile(), "Unexpected link or special file in " + directory);
    assert.doesNotMatch(name, /\.(?:zip|crx|xpi|sha256)(?:\.|$)|minutes-extension-sources[.]/i,
      "Package or private inventory in " + directory);
  }
}
assert.ok(read("site/guide/index.html").length > 0, "Guide missing");
console.log("Minutes", version, files.length, "runtime files, SHA-256", digest);
