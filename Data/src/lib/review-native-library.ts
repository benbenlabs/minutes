import {
  nativeVaultLibraryFile as F,
  nativeVaultLibraryCatalog as L,
  nativeLibraryEvidence as G,
  nativeReviewEvidence as E,
} from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";
import type { TranscriptDocumentV2 } from "./caption-types.ts";
import { previewNativeReviewRecord, type NativeReviewPreview } from "./review-native-preview.ts";
import {
  openReviewNativeRecords,
  REVIEW_NATIVE_ITEM_PAGE,
  REVIEW_NATIVE_READ_CHARS,
  type NativeReviewRecordInfo,
} from "./review-native-collection.ts";

type Upload = Awaited<ReturnType<typeof E.prepareSourceUpload>>;
export type NativeLibraryChunk = Upload["chunks"][number];
export type NativeLibrarySource = {
  id: string;
  format: string;
  version: number;
  entries: Upload["descriptor"][];
};
export type NativeLibraryCounts = {
  documentCount: number;
  committedCount: number;
  stagedCount: number;
  sourceCount: number;
  committedSourceCount: number;
  stagedSourceCount: number;
  reviewItemCount: number;
};
export type ReviewNativeLibrary = Readonly<{
  source: NativeLibrarySource;
  counts: NativeLibraryCounts;
  readDocument: (position: number) => Promise<{
    document: TranscriptDocumentV2;
    addedFields: string[];
  }>;
  /** Exact original payload, including the catalog at the final position. */
  readPayload: (position: number) => Promise<string>;
  /** At most eight position-bound pieces; suitable for a future worker reply. */
  readChunks: (position: number, start: number) => Promise<NativeLibraryChunk[]>;
  readUpload: (position: number) => Promise<Upload>;
  readSource: (position: number) => Promise<{
    descriptor: NativeLibrarySource;
    state: "committed" | "staged";
  }>;
  readSourceChunks: (source: number, payload: number) => Promise<NativeLibraryChunk[]>;
  /** Names, kinds and sizes only; no transcript/draft text. At most 64 items. */
  readReviewItems: (start: number) => Promise<NativeReviewRecordInfo[]>;
  /** At most eight 64-Ki-character chunks from one exact logical record. */
  readReviewChunks: (position: number, start: number) => Promise<NativeLibraryChunk[]>;
  previewReviewItem: (position: number, start: number) => Promise<NativeReviewPreview>;
  close: () => void;
}>;

const inspector = { inspectV2Document: importV2Document };
const invalid = () =>
  new Error(
    "The native backup could not be verified. Keep the original file; nothing was restored.",
  );

/** Detection only, never proof that a backup is authentic or recoverable. */
export async function isNativeReviewBackup(file: Blob): Promise<boolean> {
  if (!(file instanceof Blob)) throw invalid();
  return F.isMagic(new TextDecoder().decode(await file.slice(0, F.MAGIC.length).arrayBuffer()));
}

/** Read-only candidate for the review app's future dedicated file worker.
 * Uses the exact canonical codec, catalog and graph identity; no storage, DOM,
 * vault unlock or hydration. One payload/document is returned per request, never
 * an aggregate review library. Do not mount this directly on the main UI thread
 * or enable native import until encrypted source persistence/re-export is wired.
 */
