import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Run against the completed static build. A reader without JavaScript must get
// the article and working destinations, even before the router starts.
const pages = {
  support: "Support",
  privacy: "Privacy",
  "known-issues": "Known issues",
  changelog: "Changelog",
};

function readPage(slug) {
  const path = new URL("../.output/static/" + slug + ".html", import.meta.url);
  const html = readFileSync(path, "utf8");
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
  assert.ok(main, "No static content for " + slug);
  const links = [...main.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map((match) => match[1]);
  return {
    head: html.split("</head>")[0],
    anchors: [...main.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]),
    text: main.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "),
    hasLink(href) {
      assert.ok(links.includes(href), slug + " lacks a link to " + href);
    },
  };
}

for (const [slug, topic] of Object.entries(pages)) {
  test(slug + " identifies the article and links back to Minutes, help and licenses", () => {
    const page = readPage(slug);
    assert.match(page.head, new RegExp("<title>" + topic + "[^<]*Minutes by Benben Labs</title>"));
    assert.match(page.head, /<meta\b(?=[^>]*name="description")(?=[^>]*content="[^"]+")[^>]*>/);
    page.hasLink("/");
    for (const other of Object.keys(pages)) {
      if (other !== slug) page.hasLink("/" + other);
    }
    page.hasLink("/licenses/");
    page.hasLink("/licenses/license.txt");
    page.hasLink("/licenses/notice.txt");
    page.hasLink("/licenses/third-party.txt");
  });
}

test("support distinguishes private reports and gives an incomplete save procedure", () => {
  const page = readPage("support");
  page.hasLink("mailto:minutes@benbenlabs.com");
  page.hasLink("https://github.com/benbenlabs/minutes/issues/new/choose");
  page.hasLink("https://github.com/benbenlabs/minutes/security/advisories/new");
  page.hasLink("/guide/#t13");
  for (const id of ["extension", "incomplete-save"]) assert.ok(page.anchors.includes(id), id);
  for (const topic of ["t16", "t17", "t22", "t39", "t40"]) page.hasLink("/guide/#" + topic);
  assert.match(page.text, /Google Meet and Zoom/);
  assert.match(page.text, /Backup all/);
  assert.match(page.text, /Resume verified copy/);
  assert.match(page.text, /Pause all.*Save pending JSON/);
  assert.match(page.text, /fictional/i);
  assert.match(page.text, /private/i);
});

test("privacy explains provider transfers and how to stop them", () => {
  const { text } = readPage("privacy");
  for (const detail of [
    "separate vaults", "IP address", "OpenAI", "Gemini", "OpenRouter",
    "tab audio", "Stop AI audio", "Stop sharing", "Disconnect", "recovery key",
    "vocabulary", "video", "unencrypted", "side panel", "images",
    "advertising", "credit decisions",
  ]) assert.ok(text.includes(detail), detail);
});

test("the candidate describes both waived checks and retains the earlier results", () => {
  for (const slug of ["changelog", "known-issues"]) {
    const { text } = readPage(slug);
    assert.match(text, /3\.0\.1/);
    assert.match(text, /waived/i);
    assert.match(text, /timer/i);
    assert.match(text, /recovery/i);
    assert.match(text, /remain open/i);
  }
  const issues = readPage("known-issues");
  assert.match(issues.text, /70\.72%/);
  assert.match(issues.text, /3,815\.86 MiB/);
  assert.match(issues.text, /separate profile/);
  issues.hasLink("/guide/#t39");
  issues.hasLink("/guide/#t40");
  assert.match(issues.text, /32 MiB/);
  assert.match(issues.text, /\.mnproject/);
  assert.match(issues.text, /\b2 MiB/);
  const changes = readPage("changelog");
  assert.match(changes.text, /3\.0\.0/);
  for (const version of ["2.10.0", "2.6.0", "2.0.0", "1.0.2"]) {
    assert.ok(changes.text.includes(version), version);
  }
  assert.match(changes.text, /Google Meet and Zoom/);
  changes.hasLink("/download/");
});
