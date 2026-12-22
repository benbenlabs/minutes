import assert from "node:assert/strict";
import test from "node:test";
import "./session.js";
import "./transcript-import.js";
import "./subtitle-export.js";
import "./live-core.js";
import "./meeting-review.js";
import "./vault-core.js";
import "./vault-backup.js";

const T = globalThis.MinutesTranscriptImport;
const S = globalThis.MinutesSession;
const R = globalThis.MinutesMeetingReview;
const X = globalThis.MinutesSubtitleExport;
const prepare = (source, named = false, edits = new Map()) =>
  T.prepare(
    T.preview(source, named),
    "Fictional poster club",
    "2026-08-17T12:30",
    true,
    edits,
  ).document;

test("authorized Meet extract preserves shared offsets, repeated lines, evidence and aliases", () => {
  const source = T.pasted(
    "00:00:05\nKai: Bring paper.\nNoa: Yes.\nNoa: Yes.\n00:03:00\nKai: Bring paint.",
    "txt",
    "meet",
  );
  const doc = prepare(source, false, new Map([["Kai", "Artist"]]));
  assert.deepEqual(
    doc.captions.map((row) => row.at - doc.startedAt),
    [5000, 5000, 5000, 180000],
  );
  assert.deepEqual(
    doc.captions.map((row) => row.rawSpeakerLabel),
    ["Kai", "Noa", "Noa", "Kai"],
  );
  assert.equal(S.displayName(doc, doc.captions[0]), "Artist");
  assert.equal(new Set(doc.captions.map((row) => row.sourceTurnId)).size, 4);
  assert.deepEqual(S.searchDocument(doc, "paint").turnIds, [
    doc.captions[3].id,
  ]);
  assert.match(S.toMarkdown(doc), /03:00/);
  assert.match(doc.annotations[0].text, /Google Meet.*Block offsets/);
  assert.notEqual(prepare(source).id, doc.id);
  assert.equal(doc.captureStatus, "ended");
  assert.equal(doc.captureHealth.lastCaptionAt, null);
  assert.equal(
    S.inspectV2Document(JSON.parse(S.toLosslessJson(doc)), doc.captions).ok,
    true,
  );
});

test("Zoom TXT supports elapsed speaker prefixes, fractions and two-line labels", async () => {
  const text =
    "[Lee] 00:00:02\r\nOne\r\n[00:05.12] Mo: Two\r\n00:00:09 Lee: Three\r\nMo (00:12): Four\r\nLee 00:00:15: Five";
  const file = new File([text], "private-source.txt");
  const doc = prepare(await T.read(file, "zoom"));
  assert.deepEqual(
    doc.captions.map((row) => row.at - doc.startedAt),
    [2000, 5120, 9000, 12000, 15000],
  );
  assert.deepEqual(
    doc.captions.map((row) => row.text),
    ["One", "Two", "Three", "Four", "Five"],
  );
  assert.doesNotMatch(S.toLosslessJson(doc), /private-source/);
  assert.equal(prepare(await T.read(file)).captions[0].text, "[Lee] 00:00:02");
  const untimed = prepare(T.pasted("Jo: One\nLee: Two", "txt", "zoom"));
  assert.equal(untimed.endedAt, untimed.startedAt);
  assert.match(untimed.annotations[0].text, /Duration unknown/);
});

test("timed TXT offsets survive at zero and later without inventing a duration", () => {
  const timed = prepare(
    T.pasted("00:00:00 Jo: Here\n00:00:08 Lee: Ready", "txt", "zoom"),
  );
  assert.deepEqual(timed.captions.map(S.isUntimedImport), [false, false]);
  assert.equal(timed.endedAt, timed.captions[1].at);
  assert.equal(S.meetingReceipt(timed).durationMs, 8000);
  assert.match(S.toMarkdown(timed), /00:08/);
  const grouped = prepare(T.pasted("00:00:00\nJo: Here", "txt", "meet"));
  assert.equal(S.isUntimedImport(grouped.captions[0]), false);
  assert.equal(S.meetingReceipt(grouped).durationMs, 0);
  const plain = prepare(T.pasted("Jo: Here\nLee: Ready", "txt", "zoom"));
  assert.deepEqual(plain.captions.map(S.isUntimedImport), [true, true]);
  assert.equal(S.isUntimedImport({ sourceTurnId: "live:txt:line-3" }), false);
});

test("a malformed platform extract never produces a partial meeting or exposes a source line", () => {
  for (const text of [
    "00:00:01 Private: One\nPrivate: Two",
    "Private: One\n00:00:01 Private: Two",
    "00:00:03 Private: One\n00:00:02 Private: Two",
    "[00:91] Private: Bad seconds",
    "Private: One\nMissing speaker",
    "[Private] 00:00:12",
  ]) {
    assert.throws(
      () => T.pasted(text, "txt", "zoom"),
      (error) =>
        /Line \d+/.test(error.message) && !error.message.includes("Private"),
    );
  }
  assert.throws(
    () => T.pasted("00:00:01\n00:00:02\nJo: Hello", "txt", "meet"),
    /Line 1/,
  );
  assert.throws(() => T.pasted("Jo: Hello", "txt", "__proto__"), /Choose/);
});

test("Zoom VTT and numbered SRT keep source times through review, follow-up and encrypted restore", async () => {
  const V = globalThis.MinutesVaultCore;
  const B = globalThis.MinutesVaultBackup;
  const phrase = crypto.randomUUID();
  const vault = await V.createVault(phrase);
  const key = await V.importDataKey(vault.dataKey);
  for (const [type, input] of [
    [
      "vtt",
      "WEBVTT\n\n00:01.010 --> 00:03.000\n<v Jo>We agreed to meet on 15 May.</v>\n\n00:04.005 --> 00:06.000\nLee: I will send the finished artwork on Friday.",
    ],
    [
      "srt",
      "1\n00:00:01,010 --> 00:00:03,000\nJo: We agreed to meet on 15 May.\n\n2\n00:00:04,005 --> 00:00:06,000\nLee: I will send the finished artwork on Friday.",
    ],
  ]) {
    const doc = prepare(
      await T.read(new File([input], "sample." + type), "zoom"),
      true,
    );
    assert.deepEqual(
      doc.captions.map((row) => row.at - doc.startedAt),
      [1010, 4005],
    );
    assert.equal(X.build(X.source(doc)).format, type);
    let review = await R.scan(null, doc, { wait: async () => {} });
    for (const [i, kind] of ["decision", "action"].entries()) {
      assert.equal(R.tag(review, i).kind, kind);
      assert.equal(R.evidence(R.context(doc), i).turnId, doc.captions[i].id);
      review = R.decide(review, doc, i, {
        kind,
        text: doc.captions[i].text,
        status: "approved",
      });
    }
    const drafts = R.compose(review, doc);
    for (const draft of [drafts.minutes, drafts.email]) {
      assert.match(draft, /finished artwork/);
      assert.match(draft, /15 May/);
    }
    const saved = S.toLosslessJson(doc);
    const encrypted = await B.sealText(vault.header, key, saved);
    assert.equal(await B.openText(encrypted, phrase), saved);
  }
});
