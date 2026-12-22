import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createIndexedDbWriteCoordinator } from "../src/lib/indexeddb-write-coordinator.ts";
import { ReviewWriteConflict } from "../src/lib/review-write-conflict.ts";
import { createLegacyReviewStorage, legacyReviewBackupKey } from "../src/lib/indexeddb-storage.ts";
import { LEGACY_REVIEW_LIBRARY as key } from "../src/lib/review-format-migration.ts";
import { createTranscriptDocument } from "../src/lib/caption-types.ts";
import { serializeReviewLibrary } from "../src/lib/review-library.ts";
import { buildTeamsConsoleScript, buildBookmarklet } from "../src/lib/teams-injector.ts";

test("writes are ordered, identical writes join, and an undo remains an actual write", async () => {
  const calls = [];
  const writer = createIndexedDbWriteCoordinator(
    async (name, text) => {
      calls.push(text);
    },
    { now: () => 82 },
  );
  writer.markDurable(key, "A");
  const changes = [];
  writer.subscribe(() => {
    throw Error("subscriber");
  });
  const stop = writer.subscribe(() => changes.push(writer.getSnapshot().state));
  const first = writer.write(key, "B");
  const duplicate = writer.write(key, "B");
  const confirmation = writer.confirm(key, "B");
  assert.equal(writer.isSettled(key, "A"), false);
  const undo = writer.write(key, "A");
  assert.equal(writer.getSnapshot().state, "saving");
  assert.deepEqual(await Promise.all([first, duplicate, confirmation, undo]), Array(4).fill(true));
  assert.deepEqual(calls, ["B", "A"]);
  assert.equal(await writer.confirm(key, "B"), false);
  assert.equal(await writer.write(key, "A"), true);
  assert.equal(writer.getSnapshot().lastSavedAt, 82);
  stop();
  assert.equal(changes[0], "saving");
  assert.equal(changes.at(-1), "saved");
  assert.equal(await writer.write(key, null), true);
  assert.equal(await writer.confirm(key, null), true);
  assert.deepEqual(calls, ["B", "A", null]);
});

test("retry retains the newest failed edit and never retries a cross-tab conflict", async () => {
  const attempts = [];
  const delays = [];
  let offline = true;
  const writer = createIndexedDbWriteCoordinator(
    async (_, value) => {
      attempts.push(value);
      if (offline) throw Error("Temporary failure");
      if (value === "changed") throw new ReviewWriteConflict();
    },
    {
      wait: async (ms) => {
        delays.push(ms);
      },
    },
  );
  assert.equal(await writer.write(key, "draft"), false);
  assert.deepEqual(delays.filter(Boolean), [40, 160]);
  assert.equal(writer.getSnapshot().state, "error");
  assert.equal(writer.getSnapshot().lastSavedAt, null);
  assert.equal(await writer.write(key, "revised"), false);
  offline = false;
  assert.equal(await writer.retry(), true);
  assert.equal(attempts.at(-1), "revised");
  assert.equal(writer.getSnapshot().state, "saved");
  attempts.length = 0;
  const conflict = writer.write(key, "changed");
  const queued = writer.write(key, "blocked");
  assert.deepEqual(await Promise.all([conflict, queued]), [false, false]);
  assert.equal(await writer.retry(), false);
  assert.equal(await writer.write(key, "later"), false);
  assert.equal(await writer.confirm(key, "revised"), false);
  assert.equal(writer.hasConflict(key), true);
  assert.equal(writer.getSnapshot().state, "conflict");
  assert.deepEqual(attempts, ["changed"]);
});

function setup(initial) {
  const saved = new Map([[key, initial]]);
  const commits = [];
  const records = {
    async read(keys) {
      return new Map(keys.map((id) => [id, saved.get(id)]));
    },
    async commit(expected, changes) {
      for (const [id, text] of expected) {
        if (saved.get(id) !== text) throw new ReviewWriteConflict();
      }
      for (const id of changes.keys()) assert.ok(expected.has(id));
      commits.push(changes);
      for (const [id, text] of changes) saved.set(id, text);
    },
  };
  return { saved, commits, open: () => createLegacyReviewStorage(records, { retryDelays: [0] }) };
}

function library(title = "Synthetic notes") {
  return {
    document: createTranscriptDocument({ title, id: "sample", now: 10 }),
    archives: [],
    importWarnings: [],
  };
}

