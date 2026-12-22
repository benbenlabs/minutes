import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("generate all three modules from local sources and check drift without rewriting", (t) => {
  const root = mkdtempSync(join(tmpdir(), "minutes-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "Data", "scripts");
  const lib = join(root, "Data", "src", "lib");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(lib, { recursive: true });
  for (const file of ["session.js", "speaker-icons.js", "manifest.json"]) {
    copyFileSync(new URL("../../" + file, import.meta.url), join(root, file));
  }
  const cli = "generate-transcript-contract.mjs";
  copyFileSync(new URL(cli, import.meta.url), join(scripts, cli));
  function run(...args) {
    return spawnSync(process.execPath, [join(scripts, cli), ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 10000,
    });
  }

  const generation = run();
  assert.equal(generation.status, 0, generation.stderr);
  for (const name of ["transcript-contract", "console-capture", "speaker-icons"]) {
    const file = name + ".generated.ts";
    const expected = readFileSync(new URL("../src/lib/" + file, import.meta.url), "utf8");
    assert.equal(readFileSync(join(lib, file), "utf8"), expected);
  }
  const clean = run("--check");
  assert.equal(clean.status, 0, clean.stderr);

  const stale = join(lib, "speaker-icons.generated.ts");
  writeFileSync(stale, "outdated");
  writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: "9.9.9" }));
  const check = run("--check");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /speaker-icons\.generated\.ts/);
  assert.match(check.stderr, /transcript-contract\.generated\.ts/);
  assert.equal(readFileSync(stale, "utf8"), "outdated");
  assert.doesNotMatch(
    readFileSync(join(lib, "transcript-contract.generated.ts"), "utf8"),
    /"9\.9\.9"/,
  );
});
