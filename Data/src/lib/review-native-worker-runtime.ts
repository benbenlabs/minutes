import { openReviewNativeLibrary, type ReviewNativeLibrary } from "./review-native-library.ts";
import { nativeDocumentPreview } from "./review-native-document-preview.ts";
export type { NativeDocumentPreview } from "./review-native-document-preview.ts";

export const NATIVE_READER_PROTOCOL = 1;
export type NativeReaderPhase = "decrypting" | "validating" | "ready";
export type NativeReaderRequest =
  | {
      version: 1;
      id: number;
      action: "open";
      file: Blob;
      credential: string;
      method: "passphrase" | "recovery";
    }
  | { version: 1; id: number; action: "document"; position: number }
  | { version: 1; id: number; action: "document-preview"; position: number }
  | { version: 1; id: number; action: "review-items"; start: number }
  | { version: 1; id: number; action: "review-chunks"; position: number; start: number }
  | { version: 1; id: number; action: "review-preview"; position: number; start: number }
  | { version: 1; id: number; action: "chunks"; position: number; start: number };
export type NativeReaderReply =
  | { version: 1; id: number; kind: "progress"; phase: NativeReaderPhase }
  | { version: 1; id: number; kind: "result"; ok: true; data: unknown }
  | { version: 1; id: number; kind: "result"; ok: false };

type WorkerScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(value: NativeReaderReply): void;
};

/** Private dedicated worker only. Never attach this to window or a broadcast
 * channel. No storage, network, hydration or restore writes are available here. */
export function attachNativeReviewReader(scope: WorkerScope) {
  let reader: ReviewNativeLibrary | undefined;
  let busy = false;
  let lastId = 0;
  const send = (reply: NativeReaderReply) => scope.postMessage(reply);
  scope.addEventListener("message", (event) => {
    const value = event.data;
    if (!value || typeof value !== "object") return;
    const request = value as Partial<NativeReaderRequest>;
    if (
      request.version !== NATIVE_READER_PROTOCOL ||
      !Number.isSafeInteger(request.id) ||
      request.id! <= 0
    )
      return;
    const id = request.id!;
    if (busy || id <= lastId) {
      send({ version: 1, id, kind: "result", ok: false });
      return;
    }
    lastId = id;
    busy = true;
    void (async () => {
      try {
        let data: unknown;
        if (request.action === "open") {
          if (
            reader ||
            !(request.file instanceof Blob) ||
            typeof request.credential !== "string" ||
            !["passphrase", "recovery"].includes(request.method!)
          )
            throw new Error();
          reader = await openReviewNativeLibrary(request.file, request.credential, request.method, {
            progress: (phase) => send({ version: 1, id, kind: "progress", phase }),
          });
          data = { source: reader.source, counts: reader.counts };
        } else if (
          reader &&
          request.action === "document-preview" &&
          Number.isSafeInteger(request.position)
        ) {
          const { document } = await reader.readDocument(request.position!);
          data = nativeDocumentPreview(document, request.position!);
        } else if (
          reader &&
          request.action === "document" &&
          Number.isSafeInteger(request.position)
        ) {
          data = await reader.readDocument(request.position!);
        } else if (
          reader &&
          request.action === "chunks" &&
          Number.isSafeInteger(request.position) &&
          Number.isSafeInteger(request.start)
        ) {
          data = await reader.readChunks(request.position!, request.start!);
        } else if (
          reader &&
          request.action === "review-items" &&
          Number.isSafeInteger(request.start)
        ) {
          data = await reader.readReviewItems(request.start!);
        } else if (
          reader &&
          request.action === "review-chunks" &&
          Number.isSafeInteger(request.position) &&
          Number.isSafeInteger(request.start)
        ) {
          data = await reader.readReviewChunks(request.position!, request.start!);
        } else if (
          reader &&
          request.action === "review-preview" &&
          Number.isSafeInteger(request.position) &&
          Number.isSafeInteger(request.start)
        ) {
          data = await reader.previewReviewItem(request.position!, request.start!);
        } else throw new Error();
        send({ version: 1, id, kind: "result", ok: true, data });
      } catch {
        // Never reflect parser errors, credential values or caption text.
        send({ version: 1, id, kind: "result", ok: false });
      } finally {
        busy = false;
      }
    })();
  });
}