test("v2 loads without writes and preserves exact prior bytes on the first edit", async () => {
  const state = library();
  state.archives.push(state.document, state.document);
  const original = JSON.stringify({ version: 2, state }, null, 2);
  const { saved, commits, open } = setup(original);
  const { storage, saveHealth } = open();
  const loaded = JSON.parse(await storage.getItem(key));
  assert.equal(loaded.version, 3);
  assert.equal(new Set(loaded.state.archives.map((row) => row.key)).size, 2);
  await storage.setItem(key, serializeReviewLibrary(loaded.state));
  assert.equal(commits.length, 0);
  loaded.state.document.title = "First edit";
  await storage.setItem(key, serializeReviewLibrary(loaded.state));
  assert.equal(await saveHealth.confirmLibrary(loaded.state), true);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].get(legacyReviewBackupKey(key)), original);
  assert.equal(saved.get(key), serializeReviewLibrary(loaded.state));
});

test("legacy reads fail closed, and neither a missing record nor a failed read implies a write", async () => {
  const { commits, saved, open } = setup("unreadable");
  const { storage, loadHealth } = open();
  const edit = serializeReviewLibrary(library());
  await storage.setItem(key, edit);
  await assert.rejects(storage.getItem(key));
  assert.equal(loadHealth.getSnapshot().state, "error");
  await storage.setItem(key, edit);
  await storage.removeItem(key);
  assert.equal(saved.get(key), "unreadable");
  saved.delete(key);
  assert.equal(await storage.getItem(key), null);
  const placeholder = library();
  placeholder.document = createTranscriptDocument({
    title: "Minutes · transcript review",
    id: "meeting-empty",
    now: 0,
  });
  await storage.setItem(key, serializeReviewLibrary(placeholder));
  assert.equal(commits.length, 0);
  await storage.setItem(key, edit);
  assert.equal(saved.get(key), edit);
});

test("different backup bytes and stale edits cannot overwrite existing data", async () => {
  const original = JSON.stringify({ version: 2, state: library() });
  const { saved, commits, open } = setup(original);
  const backup = legacyReviewBackupKey(key);
  saved.set(backup, "other original");
  const edit = serializeReviewLibrary(library("New"));
  const first = open();
  await first.storage.getItem(key);
  await first.storage.setItem(key, edit);
  assert.equal(commits.length, 0);
  assert.equal(saved.get(backup), "other original");
  assert.equal(saved.get(key), original);
  saved.set(backup, original);
  const second = open();
  const stale = open();
  await Promise.all([second.storage.getItem(key), stale.storage.getItem(key)]);
  await second.storage.setItem(key, edit);
  await stale.storage.removeItem(key);
  assert.equal(stale.saveHealth.getSnapshot().state, "conflict");
  await assert.rejects(stale.storage.getItem(key), ReviewWriteConflict);
  assert.equal(saved.get(key), edit);
});

test("console script requires top-level Teams HTTPS and permission before inspecting the document", () => {
  const script = buildTeamsConsoleScript();
  assert.equal(decodeURIComponent(buildBookmarklet().slice("javascript:".length)), script);
  for (const [hostname, protocol, nested, requests] of [
    ["teams.microsoft.com.attacker.invalid", "https:", false, 0],
    ["badteams.microsoft.com", "https:", false, 0],
    ["a.teams.live.com", "https:", false, 0],
    ["teams.microsoft.com", "http:", false, 0],
    ["teams.microsoft.com", "https:", true, 0],
    ["teams.live.com", "https:", false, 1],
    ["meet.teams.cloud.microsoft", "https:", false, 1],
    ["teams.microsoft.com", "https:", false, 1],
  ]) {
    let prompts = 0;
    const window = {
      confirm() {
        prompts++;
        return false;
      },
    };
    window.top = nested ? {} : window;
    runInNewContext(script, { window, location: { hostname, protocol } });
    assert.equal(prompts, requests, hostname);
  }
});

