import assert from "node:assert/strict";
import test from "node:test";
import { createTranscriptDocument } from "./caption-types.ts";
import { serializeReviewLibrary } from "./review-library.ts";
import { createReviewVaultSession } from "./review-vault.ts";
import {
  nativeTranscriptCore as S,
  nativeVaultCore as V,
  nativeVaultBackup as B,
  nativeVaultLibraryFile as F,
  nativeVaultLibraryCatalog as L,
} from "./native-vault.generated.mjs";
import { openReviewNativeRecords } from "./review-native-collection.ts";
import {
  executeNativeStep,
  packNativeStep,
  unpackNativeStep,
  type NativeStepRequest,
  type NativeStep,
  type NativeSnapshot,
} from "./review-native-steps.ts";
import { runNativeStep } from "./review-native-step-client.ts";

function snapshot(): NativeSnapshot {
  const document = createTranscriptDocument({
    id: "synthetic-private",
    title: "Synthetic",
    now: 1,
  });
  document.captions = [
    {
      id: "first",
      sourceTurnId: "first",
      rawSpeakerLabel: "A",
      text: " 🟣 日本語 ",
      at: 1,
      updatedAt: 1,
    },
  ];
  const state = { document, archives: [], importWarnings: [] };
  return {
    memory: serializeReviewLibrary(state),
    saved: JSON.stringify({ version: 3, state }),
    fields: [{ label: "Pending note", value: "Preserve exactly" }],
    extensionVersion: "3.0.1",
    exportedAt: new Date(0).toISOString(),
  };
}

const { header, dataKey } = await V.createVault(crypto.randomUUID());
const key = await V.importDataKey(dataKey).finally(() => dataKey.fill(0));
const access = { header, key };
const run = (step: NativeStep) => executeNativeStep(step, access, new AbortController().signal);

test("one private transfer preserves both envelope spellings and rejects unequal snapshots", () => {
  const s = snapshot();
  for (const saved of [s.saved, s.memory]) {
    const step: NativeStep = { kind: "seal", snapshot: { ...s, saved } };
    const wire = packNativeStep(step);
    assert(wire.kind === "seal");
    const incoming = structuredClone(wire, { transfer: [wire.snapshot.bytes.buffer] });
    assert.equal(wire.snapshot.bytes.byteLength, 0);
    assert.deepEqual(unpackNativeStep(incoming), step);
    assert(incoming.snapshot.bytes.every((b) => b === 0));
  }
  assert.throws(() =>
    packNativeStep({ kind: "seal", snapshot: { ...s, saved: s.saved.replace(" 🟣", " 🟢") } }),
  );
  assert.throws(() => packNativeStep({ kind: "seal", snapshot: { ...s, saved: s.saved + " " } }));
});

test("isolated steps authenticate the original, both views and every document, rejecting a damaged copy", async () => {
  const s = snapshot();
  const name = "minutes-review-state-v3";
  const ciphertext = await B.sealText(
    header,
    key,
    JSON.stringify({ format: "minutes-review-state", version: 1, name, value: s.saved }),
  );
  const opened = await run({ kind: "open", name, ciphertext, complete: false });
  assert.deepEqual(opened, { kind: "open", nativeSources: false, value: s.saved });
  await assert.rejects(run({ kind: "open", name: name + "-changed", ciphertext, complete: false }));
  await assert.rejects(
    run({ kind: "open", name, ciphertext: ciphertext.slice(0, -1), complete: false }),
  );
  const result = await run({ kind: "seal", snapshot: s });
  assert(result.kind === "seal");
  assert.deepEqual(await run({ kind: "verify", file: result.file }), { kind: "verify" });
  await assert.rejects(run({ kind: "verify", file: result.file.slice(0, -1) }));
  const transport = await F.openWithKey(result.file, header, key);
  try {
    const reader = await L.openNative(transport, S);
    try {
      assert.equal(reader.documentCount, 2);
      for (let i = 0; i < 2; i++)
        assert.deepEqual(await reader.readDocument(i), JSON.parse(s.saved).state.document);
      const items = await openReviewNativeRecords(reader);
      try {
        assert.equal(await items.read("review:memory"), s.memory);
        assert.equal(await items.read("review:saved"), s.saved);
        assert.equal(await items.read("review:fields"), JSON.stringify(s.fields));
      } finally {
        items.close();
      }
    } finally {
      reader.close();
    }
  } finally {
    transport.close();
  }
});

