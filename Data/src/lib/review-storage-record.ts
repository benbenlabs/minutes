import { z } from "zod";
import { jsonStringFitsUtf8Budget } from "./json-string-budget.ts";
import { SPEAKER_KINDS, type TranscriptDocumentV2 } from "./transcript-contract.generated.ts";
import {
  migrateArchiveEntries,
  sameReviewValue,
  serializeReviewLibrary,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";
import { nativeReviewEvidence, nativeVaultBackupSet } from "./native-vault.generated.mjs";
import {
  draftRecoverySchema,
  REVIEW_DRAFT_ANCHOR_MAX_BYTES,
  REVIEW_DRAFT_MAX_BYTES,
} from "./review-draft-schema.ts";

const id = z.string().min(1);
const timestamp = z.number().min(0).max(8.64e15);
const counter = z.number().int().min(0);
const healthState = z.enum([
  "waiting",
  "captions-active",
  "captions-off",
  "selector-warning",
  "meeting-unavailable",
  "paused",
  "ended",
  "storage-error",
]);

// Validation only: the original serialized record is returned unchanged. Never run
// importer normalization, text repair, defaults or filtering during library recovery.
const documentSchema = z
  .looseObject({
    schemaVersion: z.literal(2),
    id,
    title: z.string(),
    rawTitle: z.string(),
    titleSource: z.enum(["detected", "custom"]),
    revision: counter,
    captureStatus: z.enum(["waiting", "capturing", "paused", "ended"]),
    saveStatus: z.enum(["saved", "saving", "error"]),
    startedAt: timestamp,
    updatedAt: timestamp,
    endedAt: timestamp.nullable(),
    captureHealth: z.looseObject({
      lastCaptionAt: timestamp.nullable(),
      lastSavedAt: timestamp.nullable(),
      lastSavedRevision: counter,
      currentState: healthState,
      timeline: z.array(z.looseObject({ id, state: healthState, at: timestamp })),
      replayWarningCount: counter,
    }),
    meetingBrief: z.looseObject({ overview: z.string(), updatedAt: timestamp }),
    annotations: z.array(
      z.looseObject({
        id,
        kind: z.enum(["highlight", "bookmark", "decision", "question", "action"]),
        text: z.string(),
        turnIds: z.array(id),
        done: z.boolean(),
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ),
    corrections: z.array(z.looseObject({ turnId: id, text: z.string(), updatedAt: timestamp })),
    glossary: z.array(
      z.looseObject({
        id,
        term: z.string(),
        replacement: z.string(),
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ),
    provenance: z
      .looseObject({
        kind: z.literal("combined"),
        sourceSessionIds: z.array(id),
        combinedAt: timestamp,
      })
      .optional(),
    recoverySnapshots: z
      .array(
        z.strictObject({
          sourceSessionId: id.refine((value) => value.trim().length > 0),
          sourceRevision: counter.max(Number.MAX_SAFE_INTEGER),
          snapshotUpdatedAt: timestamp,
          recoveredAt: timestamp,
        }),
      )
      .optional(),
    captionDelivery: z
      .strictObject({
        unconfirmedCount: counter.max(Number.MAX_SAFE_INTEGER),
        updatedAt: timestamp,
      })
      .optional(),
    speakers: z.array(
      z.looseObject({
        id,
        kind: z.enum(SPEAKER_KINDS),
        displayName: z.string(),
        rawLabels: z.array(z.string()),
      }),
    ),
    captions: z.array(
      z.looseObject({
        id,
        sourceTurnId: id,
        rawSpeakerLabel: z.string(),
        speakerId: id.optional(),
        text: z.string(),
        at: timestamp,
        updatedAt: timestamp,
      }),
    ),
  })
  .superRefine((document, context) => {
    const fail = (message: string) => context.addIssue({ code: "custom", message });
    if (!document.id.trim() || !document.title.trim())
      fail("The v2 backup needs a nonblank meeting ID and title.");
    const unique = (values: string[]) =>
      values.every((value) => value.trim().length > 0) && new Set(values).size === values.length;
    for (const [label, ids] of [
      ["speaker", document.speakers.map((speaker) => speaker.id)],
      ["turn", document.captions.map((turn) => turn.id)],
      ["source-turn", document.captions.map((turn) => turn.sourceTurnId)],
      ["capture event", document.captureHealth.timeline.map((event) => event.id)],
      ["annotation", document.annotations.map((annotation) => annotation.id)],
      ["correction target", document.corrections.map((correction) => correction.turnId)],
      ["glossary entry", document.glossary.map((entry) => entry.id)],
    ] as const) {
      if (!unique(ids)) fail(`The v2 backup has duplicate or blank ${label} IDs.`);
    }
    const speakers = new Set(document.speakers.map((speaker) => speaker.id));
    const turns = new Set(document.captions.map((turn) => turn.id));
    if (
      document.captions.some(
        (turn) => turn.speakerId !== undefined && !speakers.has(turn.speakerId),
      )
    )
      fail("A caption references a speaker missing from this backup.");
    if (
      document.annotations.some((annotation) => annotation.turnIds.some((id) => !turns.has(id))) ||
      document.corrections.some((correction) => !turns.has(correction.turnId))
    )
      fail("An annotation or correction references a turn missing from this backup.");
  }) satisfies z.ZodType<TranscriptDocumentV2>;

const warningSchema = z.looseObject({
  code: z.enum([
    "timestamps-inferred",
    "timestamps-missing",
    "suspected-repeated-window",
    "metadata-defaulted",
    "recovered-snapshot",
    "caption-delivery-unconfirmed",
  ]),
  message: z.string(),
  turnIds: z.array(id).optional(),
});

const legacyRecordSchema = z.looseObject({
  version: z.literal(2),
  state: z.looseObject({
    document: documentSchema,
    archives: z.array(documentSchema),
    importWarnings: z.array(warningSchema),
  }),
});

const archiveEntrySchema = z
  .looseObject({
    key: id,
    savedAt: timestamp.nullable(),
    document: documentSchema,
    importWarnings: z.array(warningSchema),
    sourceEntryKeys: z.array(id).optional(),
    recoveredFieldDrafts: z
      .array(z.looseObject({ label: z.string(), value: z.string() }))
      .optional(),
    recoveredEditorDraft: draftRecoverySchema.optional(),
  })
  .superRefine((entry, context) => {
    const draft = entry.recoveredEditorDraft;
    if (!draft) return;
    try {
      const { anchor, snapshot } = draft;
      const base: unknown = JSON.parse(anchor.document);
      const encoder = new TextEncoder();
      const slots = snapshot.edits.map((edit) =>
        edit.kind === "overview" ? "overview" : `correction:${edit.turnId}`,
      );
      const turns = new Set(entry.document.captions.map((turn) => turn.id));
      if (
        anchor.draftId !== snapshot.draftId ||
        anchor.documentSha256 !== snapshot.documentSha256 ||
        encoder.encode(JSON.stringify(anchor)).byteLength > REVIEW_DRAFT_ANCHOR_MAX_BYTES ||
        encoder.encode(JSON.stringify(snapshot)).byteLength > REVIEW_DRAFT_MAX_BYTES ||
        !sameReviewValue(base, entry.document) ||
        new Set(slots).size !== slots.length ||
        snapshot.edits.some((edit) => edit.kind === "correction" && !turns.has(edit.turnId))
      )
        throw Error();
    } catch {
      context.addIssue({ code: "custom", message: "Invalid portable editor recovery evidence" });
    }
    // Digest verification is asynchronous and belongs to portable preview and
    // explicit editor recovery, not a synchronous library-shape validator.
  });

const historyRecordSchema = z
  .looseObject({
    version: z.union([z.literal(3), z.literal(4)]),
    state: z.looseObject({
      document: documentSchema,
      archives: z.array(archiveEntrySchema),
      importWarnings: z.array(warningSchema),
      reviewEvidence: z
        .custom<NonNullable<ReviewLibrarySnapshot["reviewEvidence"]>>((value) => {
          try {
            nativeReviewEvidence.validateSnapshotShape(value);
            return true;
          } catch {
            return false;
          }
        })
        .optional(),
    }),
  })
  .superRefine((record, context) => {
    if ((record.version === 4) !== Object.hasOwn(record.state, "reviewEvidence"))
      context.addIssue({ code: "custom", message: "Unsupported recovery library version" });
    const entries = new Map(record.state.archives.map((entry) => [entry.key, entry]));
    if (entries.size !== record.state.archives.length)
      context.addIssue({ code: "custom", message: "Duplicate library version key" });
    for (const entry of record.state.archives) {
      if (!entry.sourceEntryKeys) continue;
      if (
        new Set(entry.sourceEntryKeys).size !== entry.sourceEntryKeys.length ||
        entry.document.provenance?.kind !== "combined" ||
        entry.sourceEntryKeys.some(
          (key) =>
            key === entry.key ||
            (entries.has(key) &&
              !entry.document.provenance!.sourceSessionIds.includes(entries.get(key)!.document.id)),
        )
      )
        context.addIssue({ code: "custom", message: "Invalid combined source version reference" });
    }
  });

export function isReviewDocument(value: unknown): value is TranscriptDocumentV2 {
  return documentSchema.safeParse(value).success;
}

export function inspectReviewDocument(
  value: unknown,
): { ok: true; document: TranscriptDocumentV2 } | { ok: false; message: string } {
  const checked = documentSchema.safeParse(value);
  if (!checked.success)
    return {
      ok: false,
      // Only our constant refinement messages are safe to show. Never expose
      // Zod input snippets or unknown-field contents in import diagnostics.
      message:
        checked.error.issues.find((issue) => issue.code === "custom")?.message ??
        "The v2 backup contains missing, invalid or unsupported fields or timestamps.",
    };
  return { ok: true, document: value as TranscriptDocumentV2 };
}

const damagedStorage = () =>
  new Error("Saved review data is damaged or unsupported. The stored record has not been changed.");

/** Full validation and read-only legacy migration, without constructing unused
 * hydration/write strings. The parsed snapshot belongs to this call only: no
 * cross-operation cache or authority to skip a later storage/revision check. */
export function inspectReviewStorageRecord(value: unknown): {
  sourceVersion: 2 | 3 | 4;
  record: z.infer<typeof historyRecordSchema>;
} {
  try {
    if (typeof value !== "string") throw new Error("Unexpected stored type");
    const parsed: unknown = JSON.parse(value);
    let migrated = parsed;
    const legacy =
      parsed !== null && typeof parsed === "object" && "version" in parsed && parsed.version === 2;
    if (legacy) {
      const checked = legacyRecordSchema.safeParse(parsed);
      if (!checked.success) throw new Error("Unsupported legacy shape");
      // Keep parsed unknown fields, not the validator's projected output.
      const source = parsed as typeof checked.data;
      migrated = {
        ...source,
        version: 3,
        state: {
          ...source.state,
          archives: migrateArchiveEntries(source.state.archives),
        },
      };
    }
    const checked = historyRecordSchema.safeParse(migrated);
    if (!checked.success) throw new Error("Unsupported stored shape");
    return {
      sourceVersion: legacy ? 2 : checked.data.version,
      record: migrated as typeof checked.data,
    };
  } catch {
    // Do not expose parser snippets, document names or caption text in diagnostics.
    throw damagedStorage();
  }
}

export function validateReviewStorageRecord(value: unknown): {
  serialized: string | null;
  hydrationValue: string | null;
  writeValue: string | null;
} {
  // IDBObjectStore.get returns undefined for a missing key. Null is a stored value,
  // not evidence that the user has no meetings.
  if (value === undefined) return { serialized: null, hydrationValue: null, writeValue: null };
  const { sourceVersion, record } = inspectReviewStorageRecord(value);
  try {
    // Match Zustand's partialized representation for write deduplication only.
    // Pretty printing or envelope key order must not cause hydration to rewrite data.
    return {
      serialized: value as string,
      // Read-only migration in memory. First edited v3 write copies the exact v2
      // bytes in the same transaction as its compare-and-swap (see storage).
      // Zustand's in-memory protocol remains 3; the trusted adapter translates
      // to/from disk 4, retaining recovery data. No on-read storage migration.
      hydrationValue:
        sourceVersion === 4
          ? JSON.stringify({ ...record, version: 3 })
          : sourceVersion === 2
            ? JSON.stringify(record)
            : (value as string),
      writeValue: serializeReviewLibrary(record.state),
    };
  } catch {
    throw damagedStorage();
  }
}

/** Format v2 wrapper label; review-vault.ts also reads the v1 label. */
export const REVIEW_STATE_FORMAT = "minutes-review-state";

/** One framing/size contract for preflight and encryption. JSON escaping of
 * retained original text also consumes space; count the actual vault payload. */
export function encodeReviewVaultRecord(name: string, value: string): string {
  return encodeCompleteReviewVaultRecord(name, value);
}

/** Complete-library storage uses authenticated sets above the legacy threshold.
 * Keep the legacy encoder bounded for old-format callers; do not raise its codec limit. */
export function encodeCompleteReviewVaultRecord(
  name: string,
  value: string,
  nativeSources = false,
): string {
  return JSON.stringify(prepareReviewVaultRecord(name, value, nativeSources).frame);
}

export class ReviewStorageCapacityError extends Error {
  readonly limitBytes: number;
  constructor(limit: number) {
    super(
      `This combined review library exceeds the ${limit / 1024 / 1024} MiB encrypted-storage limit. Keep the backup file and this browser profile; nothing was saved or restored.`,
    );
    this.name = "ReviewStorageCapacityError";
    this.limitBytes = limit;
  }
}

/** Check the exact escaped size and the storage schema without allocating a
 * second copy of the whole record on restore preview. Only a writer needs
 * to serialize the frame. Evidence is scoped to this one operation. */
export function prepareReviewVaultRecord(name: string, value: string, nativeSources = false) {
  const limit = nativeVaultBackupSet.MAX_LAUNCH_PLAINTEXT_BYTES;
  const frame = {
    format: REVIEW_STATE_FORMAT,
    version: nativeSources ? 2 : 1,
    name,
    value: "",
    ...(nativeSources ? { requiredFeatures: ["native-sources-v1"] } : {}),
  };
  const overhead = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
  // Refuse before JSON.parse/schema validation or a second full escaped string.
  // Validation still runs for every value that fits, before encryption or writes.
  if (!jsonStringFitsUtf8Budget(value, limit - overhead))
    throw new ReviewStorageCapacityError(limit);
  const { sourceVersion, record } = inspectReviewStorageRecord(value);
  return {
    frame: { ...frame, value },
    sourceVersion,
    evidence: record.state.reviewEvidence,
  };
}
