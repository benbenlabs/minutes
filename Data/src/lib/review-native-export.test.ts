import assert from "node:assert/strict";
import test from "node:test";
import {
  createReviewVaultRepository,
  reviewVaultRecordKeys as K,
} from "./review-vault-repository.ts";
import type { ReviewVaultRecordStore } from "./review-vault-record-store.ts";
import { createReviewVaultSession } from "./review-vault.ts";
import { ReviewWriteConflict } from "./review-write-conflict.ts";
import { createTranscriptDocument } from "./caption-types.ts";
import { createReviewDraftAnchor, type ReviewDraftSnapshot } from "./review-draft-record.ts";
import { openReviewNativeRecords } from "./review-native-collection.ts";
import { serializeReviewLibrary } from "./review-library.ts";
import {
  nativeVaultLibraryFile as F,
  nativeVaultLibraryCatalog as L,
  nativeTranscriptCore as S,
  nativeLibraryEvidence as G,
  nativeReviewEvidence as E,
} from "./native-vault.generated.mjs";

const passphrase = "synthetic coherent library orchard lantern";
const options = { extensionVersion: "2.0.0" };
function library(title = "Saved synthetic review") {
  const document = createTranscriptDocument({ id: "same-meeting", title, now: 1000 });
  document.captureHealth.timeline[0]!.id = "synthetic-health-start";
  document.captions = [0, 1].map((i) => ({
    id: `turn-${i}`,
    sourceTurnId: `row-${i}`,
    rawSpeakerLabel: "Room",
    text: " Yes. Yes. ",
    at: 1000 + i,
    updatedAt: 1000 + i,
  }));
  return { document, archives: [], importWarnings: [] };
}
const raw = (title?: string) => JSON.stringify({ version: 3, state: library(title) }, null, 2);
function driver(initial: [string, string][] = []) {
  const records = new Map(initial);
  let rejectCommit = false;
  let onSnapshot: (() => Promise<void>) | undefined;
  const scopes: string[][] = [];
  const store: ReviewVaultRecordStore = {
    read: async (keys) => new Map(keys.map((name) => [name, records.get(name)])),
    listKeys: async (prefix) => [...records.keys()].filter((key) => key.startsWith(prefix)),
    readScope: async (prefix, keys) => {
      scopes.push([...keys]);
      const copy = new Map(
        [...keys, ...[...records.keys()].filter((key) => key.startsWith(prefix))].map((key) => [
          key,
          records.get(key),
        ]),
      );
      const callback = onSnapshot;
      onSnapshot = undefined;
      await callback?.();
      return copy;
    },
    commit: async (expected, changes) => {
      if (rejectCommit) {
        rejectCommit = false;
        throw Error("Synthetic failed write");
      }
      if ([...expected].some(([key, value]) => records.get(key) !== value))
        throw new ReviewWriteConflict();
      for (const [key, value] of changes)
        if (value === undefined) records.delete(key);
        else records.set(key, value);
    },
  };
  return {
    records,
    store,
    scopes,
    fail: () => {
      rejectCommit = true;
    },
    snapshotThen: (callback: () => Promise<void>) => {
      onSnapshot = callback;
    },
  };
}
async function setup(original = false) {
  const data = driver(
    original
      ? [
          [K.current, raw()],
          [K.legacy, raw("Exact legacy original")],
        ]
      : [],
  );
  const repo = createReviewVaultRepository(data.store);
  await repo.prepareSetup(passphrase, raw());
  await repo.commitSetup();
  return { ...data, repo };
}
async function open(file: Blob) {
  return L.openNative(await F.open(file, passphrase), S);
}

test("repository native export is read-only and retains a coherent saved snapshot plus click-time work and independent originals", async () => {
  const s = await setup(true);
  const memory = library("Unfinished held review");
  const fields = [{ label: "Overview", value: "  Exact pending text\n" }];
  const before = new Map(s.records);
  const work = s.repo.exportNativeLibrary(memory, fields, options);
  memory.document.title = "Changed after click";
  fields[0]!.value = "Later typing";
  const native = await open(await work);
  try {
    const decoded = await openReviewNativeRecords(native);
    assert.equal(
      JSON.parse(await decoded.read("review:memory")).state.document.title,
      "Unfinished held review",
    );
    assert.equal(await decoded.read("review:saved"), raw());
    assert.equal(await decoded.read("review:original:migration"), raw());
    assert.equal(await decoded.read("review:original:legacy"), raw("Exact legacy original"));
    assert.equal(
      JSON.parse(await decoded.read("review:fields"))[0].value,
      "  Exact pending text\n",
    );
    assert.equal(native.documentCount, 2);
    assert.deepEqual(
      (await native.readDocument(0)).captions,
      (await native.readDocument(1)).captions,
    );
  } finally {
    native.close();
  }
  assert.deepEqual(s.records, before);
  assert.equal(s.scopes.length, 1);
  assert.ok(Object.values(K).every((key) => s.scopes[0]!.includes(key)));
  assert.ok(s.scopes[0]!.some((key) => key.endsWith(":revision")));
  assert.equal("readBackupSnapshotInsideQueue" in s.repo.drafts, false);
  assert.equal("readBackupRecordsInsideQueue" in s.repo.drafts, false);
  await s.repo.lock();
});

