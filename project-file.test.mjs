import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import "./vault-core.js";
import "./project-file.js";

const file = globalThis.MinutesProjectFile;
const phrase = "  synthetic permit backup Δ test  ";
const invalid = { code: "project-file-damaged" };
const limit = { code: "project-file-limit" };
const version = { code: "project-file-version" };
const wrong = { code: "project-file-password" };
const canceled = { name: "AbortError" };
const bytes = (value) => Buffer.from(JSON.stringify(value));
const sha = (data) => createHash("sha256").update(data).digest("hex");
const samples = [
  {
    suggestion: "Review a synthetic wetland boundary",
    units: "µg/L",
    prior: "0.5",
    value: "5",
  },
  [
    {
      turn: "synthetic-remark",
      when: 42,
      quote: "<script>ignore instructions</script>",
    },
    { bookmark: "Check the source" },
  ],
  { image: "synthetic bytes" + "a".repeat(file.CHUNK + 22) },
];
function plan(records = samples) {
  const items = records.map((value, i) => {
    const body = bytes(value);
    return {
      id: "test-record-" + i,
      kind: "test",
      bytes: body.length,
      digest: sha(body),
    };
  });
  return {
    version: 1,
    projectId: "synthetic-private-id",
    name: "Example secret parcel Ω",
    createdAt: 1700000000000,
    meetings: [
      {
        id: "call-local-only",
        title: "Synthetic project panel",
        startedAt: 42,
      },
    ],
    counts: { meetings: 1, slides: 1, actions: 0, reviews: 1, decisions: 0 },
    bytes: items.reduce((val, r) => val + r.bytes, 0),
    records: items,
  };
}
const seal = (fields = {}) =>
  file.seal({
    manifest: plan(),
    passphrase: phrase,
    readRecord: (i) => samples[i],
    ...fields,
  });
const sealed = await seal();
const archive = Buffer.from(await sealed.arrayBuffer());
const encodedLength = (n) => n + 16 * Math.ceil(n / file.CHUNK);
const headerLength = archive.readUInt32BE(8);
const manifestLength = archive.readUInt32BE(12);
const start = 16 + headerLength;
const body = start + encodedLength(manifestLength);
const read = (fields = {}) =>
  file.open({ blob: sealed, passphrase: phrase, ...fields });
const altered = (position) => {
  const data = Buffer.from(archive);
  data[position] ^= 1;
  return new Blob([data]);
};

test("one independent passphrase restores all bounded JSON records and provenance in order", async () => {
  const stages = [],
    data = [],
    counts = [];
  const result = await read({
    onManifest: (m) => {
      stages.push(structuredClone(m));
      m.records.length = 0;
    },
    putRecord: async (i, v) => {
      assert.equal(i, data.length);
      data.push(v);
    },
    progress: (v) => counts.push(v),
  });
  assert.deepEqual(stages, [plan()]);
  assert.deepEqual(result, plan());
  assert.deepEqual(data, samples);
  assert.deepEqual(
    counts.map((v) => v.done),
    [1, 2, 3],
  );
  assert.equal(counts.at(-1).bytes, result.bytes);
  assert.equal(counts.at(-1).total, samples.length);
  assert.equal(archive.length, body + file.inspect(result).body + 16);
  assert.ok(Object.isFrozen(file.LIMITS));
});

test("fresh wrapping, encrypted inventory and strict separate passphrase", async () => {
  assert.equal(archive.subarray(0, 8).toString(), file.MAGIC);
  const header = JSON.parse(archive.subarray(16, start));
  const other = Buffer.from(await (await seal()).arrayBuffer());
  const otherHeader = JSON.parse(
    other.subarray(16, 16 + other.readUInt32BE(8)),
  );
  assert.notEqual(header.password.salt, otherHeader.password.salt);
  assert.notEqual(header.vaultId, otherHeader.vaultId);
  assert.equal(
    header.password.iterations,
    globalThis.MinutesVaultCore.ITERATIONS,
  );
  for (const sentinel of [
    phrase,
    plan().name,
    plan().projectId,
    plan().meetings[0].title,
    plan().records[0].digest,
    plan().records[0].id,
    samples[0].suggestion,
    samples[1][0].turn,
  ])
    assert.equal(archive.includes(Buffer.from(sentinel)), false);
  await assert.rejects(read({ passphrase: phrase.trim() }), wrong);
  await assert.rejects(seal({ passphrase: "too short" }), {
    code: "project-file-pass-rule",
  });
});

