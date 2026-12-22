import { z } from "zod";

// Structure only: no storage/library imports. Cryptographic verification lives
// in review-draft-record.ts, avoiding a cycle in library recovery validation.
export const draftUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.number().int().min(0).max(8.64e15);
const counter = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const id = z.string().min(1).max(1024);
export const REVIEW_DRAFT_MAX_BYTES = 1024 * 1024;
export const REVIEW_DRAFT_ANCHOR_MAX_BYTES = 32 * 1024 * 1024;
const editSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("overview"), text: z.string() }),
  z.strictObject({
    kind: z.literal("correction"),
    turnId: id,
    initialText: z.string(),
    text: z.string(),
  }),
]);
// Format v2 label; drafts written before it keep the v1 label and stay valid.
export const REVIEW_DRAFT_FORMAT = "minutes-review-draft";
const draftFormat = z.enum([REVIEW_DRAFT_FORMAT, "sureminutes-review-draft"]);
export const draftAnchorSchema = z.strictObject({
  format: draftFormat,
  version: z.literal(1),
  kind: z.literal("anchor"),
  draftId: draftUuid,
  documentSha256: digest,
  document: z.string(),
});
export const draftSnapshotSchema = z.strictObject({
  format: draftFormat,
  version: z.literal(1),
  kind: z.literal("snapshot"),
  draftId: draftUuid,
  documentSha256: digest,
  revision: counter,
  updatedAt: timestamp,
  edits: z.array(editSchema).min(1).max(64),
});
const closedSchema = z.strictObject({
  format: draftFormat,
  version: z.literal(1),
  kind: z.literal("closed"),
  draftId: draftUuid,
  documentSha256: digest,
  revision: counter,
  updatedAt: timestamp,
});
export const draftRecordSchema = z.discriminatedUnion("kind", [
  draftAnchorSchema,
  draftSnapshotSchema,
  closedSchema,
]);
export const draftRecoverySchema = z.strictObject({
  anchor: draftAnchorSchema,
  snapshot: draftSnapshotSchema,
});
export type ReviewDraftAnchor = z.infer<typeof draftAnchorSchema>;
export type ReviewDraftSnapshot = z.infer<typeof draftSnapshotSchema>;
export type ReviewDraftClosed = z.infer<typeof closedSchema>;
export type ReviewDraftRecord = z.infer<typeof draftRecordSchema>;
export type ReviewDraftEdit = z.infer<typeof editSchema>;
export type ReviewDraftRecovery = z.infer<typeof draftRecoverySchema>;