class Channel extends EventTarget {
  static last: Channel;
  static created: ((channel: Channel) => void) | undefined;
  sent: NativeStepRequest[] = [];
  terminated = false;
  constructor() {
    super();
    Channel.last = this;
    Channel.created?.(this);
  }
  postMessage(message: NativeStepRequest, transfer: Transferable[] = []) {
    this.sent.push(structuredClone(message, { transfer }));
  }
  terminate() {
    this.terminated = true;
  }
  send(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  ready() {
    this.send({ version: 1, action: "ready" });
  }
}

async function intercept(task: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: Channel });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { isSecureContext: true, location: { origin: new URL(import.meta.url).origin } },
  });
  try {
    await task();
  } finally {
    Channel.created = undefined;
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else Reflect.deleteProperty(globalThis, "Worker");
    if (windowBefore) Object.defineProperty(globalThis, "window", windowBefore);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("private cancellation waits for settlement, closes the channel and ignores late replies", () =>
  intercept(async () => {
    const abort = new AbortController();
    const attempt = runNativeStep(
      { kind: "seal", snapshot: snapshot() },
      header,
      key,
      abort.signal,
    );
    const failed = assert.rejects(attempt, { name: "AbortError" });
    const worker = Channel.last;
    worker.ready();
    const request = worker.sent[0]!;
    assert(request.action === "begin");
    assert.deepEqual(Object.keys(request.access).sort(), ["header", "key"]);
    assert.equal(request.access.key.extractable, false);
    assert(request.step.kind === "seal");
    assert.equal(Object.hasOwn(request.step.snapshot, "memory"), false);
    abort.abort();
    assert.equal(worker.sent[1]?.action, "cancel");
    assert(!worker.terminated);
    worker.send({ version: 1, id: request.id, action: "failed" });
    await failed;
    assert(worker.terminated);
    worker.ready();
    assert.equal(worker.sent.length, 2);
  }));

test("startup failure sends nothing, stale or malformed completion cannot authorize a file", () =>
  intercept(async () => {
    const start = () =>
      runNativeStep(
        { kind: "verify", file: new Blob(["synthetic"]) },
        header,
        key,
        new AbortController().signal,
      );
    const unavailable = start();
    Channel.last.dispatchEvent(new Event("error"));
    assert.equal(await unavailable, null);
    assert.equal(Channel.last.sent.length, 0);
    for (const stale of [true, false]) {
      const attempt = start();
      const failed = assert.rejects(attempt, /private backup operation stopped/);
      const worker = Channel.last;
      worker.ready();
      worker.send({
        version: 1,
        action: "done",
        id: stale ? "old" : worker.sent[0]!.id,
        result: { kind: stale ? "verify" : "seal" },
      });
      await failed;
      assert(worker.terminated);
    }
  }));

test("locking an active isolated export aborts its worker and rejects a late success", () =>
  intercept(async () => {
    const session = createReviewVaultSession();
    await session.create(crypto.randomUUID());
    const original = snapshot();
    const memory = original.memory.replace(" 🟣", "x".repeat(4 * 1024 * 1024));
    let fences = 0;
    const started = new Promise<Channel>((resolve) => {
      Channel.created = resolve;
    });
    const attempt = session.sealIsolatedNativeSnapshot(
      { ...original, memory, saved: memory },
      new AbortController().signal,
      async () => {
        fences++;
      },
    );
    const failed = assert.rejects(attempt, { name: "AbortError" });
    const worker = await started;
    worker.ready();
    session.lock();
    assert.equal(worker.sent[1]?.action, "cancel");
    worker.send({
      version: 1,
      id: worker.sent[0]!.id,
      action: "done",
      result: { kind: "seal", file: new Blob(["late"]) },
    });
    await failed;
    assert(worker.terminated);
    assert.equal(session.getStatus(), "locked");
    assert.equal(fences, 1);
  }));

test("a changed source fence refuses a late verified result after both workers close", () =>
  intercept(async () => {
    const session = createReviewVaultSession();
    await session.create(crypto.randomUUID());
    const original = snapshot();
    const memory = original.memory.replace(" 🟣", "x".repeat(4 * 1024 * 1024));
    const channels: Channel[] = [];
    let fences = 0;
    Channel.created = (worker) => {
      assert(channels.every((c) => c.terminated));
      channels.push(worker);
      queueMicrotask(() => {
        worker.ready();
        const request = worker.sent[0]!;
        assert(request.action === "begin");
        const result =
          request.step.kind === "seal"
            ? { kind: "seal", file: new Blob(["synthetic"]) }
            : { kind: "verify" };
        worker.send({ version: 1, id: request.id, action: "done", result });
      });
    };
    await assert.rejects(
      session.sealIsolatedNativeSnapshot(
        { ...original, memory, saved: memory },
        new AbortController().signal,
        async () => {
          if (++fences === 2) throw new Error("synthetic revision changed");
        },
      ),
      /synthetic revision changed/,
    );
    assert.equal(fences, 2);
    assert.equal(channels.length, 2);
    assert(channels.every((c) => c.terminated));
    assert.equal(session.getStatus(), "unlocked");
    session.lock();
  }));
