import { z } from "zod";
import { importV2Document } from "./import-v2-document.ts";
import { prepareReviewVaultRecord } from "./review-storage-record.ts";
import { recordByteLength } from "./review-vault-record-store.ts";
import { REVIEW_LIBRARY } from "./review-format-migration.ts";
import { captionDeliveryWarning } from "./transcript-contract.generated.ts";
import type { ParseWarning } from "./export-transcript.ts";
import type { TranscriptDocumentV2 } from "./caption-types.ts";
import {
  sameReviewValue,
  serializeReviewLibrary,
  type ReviewArchiveEntry,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import { verifyPortableDrafts } from "./review-portable-drafts.ts";
import {
  verifyReviewEvidence,
  mergeReviewEvidence,
  type ReviewEvidenceSnapshot,
} from "./review-evidence.ts";
import { nativeReviewEvidence, nativeVaultBackupSet } from "./native-vault.generated.mjs";

export const REVIEW_BACKUP_MAX_BYTES = 64 * 1024 * 1024;
const checksum = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const fields = z.array(z.looseObject({ label: z.string(), value: z.string() }));
const envelope = z.looseObject({
  format: z.enum(["minutes-archive", "sureminutes-archive", "byline-archive"]),
  formatVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  exportedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  documentCount: z.number().int().min(0),
  documents: z.array(z.looseObject({ checksum, document: z.unknown() })),
  reviewLibrary: z
    .looseObject({ formatVersion: z.literal(1), checksum, state: z.unknown() })
    .optional(),
  reviewDraftFields: fields.optional(),
  reviewDraftFieldsChecksum: checksum.optional(),
});

export type ReviewBackupPreview = {
  fingerprint: string;
  source: "review-library" | "extension-collection" | "transcript-document";
  exportedAt: string | null;
  entries: ReviewArchiveEntry[];
  warnings: string[];
  fieldDraftCount: number;
  editorDraftCount: number;
  reviewEvidence?: ReviewEvidenceSnapshot;
};
export type ReviewBackupResult =
  { ok: true; preview: ReviewBackupPreview } | { ok: false; message: string; action: string };

export async function reviewBackupDigest(value: unknown) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value, null, 2)),
  );
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Checks only. No text normalization, library mutation, request or guessed identity. */
export function parseReviewBackup(raw: string): Promise<ReviewBackupResult> {
  return parseBoundedBackup(raw, REVIEW_BACKUP_MAX_BYTES);
}

/** For authenticated complete-set plaintext and internally assembled exports.
 * Plain uploaded files keep their separate 64 MiB intake limit. Same validators,
 * exact metadata and checksums; a bigger container never relaxes the schema. */
export function parseCompleteReviewBackup(raw: string): Promise<ReviewBackupResult> {
  return parseBoundedBackup(raw, nativeVaultBackupSet.MAX_PLAINTEXT_BYTES);
}

function documentWarnings(document: TranscriptDocumentV2, addedFields: string[]): ParseWarning[] {
  const warnings: ParseWarning[] = addedFields.length
    ? [
        {
          code: "metadata-defaulted",
          message:
            "This older document lacked optional review metadata. Empty fields were added; missing capture history does not prove an uninterrupted meeting.",
        },
      ]
    : [];
  const delivery = captionDeliveryWarning(document);
  if (delivery) warnings.push({ code: "caption-delivery-unconfirmed", message: delivery });
  return warnings;
}