test("backup opens one saved envelope per request and refuses a later damaged copy", async (t) => {
  const s = await setup();
  const parse = JSON.parse;
  let opened = 0;
  t.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
    const item = parse(...args);
    if (item?.name === K.current && item.value === raw()) opened++;
    return item;
  });
  const snapshot = await s.repo.drafts.readBackupSnapshot();
  assert.equal(snapshot.library, raw());
  assert.equal(opened, 1);
  const file = await s.repo.exportNativeLibrary(library(), [], options);
  assert.ok(file.size > 0);
  assert.equal(opened, 2);
  const envelope = parse(s.records.get(K.current)!);
  // Keep the same outer header. An earlier successful export cannot stand in
  // for authentication of the current encrypted record in either path.
  const chunk = envelope.chunks[0].data;
  envelope.chunks[0].data = (chunk[0] === "A" ? "B" : "A") + chunk.slice(1);
  s.records.set(K.current, JSON.stringify(envelope));
  await assert.rejects(s.repo.drafts.readBackupSnapshot());
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options));
  assert.equal(opened, 2);
  await s.repo.lock();
});

test("native export parses the held library once per attempt and preserves both positions", async (t) => {
  const s = await setup();
  const memory = library("Held review, separate from saved");
  const held = serializeReviewLibrary(memory);
  const parse = JSON.parse;
  let inspected = 0;
  const track = t.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
    if (args[0] === held) inspected++;
    return parse(...args);
  });
  const first = await s.repo.exportNativeLibrary(memory, [], options);
  assert.ok(first.size > 0);
  assert.equal(inspected, 1);
  const second = await s.repo.exportNativeLibrary(memory, [], options);
  assert.equal(inspected, 2);
  track.mock.restore();
  const native = await open(second);
  try {
    const decoded = await openReviewNativeRecords(native);
    assert.equal(await decoded.read("review:memory"), held);
    assert.equal(await decoded.read("review:saved"), raw());
    assert.equal(native.documentCount, 2);
  } finally {
    native.close();
    await s.repo.lock();
  }
});

test("native export shares only matching v3 state and retains the exact saved spelling", async (t) => {
  const s = await setup();
  const memory = library();
  const stored = JSON.stringify({ version: 3, state: memory });
  await s.repo.write(stored);
  const parse = JSON.parse;
  let opens = 0;
  const spy = t.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
    if (args[0] === stored) opens++;
    return parse(...args);
  });
  const file = await s.repo.exportNativeLibrary(memory, [], options);
  spy.mock.restore();
  assert.equal(opens, 1, "authenticate and validate the saved variant once");
  const same = await open(file);
  try {
    const records = await openReviewNativeRecords(same);
    assert.equal(await records.read("review:memory"), serializeReviewLibrary(memory));
    assert.equal(await records.read("review:saved"), stored);
    assert.equal(same.documentCount, 2);
    assert.deepEqual(await same.readDocument(0), await same.readDocument(1));
  } finally {
    same.close();
  }
  const original = memory.document.captions[1]!.text;
  memory.document.captions[1]!.text = original.replace("Yes", "Yet");
  const changed = await open(await s.repo.exportNativeLibrary(memory, [], options));
  try {
    assert.equal((await changed.readDocument(0)).captions[1].text, original.replace("Yes", "Yet"));
    assert.equal((await changed.readDocument(1)).captions[1].text, original);
  } finally {
    changed.close();
    await s.repo.lock();
  }
});

test("native cancellation keeps the queue occupied until the old snapshot settles", async () => {
  const s = await setup();
  let resume!: () => void, enter!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const before = new Map(s.records);
  s.snapshotThen(async () => {
    enter();
    await gate;
  });
  const attempt = s.repo.exportNativeLibrary(library(), [], options);
  const rejected = assert.rejects(attempt, { name: "AbortError" });
  await started;
  assert.equal(s.repo.cancelNativeExport().cancelled, true);
  await assert.rejects(
    s.repo.exportNativeLibrary(library(), [], options),
    /already being prepared/,
  );
  assert.equal(s.scopes.length, 1);
  resume();
  await rejected;
  const reader = await open(await s.repo.exportNativeLibrary(library(), [], options));
  reader.close();
  assert.equal(s.scopes.length, 2);
  assert.deepEqual(s.records, before);
  await s.repo.lock();
});