export async function openReviewNativeLibrary(
  file: Blob,
  credential: string,
  method: "passphrase" | "recovery" = "passphrase",
  options: {
    signal?: AbortSignal;
    progress?: (phase: "decrypting" | "validating" | "ready") => void;
  } = {},
): Promise<ReviewNativeLibrary> {
  const abort = new AbortController();
  let transport: Awaited<ReturnType<typeof F.open>> | undefined;
  let reader: Awaited<ReturnType<typeof L.openNative>> | undefined;
  let collection: Awaited<ReturnType<typeof openReviewNativeRecords>> | undefined;
  let cached: { position: number; text: string } | null = null;
  let busy = false;
  function close() {
    abort.abort();
    cached = null;
    collection?.close();
    reader?.close();
    transport?.close();
    options.signal?.removeEventListener("abort", close);
  }
  const check = () => abort.signal.throwIfAborted();
  if (options.signal?.aborted) close();
  else options.signal?.addEventListener("abort", close, { once: true });
  const call = async <T>(work: () => Promise<T>): Promise<T> => {
    check();
    if (busy) throw invalid();
    busy = true;
    try {
      const result = await work();
      check();
      return result;
    } catch {
      check();
      throw invalid();
    } finally {
      busy = false;
    }
  };
  try {
    check();
    options.progress?.("decrypting");
    transport = await F.open(file, credential, method, { signal: abort.signal });
    check();
    options.progress?.("validating");
    reader = await L.openNative(transport, inspector, { signal: abort.signal });
    const verified = reader;
    const source: NativeLibrarySource = await G.describe(verified, { signal: abort.signal });
    if (verified.reviewRecordCount)
      collection = await openReviewNativeRecords(verified, abort.signal);
    const reviewItems = collection?.items ?? [];
    const counts: NativeLibraryCounts = {
      documentCount: verified.documentCount,
      committedCount: verified.committedCount,
      stagedCount: verified.stagedCount,
      sourceCount: verified.sourceCount,
      committedSourceCount: verified.committedSourceCount,
      stagedSourceCount: verified.stagedSourceCount,
      reviewItemCount: reviewItems.length,
    };
    const payload = async (position: number): Promise<string> => {
      if (!Number.isSafeInteger(position) || position < 0 || position >= source.entries.length)
        throw invalid();
      if (cached?.position === position) return cached.text;
      cached = null;
      const text: unknown =
        position === source.entries.length - 1
          ? await verified.readCatalog()
          : await verified.readPayload(position);
      if (typeof text !== "string") throw invalid();
      check();
      cached = { position, text };
      return text;
    };
    options.progress?.("ready");
    check();
    return Object.freeze({
      get source() {
        check();
        return structuredClone(source);
      },
      get counts() {
        check();
        return { ...counts };
      },
      readDocument: (position: number) =>
        call(async () => {
          cached = null;
          const checked = importV2Document(await verified.readDocument(position));
          if (!checked.ok) throw invalid();
          // Additive compatibility defaults affect only this returned import copy.
          // readPayload/readChunks continue to expose exact original bytes.
          return { document: checked.document, addedFields: checked.addedFields };
        }),
      readPayload: (position: number) => call(() => payload(position)),
      readChunks: (position: number, start: number) =>
        call(async () => {
          const entry = source.entries[position];
          if (!entry || !Number.isSafeInteger(start) || start < 0 || start >= entry.chunkCount)
            throw invalid();
          const text = await payload(position);
          const chunks: NativeLibraryChunk[] = [];
          for (
            let index = start;
            index < Math.min(start + E.MAX_BATCH_CHUNKS, entry.chunkCount);
            index++
          )
            chunks.push({
              index,
              text: text.slice(index * E.CHUNK_CHARS, (index + 1) * E.CHUNK_CHARS),
            });
          return chunks;
        }),
      readUpload: (position: number) =>
        call(async (): Promise<Upload> => {
          cached = null;
          return verified.readUpload(position);
        }),
      readSource: (position: number) =>
        call(
          async (): Promise<{ descriptor: NativeLibrarySource; state: "committed" | "staged" }> => {
            cached = null;
            return verified.readSource(position);
          },
        ),
      readSourceChunks: (source: number, payload: number) =>
        call(async (): Promise<NativeLibraryChunk[]> => {
          cached = null;
          return verified.readSourceChunks(source, payload);
        }),
      readReviewItems: (start: number) =>
        call(async () => {
          if (
            !Number.isSafeInteger(start) ||
            start < 0 ||
            start > reviewItems.length ||
            (start === reviewItems.length && start !== 0)
          )
            throw invalid();
          return reviewItems.slice(start, start + REVIEW_NATIVE_ITEM_PAGE).map((item, offset) => ({
            position: start + offset,
            name: item.name,
            kind: item.kind,
            textLength: item.textLength,
            chunkCount: Math.ceil(item.textLength / REVIEW_NATIVE_READ_CHARS),
          }));
        }),
      readReviewChunks: (position: number, start: number) =>
        call(async () => {
          const item = reviewItems[position];
          if (!collection || !Number.isSafeInteger(position) || position < 0 || !item)
            throw invalid();
          cached = null;
          return collection.readChunks(item.name, start);
        }),
      previewReviewItem: (position: number, start: number) =>
        call(async () => {
          const item = reviewItems[position];
          if (!collection || !Number.isSafeInteger(position) || position < 0 || !item)
            throw invalid();
          cached = null;
          const raw = await collection.read(item.name);
          check();
          return previewNativeReviewRecord(item, raw, start, abort.signal);
        }),
      close,
    });
  } catch {
    const cancelled = abort.signal.aborted;
    close();
    if (cancelled) check();
    throw invalid();
  }
}
