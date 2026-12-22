import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
const context = { TextEncoder };
vm.runInNewContext(
  readFileSync(new URL("./capture-delivery.js", import.meta.url), "utf8"),
  context,
);
const C = context.MinutesCaptureDelivery;
const source = { tabId: 1, frameId: 2, documentId: "document-one" };
const report = (
  sequence,
  count = 1,
  sessionId = "meeting",
  generation = 2,
) => ({
  sequence,
  groups: count ? [{ sessionId, generation, count }] : [],
});
const allow = async () => true;
const plain = (value) => JSON.parse(JSON.stringify(value));
test("durable meeting projection preserves other documents and fences stale clears", () => {
  const record = {
    document: {
      id: "meeting",
      revision: 3,
      updatedAt: 0,
      captions: [{ text: "Yes. Yes." }],
    },
    internal: {},
  };
  const words = JSON.stringify(record.document.captions);
  C.updateRecord(record, source, report(1, 2), 10);
  C.updateRecord(record, { ...source, documentId: "second" }, report(1, 3), 11);
  assert.equal(record.document.captionDelivery.unconfirmedCount, 5);
  C.updateRecord(record, source, report(2, 0), 12);
  assert.equal(record.document.captionDelivery.unconfirmedCount, 3);
  C.updateRecord(record, source, report(1, 2), 13);
  assert.equal(record.document.captionDelivery.unconfirmedCount, 3);
  assert.throws(() => C.updateRecord(record, source, report(2, 1), 14));
  assert.equal(JSON.stringify(record.document.captions), words);
  assert.doesNotMatch(
    JSON.stringify(record.document),
    /document-one|frameId|documentId|sequence/,
  );
  assert.equal(C.updateRecord(record, source, report(2, 0), 15), false);
  record.internal.deliverySources.push({ frameId: "bad" });
  assert.throws(() => C.updateRecord(record, source, report(3, 0), 16));
});
test("durable receipt must commit before journal acknowledgement and exact retries finish it", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  let reject = true,
    commits = [];
  const durable = async (ids) => {
    commits.push(plain(ids));
    if (reject) throw new Error("encrypted receipt could not commit");
  };
  await assert.rejects(ledger.accept(source, report(1, 2), allow, durable));
  assert.equal(storage.writes, 0);
  assert.equal(ledger.summary(1, "meeting").state, "unavailable");
  reject = false;
  await ledger.accept(source, report(1, 2), allow, durable);
  reject = true;
  await assert.rejects(ledger.accept(source, report(2, 0), allow, durable));
  assert.equal(ledger.summary(1, "meeting").count, 2);
  reject = false;
  await ledger.accept(source, report(2, 0), allow, durable);
  assert.equal(ledger.summary(1, "meeting").state, "clear");
  assert.deepEqual(commits, [
    ["meeting"],
    ["meeting"],
    ["meeting"],
    ["meeting"],
  ]);
});
function area() {
  return {
    values: {},
    writes: 0,
    fail: false,
    afterCommit: false,
    readFailure: false,
    async get(key) {
      if (this.readFailure) throw new Error("read failed");
      return structuredClone({ [key]: this.values[key] });
    },
    async set(value) {
      this.writes++;
      if (this.fail) throw new Error("write failed");
      Object.assign(this.values, structuredClone(value));
      if (this.afterCommit) throw new Error("reply lost");
    },
  };
}
test("delivery reports contain only scoped counts with stable monotonic versions", () => {
  const describe = C.createReporter();
  assert.deepEqual(plain(describe([])), report(0, 0));
  const pending = {
    sessionId: "meeting",
    generation: 2,
    text: "Private text",
    rawSpeakerLabel: "Private name",
    sourceTurnId: "private-source",
  };
  assert.deepEqual(plain(describe([pending, pending])), report(1, 2));
  assert.deepEqual(
    plain(describe([pending, { ...pending, text: "Newer edit" }])),
    report(1, 2),
  );
  assert.doesNotMatch(
    JSON.stringify(describe([pending])),
    /Private|text|sourceTurnId|rawSpeaker/,
  );
  assert.deepEqual(plain(describe([])), report(3, 0));
});
test("exported recovery cleanup retains uncertainty without retaining or reporting speech", () => {
  const describe = C.createReporter();
  const observation = {
    sessionId: "meeting",
    generation: 2,
    text: "Private speech",
  };
  assert.deepEqual(plain(describe([observation])), report(1, 1));
  assert.deepEqual(
    plain(describe([], [{ sessionId: "meeting", generation: 2, count: 1 }])),
    report(1, 1),
  );
  assert.doesNotMatch(
    JSON.stringify(
      describe([], [{ sessionId: "meeting", generation: 2, count: 1 }]),
    ),
    /Private|text/,
  );
});
test("healthy frames and replacement documents cannot clear another frame's warning", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  await ledger.load();
  await ledger.accept(source, report(1, 2), allow);
  await ledger.accept(
    { ...source, frameId: 0, documentId: "top" },
    report(9, 0),
    allow,
  );
  await ledger.accept(
    { ...source, documentId: "replacement" },
    report(9, 0),
    allow,
  );
  await ledger.accept({ ...source, tabId: 2 }, report(1, 7, "other"), allow);
  assert.deepEqual(plain(ledger.summary(1, "meeting")), {
    state: "unconfirmed",
    count: 2,
  });
  assert.equal(ledger.summary(2, "other").count, 7);
  assert.equal(ledger.summary(2, "meeting").count, 0);
  assert.equal(ledger.summary(1, "new-meeting").count, 0);
  await ledger.accept(source, report(2, 0), allow);
  assert.equal(ledger.summary(1, "meeting").state, "clear");
});
test("late reports cannot undo newer delivery evidence before or after worker restart", async () => {
  const storage = area(),
    first = C.createLedger(storage);
  await first.accept(source, report(2, 3), allow);
  await first.accept(source, report(1, 0), allow);
  assert.equal(first.summary(1, "meeting").count, 3);
  const restarted = C.createLedger(storage);
  await restarted.load();
  assert.equal(restarted.summary(1, "meeting").count, 3);
  await restarted.accept(source, report(3, 0), allow);
  await restarted.accept(source, report(2, 3), allow);
  assert.equal(restarted.summary(1, "meeting").count, 0);
  const writes = storage.writes;
  await restarted.accept(source, report(3, 0), allow);
  assert.equal(storage.writes, writes);
  await assert.rejects(restarted.accept(source, report(3, 1), allow));
});