test("empty source export rechecks absence and both guards without materializing eleven libraries", async (t) => {
  const s = await setup();
  const read = s.store.read;
  const list = s.store.listKeys!;
  let rereads = 0;
  let inspections = 0;
  let changedAt = 0;
  t.mock.method(s.store, "read", async (keys: readonly string[]) => {
    if (keys.includes(K.current)) {
      assert.ok(keys.some((key) => key.endsWith(":revision")));
      rereads++;
    }
    return read(keys);
  });
  s.store.listKeys = async (prefix) => {
    if (++inspections === changedAt) return [prefix + "unexpected"];
    return list(prefix);
  };
  const before = new Map(s.records);
  const result = await s.repo.exportNativeLibrary(library(), [], options);
  assert.ok(result.size > 0);
  assert.equal(rereads, 2);
  assert.equal(inspections, 3);
  for (const when of [2, 3]) {
    inspections = 0;
    changedAt = when;
    await assert.rejects(s.repo.exportNativeLibrary(library(), [], options));
    assert.equal(inspections, when);
  }
  assert.deepEqual(before, s.records);
  await s.repo.lock();
});

test("native export retains an unconfirmed write separately without confirming it or overwriting the saved library", async () => {
  const s = await setup();
  s.fail();
  const pending = raw("Unconfirmed write version");
  await assert.rejects(s.repo.write(pending));
  const before = new Map(s.records);
  const native = await open(
    await s.repo.exportNativeLibrary(library("Newer held version"), [], options),
  );
  try {
    const decoded = await openReviewNativeRecords(native);
    assert.equal(await decoded.read("review:pending"), pending);
    assert.equal(await decoded.read("review:saved"), raw());
    assert.equal(
      JSON.parse(await decoded.read("review:memory")).state.document.title,
      "Newer held version",
    );
    assert.equal(native.documentCount, 3);
  } finally {
    native.close();
  }
  assert.deepEqual(s.records, before);
  assert.equal(s.repo.getState(), "unconfirmed-write");
  await assert.rejects(s.repo.lock());
});

test("native export rejects a source revision changed after the single-transaction snapshot without returning partial data", async () => {
  const s = await setup();
  await s.repo.nativeSources.enable();
  const first = await s.repo.exportNativeLibrary(library(), [], options);
  const reader = await open(first);
  const descriptor = await G.describe(reader);
  reader.close();
  const peer = createReviewVaultRepository(s.store);
  await peer.unlock(passphrase);
  s.snapshotThen(async () => {
    await peer.nativeSources.begin(descriptor);
  });
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options), {
    name: "ReviewWriteConflict",
  });
  assert.equal((await peer.nativeSources.list())[0]!.state, "staged");
  const afterPeer = new Map(s.records);
  const native = await open(await s.repo.exportNativeLibrary(library(), [], options));
  assert.equal(native.stagedSourceCount, 1);
  native.close();
  assert.deepEqual(s.records, afterPeer);
  await s.repo.lock();
  await peer.lock();
});

test("stale tab may export independently authenticated newer saved work but cannot mix a later review write into the snapshot", async () => {
  const s = await setup();
  const peer = createReviewVaultRepository(s.store);
  await peer.unlock(passphrase);
  const newer = raw("Newer peer review");
  await peer.write(newer);
  const before = new Map(s.records);
  const native = await open(
    await s.repo.exportNativeLibrary(library("Older tab memory"), [], options),
  );
  try {
    assert.equal(await (await openReviewNativeRecords(native)).read("review:saved"), newer);
  } finally {
    native.close();
  }
  assert.deepEqual(s.records, before);
  s.snapshotThen(async () => {
    await peer.write(raw("Changed after snapshot"));
  });
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options), {
    name: "ReviewWriteConflict",
  });
  await s.repo.lock();
  await peer.lock();
});

