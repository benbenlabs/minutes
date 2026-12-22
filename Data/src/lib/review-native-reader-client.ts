import type { ReviewNativeLibrary } from "./review-native-library.ts";
import type {
  NativeReaderPhase,
  NativeReaderReply,
  NativeReaderRequest,
  NativeDocumentPreview,
} from "./review-native-worker-runtime.ts";

// Do not runtime-import the codec or worker runtime here: all decryption and
// large payload decoding must remain in the worker, not the page's module graph.
const failed = () =>
  new Error(
    "The native backup reader stopped. Keep the original file and try opening it again; nothing was restored.",
  );
const cancelled = () => new DOMException("Backup reading was cancelled.", "AbortError");
type WorkerLike = Pick<
  Worker,
  "postMessage" | "terminate" | "addEventListener" | "removeEventListener"
>;
type RequestBody = NativeReaderRequest extends infer R
  ? R extends NativeReaderRequest
    ? Omit<R, "id" | "version">
    : never
  : never;
export type NativeReviewFileReader = Pick<
  ReviewNativeLibrary,
  | "source"
  | "counts"
  | "readDocument"
  | "readChunks"
  | "readReviewItems"
  | "readReviewChunks"
  | "previewReviewItem"
  | "close"
> & { previewDocument: (position: number) => Promise<NativeDocumentPreview> };

/** Cancellable read-only native file capability. Caller retains the original
 * File and input values for explicit retry. Closing terminates the worker and
 * rejects pending work; a late result cannot revive this reader. Storage and
 * confirmed restore remain separate operations, not implicit effects of open. */
export async function openNativeReviewFile(
  file: Blob,
  credential: string,
  method: "passphrase" | "recovery" = "passphrase",
  options: {
    signal?: AbortSignal;
    progress?: (phase: NativeReaderPhase) => void;
    createWorker?: () => WorkerLike;
  } = {},
): Promise<NativeReviewFileReader> {
  options.signal?.throwIfAborted();
  const worker =
    options.createWorker?.() ??
    new Worker(new URL("./review-native-reader.worker.ts", import.meta.url), { type: "module" });
  let closed = false;
  let nextId = 0;
  let pending:
    | {
        id: number;
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  const close = (error: Error = cancelled()) => {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener("abort", onAbort);
    worker.removeEventListener("message", onMessage);
    worker.removeEventListener("error", onError);
    worker.removeEventListener("messageerror", onError);
    worker.terminate();
    const request = pending;
    pending = undefined;
    if (request) {
      clearTimeout(request.timer);
      request.reject(error);
    }
  };
  const check = () => {
    if (closed) throw cancelled();
  };
  const onAbort = () => close();
  const onError = (event: Event) => {
    event.preventDefault();
    close(failed());
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    if (closed || !pending) return;
    const value = event.data as Partial<NativeReaderReply> | null;
    if (!value || value.version !== 1 || value.id !== pending.id) return;
    if (value.kind === "progress" && ["decrypting", "validating", "ready"].includes(value.phase!)) {
      try {
        options.progress?.(value.phase!);
      } catch {
        close(failed());
      }
      return;
    }
    if (value.kind !== "result" || typeof value.ok !== "boolean") {
      close(failed());
      return;
    }
    const request = pending;
    pending = undefined;
    clearTimeout(request.timer);
    if (value.ok) request.resolve(value.data);
    else request.reject(failed());
  };
  worker.addEventListener("message", onMessage);
  worker.addEventListener("error", onError);
  worker.addEventListener("messageerror", onError);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) close();
  const request = (body: RequestBody): Promise<unknown> => {
    check();
    if (pending) return Promise.reject(new Error("Wait for the current backup read to finish."));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      // A bounded failure exit, not a performance promise or automatic retry.
      // Cancel remains immediate even during synchronous worker validation.
      const timer = setTimeout(() => close(failed()), 300_000);
      pending = { id, resolve, reject, timer };
      try {
        worker.postMessage({ ...body, version: 1, id } satisfies NativeReaderRequest);
      } catch {
        close(failed());
      }
    });
  };
  try {
    const opened = (await request({ action: "open", file, credential, method })) as Pick<
      ReviewNativeLibrary,
      "source" | "counts"
    >;
    check();
    if (!opened?.source || !opened.counts) throw failed();
    return Object.freeze({
      get source() {
        check();
        return structuredClone(opened.source);
      },
      get counts() {
        check();
        return { ...opened.counts };
      },
      readDocument: async (position: number) => {
        const result = await request({ action: "document", position });
        check();
        return result as Awaited<ReturnType<ReviewNativeLibrary["readDocument"]>>;
      },
      previewDocument: async (position: number) => {
        const result = await request({ action: "document-preview", position });
        check();
        return result as NativeDocumentPreview;
      },
      readChunks: async (position: number, start: number) => {
        const result = await request({ action: "chunks", position, start });
        check();
        return result as Awaited<ReturnType<ReviewNativeLibrary["readChunks"]>>;
      },
      close: () => close(),
      readReviewItems: async (start: number) => {
        const result = await request({ action: "review-items", start });
        check();
        return result as Awaited<ReturnType<ReviewNativeLibrary["readReviewItems"]>>;
      },
      readReviewChunks: async (position: number, start: number) => {
        const result = await request({ action: "review-chunks", position, start });
        check();
        return result as Awaited<ReturnType<ReviewNativeLibrary["readReviewChunks"]>>;
      },
      previewReviewItem: async (position: number, start: number) => {
        const result = await request({ action: "review-preview", position, start });
        check();
        return result as Awaited<ReturnType<ReviewNativeLibrary["previewReviewItem"]>>;
      },
    });
  } catch (error) {
    close();
    throw error;
  }
}
