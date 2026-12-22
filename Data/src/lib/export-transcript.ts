import * as review from "./caption-types.ts";
import type { CaptionTurn, TimestampConfidence, TranscriptDocumentV2 } from "./caption-types.ts";
import { captionDeliveryWarning } from "./transcript-contract.generated.ts";
import { importV2Document } from "./import-v2-document.ts";
import {
  nativeReviewEvidence,
  nativeTranscriptCore,
  nativeVaultBackup,
  nativeVaultBackupSet,
} from "./native-vault.generated.mjs";
import {
  collectReviewBackupVersions,
  parseCompleteReviewBackup,
  parseReviewBackup,
  reviewBackupDigest,
} from "./review-backup.ts";
import {
  type ReviewLibrarySnapshot,
  reviewLibrarySnapshot,
  sameReviewValue,
} from "./review-library.ts";
import { withPortableDrafts } from "./review-portable-drafts.ts";
import { inspectReviewDocument, inspectReviewStorageRecord } from "./review-storage-record.ts";
import { readRetainedReviewOriginal } from "./review-evidence.ts";
import { recordByteLength } from "./review-vault-record-store.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";

export { mergeTranscriptDocuments } from "./merge-transcript.ts";

type Meeting = TranscriptDocumentV2;
export type TranscriptSourceFormat =
  "minutes-v2-json" | "legacy-json" | "minutes-markdown" | "plain-text";

export type ParseWarning = {
  code:
    | "metadata-defaulted"
    | "caption-delivery-unconfirmed"
    | "recovered-snapshot"
    | "timestamps-inferred"
    | "timestamps-missing"
    | "suspected-repeated-window";
  message: string;
  turnIds?: string[];
};

type ImportError = {
  code: "empty" | "invalid-json" | "script" | "unsupported" | "invalid-document";
  message: string;
  action: string;
};

export type ParseResult =
  | { ok: false; error: ImportError }
  | {
      ok: true;
      document: Meeting;
      timestampConfidence: TimestampConfidence;
      warnings: ParseWarning[];
      sourceFormat: TranscriptSourceFormat;
    };

const recoveryMessage =
  "Recovered snapshot — completeness unverified. Newer changes may be missing.";

function evidence(meeting: Meeting) {
  const notices: ParseWarning[] = [];
  const delivery = captionDeliveryWarning(meeting);
  if (delivery) notices.push({ code: "caption-delivery-unconfirmed", message: delivery });
  if (meeting.recoverySnapshots?.length)
    notices.push({ code: "recovered-snapshot", message: recoveryMessage });
  return notices;
}

function success(
  document: Meeting,
  sourceFormat: TranscriptSourceFormat,
  timestampConfidence: TimestampConfidence,
  added: string[] = [],
): ParseResult {
  const warnings = evidence(document);
  if (added.length) {
    warnings.unshift({
      code: "metadata-defaulted",
      message: `This older v2 export omitted ${added.join(", ")}. Empty review metadata was added; missing capture history is not evidence of an uninterrupted meeting. Supplied fields and caption timestamps were preserved.`,
    });
  }
  if (timestampConfidence === "inferred")
    warnings.push({
      code: "timestamps-inferred",
      message:
        "This source had no reliable timeline. Original order was kept and timestamps were inferred.",
    });
  if (timestampConfidence === "none")
    warnings.push({
      code: "timestamps-missing",
      message: "This source had no timestamps. Original turn order was preserved.",
    });
  for (const { repeatedStart, length } of review.suspectedReplayWindows(document.captions)) {
    const end = repeatedStart + length;
    const rows = document.captions.slice(repeatedStart, end);
    warnings.push({
      code: "suspected-repeated-window",
      message: `Turns ${repeatedStart + 1}–${end} repeat an earlier window. Review them before removing anything.`,
      turnIds: rows.map(({ id }) => id),
    });
  }
  return { ok: true, document, sourceFormat, timestampConfidence, warnings };
}

function failure(code: ImportError["code"], message: string, action: string): ParseResult {
  return { ok: false, error: { code, message, action } };
}