test("an initial clear report fences an older nonempty report even after worker restart", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  await ledger.accept(source, report(2, 0), allow);
  const restarted = C.createLedger(storage);
  await restarted.accept(source, report(1, 9), allow);
  assert.equal(restarted.summary(1, "meeting").state, "clear");
});
test("failed journal writes cannot clear warning; committed lost replies need exact read-back", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  await ledger.accept(source, report(1, 4), allow);
  storage.fail = true;
  await assert.rejects(ledger.accept(source, report(2, 0), allow));
  assert.equal(ledger.summary(1, "meeting").count, 4);
  assert.equal(ledger.summary(1, "meeting").state, "unavailable");
  storage.fail = false;
  storage.afterCommit = true;
  await ledger.accept(source, report(2, 0), allow);
  assert.equal(ledger.summary(1, "meeting").state, "clear");
});

test("a first-report write failure exposes unknown status without claiming speech was saved", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  await ledger.load();
  storage.fail = true;
  await assert.rejects(ledger.accept(source, report(1, 1), allow));
  assert.equal(ledger.summary(1, "meeting").state, "unavailable");
  assert.equal(ledger.summary(2, "other").state, "clear");
  storage.fail = false;
  await ledger.accept(source, report(1, 1), allow);
  assert.equal(ledger.summary(1, "meeting").state, "unconfirmed");
});

test("Chrome storage object-key ordering cannot reject a verified status write or exact retry", async () => {
  const storage = area();
  const get = storage.get.bind(storage);
  storage.get = async (key) =>
    JSON.parse(
      JSON.stringify(await get(key), (_name, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((name) => [name, value[name]]),
            )
          : value,
      ),
    );
  const ledger = C.createLedger(storage);
  await ledger.accept(source, report(1, 2), allow);
  const restarted = C.createLedger(storage);
  await restarted.load();
  await restarted.accept(source, report(1, 2), allow);
  assert.equal(storage.writes, 1);
  assert.equal(restarted.summary(1, "meeting").count, 2);
});
test("malformed, foreign and oversized reports cause no writes or implicit repair", async () => {
  const storage = area(),
    ledger = C.createLedger(storage);
  for (const invalid of [
    null,
    { ...report(1), speech: "private" },
    report(-1),
    {
      sequence: 1,
      groups: [{ sessionId: "meeting", generation: 2, count: NaN }],
    },
    report(1, -3),
    report(1, 1, "meeting", 0),
    {
      sequence: 1,
      groups: Array.from({ length: 129 }, (_, index) => ({
        sessionId: `m${index}`,
        generation: 1,
        count: 1,
      })),
    },
    { sequence: 1, groups: [...report(1).groups, ...report(1).groups] },
  ])
    await assert.rejects(ledger.accept(source, invalid, allow));
  await assert.rejects(
    ledger.accept({ ...source, documentId: "" }, report(1), allow),
  );
  await assert.rejects(ledger.accept(source, report(1), async () => false));
  assert.equal(storage.writes, 0);
  storage.values[C.KEY] = { version: 99, entries: [] };
  await assert.rejects(ledger.load());
  assert.equal(ledger.summary(1, "meeting").state, "unavailable");
  assert.equal(storage.values[C.KEY].version, 99);
});