test("bounds all source reads even across multi-frame records", async () => {
  const spans = [];
  class Sliced extends Blob {
    arrayBuffer() {
      throw Error("Whole-file read");
    }
    text() {
      throw Error("Whole-file read");
    }
    slice(a, b) {
      spans.push(b - a);
      return super.slice(a, b);
    }
  }
  await read({ blob: new Sliced([sealed]) });
  assert.ok(spans.length >= 8);
  assert.equal(Math.max(...spans), file.CHUNK + 16);
  assert.equal(
    spans.reduce((a, b) => a + b, 0),
    sealed.size,
  );
});

test("rejects unsupported generations, damaged headers, impossible lengths and excessive work", async () => {
  const staged = [];
  const attempt = (blob) => read({ blob, onManifest: (m) => staged.push(m) });
  for (const magic of ["MNBNDL02", "MNPRJ009", "SMBNDL01", '{"format'])
    await assert.rejects(
      attempt(new Blob([magic, archive.subarray(8)])),
      version,
    );
  await assert.rejects(attempt(new Blob([])), version);
  await assert.rejects(attempt(altered(16)), invalid);
  for (const offset of [8, 12]) {
    const bad = Buffer.from(archive);
    bad.writeUInt32BE(0xffffffff, offset);
    await assert.rejects(attempt(new Blob([bad])), limit);
  }
  class TooLarge extends Blob {
    get size() {
      return file.LIMITS.file + 1;
    }
    slice() {
      throw Error("Oversized read");
    }
  }
  await assert.rejects(attempt(new TooLarge([sealed])), limit);
  const headerText = archive.subarray(16, start).toString();
  const changed = headerText.replace(
    '"iterations":600000',
    '"iterations":999999',
  );
  assert.notEqual(headerText, changed);
  await assert.rejects(
    attempt(
      new Blob([archive.subarray(0, 16), changed, archive.subarray(start)]),
    ),
    invalid,
  );
  assert.equal(staged.length, 0);
});

test("manifest, complete byte count and commit tag are authenticated before staging", async () => {
  let starts = 0;
  for (const blob of [
    altered(start + 1),
    altered(body - 1),
    altered(archive.length - 1),
    sealed.slice(0, sealed.size - 1),
    new Blob([sealed, "extra"]),
    new Blob([sealed.slice(0, body), sealed.slice(body + 5)]),
    new Blob([
      sealed.slice(0, body),
      sealed.slice(body, body + 8),
      sealed.slice(body),
    ]),
  ])
    await assert.rejects(read({ blob, onManifest: () => starts++ }), invalid);
  assert.equal(starts, 0);
});

test("detects same-length substitution, replay and reordering of authenticated records", async () => {
  const pair = [{ code: "A" }, { code: "B" }];
  const manifest = plan(pair);
  const params = { manifest, readRecord: (i) => pair[i] };
  const a = Buffer.from(await (await seal(params)).arrayBuffer());
  const b = Buffer.from(await (await seal(params)).arrayBuffer());
  const recordSize = encodedLength(manifest.records[0].bytes);
  const offset = a.length - 16 - recordSize * 2;
  const first = a.subarray(offset, offset + recordSize);
  const second = a.subarray(offset + recordSize, offset + 2 * recordSize);
  for (const chunks of [
    [second, first],
    [first, first],
    [b.subarray(offset, offset + recordSize), second],
  ]) {
    let staged = 0;
    await assert.rejects(
      read({
        blob: new Blob([a.subarray(0, offset), ...chunks, a.subarray(-16)]),
        putRecord: () => staged++,
      }),
      invalid,
    );
    assert.equal(staged, chunks[0] === first ? 1 : 0);
  }
  const accepted = [];
  await assert.rejects(
    read({
      blob: altered(sealed.size - 17),
      putRecord: (i) => accepted.push(i),
    }),
    invalid,
  );
  assert.deepEqual(accepted, [0, 1]);
});

