import type { ReviewLibrarySnapshot } from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { createReviewPersistence } from "./review-persistence.ts";

type PrepareNative = ReturnType<typeof createReviewPersistence>["backups"]["prepareNative"];

/** Only an explicit UI action should call this. The synchronous final checks
 * prevent a resolved Blob from reviving after lock/unlock or Cancel. A download
 * request is not a saved-file confirmation, and never confirms a library save. */
export async function downloadNativeReviewBackup(
  library: ReviewLibrarySnapshot,
  fields: ReviewFieldDraft[],
  options: { prepare: PrepareNative; extensionVersion: string; signal?: AbortSignal },
) {
  const signal = options.signal;
  signal?.throwIfAborted();
  if (typeof document === "undefined" || typeof window === "undefined")
    throw new Error("Open the review app to download a backup. Nothing was downloaded.");
  const filename = `minutes-review-recovery-${new Date().toISOString().replace(/[:.]/g, "-")}.mnlibrary`;
  const prepared = await options.prepare(library, fields, {
    extensionVersion: options.extensionVersion,
    signal,
  });
  const check = () => {
    signal?.throwIfAborted();
    prepared.assertAvailable();
  };
  check();
  if (!(prepared.file instanceof Blob) || prepared.file.size === 0)
    throw new Error("No verified native backup was produced. Keep the vault and original files.");
  let url: string | undefined;
  try {
    url = URL.createObjectURL(prepared.file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    // No await or untrusted application callback between this check and click.
    check();
    anchor.click();
    return { status: "download-requested" as const, filename };
  } finally {
    if (url !== undefined) {
      const target = url;
      window.setTimeout(() => URL.revokeObjectURL(target), 0);
    }
  }
}
