import {
  nativeLibraryEvidence as G,
  nativeVaultLibraryFile as F,
} from "./native-vault.generated.mjs";
import { importV2Document } from "./import-v2-document.ts";
import type { createReviewNativeSourceStore } from "./review-native-source-store.ts";

/** The ID addresses the retained root; positions are verified within that root.
 * Callers never gain authority merely by supplying an embedded child's ID. */
export type NativeSourceLocation = { sourceId: string; sourcePath?: readonly number[] };
type Root = Awaited<ReturnType<ReturnType<typeof createReviewNativeSourceStore>["open"]>>;
type Child = Awaited<ReturnType<typeof G.openNested>>;
export type NativeSourceInfo = { position: number; id: string; state: "committed" | "staged" };
export type NativeUploadInfo = NativeSourceInfo & { byteLength: number };
export const NATIVE_SOURCE_PAGE = 16;

export function nativeSourcePath(path: readonly number[] = []): number[] {
  if (
    !Array.isArray(path) ||
    path.length > F.MAX_ENTRIES ||
    Array.from(path).some((position) => !Number.isSafeInteger(position) || position < 0)
  )
    throw new Error("Choose a valid path inside the retained backup. Nothing was restored.");
  return [...path];
}

/** Takes ownership of the root and all opened ancestors. Closing a worker or
 * cancelling a preview must release the entire chain, not only its leaf cache. */
export async function openReviewNativePath(
  root: Root,
  sourceId: string,
  path: readonly number[] | undefined,
  options: { signal?: AbortSignal; assertAvailable: () => void },
) {
  const owned: (Root | Child)[] = [root];
  let reader: Root | Child = root,
    closed = false;
  const pending = new Set<(reason: unknown) => void>();
  const close = () => {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener("abort", close);
    for (const reject of pending)
      reject(options.signal?.reason ?? new DOMException("Backup path is closed.", "AbortError"));
    pending.clear();
    for (const source of [...owned].reverse()) source.close();
  };
  const check = () => {
    options.signal?.throwIfAborted();
    options.assertAvailable();
    if (closed) throw new DOMException("Backup path is closed.", "AbortError");
  };
  // A root IDB read can still be draining after Close. Settle the caller now,
  // observe the late work, and fence it before any plaintext can be returned.
  const read = async <T>(operation: () => Promise<T>): Promise<T> => {
    check();
    let rejectPending!: (reason: unknown) => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectPending = reject;
      pending.add(reject);
    });
    const work = (async () => {
      await reader.verifyAccess();
      check();
      const value = await operation();
      check();
      await reader.verifyAccess();
      check();
      return value;
    })();
    try {
      const value = await Promise.race([work, cancelled]);
      // Work may have completed while Close was queued ahead of this delivery.
      // Winning the race alone does not grant access to a revoked result.
      check();
      return value;
    } catch (error) {
      close();
      throw error;
    } finally {
      pending.delete(rejectPending);
    }
  };
  const uploadCount = () =>
    "uploadCount" in reader ? reader.uploadCount : reader.committedCount + reader.stagedCount;
  options.signal?.addEventListener("abort", close, { once: true });
  try {
    check();
    const positions = nativeSourcePath(path);
    let identity = sourceId;
    for (const position of positions) {
      check();
      const child = await G.openNested(
        reader,
        position,
        { inspectV2Document: importV2Document },
        options,
      );
      if (closed || options.signal?.aborted) {
        child.close();
        check();
      }
      owned.push(child);
      check();
      identity = child.descriptor.id;
      reader = child;
    }
    await reader.verifyAccess();
    check();
    return Object.freeze({
      sourceId: identity,
      sourcePath: Object.freeze(positions),
      get documentCount() {
        check();
        return reader.documentCount;
      },
      get reviewRecordCount() {
        check();
        return reader.reviewRecordCount;
      },
      get sourceCount() {
        check();
        return reader.sourceCount;
      },
      get uploadCount() {
        check();
        return uploadCount();
      },
      readUploads: (start: number): Promise<NativeUploadInfo[]> =>
        read(async () => {
          const count = uploadCount();
          if (!Number.isSafeInteger(start) || start < 0 || start > count)
            throw new Error("Choose a valid older-backup page.");
          const result: NativeUploadInfo[] = [];
          for (
            let position = start;
            position < Math.min(start + NATIVE_SOURCE_PAGE, count);
            position++
          ) {
            check();
            const { descriptor, state } = await reader.readUploadInfo(position);
            check();
            result.push({ position, id: descriptor.id, state, byteLength: descriptor.byteLength });
          }
          return result;
        }),
      readOriginal: (position: number) =>
        read(async () => {
          if (!Number.isSafeInteger(position) || position < 0 || position >= uploadCount())
            throw new Error("Choose a valid older-backup position.");
          const info = await reader.readUploadInfo(position);
          check();
          if (info.state !== "committed")
            throw new Error("This original is incomplete. Keep the backup; nothing was restored.");
          const upload = await reader.readUpload(position);
          check();
          if (upload.state !== "committed" || upload.descriptor.id !== info.descriptor.id)
            throw new Error("The original changed during verification. Reopen the backup.");
          // Canonical readUpload verifies exact chunks, digest and complete source.
          // Do not trim, normalize or substitute a parsed/re-serialized document.
          return {
            id: upload.descriptor.id,
            text: upload.chunks.map((chunk: { text: string }) => chunk.text).join(""),
          };
        }),
      readDocument: (position: number) => reader.readDocument(position),
      readReviewRecord: (position: number) => reader.readReviewRecord(position),
      verifyAccess: async () => {
        check();
        await reader.verifyAccess();
        check();
      },
      async readSources(start: number): Promise<NativeSourceInfo[]> {
        try {
          check();
          if (!Number.isSafeInteger(start) || start < 0 || start > reader.sourceCount)
            throw new Error("Choose a valid backup page.");
          await reader.verifyAccess();
          const result: NativeSourceInfo[] = [];
          for (
            let position = start;
            position < Math.min(start + NATIVE_SOURCE_PAGE, reader.sourceCount);
            position++
          ) {
            check();
            const entry = await reader.readSource(position);
            check();
            result.push({ position, id: entry.descriptor.id, state: entry.state });
          }
          await reader.verifyAccess();
          check();
          return result;
        } catch (error) {
          close();
          throw error;
        }
      },
      close,
    });
  } catch (error) {
    close();
    throw error;
  }
}