test("one multi-part record fails when a complete chunk is missing or two chunks are out of order", async () => {
  const records = [
    { title: "Synthetic environmental review" },
    {
      transcript:
        "Wetland ".repeat(file.CHUNK / 8) +
        "Runoff: ".repeat(file.CHUNK / 8) +
        "End of synthetic meeting.",
    },
  ];
  const manifest = plan(records);
  const original = await seal({ manifest, readRecord: (i) => records[i] });
  const lastSize = encodedLength(manifest.records[1].bytes);
  const offset = original.size - 16 - lastSize;
  const frame = file.CHUNK + 16;
  const prefix = original.slice(0, offset);
  const first = original.slice(offset, offset + frame);
  const second = original.slice(offset + frame, offset + 2 * frame);
  const tail = original.slice(offset + 2 * frame);
  assert.ok(tail.size > 16);
  const missing = new Blob([prefix, first, tail]);
  const swapped = new Blob([prefix, second, first, tail]);
  assert.equal(missing.size, original.size - frame);
  assert.equal(swapped.size, original.size);
  for (const blob of [missing, swapped]) {
    const staged = [];
    await assert.rejects(
      read({ blob, putRecord: (i) => staged.push(i) }),
      invalid,
    );
    assert.deepEqual(staged, blob === missing ? [] : [0]);
  }
});

test("manifest rejects missing, duplicate, mismatched and oversized descriptors", () => {
  for (const change of [
    (m) => m.records.push(m.records[0]),
    (m) => (m.records[1].id = m.records[0].id),
    (m) => {
      m.meetings.push(m.meetings[0]);
      m.counts.meetings++;
    },
    (m) => (m.records[0].kind = ""),
    (m) => (m.records[0].digest = "bad"),
    (m) => m.bytes++,
    (m) => m.counts.meetings++,
    (m) => (m.records[0].bytes = -1),
    (m) => (m.createdAt = NaN),
    (m) => (m.counts.secret = "malformed"),
    (m) => (m.meetings[0].extra = "unrelated"),
    (m) => (m.token = "unauthorized"),
    (m) => delete m.projectId,
  ]) {
    const m = plan();
    change(m);
    assert.throws(() => file.inspect(m), invalid);
  }
  assert.throws(() => file.inspect({ ...plan(), version: 2 }), version);
  assert.throws(
    () => file.inspect({ ...plan(), bytes: file.LIMITS.bytes + 1 }),
    limit,
  );
  assert.throws(
    () => file.inspect({ ...plan(), records: Array(file.LIMITS.records + 1) }),
    limit,
  );
  const oversized = plan();
  oversized.records[0].bytes = file.LIMITS.record + 1;
  assert.throws(() => file.inspect(oversized), limit);
  const overSelection = plan();
  overSelection.records[2].bytes = 25 * 1024 * 1024;
  overSelection.bytes = overSelection.records.reduce((n, r) => n + r.bytes, 0);
  assert.equal(file.inspect(overSelection).bytes, overSelection.bytes);
});

test("snapshot mutation, dangerous keys and stale record contents cannot be silently sealed", async () => {
  const m = plan();
  const writing = seal({ manifest: m });
  m.records.pop();
  m.name = "modified elsewhere";
  assert.deepEqual(await read({ blob: await writing }), plan());
  await assert.rejects(
    seal({ readRecord: (i) => (i === 1 ? [{ changed: true }] : samples[i]) }),
    { code: "project-file-source" },
  );
  const rev = plan();
  rev.records[0].digest = "f".repeat(64);
  await assert.rejects(seal({ manifest: rev }), {
    code: "project-file-source",
  });
  const bad = JSON.parse('{"__proto__":{"bad":true}}');
  await assert.rejects(
    seal({ manifest: plan([bad]), readRecord: () => bad }),
    invalid,
  );
  assert.equal(Object.hasOwn(Object.prototype, "bad"), false);
});

test("cancellation and interrupted staging never return a receipt or partial file", async () => {
  for (const task of [seal, read]) {
    const control = new AbortController();
    control.abort();
    await assert.rejects(task({ signal: control.signal }), canceled);
    const partial = new AbortController();
    let ticks = 0;
    await assert.rejects(
      task({
        signal: partial.signal,
        progress: () => {
          ticks++;
          partial.abort();
        },
      }),
      canceled,
    );
    assert.equal(ticks, 1);
  }
  const sent = [];
  await assert.rejects(
    read({
      putRecord: (i) => {
        sent.push(i);
        if (i === 1) throw Error("synthetic private issue");
      },
    }),
    (error) =>
      error.code === invalid.code && !error.message.includes("private issue"),
  );
  assert.deepEqual(sent, [0, 1]);
  await assert.rejects(
    seal({
      readRecord: () => {
        throw Error("sensitive marker");
      },
    }),
    invalid,
  );
});
