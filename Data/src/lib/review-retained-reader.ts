import type { NativeReviewRecordInfo } from "./review-native-collection.ts";
import type { NativeReviewPreview } from "./review-native-preview.ts";
import type { NativeRecoveryEntry } from "./review-native-recovery-entry.ts";
import {
  RETAINED_BATCH,
  RETAINED_CHARS,
  RETAINED_MAX_COUNT,
  RETAINED_MAX_RECORD,
  validRecoveryPositions,
  type RetainedCommand,
  type RetainedInput,
  type RetainedReply,
} from "./review-retained-protocol.ts";

type WorkerLike = Pick<
  Worker,
  "postMessage" | "terminate" | "addEventListener" | "removeEventListener"
>;
export type RetainedReviewSource = {
  format?: "older-backup";
  reviewRecordCount: number;
  readReviewRecord(position: number): Promise<{ name: string; text: string }>;
  verifyAccess(): Promise<void>;
  close(): void;
};
const cancelled = () => new DOMException("Retained backup reading was cancelled.", "AbortError");
const failed = () =>
  new Error(
    "The retained backup could not be read. Unlock and reopen it to try again. Nothing was applied or deleted.",
  );
const integer = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** Takes ownership of one committed source reader. Only bounded record pieces
 * cross to a dedicated worker; this module never parses private JSON or gets a
 * key. Every result is asynchronously fenced, even a worker cache hit. */
