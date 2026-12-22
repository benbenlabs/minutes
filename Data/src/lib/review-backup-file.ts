import {
  parseReviewBackup,
  REVIEW_BACKUP_MAX_BYTES,
  type ReviewBackupResult,
} from "./review-backup.ts";
import { createReviewLibraryBackup } from "./export-transcript.ts";
import { validateReviewStorageRecord } from "./review-storage-record.ts";
import { recordByteLength } from "./review-vault-record-store.ts";
import type { ReviewLibrarySnapshot } from "./review-library.ts";
import { nativeVaultBackup, nativeVaultBackupSet } from "./native-vault.generated.mjs";

/** Detection is not authentication. Decrypt/verify must finish before preview. */
export async function inspectReviewBackupFile(
  raw: string,
): Promise<
  { encrypted: true; ciphertext: string } | { encrypted: false; result: ReviewBackupResult }
> {
  const bytes = raw.length > nativeVaultBackupSet.MAX_FILE_BYTES ? Infinity : recordByteLength(raw);
  if (bytes <= nativeVaultBackupSet.MAX_FILE_BYTES) {
    try {
      const value: unknown = JSON.parse(raw.trim().replace(/^\uFEFF/, ""));
      if (
        value &&
        typeof value === "object" &&
        "format" in value &&
        // Either generation's label (docs/FORMAT_V2.md); detection, not authentication.
        ([nativeVaultBackupSet.FORMAT, nativeVaultBackupSet.LEGACY_FORMAT].includes(
          String(value.format) as typeof nativeVaultBackupSet.FORMAT,
        ) ||
          ([nativeVaultBackup.FORMAT, nativeVaultBackup.LEGACY_FORMAT].includes(
            String(value.format) as typeof nativeVaultBackup.FORMAT,
          ) &&
            bytes <= REVIEW_BACKUP_MAX_BYTES))
      ) {
        return { encrypted: true, ciphertext: raw };
      }
    } catch {
      /* Ordinary validator supplies safe actionable errors below. */
    }
  }
  return { encrypted: false, result: await parseReviewBackup(raw) };
}

/** Convert an independently decrypted original into a standard public backup.
 * Only v2 archive envelopes receive deterministic version keys; speech is exact.
 * This does not modify/delete the original's exact stored bytes. */
export async function originalReviewBackup(raw: string) {
  const checked = validateReviewStorageRecord(raw);
  if (!checked.hydrationValue) throw new Error("No verified original review was found.");
  const state = JSON.parse(checked.hydrationValue).state as ReviewLibrarySnapshot;
  return JSON.stringify(await createReviewLibraryBackup(state), null, 2);
}
