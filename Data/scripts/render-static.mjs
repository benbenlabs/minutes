// Render the five URL-stable companion documents once, using the production
// renderer. Only the resulting files go to the static host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const output = resolve(import.meta.dirname, "../.output");
const client = join(output, "public");
const target = join(output, "static");
const routes = ["/", "/support", "/known-issues", "/privacy", "/changelog"];
const resources = new Set([
  "apple-touch-icon.png", "favicon.svg", "product.js", "product.css",
  "app/manifest.webmanifest", "app/manifest.json", "app/install.css",
  "media/minutes.png", "media/action.png", "media/sample.png", "media/slides.png", "media/source.png",
  "licenses/dependencies.json", "licenses/dependency-licenses.txt", "licenses/third-party.txt",
  "licenses/license.txt", "licenses/notice.txt",
  ...["overview", "demo", "features", "download", "guide", "security", "whats-new", "licenses"]
    .map((route) => route + "/index.html"),
]);

function collect(dir, assets) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(file, assets);
      continue;
    }
    const path = relative(client, file).replaceAll("\\", "/");
    assert.ok(entry.isFile(), "Expected an ordinary file at " + path);
    const chunk = /^assets\/[\w.-]+-[\w-]{8,}\.(?:css|js)$/.test(path);
    const derivative = /^media\/studio(?:-(?:light|dark))?\.(?:svg|png)$/.test(path);
    assert.ok(chunk || derivative || resources.delete(path), "Review unrecognized public asset " + path);
    assets.push(path);
  }
}

const assets = [];
collect(client, assets);
assert.equal(resources.size, 0, "Missing assets " + [...resources].join(", "));
assert.ok(readFileSync(join(client, "app/manifest.json"))
  .equals(readFileSync(join(client, "app/manifest.webmanifest"))));

const local = "127.0.0.1";
const server = spawn(process.execPath, ["server/index.mjs"], {
  cwd: output,
  windowsHide: true,
  stdio: ["ignore", "pipe", "inherit"],
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|windir|systemroot|temp|tmp)$/i.test(key))),
    NODE_ENV: "production",
    NITRO_HOST: local,
    NITRO_PORT: "0",
    NITRO_TELEMETRY_DISABLED: "1",
  },
});
const stopped = once(server, "close");

async function listening() {
  // srvx prints the actual ephemeral port after listen(). Never guess a port
  // or fetch through a public authority, and never follow redirects.
  return new Promise((resolve, reject) => {
    let receipt = "";
    const timer = setTimeout(() => reject(new Error("Renderer not ready")), 20000);
    server.stdout.on("data", (chunk) => {
      receipt += chunk.toString();
      const origin = receipt.match(/Listening on:\s+(http:\/\/127\.0\.0\.1:\d+)\//)?.[1];
      if (origin) {
        clearTimeout(timer);
        resolve(origin);
      }
    });
    server.once("error", reject);
    server.once("close", () => {
      clearTimeout(timer);
      reject(new Error("Renderer exited"));
    });
  });
}

const pages = new Map();
try {
  const origin = await listening();
  for (const path of routes) {
    const response = await fetch(origin + path, {
      redirect: "error",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    const html = await response.text();
    assert.match(html, /<title>[^<]*Minutes/);
    assert.match(html, /\/app\/manifest\.webmanifest/);
    assert.match(html, /<script\b[^>]*type="module"/);
    assert.ok(!html.includes(origin), "Unexpected loopback reference");
    assert.doesNotMatch(html, /minutes-chrome\.zip|x:creator|virtual:.*identity/i);
    // There are no server loaders. TanStack serializes the wall-clock value
    // of match.updatedAt as u between the match ID and status ("success").
    // Unversioned static documents never promise fresh server data.
    const stable = html.replace(/([,{]"?u"?:)\d{13}(?=,"?s"?:"success")/g, "$10");
    pages.set(path === "/" ? "index.html" : path.slice(1) + ".html", stable);
  }
} finally {
  if (server.exitCode === null && server.signalCode === null) server.kill();
  await stopped;
}

pages.set("404.html",
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta name="robots" content="noindex"><title>Page not found | Minutes</title><link rel="stylesheet" href="/product.css">' +
  '<main class="wrap"><h1>Page not found</h1><p>Check the address or visit the <a href="/overview/">Minutes overview</a>.</p></main></html>');
// A fresh directory prevents obsolete files from being carried into a release.
mkdirSync(target);
for (const path of assets) {
  mkdirSync(dirname(join(target, path)), { recursive: true });
  copyFileSync(join(client, path), join(target, path));
}
for (const [name, html] of pages) writeFileSync(join(target, name), html, { flag: "wx" });
console.log("Static build in .output/static with", pages.size, "documents and", assets.length, "public files.");