export async function openRetainedReviewReader(
  source: RetainedReviewSource,
  options: {
    signal?: AbortSignal;
    assertAvailable: () => void;
    onClose?: () => void;
    createWorker?: () => WorkerLike;
  },
) {
  let worker: WorkerLike | undefined;
  let recordCount = 0;
  let closed = false,
    nextId = 0,
    lastPull = 0,
    pulling = false,
    finishing = false;
  let cached: { position: number; name: string; text: string } | undefined;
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
    cached = undefined;
    options.signal?.removeEventListener("abort", onAbort);
    worker?.removeEventListener("message", onMessage);
    worker?.removeEventListener("error", onError);
    worker?.removeEventListener("messageerror", onError);
    worker?.terminate();
    source.close();
    if (pending) {
      const held = pending;
      pending = undefined;
      clearTimeout(held.timer);
      held.reject(error);
    }
    options.onClose?.();
  };
  const check = () => {
    if (closed) throw cancelled();
    options.signal?.throwIfAborted();
    options.assertAvailable();
  };
  const verify = async () => {
    check();
    await source.verifyAccess();
    check();
  };
  const onAbort = () => close();
  const onError = (event: Event) => {
    event.preventDefault();
    close(failed());
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    if (closed || !pending) return;
    const message = event.data as RetainedReply | null;
    if (!message || message.version !== 1 || !integer(message.id) || message.id < 1) return;
    if (message.kind === "pull") {
      if (
        pulling ||
        finishing ||
        message.id <= lastPull ||
        !integer(message.position) ||
        message.position >= recordCount ||
        !integer(message.start)
      ) {
        close(failed());
        return;
      }
      lastPull = message.id;
      pulling = true;
      void (async () => {
        try {
          await verify();
          if (cached?.position !== message.position) {
            cached = undefined;
            const record = await source.readReviewRecord(message.position);
            check();
            if (
              typeof record.name !== "string" ||
              record.name.length > 256 ||
              typeof record.text !== "string" ||
              record.text.length < 1 ||
              record.text.length > RETAINED_MAX_RECORD
            )
              throw Error();
            cached = { position: message.position, ...record };
          }
          const { name, text } = cached;
          const count = Math.ceil(text.length / RETAINED_CHARS);
          if (message.start >= count) throw Error();
          const chunks = [];
          for (
            let index = message.start;
            index < Math.min(count, message.start + RETAINED_BATCH);
            index++
          )
            chunks.push({
              index,
              text: text.slice(index * RETAINED_CHARS, (index + 1) * RETAINED_CHARS),
            });
          await verify();
          worker!.postMessage({
            version: 1,
            kind: "piece",
            id: message.id,
            data: { name, textLength: text.length, chunks },
          } satisfies RetainedInput);
        } catch {
          close(closed || options.signal?.aborted ? cancelled() : failed());
        } finally {
          pulling = false;
        }
      })();
    } else if (message.kind === "result" && message.id === pending.id) {
      if (finishing || pulling || message.ok !== true) {
        close(failed());
        return;
      }
      finishing = true;
      void (async () => {
        try {
          await verify();
          const held = pending!;
          pending = undefined;
          cached = undefined;
          clearTimeout(held.timer);
          held.resolve(message.data);
        } catch {
          close(closed || options.signal?.aborted ? cancelled() : failed());
        } finally {
          finishing = false;
        }
      })();
    } else if (message.kind !== "result") close(failed());
  };
  const request = (command: RetainedCommand): Promise<unknown> => {
    check();
    if (pending) return Promise.reject(new Error("Wait for the current backup read to finish."));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => close(failed()), 300_000);
      pending = { id, resolve, reject, timer };
      void (async () => {
        try {
          await verify();
          worker!.postMessage({
            ...command,
            version: 1,
            kind: "command",
            id,
          } satisfies RetainedInput);
        } catch {
          close(closed || options.signal?.aborted ? cancelled() : failed());
        }
      })();
    });
  };
  try {
    check();
    recordCount = source.reviewRecordCount;
    if (!integer(recordCount) || recordCount > RETAINED_MAX_COUNT) throw failed();
    worker =
      options.createWorker?.() ??
      new Worker(new URL("./review-retained-reader.worker.ts", import.meta.url), {
        type: "module",
      });
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onError);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const opened = (await request({
      action: "open",
      count: recordCount,
      ...(source.format ? { format: source.format } : {}),
    })) as {
      reviewItemCount: number;
      olderFingerprint?: string;
    };
    check();
    if (!opened || !integer(opened.reviewItemCount) || opened.reviewItemCount > RETAINED_MAX_COUNT)
      throw failed();
    if (
      source.format === "older-backup"
        ? opened.reviewItemCount !== 1 || !/^[a-f0-9]{64}$/.test(opened.olderFingerprint ?? "")
        : opened.olderFingerprint !== undefined
    )
      throw failed();
    return Object.freeze({
      get olderFingerprint() {
        check();
        return opened.olderFingerprint;
      },
      get reviewItemCount() {
        check();
        return opened.reviewItemCount;
      },
      async readReviewItems(start: number) {
        const value = await request({ action: "items", start });
        check();
        return value as NativeReviewRecordInfo[];
      },
      async readReviewChunks(position: number, start: number) {
        const value = await request({ action: "chunks", position, start });
        check();
        return value as { index: number; text: string }[];
      },
      async previewReviewItem(position: number, start: number) {
        const value = await request({ action: "preview", position, start });
        check();
        return value as NativeReviewPreview;
      },
      async readRecoveryEntry(position: number, entryPosition: number) {
        const value = await request({ action: "entry", position, start: entryPosition });
        check();
        return value as NativeRecoveryEntry;
      },
      async readRecoveryEntries(position: number, entryPositions: number[]) {
        check();
        if (!integer(position) || !validRecoveryPositions(entryPositions)) throw failed();
        const positions = [...entryPositions];
        const value = await request({ action: "entries", position, entryPositions: positions });
        check();
        if (
          !Array.isArray(value) ||
          !value.length ||
          value.length > positions.length ||
          Array.from(value).some(
            (entry, i) =>
              !entry || entry.entryPosition !== positions[i] || entry.editsApplied !== false,
          )
        ) {
          close(failed());
          throw failed();
        }
        return value as NativeRecoveryEntry[];
      },
      close: () => close(),
    });
  } catch (error) {
    close();
    throw error;
  }
}