async function parseBoundedBackup(raw: string, limit: number): Promise<ReviewBackupResult> {
  const fail = (message: string): ReviewBackupResult => ({
    ok: false,
    message,
    action:
      "Keep the original file. Choose an unmodified Minutes library backup; nothing has been restored.",
  });
  if (raw.length > limit || recordByteLength(raw) > limit)
    return fail(`This backup exceeds the ${limit / 1024 / 1024} MB restore limit.`);
  try {
    const parsed: unknown = nativeReviewEvidence.expandBackup(
      JSON.parse(raw.trim().replace(/^\uFEFF/, "")),
    );
    if (
      parsed &&
      typeof parsed === "object" &&
      "schemaVersion" in parsed &&
      parsed.schemaVersion === 2
    ) {
      const imported = importV2Document(parsed);
      if (!imported.ok) return fail(imported.message);
      const upload = await nativeReviewEvidence.prepareSourceUpload(raw, {
        inspectV2Document: importV2Document,
      });
      const entries: ReviewArchiveEntry[] = [
        {
          key: "",
          savedAt: null,
          document: imported.document,
          importWarnings: documentWarnings(imported.document, imported.addedFields),
        },
      ];
      return {
        ok: true,
        preview: {
          source: "transcript-document",
          exportedAt: null,
          fingerprint: (await reviewBackupDigest(entries)).slice(7),
          entries,
          warnings: [
            "This is one transcript, not a full-library backup. Its exact original will be retained; other meetings and unfinished editor copies are not included.",
          ],
          fieldDraftCount: 0,
          editorDraftCount: 0,
          reviewEvidence: { formatVersion: 1, uploads: [upload] },
        },
      };
    }
    const checked = envelope.safeParse(parsed);
    if (!checked.success) return fail("This is not a supported Minutes library backup.");
    // Keep the source object, not Zod's parsed clone: additive fields are evidence.
    const backup = parsed as typeof checked.data;
    const hasOuterEvidence =
      Object.hasOwn(backup, "reviewEvidence") || Object.hasOwn(backup, "reviewEvidenceChecksum");
    if (backup.formatVersion !== 3 && hasOuterEvidence)
      return fail(
        "The backup version does not match its recovery originals or unfinished uploads. Keep the unmodified original; nothing was restored.",
      );
    let reviewEvidence: ReviewEvidenceSnapshot | undefined;
    if (backup.formatVersion === 3) {
      if (
        !hasOuterEvidence ||
        ["reviewLibrary", "reviewDraftFields", "reviewDraftFieldsChecksum"].some((key) =>
          Object.hasOwn(backup, key),
        )
      )
        return fail("The extension-library version does not match its recovery data.");
      if (
        backup.reviewEvidenceChecksum !==
        (await nativeReviewEvidence.snapshotChecksum(backup.reviewEvidence))
      )
        return fail("The recovery-original checksum does not match.");
      reviewEvidence = await verifyReviewEvidence(backup.reviewEvidence);
    }
    if (backup.formatVersion === 4 && !backup.reviewLibrary)
      return fail("This review-library backup is missing its versioned recovery data.");
    if (backup.documentCount !== backup.documents.length)
      return fail("The backup's document count does not match its contents.");
    for (const record of backup.documents) {
      if ((await reviewBackupDigest(record.document)) !== record.checksum)
        return fail("A meeting checksum does not match. The backup may be incomplete or changed.");
    }
    const warnings: string[] = [];
    const drafts: ReviewFieldDraft[] = backup.reviewDraftFields ?? [];
    if (backup.reviewDraftFieldsChecksum !== undefined) {
      if (
        !backup.reviewDraftFields ||
        (await reviewBackupDigest(drafts)) !== backup.reviewDraftFieldsChecksum
      )
        return fail("The unfinished-form checksum does not match.");
    } else if (drafts.length) {
      warnings.push(
        "This older backup has no checksum for unfinished form text. Review those recovery notes before using them.",
      );
    }
    let entries: ReviewArchiveEntry[];
    if (backup.reviewLibrary) {
      if ((await reviewBackupDigest(backup.reviewLibrary.state)) !== backup.reviewLibrary.checksum)
        return fail("The saved-version metadata checksum does not match.");
      const state = backup.reviewLibrary.state as ReviewLibrarySnapshot;
      await verifyPortableDrafts(state, backup.formatVersion === 4 ? 4 : 3);
      reviewEvidence = state.reviewEvidence;
      if (
        !sameReviewValue(
          [state.document, ...state.archives.map((entry) => entry.document)],
          backup.documents.map((record) => record.document),
        )
      )
        return fail("The meeting collection and saved-version metadata disagree.");
      entries = [
        { key: "", savedAt: null, document: state.document, importWarnings: state.importWarnings },
        ...state.archives,
      ];
    } else {
      entries = [];
      for (const record of backup.documents) {
        const imported = importV2Document(record.document);
        if (!imported.ok) return fail(imported.message);
        const importWarnings = documentWarnings(imported.document, imported.addedFields);
        entries.push({ key: "", savedAt: null, document: imported.document, importWarnings });
      }
      warnings.push(
        "This collection has no website saved-version metadata. Each meeting will become a separate saved review.",
      );
    }
    if (drafts.length && !entries.length)
      return fail("Unfinished form text has no review to attach to.");
    if (drafts.length)
      entries[0] = { ...entries[0]!, recoveredFieldDrafts: structuredClone(drafts) };
    const editorDraftCount = entries.filter((entry) => entry.recoveredEditorDraft).length;
    if (backup.formatVersion !== 4 && (backup.formatVersion === 2) !== editorDraftCount > 0)
      return fail("The backup version does not match its unfinished editor recovery data.");
    if (editorDraftCount)
      warnings.push(
        "Unfinished editor copies are kept separately with their original meeting evidence. Their edits are not applied. Compatible extensions retain the complete original and import meeting copies; use the review app to recover unfinished edits. Older versions may not restore the whole collection. Keep this file.",
      );
    if (reviewEvidence !== undefined)
      warnings.push(
        "Original backup files and unfinished upload pieces are retained separately. Unfinished uploads may be missing pieces; no unfinished edits are applied. Full-library re-exports require a compatible review app; keep your original file.",
      );
    // Export time alone must not turn an unchanged backup into duplicate versions.
    const fingerprint = (await reviewBackupDigest(entries)).slice(7);
    return {
      ok: true,
      preview: {
        fingerprint,
        source: backup.reviewLibrary ? "review-library" : "extension-collection",
        exportedAt: backup.exportedAt,
        // Entries belong to this parse of immutable text. A second graph of
        // every meeting is unnecessary and cannot isolate any external caller.
        entries,
        warnings,
        fieldDraftCount: entries.reduce(
          (count, entry) => count + (entry.recoveredFieldDrafts?.length ?? 0),
          0,
        ),
        editorDraftCount,
        ...(reviewEvidence !== undefined ? { reviewEvidence } : {}),
      },
    };
  } catch {
    // JSON/schema errors must never include source text or guessed repairs.
    return fail("The backup is damaged, unsupported, or could not be verified.");
  }
}