test("Lock and Cancel revoke native export outside the queue without deleting or confirming work", async () => {
  for (const mode of ["lock", "cancel", "signal"] as const) {
    const s = await setup();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    s.snapshotThen(async () => {
      entered();
      await gate;
    });
    const signal = new AbortController();
    const work = s.repo.exportNativeLibrary(library(), [], { ...options, signal: signal.signal });
    const rejected = assert.rejects(work, { name: "AbortError" });
    await started;
    const before = new Map(s.records);
    const locking = mode === "lock" ? s.repo.lock() : undefined;
    if (mode === "cancel") assert.equal(s.repo.cancelNativeExport().cancelled, true);
    if (mode === "signal") signal.abort();
    release();
    await rejected;
    await locking;
    assert.deepEqual(s.records, before);
    assert.equal(s.repo.cancelNativeExport().cancelled, false);
    assert.equal(s.repo.getStatus(), mode === "lock" ? "locked" : "unlocked");
  }
});

test("missing encrypted originals, corrupt drafts and unowned orphan evidence cannot become a partial native backup", async () => {
  const s = await setup(true);
  const original = s.records.get(K.encryptedSource)!;
  s.records.delete(K.encryptedSource);
  const before = new Map(s.records);
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options), /original is missing/);
  assert.deepEqual(s.records, before);
  s.records.set(K.encryptedSource, original);
  const current = JSON.parse(s.records.get(K.current)!);
  // Current envelope's public header identifies the vault, never supplies its key.
  const id = current.header.vaultId;
  s.records.set(`minutes-review-native:v2:${id}:\uffff:hidden`, "synthetic corrupt orphan");
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options), /without its ownership/);
  s.records.delete(`minutes-review-native:v2:${id}:\uffff:hidden`);
  s.records.set(`minutes-review-drafts:v2:${id}:broken:snapshot`, "synthetic corrupt draft");
  await assert.rejects(s.repo.exportNativeLibrary(library(), [], options));
  assert.equal(s.repo.getStatus(), "unlocked");
});

test("retained E uploads remain independently browsable while exact view ownership is retained in records", async () => {
  const s = await setup();
  const content = JSON.stringify(library().document);
  const upload = await E.prepareSourceUpload(content, S);
  const held = { ...library(), reviewEvidence: { formatVersion: 1 as const, uploads: [upload] } };
  const native = await open(await s.repo.exportNativeLibrary(held, [], options));
  try {
    assert.equal(native.committedCount, 1);
    assert.equal(
      (await native.readUpload(0)).chunks.map((piece: { text: string }) => piece.text).join(""),
      content,
    );
    assert.deepEqual(
      JSON.parse(await (await openReviewNativeRecords(native)).read("review:memory")).state
        .reviewEvidence,
      held.reviewEvidence,
    );
  } finally {
    native.close();
  }
});

test("native export keeps the atomic draft version when a peer edits after the snapshot", async () => {
  const s = await setup();
  const anchor = await createReviewDraftAnchor(
    "a18f4516-1234-4123-8123-5e78f00ab123",
    JSON.stringify(library().document),
  );
  const snapshot: ReviewDraftSnapshot = {
    format: "sureminutes-review-draft",
    version: 1,
    kind: "snapshot",
    draftId: anchor.draftId,
    documentSha256: anchor.documentSha256,
    revision: 1,
    updatedAt: 1000,
    edits: [{ kind: "overview", text: "" }],
  };
  await s.repo.drafts.start(anchor, snapshot);
  const peer = createReviewVaultRepository(s.store);
  await peer.unlock(passphrase);
  s.snapshotThen(async () => {
    await peer.drafts.update(
      anchor.draftId,
      1,
      [{ kind: "overview", text: "Later peer draft" }],
      2000,
    );
  });
  const native = await open(await s.repo.exportNativeLibrary(library(), [], options));
  try {
    const decoded = await openReviewNativeRecords(native);
    assert.deepEqual(JSON.parse(await decoded.read("review:draft:0")), { anchor, snapshot });
  } finally {
    native.close();
  }
  const current = await peer.drafts.read(anchor.draftId);
  assert.equal(current.state, "open");
  if (current.state === "open") assert.equal(current.snapshot.edits[0]!.text, "Later peer draft");
  await s.repo.lock();
  await peer.lock();
});

test("native export freezes plain input without cloning a library or running custom serializers", async (t) => {
  const s = await setup();
  const memory = library("Captured immediately");
  const clone = globalThis.structuredClone;
  let whole = 0;
  const watched = t.mock.method(globalThis, "structuredClone", (value: unknown) => {
    if (value === memory) whole++;
    return clone(value);
  });
  try {
    const file = await s.repo.exportNativeLibrary(memory, [], options);
    assert.ok(file.size);
    assert.equal(whole, 0);
    let called = false;
    const unsafe = Object.assign(library(), {
      toJSON() {
        called = true;
        return {};
      },
    });
    await assert.rejects(s.repo.exportNativeLibrary(unsafe, [], options));
    assert.equal(called, false);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      s.repo.exportNativeLibrary(memory, [], { ...options, signal: cancelled.signal }),
    );
  } finally {
    watched.mock.restore();
    await s.repo.lock();
  }
});

