import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installationReturn } from "../src/lib/installation.ts";

const resolve = (route) => installationReturn(new URL(route, "https://example.invalid"));
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("home-screen help leaves ordinary companion and Android links alone", () => {
  for (const url of [
    "/", "/#write", "/?install=1", "/?platform=iOS", "/?install=1&platform=android",
    "/?install=0&platform=ios", "/?install=TRUE&platform=ios",
    "/?install=0&install=1&platform=ios", "/?platform=ios#?install=1",
  ]) assert.equal(resolve(url), null, url);
});

test("the iOS help link returns to the same document without its two control parameters", () => {
  for (const path of ["/", "/privacy", "/support", "/changelog", "/known-issues"]) {
    assert.equal(resolve(path + "?install=1&platform=ios"), path);
    assert.equal(resolve(path + "?platform=IOS&install=true&tag=a&tag=b"), path + "?tag=a&tag=b");
    assert.equal(resolve(path + "?a=1&install=true&platform=iOS&install=0#section"), path + "?a=1#section");
    const value = resolve(path + "?install=1&platform=ios&ref=%3Ccaption%3E");
    assert.equal(value, path + "?ref=%3Ccaption%3E");
    assert.equal(new URL(value, "https://example.invalid").origin, "https://example.invalid");
  }
});

test("assets, other origins encoded as paths, unknown routes and ordinary static pages stay outside tutorial handling", () => {
  for (const path of ["/assets/test.js", "/absent", "/app/manifest.json", "/guide/", "//other.invalid/", "/api/x"]) {
    const url = new URL("https://example.invalid" + path + "?install=1&platform=ios");
    assert.equal(installationReturn(url), null, path);
  }
});

test("the two public manifest URLs have identical contents, origin scope, shortcut and product icon", () => {
  const primary = read("public/app/manifest.webmanifest");
  assert.equal(primary, read("public/app/manifest.json"));
  const m = JSON.parse(primary);
  assert.equal(m.name, "Minutes");
  assert.equal(m.short_name, "Minutes");
  assert.equal(m.display, "standalone");
  assert.deepEqual([m.start_url, m.scope, m.id], ["/", "/", "/"]);
  assert.deepEqual([m.background_color, m.theme_color], ["#000000", "#000000"]);
  assert.deepEqual(m.shortcuts, [{ name: "Write a note", url: "/#write" }]);
  assert.deepEqual(m.icons, [{ src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }]);
  const png = readFileSync(new URL("../public/apple-touch-icon.png", import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [180, 180]);
});

test("the review routes use intrinsic metadata and a separate installation guide", () => {
  const root = read("src/routes/__root.tsx");
  for (const text of ["Minutes by Benben Labs", "apple-touch-icon", "theme-color", "og:title",
    "og:description", "/app/manifest.webmanifest", "apple-mobile-web-app-status-bar-style", "twitter:card"]) {
    assert.ok(root.includes(text), text);
  }
  for (const name of ["top-bar", "extension-intro"]) {
    const page = read("src/components/minutes/" + name + ".tsx");
    assert.match(page, /href="\/download\/"/);
    assert.doesNotMatch(page, /minutes-chrome\.zip/i);
  }
  const vite = read("vite.config.ts");
  assert.match(vite,/frame-ancestors 'none'/);
  assert.match(vite,/"X-Frame-Options": "DENY"/);
  assert.doesNotMatch(vite + root, /VITE_PUBLIC_HOSTNAME|x:creator|virtual:.*identity/i);
  assert.match(read('src/client.tsx'), /\/app\/install\.css/);
  assert.doesNotMatch(read("public/app/install.css"), /@import|url\s*\(/i);
});
test("speaker labels keep their established color, initials and fallback", async () => {
  const {speakerToken,speakerTextClass,speakerDotClass,initials}=await import("../src/lib/speaker-color.ts");
  for(const [name,token,short] of [["","spk-0","?"],["Ada Lovelace","spk-5","AL"],["Jo","spk-5","JO"],[" A B C ","spk-4","AC"]]){
    assert.equal(speakerToken(name),token);
    assert.equal(speakerTextClass(name),"text-"+token);
    assert.equal(speakerDotClass(name),"bg-"+token);
    assert.equal(initials(name),short);
  }
});
