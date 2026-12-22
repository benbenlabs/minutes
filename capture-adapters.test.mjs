import assert from "node:assert/strict";
import test from "node:test";
import "./capture-channel.js";
import "./capture-delivery.js";
import "./session.js";

const C = globalThis.MinutesCaptureChannel;
const S = globalThis.MinutesSession;
const identity = { sessionId: "synthetic-one", generation: 1 };
const enabled = { captureStatus: "capturing", captureAllowed: true };
const source = C.createAdapter({
  platform: "synthetic",
  detect: ({ connected }) => ({
    present: connected,
    captionControlState: connected ? "on" : "off",
  }),
  readRows: (rows) =>
    rows.map(({ row, label, words, final }) => ({
      row,
      rawSpeakerLabel: label,
      text: words,
      final,
    })),
  replaced: (a, b) => !b.startsWith(a),
  slides: () => false,
});

test("a synthetic source shares capture, correction and session boundaries without a Teams page", () => {
  const doc = S.createDocument({
    id: identity.sessionId,
    title: "Demo",
    now: 10,
  });
  const rows = new Map();
  const ingest = (row, words, final = false) => {
    const [item] = source.readRows([{ row, words, label: "Artist", final }]);
    const event = source.classify(rows.get(row), item);
    if (event === "duplicate") return event;
    S.applyObservation(doc, {
      sourceTurnId: row,
      rawSpeakerLabel: item.rawSpeakerLabel,
      text: item.text,
      at: 10,
      updatedAt: 12,
    });
    rows.set(row, {
      sent: true,
      rawSpeakerLabel: item.rawSpeakerLabel,
      lastText: item.text,
    });
    return event;
  };
  assert.equal(source.detect({ connected: true }).present, true);
  assert.equal(source.slides("presentation"), false);
  assert.equal(ingest("one", "Art"), "new");
  assert.equal(ingest("one", "Art is"), "partial");
  assert.equal(ingest("one", "Art is fun.", true), "final");
  assert.equal(ingest("one", "Art is fun.", true), "duplicate");
  assert.equal(ingest("two", "Art is fun.", true), "new");
  assert.deepEqual(
    doc.captions.map((item) => item.text),
    ["Art is fun.", "Art is fun."],
  );
  assert.equal(
    source.transition(identity, { ...identity, generation: 2 })
      .generationChanged,
    true,
  );
  assert.equal(
    source.transition(identity, { ...identity, sessionId: "two" })
      .sessionChanged,
    true,
  );
});

test("shared consent, pause, lock and source election are independent gates", () => {
  for (const adapter of [source, C.teams(S)]) {
    assert.equal(
      adapter.authorized(identity, enabled, true, false, false),
      true,
    );
    for (const state of [
      { ...enabled, captureAllowed: false },
      { ...enabled, captureStatus: "paused" },
      { ...enabled, captureStatus: "ended" },
    ])
      assert.equal(
        adapter.authorized(identity, state, true, false, false),
        false,
      );
    for (const [elected, locked, invalid] of [
      [false, false, false],
      [true, true, false],
      [true, false, true],
    ])
      assert.equal(
        adapter.authorized(identity, enabled, elected, locked, invalid),
        false,
      );
    assert.equal(adapter.authorized(null, enabled, true, false, false), false);
    assert.equal(
      adapter.issue(false, new Error("Synthetic text")),
      "invalidated",
    );
    assert.equal(adapter.issue(true, new Error("Synthetic text")), "retrying");
  }
  assert.equal(
    C.teams(S).detect({ callControlCount: 1 }).captionControlState,
    "off",
  );
  assert.equal(
    C.teams(S).detect({ captionTextCount: 1 }).captionControlState,
    "on",
  );
  assert.throws(
    () => C.createAdapter({ platform: "unknown" }),
    /Invalid capture source/,
  );
});

test("health and recovery count delayed observations without disclosing words", () => {
  const pending = new Map([["a", { ...identity, text: "synthetic", at: 200 }]]);
  const retained = new Map([
    ["b", { ...identity, generation: 2, text: "synthetic" }],
  ]);
  const reporter = globalThis.MinutesCaptureDelivery.createReporter();
  assert.deepEqual(source.health(5000, 2700, pending, 41, 2, 4800), {
    queued: 1,
    age: 4800,
    lag: 300,
    ack: 41,
    retries: 2,
    full: true,
    blockedMs: 200,
  });
  const report = (now) =>
    source.recovery(reporter, pending, retained, new Map(), now, 1000);
  assert.deepEqual(report(1199).groups, [
    { ...identity, generation: 2, count: 1 },
  ]);
  assert.deepEqual(report(1200).groups, [
    { ...identity, count: 1 },
    { ...identity, generation: 2, count: 1 },
  ]);
});