/** Preflight a durable restore. Export assembly uses the same identity contract
 * below, but is not a write into the target's bounded encrypted record. */
export async function prepareReviewRestore(
  current: ReviewLibrarySnapshot,
  preview: ReviewBackupPreview,
) {
  const prepared = await collectReviewBackupVersions(current, preview);
  prepareReviewVaultRecord(REVIEW_LIBRARY, serializeReviewLibrary(prepared.library));
  return prepared;
}

/** Export-only collection of independent versions, with no storage writes or
 * local-record size assumption. Callers still enforce their final file bounds.
 * Actual restore must use prepareReviewRestore, including its durable preflight. */
export async function collectReviewBackupVersions(
  current: ReviewLibrarySnapshot,
  preview: ReviewBackupPreview,
) {
  current = structuredClone(current);
  // Copy each position before the first await. Even repeated references
  // need independent editable documents. Reuse those private copies when
  // trying alternative keys instead of copying the entire graph again.
  preview = {
    ...preview,
    entries: preview.entries.map((entry) => structuredClone(entry)),
    reviewEvidence: structuredClone(preview.reviewEvidence),
  };
  let reviewEvidence = current.reviewEvidence;
  if (preview.reviewEvidence !== undefined)
    reviewEvidence = await mergeReviewEvidence(
      current.reviewEvidence ?? { formatVersion: 1, uploads: [] },
      preview.reviewEvidence,
    );
  const evidenceChanged = !sameReviewValue(current.reviewEvidence, reviewEvidence);
  const existing = new Map(current.archives.map((entry) => [entry.key, entry]));
  const incoming = preview.entries;
  for (let generation = 0; generation <= existing.size; generation += 1) {
    const prefix = `restored-${preview.fingerprint}-${generation}`;
    const keys = incoming.map((_, index) => `${prefix}-${index}`);
    const sourceKeys = new Map<string, string>();
    incoming.forEach((entry, index) => {
      if (entry.key) sourceKeys.set(entry.key, keys[index]!);
    });
    const missingKeys = new Map<string, string>();
    for (const entry of incoming)
      for (const key of entry.sourceEntryKeys ?? []) {
        if (!sourceKeys.has(key) && !missingKeys.has(key))
          missingKeys.set(key, `${prefix}-missing-${missingKeys.size}`);
      }
    // Never let a source absent from the backup point to an unrelated local version.
    if ([...missingKeys.values()].some((key) => existing.has(key))) continue;
    const candidates = incoming.map((entry, index): ReviewArchiveEntry => ({
      ...entry,
      key: keys[index]!,
      ...(entry.sourceEntryKeys
        ? {
            sourceEntryKeys: entry.sourceEntryKeys.map(
              (key) => sourceKeys.get(key) ?? missingKeys.get(key)!,
            ),
          }
        : {}),
    }));
    if (
      candidates.some(
        (entry) => existing.has(entry.key) && !sameReviewValue(existing.get(entry.key), entry),
      )
    )
      continue;
    const added = candidates.filter((entry) => !existing.has(entry.key));
    const next = {
      ...current,
      archives: [...added, ...current.archives],
      ...(reviewEvidence !== undefined ? { reviewEvidence } : {}),
    };
    return {
      library: next,
      added: added.length,
      alreadyPresent: candidates.length - added.length,
      evidenceChanged,
    };
  }
  throw new Error(
    "The backup could not be assigned independent local version keys. Nothing was restored.",
  );
}