// Match only a standalone capture program, and only after JSON routing.
// Consume each leading comment once, even for long runs of blank lines.
export function isInjectorScript(raw: string) {
  if (!(raw.includes("Minutes") || raw.includes("Byline"))) return false;
  if (!raw.includes("MutationObserver") || !raw.includes("SELECTORS")) return false;
  const comment = /(?:\/\*[\s\S]*?\*\/|\/\/[^\r\n]*(?:\r?\n|$))\s*/y;
  const input = raw.trimStart();
  let offset = 0;
  while (comment.test(input)) offset = comment.lastIndex;
  return /^\(\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$]\w*)\s*=>)/.test(
    input.slice(offset),
  );
}

const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i;
const stripBullet = (s: string) => s.replace(/^[·•–—-]\s*/, "").trim();

export function parseTimeToken(raw: string): number | null {
  const token = stripBullet(raw);
  if (/^\d{4}-\d{2}-\d{2}T/.test(token)) {
    const time = Date.parse(token);
    return Number.isFinite(time) ? time : null;
  }
  const parts = clock.exec(token);
  if (!parts) return null;
  const [, first, second, third, suffix] = parts;
  if (!suffix) {
    return token.split(":").reduce((total, n) => total * 60 + Number(n), 0) * 1000;
  }
  const hour = (Number(first) % 12) + (suffix.toUpperCase() === "PM" ? 12 : 0);
  return new Date().setHours(hour, Number(second), Number(third || 0), 0);
}

type RecordData = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordData => !!value && typeof value === "object";
const hasNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const atOr = (value: unknown, fallback: number) =>
  hasNumber(value) && value >= 0 ? value : fallback;

function importTarget(title?: string, now?: number, id?: string) {
  return review.createTranscriptDocument({
    id,
    title: title ?? "Imported from Teams",
    now,
    captureStatus: "ended",
  });
}

function complete(
  document: Meeting,
  format: TranscriptSourceFormat,
  confidence: TimestampConfidence,
) {
  const turns = document.captions;
  document.endedAt = document.updatedAt = turns.at(-1)?.at ?? document.startedAt;
  document.revision = turns.length ? 1 : 0;
  // Reject an unsavable conversion before replacing the open review.
  if (!document.id.trim()) {
    return failure(
      "invalid-document",
      "The meeting ID is blank.",
      "Keep the source and choose a file with a valid meeting ID.",
    );
  }
  const checked = inspectReviewDocument(document);
  if (!checked.ok) {
    return failure(
      "invalid-document",
      checked.message,
      "Keep the original file. Check its dates and identifiers before importing another copy.",
    );
  }
  return success(checked.document, format, confidence);
}

function legacy(rows: unknown[], parent?: RecordData) {
  const aliases: RecordData = isRecord(parent?.aliases) ? parent.aliases : {};
  const first = rows.find((row) => isRecord(row) && hasNumber(row.at));
  const document = importTarget(
    typeof parent?.title === "string" ? parent.title : undefined,
    isRecord(first) && hasNumber(first.at) ? first.at : undefined,
    typeof parent?.id === "string" ? parent.id : undefined,
  );
  // Some v1 exporters reused a row key for distinct remarks. Preserve each
  // remark and the first key without creating an invalid v2 record.
  const rowIds = new Set<string>();
  const sourceIds = new Set<string>();
  function distinct(used: Set<string>, key: string) {
    let candidate = key;
    for (let n = 2; used.has(candidate); ++n) candidate = key + "-" + n;
    used.add(candidate);
    return candidate;
  }
  let allTimed = rows.length > 0;
  for (const [index, item] of rows.entries()) {
    if (!isRecord(item) || !hasNumber(item.at)) allTimed = false;
    if (!isRecord(item)) continue;
    const text = review.normalizeText(parent ? item.text : (item.Text ?? item.text));
    if (!text) continue;
    const name = parent ? (item.name ?? item.rawSpeakerLabel) : (item.Name ?? item.name);
    const rawSpeakerLabel = review.normalizeText(name) || "Unknown speaker";
    const alias = aliases[rawSpeakerLabel];
    const speaker = review.ensureSpeaker(
      document,
      rawSpeakerLabel,
      typeof alias === "string" ? alias : undefined,
    );
    const at = atOr(item.at, document.startedAt + index);
    const seed = "legacy-" + index;
    document.captions.push({
      id: distinct(
        rowIds,
        (parent && review.normalizeText(item.id)) || review.createId("turn", seed),
      ),
      sourceTurnId: distinct(
        sourceIds,
        (parent && review.normalizeText(item.sourceTurnId)) || seed,
      ),
      rawSpeakerLabel,
      speakerId: speaker.id,
      text,
      at,
      updatedAt: parent ? atOr(item.updatedAt, at) : at,
    });
  }
  return complete(document, "legacy-json", allTimed ? "exact" : "inferred");
}

