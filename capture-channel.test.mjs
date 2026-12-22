import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const context = { TextEncoder, setTimeout, clearTimeout };
vm.runInNewContext(
  readFileSync(new URL("./capture-channel.js", import.meta.url), "utf8"),
  context,
);
const C = context.MinutesCaptureChannel;
const worker = {
  id: "synthetic",
  url: "chrome-extension://synthetic/background.js",
};
const sender = {
  id: "synthetic",
  tab: { id: 8 },
  frameId: 3,
  documentId: "browser-document-a",
};
const id = "d3e92026-bf79-43f8-9fb3-92d453c690c2";
const metadata = { type: C.READY, version: 2, requestId: id };
const body = {
  type: "capture:observation",
  version: 2,
  text: "Yes. Yes.",
  rawSpeakerLabel: "Synthetic room",
  sessionId: "synthetic-meeting",
  sourceTurnId: "same-original-id",
  at: 4,
};
const packet = (payload = body) => ({
  type: C.PAYLOAD,
  version: 2,
  requestId: id,
  payload: JSON.stringify(payload),
});
function paired(
  dispatch = async (payload) => ({
    ok: true,
    revision: 3,
    data: { count: payload.text ? 1 : 0 },
  }),
) {
  const shared = [],
    pulls = [];
  let client;
  const receive = C.createReceiver({
    trusted: (value) => value === sender,
    pull: async (tabId, message, target) => {
      pulls.push({ tabId, message, target });
      let response;
      client.receive(message, worker, (value) => {
        response = value;
      });
      return response;
    },
    dispatch,
  });
  client = C.createClient({
    id: () => id,
    trusted: (value) => C.isWorkerSender(value, "synthetic"),
    send: (message) => {
      shared.push(message);
      return receive(message, sender);
    },
  });
  return { client, receive, shared, pulls };
}
test("capture body uses an exact tab/frame/document reply and the shared bus carries only an opaque ID", async () => {
  const p = paired();
  assert.equal((await p.client.request(body)).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(p.shared)), [metadata]);
  assert.deepEqual(JSON.parse(JSON.stringify(p.pulls)), [
    {
      tabId: 8,
      message: { type: C.PULL, version: 2, requestId: id },
      target: { frameId: 3, documentId: "browser-document-a" },
    },
  ]);
  assert.ok(!JSON.stringify(p.shared).includes(body.text));
  assert.ok(!JSON.stringify(p.shared).includes(body.sessionId));
  p.client.close();
});
test("one-time body retrieval is not a save acknowledgement and retains the submitted snapshot", async () => {
  let release, submitted;
  const commit = new Promise((resolve) => {
    release = resolve;
  });
  const p = paired(async (payload) => {
    submitted = payload;
    await commit;
    return { ok: true, revision: 4 };
  });
  const source = structuredClone(body);
  let settled = false;
  const response = p.client.request(source).then((value) => {
    settled = true;
    return value;
  });
  source.text = "Later correction";
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(submitted.text, body.text);
  assert.equal(settled, false);
  let repeated;
  p.client.receive(
    { type: C.PULL, version: 2, requestId: id },
    worker,
    (value) => {
      repeated = value;
    },
  );
  assert.equal(repeated.code, "capture-request-unavailable");
  release();
  assert.equal((await response).revision, 4);
  assert.equal(p.shared.length, 1);
  p.client.close();
});
test("only worker senders may pull, with strict bounded metadata and single-use request IDs", async () => {
  const p = paired();
  for (const foreign of [
    {},
    { id: "foreign" },
    { ...worker, tab: { id: 1 } },
    { ...worker, documentId: "page" },
    { ...worker, url: "chrome-extension://synthetic/panel.html" },
    { ...worker, origin: "https://teams.microsoft.com" },
  ])
    assert.equal(C.isWorkerSender(foreign, "synthetic"), false);
  assert.equal(C.isWorkerSender({ id: "synthetic" }, "synthetic"), true);
  for (const wrong of [
    { ...metadata, requestId: [id] },
    { ...metadata, requestId: "x" },
    { ...metadata, version: 1 },
    { ...metadata, text: "Do not distribute" },
  ])
    assert.equal(C.validMetadata(wrong, C.READY), false);
  let called = false;
  p.client.receive(
    { type: C.PULL, version: 2, requestId: id },
    { ...worker, documentId: "panel" },
    () => {
      called = true;
    },
  );
  assert.equal(called, false);
  assert.equal((await p.client.request(body)).ok, true);
  await assert.rejects(p.receive(metadata, sender), {
    code: "capture-request-unconfirmed",
  });
  p.client.close();
});
test("unidentified documents, untrusted senders and malformed envelopes never trigger a pull", async () => {
  let pulls = 0;
  const receive = C.createReceiver({
    trusted: (value) => value.id === "synthetic",
    pull: () => {
      pulls++;
    },
    dispatch() {},
  });
  for (const invalid of [
    { ...sender, id: "foreign" },
    { ...sender, documentId: null },
    { ...sender, frameId: undefined },
    { ...sender, frameId: -1 },
  ])
    await assert.rejects(receive(metadata, invalid), {
      code: "untrusted-sender",
    });
  await assert.rejects(receive({ ...metadata, caption: body.text }, sender), {
    code: "invalid-message",
  });
  assert.equal(pulls, 0);
});
test("mismatched, oversized UTF-8, malformed and extra-field payload replies cannot enter the router", async () => {
  let mutations = 0;
  for (const result of [
    null,
    { ...packet(), requestId: crypto.randomUUID() },
    { ...packet(), version: 1 },
    { ...packet(), extra: true },
    { ...packet(), payload: "é".repeat(C.MAX_BYTES / 2 + 1) },
    { ...packet(), payload: "not JSON" },
  ]) {
    const receive = C.createReceiver({
      trusted: () => true,
      pull: async () => result,
      dispatch: () => {
        mutations++;
      },
    });
    await assert.rejects(receive(metadata, sender));
  }
  assert.equal(mutations, 0);
});
test("duplicate ready messages cannot retrieve or commit an in-flight body twice", async () => {
  let release,
    pulls = 0,
    writes = 0;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const receive = C.createReceiver({
    trusted: () => true,
    pull: () => {
      pulls++;
      return held;
    },
    dispatch: () => {
      writes++;
      return { ok: true };
    },
  });
  const first = receive(metadata, sender);
  await assert.rejects(receive(metadata, sender), {
    code: "capture-request-unconfirmed",
  });
  release(packet());
  assert.equal((await first).ok, true);
  assert.equal(pulls, 1);
  assert.equal(writes, 1);
});
test("pull timeout discards a late reply without dispatch and releases its pending slot", async () => {
  let expire,
    release,
    writes = 0;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const receive = C.createReceiver({
    trusted: () => true,
    pull: () => held,
    dispatch: () => {
      writes++;
    },
    schedule: (callback) => {
      expire = callback;
    },
    cancel() {},
  });
  const first = assert.rejects(receive(metadata, sender), {
    code: "capture-request-unconfirmed",
  });
  expire();
  await first;
  release(packet());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 0);
});
test("lost save replies time out without retries, and closing the channel leaves owner evidence unchanged", async () => {
  let expire,
    sends = 0;
  const original = structuredClone(body);
  const client = C.createClient({
    id: () => id,
    trusted: () => true,
    send: () => {
      sends++;
      return new Promise(() => {});
    },
    schedule: (callback) => {
      expire = callback;
    },
    cancel() {},
  });
  const first = assert.rejects(client.request(body), {
    code: "capture-request-unconfirmed",
  });
  await new Promise((resolve) => setImmediate(resolve));
  expire();
  await first;
  const second = assert.rejects(client.request(body), {
    code: "capture-request-unconfirmed",
  });
  client.close();
  await second;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sends, 1);
  assert.deepEqual(body, original);
});
test("client rejects oversized or colliding operations before sharing any body", async () => {
  const p = paired();
  await assert.rejects(
    p.client.request({ ...body, text: "é".repeat(C.MAX_BYTES) }),
    { code: "payload-too-large" },
  );
  assert.equal(p.shared.length, 0);
  const first = p.client.request(body);
  await assert.rejects(p.client.request(body), {
    code: "capture-request-unconfirmed",
  });
  await first;
  p.client.close();
});

test("explicit pull failures enter connection recovery instead of presenting a healthy connection", async () => {
  const client = C.createClient({
    id: () => id,
    trusted: () => true,
    send: async () => ({ ok: false, code: "capture-request-unconfirmed" }),
  });
  await assert.rejects(client.request(body), {
    code: "capture-request-unconfirmed",
  });
  client.close();
  const receive = C.createReceiver({
    trusted: () => true,
    pull: async () => {
      throw new Error("Receiving end does not exist");
    },
    dispatch: () => {
      throw new Error("Must not dispatch");
    },
  });
  await assert.rejects(receive(metadata, sender), {
    code: "capture-request-unconfirmed",
  });
});
