export class Utf8FileError extends Error {
  constructor() {
    super(
      "The selected file is not valid UTF-8. Keep the original and choose an unmodified UTF-8 file. Nothing was imported.",
    );
    this.name = "Utf8FileError";
  }
}

export const PROJECT_FILE_MESSAGE =
  "This website cannot open encrypted project backups (.mnproject).";
export const PROJECT_FILE_ACTION =
  "Use Restore project in the Minutes extension (2.9 or later) with the original file and its separate backup passphrase. Nothing was imported or uploaded.";

/** Recognize the format family, including a renamed or newer backup. Never
 * decode the body or ask for a project passphrase on the website. */
export async function isProjectBackup(file: File, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (/\.mnproject$/i.test(file.name)) return true;
  const prefix = await readBytes(file.slice(0, 8), signal);
  signal?.throwIfAborted();
  return /^MNPRJ[0-9]{3}$/.test(new TextDecoder().decode(prefix));
}

/** Preserve a valid UTF-8 source exactly, including its BOM. Blob.text() strips
 * that marker and replaces malformed bytes. */
export async function readUtf8File(
  file: Pick<File, "arrayBuffer">,
  signal?: AbortSignal,
): Promise<string> {
  const bytes = await readBytes(file, signal);
  signal?.throwIfAborted();
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Utf8FileError();
  }
}

// Abort cannot stop the native read, but promptly releases its consumer and
// prevents decoding a late result. Observe late rejections even on cancellation.
function readBytes(file: Pick<File, "arrayBuffer">, signal?: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const finish = () => signal?.removeEventListener("abort", abort);
    try {
      file.arrayBuffer().then(
        (bytes) => {
          finish();
          if (signal?.aborted) return;
          resolve(bytes);
        },
        (error: unknown) => {
          finish();
          reject(error);
        },
      );
    } catch (error) {
      finish();
      reject(error);
    }
  });
}
