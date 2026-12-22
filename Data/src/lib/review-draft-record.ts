import { inspectReviewDocument } from "./review-storage-record.ts";
import {
  draftUuid as uuid,
  draftRecordSchema as recordSchema,
  REVIEW_DRAFT_MAX_BYTES,
  REVIEW_DRAFT_ANCHOR_MAX_BYTES,
  REVIEW_DRAFT_FORMAT,
  type ReviewDraftAnchor,
  type ReviewDraftSnapshot,
  type ReviewDraftRecord,
} from "./review-draft-schema.ts";
export {
  REVIEW_DRAFT_MAX_BYTES,
  REVIEW_DRAFT_ANCHOR_MAX_BYTES,
  REVIEW_DRAFT_FORMAT,
} from "./review-draft-schema.ts";
export type {
  ReviewDraftAnchor,
  ReviewDraftSnapshot,
  ReviewDraftClosed,
  ReviewDraftRecord,
  ReviewDraftEdit,
  ReviewDraftRecovery,
} from "./review-draft-schema.ts";

export function invalidReviewDraft() {
  return Object.assign(
    new Error(
      "This unfinished-work copy could not be verified. Keep the original browser data and any open editor; nothing was applied.",
    ),
    { code: "review-draft-invalid" },
  );
}

function checkedText(value: unknown, maximum: number): asserts value is string {
  if (typeof value !== "string" || !value.length || value.length > maximum)
    throw invalidReviewDraft();
  const bytes = new TextEncoder().encode(value);
  if (bytes.length > maximum || new TextDecoder().decode(bytes) !== value)
    throw invalidReviewDraft();
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  try {
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } finally {
    bytes.fill(0);
  }
}

/** Opaque per-working-copy slot. Never use a meeting name, public ID or credential. */
export function reviewDraftRecordName(draftId: string, kind: ReviewDraftRecord["kind"]) {
  if (!uuid.safeParse(draftId).success || !["anchor", "snapshot", "closed"].includes(kind))
    throw invalidReviewDraft();
  return `minutes-review-draft:v2:${draftId}:${kind}`;
}

/** Validate without repair, filtering or normalization. The caller retains the
 * exact serialized input for encryption. Unknown draft fields fail closed so a
 * credential or generic DOM field dump cannot be accepted as a typed editor. */
export async function parseReviewDraftRecord(
  name: string,
  raw: string,
): Promise<ReviewDraftRecord> {
  try {
    checkedText(raw, REVIEW_DRAFT_ANCHOR_MAX_BYTES);
    const record = recordSchema.parse(JSON.parse(raw));
    if (name !== reviewDraftRecordName(record.draftId, record.kind)) throw invalidReviewDraft();
    if (record.kind === "anchor") {
      checkedText(record.document, REVIEW_DRAFT_ANCHOR_MAX_BYTES);
      if (!inspectReviewDocument(JSON.parse(record.document)).ok) throw invalidReviewDraft();
      if ((await sha256(record.document)) !== record.documentSha256) throw invalidReviewDraft();
    } else {
      checkedText(raw, REVIEW_DRAFT_MAX_BYTES);
      if (record.kind === "closed") return record;
      const slots = record.edits.map((edit) =>
        edit.kind === "overview" ? "overview" : `correction:${edit.turnId}`,
      );
      if (new Set(slots).size !== slots.length) throw invalidReviewDraft();
    }
    return record;
  } catch {
    // Never return JSON/Zod snippets, caption content, or a partial recovery.
    throw invalidReviewDraft();
  }
}

/** Exact, independently recoverable base evidence, encrypted once per anchor.
 * Small snapshots reference its digest instead of rewriting all caption turns.
 * Nothing here reads/writes storage, generates IDs, or changes a review. */
export async function createReviewDraftAnchor(
  draftId: string,
  document: string,
): Promise<ReviewDraftAnchor> {
  const name = reviewDraftRecordName(draftId, "anchor");
  checkedText(document, REVIEW_DRAFT_ANCHOR_MAX_BYTES);
  const record: ReviewDraftAnchor = {
    format: REVIEW_DRAFT_FORMAT,
    version: 1,
    kind: "anchor",
    draftId,
    documentSha256: await sha256(document),
    document,
  };
  await parseReviewDraftRecord(name, JSON.stringify(record));
  return record;
}

/** Read-only recovery preview. The original base is always returned separately;
 * an identical public meeting ID/revision is not proof of the same working copy.
 * Even an exact match is NOT permission to apply: integration must recheck a CAS
 * baseline after the user's explicit recovery decision. No auto-merge/replay. */
export async function inspectReviewDraftRecovery(
  anchor: ReviewDraftAnchor,
  snapshot: ReviewDraftSnapshot,
  currentDocument: string | null,
) {
  // Snapshot caller-owned objects before the first await (no async mutation race).
  const anchorRaw = JSON.stringify(anchor);
  const snapshotRaw = JSON.stringify(snapshot);
  const checkedAnchor = await parseReviewDraftRecord(
    reviewDraftRecordName(anchor.draftId, "anchor"),
    anchorRaw,
  );
  const checkedSnapshot = await parseReviewDraftRecord(
    reviewDraftRecordName(checkedAnchor.draftId, "snapshot"),
    snapshotRaw,
  );
  if (
    checkedAnchor.kind !== "anchor" ||
    checkedSnapshot.kind !== "snapshot" ||
    checkedAnchor.documentSha256 !== checkedSnapshot.documentSha256
  )
    throw invalidReviewDraft();
  const source = inspectReviewDocument(JSON.parse(checkedAnchor.document));
  if (!source.ok) throw invalidReviewDraft();
  const turns = new Set(source.document.captions.map((turn) => turn.id));
  if (checkedSnapshot.edits.some((edit) => edit.kind === "correction" && !turns.has(edit.turnId)))
    throw invalidReviewDraft();
  return {
    anchor: checkedAnchor,
    snapshot: checkedSnapshot,
    currentMatches: currentDocument === checkedAnchor.document,
  };
}
