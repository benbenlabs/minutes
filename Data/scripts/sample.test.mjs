import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_ATTENDEES, DEMO_TITLE } from "../src/lib/demo-meeting.ts";
import { createDemoPlayer } from "../src/lib/demo-player.ts";

test("the sample plays four parts and completes one partial caption in place", () => {
  const names = DEMO_ATTENDEES.map((person) => person.name);
  assert.equal(names.length, 4);
  assert.equal(new Set(names).size, 4);
  assert.ok(DEMO_ATTENDEES.every(({ name, role }) => name.trim() && role.trim()));
  assert.match(DEMO_TITLE, /sample standup.*fictional/i);

  const document = { id: "sample", captions: [] };
  const writes = [];
  const state = {
    hydrated: true,
    document,
    startSession({ source, title, attendees }) {
      assert.equal(source, "demo");
      assert.equal(title, DEMO_TITLE);
      assert.deepEqual(attendees, DEMO_ATTENDEES);
      this.source = source;
      document.captureStatus = "capturing";
    },
    upsertCaption(turn) {
      writes.push(turn);
      const old = document.captions.findIndex((c) => c.sourceTurnId === turn.sourceTurnId);
      if (old === -1) document.captions.push(turn);
      else document.captions[old] = turn;
    },
    setStatus(status) {
      document.captureStatus = status;
    },
  };

  let clock = 0;
  const queue = [];
  const player = createDemoPlayer({
    store: { getState: () => state },
    schedule: (callback, delay) => queue.push({ callback, delay }),
    cancel: () => {},
    now: () => clock,
  });
  player.startDemo();
  for (const ms of [500, 1600, 1400, 1500, 1700, 1500, 1800, 1600, 1200, 1700, 1400, 1500, 900]) {
    assert.equal(queue.length, 1);
    const { callback, delay } = queue.shift();
    assert.equal(delay, ms);
    clock += delay;
    callback();
  }
  assert.equal(queue.length, 0);
  assert.equal(player.getSnapshot(), "idle");
  assert.equal(document.captureStatus, "ended");
  assert.deepEqual(
    writes.map((turn) => names.indexOf(turn.rawSpeakerLabel)),
    [1, 0, 0, 2, 3, 1, 0, 2, 3, 1, 0, 3, 1],
  );
  assert.equal(document.captions.length, 12);
  const [, partial, complete] = writes;
  assert.equal(complete.sourceTurnId, partial.sourceTurnId);
  assert.equal(complete.at, partial.at);
  assert.ok(complete.updatedAt > partial.updatedAt);
  assert.ok(complete.text.startsWith(partial.text) && complete.text !== partial.text);
  assert.equal(document.captions[1].text, complete.text);
  assert.ok(document.captions.every(({ text }) => text.trim()));
});
