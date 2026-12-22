import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
// TanStack can retain the builder's absolute source paths in its SSR route map.
// Keep the route IDs, preload lists and assets intact. Only source labels change.
const server = resolve(app, ".output/server");
const maps = (await readdir(server)).filter((name) =>
  /^_tanstack-start-manifest[.\w-]*\.mjs$/.test(name),
);
assert.ok(maps.length, "Review the generated server manifest format");
const prefix = app.replaceAll("\\", "/") + "/";
for (const name of maps) {
  const target = resolve(server, name);
  const body = await readFile(target, "utf8");
  const portable = body.replace(/filePath:\s*"([^"]+)"/g, (entry, raw) => {
    const value = JSON.parse('"' + raw + '"').replaceAll("\\", "/");
    const label = value.startsWith(prefix) ? value.slice(prefix.length) : value;
    assert.match(label, /^src\/routes\/[\w.-]+\.tsx$/, "Unexpected route path");
    return "filePath: " + JSON.stringify(label);
  });
  assert(!portable.includes(prefix), "Build path in server manifest");
  if (portable !== body) await writeFile(target, portable);
}

// Hosting the companion never grants permission to publish an extension binary.
for (const folder of ["public", ".output/public"]) {
  const paths = await readdir(resolve(app, folder), { recursive: true });
  for (const rel of paths) {
    assert(!/\.(?:zip|crx|xpi)(?:\.|$)/i.test(rel), "Unexpected extension artifact in " + folder);
  }
}
console.log("Verified web output excludes extension downloads");
