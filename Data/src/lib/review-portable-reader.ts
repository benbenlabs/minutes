import type { ReviewBackupResult } from "./review-backup.ts";
import { nativeVaultBackup } from "./native-vault.generated.mjs";
import { unlockPortableReviewBackup, type ReviewVaultCredential } from "./review-vault.ts";

export type PortableRead = {
  ciphertext: string;
  credential: string;
  method: ReviewVaultCredential;
};

/** Release the decoder, full plaintext and checksum scratch space before the
 * tab prepares an editable copy. The worker belongs to one explicit preview.
 * It never receives the destination vault, storage adapter or a write request. */
export async function readPortableReview(
  request: PortableRead,
  signal: AbortSignal,
): Promise<ReviewBackupResult> {
  signal.throwIfAborted();
  const onPage = () =>
    unlockPortableReviewBackup(request.ciphertext, request.credential, request.method, { signal });
  if (request.ciphertext.length <= nativeVaultBackup.CHUNK_BYTES || typeof Worker === "undefined")
    return onPage();

  let worker: Worker;
  try {
    worker = new Worker(new URL("./review-portable-reader.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    // A browser without module workers can still use the existing reader.
    // No credential has been sent and no verification has started.
    return onPage();
  }
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<ReviewBackupResult>((resolve, reject) => {
      const fail = () => reject(new Error("Portable backup verification was interrupted."));
      cancel = () => reject(new DOMException("Backup reading was cancelled.", "AbortError"));
      signal.addEventListener("abort", cancel, { once: true });
      worker.onerror = (event) => {
        event.preventDefault();
        fail();
      };
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<ReviewBackupResult>) => {
        if (signal.aborted) return;
        if (data?.ok === true && Array.isArray(data.preview?.entries)) resolve(data);
        else if (
          data?.ok === false &&
          typeof data.message === "string" &&
          typeof data.action === "string"
        )
          resolve(data);
        else fail();
      };
      if (signal.aborted) cancel();
      else {
        try {
          worker.postMessage(request);
        } catch {
          fail();
        }
      }
    });
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    worker.onmessage = worker.onmessageerror = worker.onerror = null;
    worker.terminate();
  }
}