test("authorized Teams capture handles revisions, frame isolation, pause, end and local export", async () => {
  const controls = [];
  const answers = [true, false, true, true, true];
  let mutation;
  let pulse;
  let markdown;
  let exported;
  let download;
  let attached = false;
  class MutationObserver {
    constructor(callback) {
      mutation = callback;
    }
    observe() {
      attached = true;
    }
    disconnect() {
      attached = false;
    }
  }
  function make(tag) {
    const element = {
      style: {},
      append() {},
      setAttribute() {},
      attachShadow: () => make("shadow"),
      replaceChildren() {},
      addEventListener(event, callback) {
        this[event] = callback;
      },
      click() {
        download = this.download;
      },
    };
    if (tag === "button") controls.push(element);
    return element;
  }
  function turn(text, id = "item-7") {
    return {
      text,
      getAttribute: (attr) => (attr === "data-item-id" ? id : null),
      querySelector(selector) {
        return { innerText: selector.includes("author") ? "Example" : this.text };
      },
    };
  }
  const topRows = [turn("First")];
  function page(rows, children = []) {
    return {
      documentElement: make("html"),
      title: "Synthetic Teams",
      createElement: make,
      getElementById: () => null,
      querySelectorAll(selector) {
        if (selector === "iframe") return children;
        return selector.includes("closed-caption-item") ? rows : [];
      },
    };
  }
  const document = page(topRows, [
    { contentDocument: page([turn("In frame")]) },
    {
      get contentDocument() {
        throw Error("No access");
      },
    },
    { hidden: true, contentDocument: page([turn("Hidden")]) },
  ]);
  const window = {
    confirm: () => answers.shift(),
    setTimeout() {},
    clearTimeout() {},
    setInterval(fn) {
      pulse = fn;
      return 1;
    },
    clearInterval() {
      pulse = undefined;
    },
  };
  window.top = window;
  const context = {
    window,
    document,
    MutationObserver,
    Blob,
    location: { hostname: "teams.microsoft.com", protocol: "https:" },
    URL: {
      createObjectURL(file) {
        exported = file;
        return "blob:synthetic";
      },
    },
    navigator: {
      clipboard: {
        async writeText(value) {
          markdown = value;
        },
      },
    },
  };
  runInNewContext(buildTeamsConsoleScript(), context);
  assert.equal(context.MinutesSession, undefined);
  assert.equal(attached, true);
  const [pause, copy, save, end] = controls;
  topRows[0].text = "First completed";
  topRows.push(turn("First completed", "item-8"));
  const stale = pulse;
  pulse();
  topRows[0].text = "First";
  pulse();
  topRows[0].text = "First completed";
  pulse();
  topRows[0].text = "Next item";
  mutation();
  topRows[0].text = "Next item before pause";
  pause.click();
  assert.equal(attached, false);
  assert.equal(pulse, undefined);
  topRows[0].text = "Part";
  topRows.push(turn("Paused", "item-9"));
  stale();
  pause.click();
  assert.equal(pulse, undefined);
  topRows.pop();
  // Resume on a different row. No early copy of the last caption remains in the DOM.
  topRows[0] = turn("New after resume", "item-11");
  pause.click();
  assert.equal(attached, true);
  topRows[0].text = "Approved";
  mutation();
  pause.click();
  // Reusing a stable platform key after an interruption cannot erase earlier speech.
  topRows[0].text = "Next agenda item";
  pause.click();
  pause.click();
  pause.click();
  pulse();
  topRows[0].text = "Schedule the interview";
  mutation();
  assert.equal(answers.length, 0);
  const replaced = topRows.shift();
  mutation();
  topRows.unshift(turn("Schedule the interview", "item-11"));
  mutation();
  replaced.text = "An independent turn";
  topRows.push(replaced);
  mutation();
  topRows[0].text = "Last";
  end.click();
  assert.equal(pulse, undefined);
  assert.equal(attached, false);
  topRows.push(turn("Ended", "item-10"));
  stale();
  await copy.click();
  assert.match(markdown, /First completed/);
  save.click();
  assert.equal(download, "minutes-console-transcript.json");
  const result = JSON.parse(await exported.text());
  assert.equal(result.captureStatus, "ended");
  assert.deepEqual(
    result.captions.map((row) => row.text),
    [
      "First completed",
      "In frame",
      "First completed",
      "Next item before pause",
      "New after resume",
      "Approved",
      "Next agenda item",
      "Schedule the interview",
      "An independent turn",
      "Last",
    ],
  );
  assert.equal(new Set(result.captions.map((row) => row.sourceTurnId)).size, 10);
});