const backups = new Set([
  "minutes-archive",
  "byline-archive",
  "sureminutes-archive",
  "minutes-encrypted-backup",
  "sureminutes-encrypted-backup",
  "minutes-encrypted-backup-set",
  "sureminutes-encrypted-backup-set",
]);

function readJson(input: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return failure(
      "invalid-json",
      "The JSON file is incomplete or malformed.",
      "Export the meeting again, or choose the readable Markdown file.",
    );
  }
  if (Array.isArray(value)) return legacy(value);
  if (isRecord(value)) {
    if (backups.has(String(value.format)))
      return failure(
        "unsupported",
        "This file is a full library backup, not a single transcript.",
        "Choose Meetings → Restore backup to preview all saved reviews without replacing your current review.",
      );
    if (value.schemaVersion === 2) {
      const checked = importV2Document(value);
      if (!checked.ok)
        return failure(
          "invalid-document",
          checked.message,
          "Keep this original file. Choose an unmodified v2 backup, or recover a separate copy with explicit field and identity mapping.",
        );
      return success(checked.document, "minutes-v2-json", "exact", checked.addedFields);
    }
    if (Object.hasOwn(value, "schemaVersion") && value.schemaVersion !== 1)
      return failure(
        "unsupported",
        "This transcript uses an unsupported schema version. No data was imported.",
        "Keep the original file and use a compatible Minutes version. Do not change the version number by hand.",
      );
    if (Array.isArray(value.captions)) return legacy(value.captions, value);
  }
  return failure(
    "unsupported",
    "This JSON does not contain a supported Minutes transcript.",
    "Choose a Minutes v2 export or a legacy file with a captions array.",
  );
}

type Speech = { label: string; time: number | null; fragments: string[] };

function speakerLine(line: string): Speech | undefined {
  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(line);
  if (bold) {
    const suffix = bold[2].trim();
    const time = stripBullet(suffix);
    const timed = clock.test(time) || /^\d{4}-\d{2}-\d{2}T\S+$/i.test(time);
    return {
      label: bold[1].trim(),
      time: timed ? parseTimeToken(suffix) : null,
      fragments: timed ? [] : [suffix.replace(/^[·•]\s*/, "")],
    };
  }
  const named = /^(?:\[(.*?)\]\s*)?([^:]{2,80}):\s+(.+)$/.exec(line);
  if (!named || /^https?$/i.test(named[2].trim())) return;
  return {
    label: named[2].trim(),
    time: parseTimeToken(named[1] ?? ""),
    fragments: [named[3].trim()],
  };
}

function deliveryCount(line: string) {
  const message = line.replace(/^> /, "");
  const count = Number(/^Caption delivery unconfirmed: (\d+) /.exec(message)?.[1]);
  if (!(Number.isSafeInteger(count) && count > 0)) return 0;
  const expected = captionDeliveryWarning({
    captionDelivery: { unconfirmedCount: count, updatedAt: 0 },
  });
  return message.replace(/: 0+(\d+) /, ": $1 ") === expected ? count : 0;
}