test("repeated document positions use one initial check and independent subsequent reads", async () => {
  const s = await setup();
  const file = await s.repo.exportNativeLibrary(library(), [], options);
  const transport = await F.open(file, passphrase);
  const reads = new Map<number, number>();
  const tracked = {
    entryCount: transport.entryCount,
    close: () => transport.close(),
    read: async (index: number) => {
      reads.set(index, (reads.get(index) ?? 0) + 1);
      return transport.read(index);
    },
  };
  const reader = await L.openNative(tracked, S);
  try {
    assert.equal(reader.documentCount, 2);
    assert.equal(reads.get(0), 1);
    const a = await reader.readDocument(0);
    const b = await reader.readDocument(1);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.equal(reads.get(0), 3);
    const records = await openReviewNativeRecords(reader);
    assert.equal(await records.read("review:memory"), serializeReviewLibrary(library()));
    assert.equal(await records.read("review:saved"), raw());
  } finally {
    reader.close();
    await s.repo.lock();
  }
});

test("native retry reuses only the exact scoped inspection and reauthenticates on each request", async (t) => {
  const s = await setup();
  try {
    const saved = s.records.get(K.current)!;
    const parse = JSON.parse;
    let opens = 0;
    const tracked = t.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
      if (args[0] === saved) opens++;
      return parse(...args);
    });
    const a = await s.repo.exportNativeLibrary(library(), [], options);
    assert.equal(opens, 2, "one scope inspection plus the authenticated decoder");
    const b = await s.repo.exportNativeLibrary(library(), [], options);
    assert.equal(opens, 4, "no authentication result carried across exports");
    tracked.mock.restore();
    assert.ok(a.size && b.size);
    assert.equal(s.records.get(K.current), saved);
  } finally {
    await s.repo.lock();
  }
});

test("pre-cancelled native requests never copy input or acquire a snapshot", async () => {
  const s = await setup();
  try {
    let read = false;
    const held = new Proxy(library(), {
      ownKeys(target) {
        read = true;
        return Reflect.ownKeys(target);
      },
      get(target, key) {
        read = true;
        return Reflect.get(target, key);
      },
    });
    const prior = s.scopes.length;
    await assert.rejects(
      s.repo.exportNativeLibrary(held, [], { ...options, signal: AbortSignal.abort() }),
      { name: "AbortError" },
    );
    assert.equal(read, false);
    assert.equal(s.scopes.length, prior);
    assert.ok((await s.repo.exportNativeLibrary(library(), [], options)).size);
  } finally {
    await s.repo.lock();
  }
});

test("a live adapter map cannot replace the active library between inspection and the comparison fence", async (t) => {
  const s = await setup();
  const before = s.records.get(K.current)!;
  let live: Map<string, string | undefined> | undefined;
  const take = s.store.readScope!;
  s.store.readScope = async (...args) => {
    live = await take(...args);
    return live;
  };
  const parse = JSON.parse;
  let changed = false;
  t.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
    if (args[0] === before && live && !changed) {
      changed = true;
      live.set(K.current, "concurrent replacement");
      s.records.set(K.current, "concurrent replacement");
    }
    return parse(...args);
  });
  try {
    await assert.rejects(s.repo.exportNativeLibrary(library(), [], options), ReviewWriteConflict);
    assert.equal(changed, true);
    assert.equal(s.records.get(K.current), "concurrent replacement");
  } finally {
    s.store.readScope = take;
    s.records.set(K.current, before);
    await s.repo.lock();
  }
});

test("the inspected library read is one-shot and cannot survive lock and re-unlock", async () => {
  const session = createReviewVaultSession();
  const { header } = await session.create(passphrase);
  const stored = await session.sealRecord(K.current, raw());
  const read = session.prepareRecordRead(stored);
  assert.equal((await read.open(K.current)).value, raw());
  await assert.rejects(read.open(K.current), { code: "review-vault-cancelled" });
  const expired = session.prepareRecordRead(stored);
  session.lock();
  assert.throws(() => session.prepareRecordRead(stored), { code: "review-vault-locked" });
  await session.unlock(header, passphrase);
  await assert.rejects(expired.open(K.current), { code: "review-vault-cancelled" });
  assert.equal((await session.prepareRecordRead(stored).open(K.current)).value, raw());
  session.lock();
});