function readLines(input: string) {
  const lines = input.split(/\r?\n/).map((line) => line.trim());
  const title = lines.find((line) => /^#\s+/.test(line))?.replace(/^#\s+/, "");
  const origin = Date.parse(/started\s+(\d{4}-\d{2}-\d{2}T[^\s_]+)/i.exec(input)?.[1] ?? "");
  const document = importTarget(title, Number.isNaN(origin) ? undefined : origin);
  let confidence: TimestampConfidence = origin ? "inferred" : "none";
  let current: Speech | undefined;

  function append(speech: Speech, fallback = false) {
    const text = review.normalizeText(speech.fragments.join("\n"));
    if (!text) return;
    const index = document.captions.length;
    let at = document.startedAt + index;
    if (speech.time !== null) {
      if (speech.time < 1e11) {
        at = document.startedAt + speech.time;
        if (confidence !== "exact") confidence = "elapsed";
      } else {
        at = speech.time;
        confidence = "exact";
      }
    }
    const speaker = review.ensureSpeaker(document, speech.label);
    document.captions.push({
      id: review.createId("turn", fallback ? "plain-text" : "text-" + index),
      sourceTurnId: "import-" + index,
      rawSpeakerLabel: speech.label,
      speakerId: speaker.id,
      text,
      at,
      updatedAt: at,
    });
  }

  // Only the marked export format has a non-speech preface and correction notes.
  // Other input can contain the same phrases as ordinary conversation.
  const header = lines
    .map((line) => /^_Captured with (?:Minutes|Byline|SureMinutes) · (\d+) turns? · /i.exec(line))
    .find(Boolean);
  const transcriptStart = header ? lines.indexOf("## Transcript") : -1;
  const ambiguous = () =>
    failure(
      "invalid-document",
      "This readable export does not have one complete transcript section.",
      "Keep the original and import the meeting's JSON export to preserve all its data.",
    );
  if (header && (transcriptStart < 0 || lines.lastIndexOf("## Transcript") !== transcriptStart)) {
    return ambiguous();
  }
  let original = false;
  for (const [lineNumber, line] of lines.entries()) {
    if (!line || /^#+\s/.test(line) || /^_Captured with (?:Minutes|Byline|SureMinutes)/i.test(line))
      continue;
    if (!current) {
      const unconfirmedCount = deliveryCount(line);
      if (unconfirmedCount) {
        document.captionDelivery = { unconfirmedCount, updatedAt: document.startedAt };
        continue;
      }
    }
    if (transcriptStart >= 0) {
      if (lineNumber <= transcriptStart) continue;
      if (!/^\*\*.+?\*\*\s*[·•–—-]\s*(?:\d+:\d{2}(?::\d{2})?|\d{4}-\d{2}-\d{2}T\S+)$/.test(line)) {
        if (!current) return ambiguous();
        if (current.fragments.length && line.startsWith("_Original caption:_")) original = true;
        if (!original) current.fragments.push(line);
        continue;
      }
      original = false;
    }
    const speech = speakerLine(line);
    if (!speech) current?.fragments.push(line);
    else {
      if (current) append(current);
      current = speech;
    }
  }
  if (current) append(current);
  if (header && (!document.captions.length || document.captions.length !== Number(header[1]))) {
    return ambiguous();
  }
  if (!document.captions.length)
    append({ label: "Unknown speaker", time: null, fragments: [input] }, true);
  const markdown = title !== undefined || /\*\*.+?\*\*/.test(input);
  return complete(document, markdown ? "minutes-markdown" : "plain-text", confidence);
}

export function parsePastedTranscript(raw: string): ParseResult {
  const input = raw.trim();
  if (!input)
    return failure(
      "empty",
      "There is no transcript to import.",
      "Paste transcript text or choose a Minutes JSON/Markdown file.",
    );
  if (input[0] === "{" || input[0] === "[") return readJson(input);
  if (isInjectorScript(input))
    return failure(
      "script",
      "That is the console capture script, not a transcript.",
      "Choose the JSON or Markdown file exported after the meeting.",
    );
  return readLines(input);
}

const headings: Record<review.AnnotationKind, string> = {
  highlight: "Highlights",
  bookmark: "Bookmarks",
  decision: "Decisions",
  question: "Open questions",
  action: "Action items",
};

// Index speakers once per export. Keep the first display name if imported
// labels collide and fall back to the original label without trimming it.
function turnReader(meeting: Meeting) {
  const resolve = review.createResolvedTextResolver(meeting);
  const names = new Map<string, string>();
  for (const { id, displayName } of meeting.speakers) {
    if (!names.has(id)) names.set(id, displayName);
  }
  return (turn: CaptionTurn) => ({
    speaker:
      (turn.speakerId && names.get(turn.speakerId)) || turn.rawSpeakerLabel || "Unknown speaker",
    clock: review.formatElapsed(turn.at, meeting.startedAt),
    text: resolve(turn),
  });
}

function annotationSections({ annotations }: Meeting) {
  const blocks = [];
  for (const [kind, heading] of Object.entries(headings)) {
    const bullets: string[] = [];
    for (const entry of annotations) {
      if (entry.kind !== kind) continue;
      const check = kind === "action" ? (entry.done ? "[x] " : "[ ] ") : "";
      bullets.push("- " + check + entry.text);
    }
    if (bullets.length) blocks.push("## " + heading + "\n\n" + bullets.join("\n"));
  }
  return blocks;
}

export function toMarkdown(meeting: Meeting) {
  if (review.usesNativeTextFormat(meeting)) return nativeTranscriptCore.toMarkdown(meeting);
  const read = turnReader(meeting);
  const body = [];
  let count = 0;
  for (const row of meeting.captions) {
    const { speaker, clock, text } = read(row);
    count += review.wordCount(text);
    const original = text === row.text ? "" : "\n_Original caption:_ " + row.text;
    body.push(`**${speaker}** · ${clock}\n${text}${original}`);
  }
  const start = new Date(meeting.startedAt).toISOString();
  const blocks = [
    "# " + meeting.title,
    `_Captured with Minutes · ${body.length} turns · ${count} words · started ${start}_`,
    ...evidence(meeting).map(({ message }) => "> " + message),
  ];
  const { overview } = meeting.meetingBrief;
  if (overview) blocks.push("## Meeting brief\n\n" + overview);
  blocks.push(...annotationSections(meeting), "## Transcript", body.join("\n\n"));
  return blocks.join("\n\n") + "\n";
}

export function toPlain(meeting: Meeting) {
  const blocks = [meeting.title, ...evidence(meeting).map(({ message }) => message)];
  if (!meeting.captions.length) {
    if (review.isManualNote(meeting)) blocks.push("Written note");
    blocks.push(meeting.meetingBrief.overview);
  } else {
    const read = turnReader(meeting);
    const speech = meeting.captions.map((turn) => {
      const source = review.importedTurnSource(turn);
      const { speaker, clock, text } = read(turn);
      const pieces = [];
      if (source) pieces.push("[" + source.label + "]");
      if (!source?.untimed) pieces.push("[" + clock + "]");
      if (!source || turn.speakerId || turn.rawSpeakerLabel) pieces.push(speaker + ":");
      pieces.push(text);
      return pieces.join(" ");
    });
    blocks.push(speech.join("\n"));
  }
  return blocks.join("\n\n");
}

const jsonMime = "application/json";
const serialize = (value: unknown) => JSON.stringify(value, null, 2);

function download(name: string, text: string, type = jsonMime) {
  const anchor = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function filename(meeting: Meeting) {
  const safe = Array.from(meeting.title, (ch) =>
    ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? " " : ch,
  )
    .join("")
    .replace(/[. ]+$/, "")
    .replace(/\s+/g, " ")
    .slice(0, 120);
  const time = new Date(meeting.startedAt);
  const day = time.toISOString().slice(0, 10);
  const hhmm = time.toISOString().split("T")[1].slice(0, 5).replace(":", "");
  return day + "_" + hhmm + " — " + (safe || "Minutes meeting");
}

export function exportTranscript(format: "md" | "txt" | "json", meeting: Meeting) {
  const name = filename(meeting);
  switch (format) {
    case "md":
      return download(name + ".md", toMarkdown(meeting), "text/markdown");
    case "txt":
      return download(name + ".txt", toPlain(meeting), "text/plain");
    default:
      return download(name + ".json", serialize(meeting));
  }
}

// Share the restore reader's checksum function, and hash records serially
// to bound transient allocations when exporting a large library.
export async function createReviewBackup(documents: Meeting[]) {
  const records: Array<{ checksum: string; document: Meeting }> = [];
  const snapshot = structuredClone(documents);
  for (const item of snapshot) {
    const document = JSON.parse(JSON.stringify(item)) as Meeting;
    records.push({ checksum: await reviewBackupDigest(document), document });
  }
  return {
    format: "minutes-archive",
    formatVersion: 1,
    source: "minutes-review",
    exportedAt: new Date().toISOString(),
    documentCount: snapshot.length,
    documents: records,
  };
}

function envelopeVersion(snapshot: ReviewLibrarySnapshot) {
  if (snapshot.reviewEvidence !== undefined) return 4;
  return snapshot.archives.some((entry) => entry.recoveredEditorDraft) ? 2 : 1;
}

export async function createReviewLibraryBackup(
  library: ReviewLibrarySnapshot,
  fieldDrafts: ReviewFieldDraft[] = [],
  editorDrafts: readonly ReviewDraftRecovery[] = [],
) {
  const reviewDraftFields = structuredClone(fieldDrafts);
  const state = await withPortableDrafts(library, editorDrafts);
  const documents = [state.document, ...state.archives.map(({ document }) => document)];
  const archive = await createReviewBackup(documents);
  return {
    ...archive,
    formatVersion: envelopeVersion(state),
    reviewLibrary: { formatVersion: 1, checksum: await reviewBackupDigest(state), state },
    reviewDraftFields,
    reviewDraftFieldsChecksum: await reviewBackupDigest(reviewDraftFields),
  };
}

export type SavedReviewBackupReader = () => Promise<{
  library: string;
  drafts: ReviewDraftRecovery[];
}>;

async function includeSavedVersions(memory: ReviewLibrarySnapshot, serialized: string) {
  const saved = reviewLibrarySnapshot(inspectReviewStorageRecord(serialized).record.state);
  if (sameReviewValue(memory, saved)) return memory;
  // Use restore's key and provenance mapping for different versions of the
  // same meeting. This collection exists only inside the exported archive.
  const archive = await createReviewLibraryBackup(saved);
  const result = await parseCompleteReviewBackup(
    JSON.stringify(nativeReviewEvidence.compactBackup(archive)),
  );
  if (!result.ok) throw new Error("The saved library could not be verified.");
  const collected = await collectReviewBackupVersions(memory, result.preview);
  return collected.library;
}

export async function createCollectedReviewBackup(
  library: ReviewLibrarySnapshot,
  fieldDrafts: ReviewFieldDraft[],
  readSavedSnapshot: SavedReviewBackupReader,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const current = structuredClone(library);
  const fields = structuredClone(fieldDrafts);
  const saved = await readSavedSnapshot();
  signal?.throwIfAborted();
  const drafts = structuredClone(saved.drafts);
  const merged = await includeSavedVersions(current, saved.library);
  signal?.throwIfAborted();
  const backup = await createReviewLibraryBackup(merged, fields, drafts);
  signal?.throwIfAborted();
  return backup;
}

type Protection = { encrypt: (raw: string) => Promise<string>; signal?: AbortSignal };
type Transport = Partial<Protection>;
type Limit = "encrypted" | "file";

const capacityAdvice: Record<Limit, string> = {
  encrypted:
    "This complete backup exceeds the 32 MiB launch content limit. Nothing was downloaded. Keep this browser profile and all previous backups. Individual meeting JSON exports do not include saved editor drafts or retained originals; they are not a complete recovery copy.",
  file: "This full backup exceeds the 32 MiB launch content limit. Nothing was downloaded. Keep this browser profile and use individual meeting JSON exports (unencrypted). Individual exports do not include saved editor drafts or retained originals; do not delete those copies.",
};

export class ReviewBackupCapacityError extends Error {
  readonly limit: Limit;
  constructor(limit: Limit) {
    super(capacityAdvice[limit]);
    this.name = "ReviewBackupCapacityError";
    this.limit = limit;
  }
}

const launchLimit = nativeVaultBackupSet.MAX_LAUNCH_PLAINTEXT_BYTES;
const transportLimit = Math.min(launchLimit, nativeVaultBackup.MAX_PLAINTEXT_BYTES);
const failedVerification = "The backup could not be verified. Nothing was downloaded.";

function requiresCompactCopy(library: ReviewLibrarySnapshot, limit: Limit) {
  // Count the mandatory copy before cloning the library or reading peer data.
  let bytes = 0;
  try {
    bytes = nativeVaultBackupSet.accountLaunchText(JSON.stringify(library.document), bytes);
    for (const { document } of library.archives) {
      bytes = nativeVaultBackupSet.accountLaunchText(JSON.stringify(document), bytes);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "backup-launch-capacity")
      throw new ReviewBackupCapacityError(limit);
    throw error;
  }
  return 2 * bytes > transportLimit;
}

export async function exportReviewBackup(
  library: ReviewLibrarySnapshot,
  fieldDrafts: ReviewFieldDraft[] = [],
  options: Transport & { readSavedSnapshot?: SavedReviewBackupReader } = {},
) {
  const { signal, encrypt, readSavedSnapshot } = options;
  signal?.throwIfAborted();
  const compact = requiresCompactCopy(library, encrypt ? "encrypted" : "file");
  const backup = readSavedSnapshot
    ? await createCollectedReviewBackup(library, fieldDrafts, readSavedSnapshot, signal)
    : await createReviewLibraryBackup(library, fieldDrafts);
  signal?.throwIfAborted();
  if (!compact) return exportReviewBackupFile(serialize(backup), options);

  // Match JSON's projection of absent fields before comparing positional
  // references. Avoid serializing both complete copies into a single string.
  const reviewLibrary = backup.reviewLibrary;
  reviewLibrary.state = JSON.parse(JSON.stringify(reviewLibrary.state));
  const reduced = nativeReviewEvidence.compactBackup(backup);
  return exportReviewBackupFile(JSON.stringify(reduced), options);
}

function fitBackup(input: string, limit: Limit) {
  const size = recordByteLength(input);
  if (size <= transportLimit) return input;
  let reduced: string;
  try {
    reduced = JSON.stringify(nativeReviewEvidence.compactBackup(JSON.parse(input)));
  } catch {
    if (size > launchLimit) throw new ReviewBackupCapacityError(limit);
    throw new Error(failedVerification);
  }
  if (recordByteLength(reduced) > launchLimit) throw new ReviewBackupCapacityError(limit);
  return reduced;
}

export async function exportReviewBackupFile(raw: string, options: Transport = {}) {
  const { signal, encrypt } = options;
  signal?.throwIfAborted();
  const text = fitBackup(raw, encrypt ? "encrypted" : "file");
  const validate = encrypt ? parseCompleteReviewBackup : parseReviewBackup;
  const result = await validate(text);
  if (!result.ok) throw new Error(failedVerification);
  signal?.throwIfAborted();
  const contents = encrypt ? await encrypt(text) : text;
  signal?.throwIfAborted();
  const time = new Date().toISOString().replace(/[.:]/g, "-");
  const extension = encrypt ? ".encrypted.json" : ".json";
  download("minutes-review-recovery-" + time + extension, contents);
}

export async function exportRetainedReviewOriginal(
  evidence: unknown,
  id: string,
  { signal, encrypt }: Protection,
) {
  signal?.throwIfAborted();
  const original = await readRetainedReviewOriginal(evidence, id, signal);
  signal?.throwIfAborted();
  const contents = await encrypt(original);
  signal?.throwIfAborted();
  download("minutes-original-" + id.slice(0, 12) + ".encrypted.json", contents);
}
