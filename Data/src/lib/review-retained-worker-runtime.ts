import {
  openReviewNativeRecords,
  REVIEW_NATIVE_ITEM_PAGE,
  REVIEW_NATIVE_READ_CHARS,
} from "./review-native-collection.ts";
import { previewNativeReviewRecord } from "./review-native-preview.ts";
import {
  openNativeRecoveryRecord,
  type NativeRecoveryEntry,
} from "./review-native-recovery-entry.ts";
import { openOlderRecoveryRecord, OLDER_BACKUP_RECORD } from "./review-older-recovery.ts";
import {
  RETAINED_BATCH,
  RETAINED_CHARS,
  RETAINED_MAX_COUNT,
  RETAINED_MAX_RECORD,
  RETAINED_RECOVERY_TARGET_BYTES,
  validRecoveryPositions,
  type RetainedInput,
  type RetainedPiece,
  type RetainedReply,
} from "./review-retained-protocol.ts";

type Scope = {
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(value: RetainedReply): void;
};
const integer = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** Return a nonempty requested prefix, never skip an oversized candidate.
 * The caller advances by the returned count. Single candidates are already
 * validated against the canonical editable limit by readEntry. */
export function readRecoveryBatch(
  record: Pick<Awaited<ReturnType<typeof openNativeRecoveryRecord>>, "entryCount" | "readEntry">,
  positions: number[],
) {
  if (!validRecoveryPositions(positions) || positions.some((p) => p >= record.entryCount))
    throw Error();
  const entries: NativeRecoveryEntry[] = [];
  let bytes = 2;
  for (const position of positions) {
    const entry = record.readEntry(position);
    const size = new TextEncoder().encode(JSON.stringify(entry)).byteLength;
    if (size > RETAINED_MAX_RECORD) throw Error();
    if (entries.length && bytes + size + 1 > RETAINED_RECOVERY_TARGET_BYTES) break;
    entries.push(entry);
    bytes += size + (entries.length > 1 ? 1 : 0);
    if (bytes >= RETAINED_RECOVERY_TARGET_BYTES) break;
  }
  return entries;
}

/** No storage or keys in this worker. Authenticated record pieces are supplied
 * by its one owner; logical JSON validation and preview stay off the UI thread. */
export function attachRetainedReviewReader(scope: Scope) {
  let older: Awaited<ReturnType<typeof openOlderRecoveryRecord>> | undefined;
  let collection: Awaited<ReturnType<typeof openReviewNativeRecords>> | undefined;
  let recovery:
    { name: string; record: Awaited<ReturnType<typeof openNativeRecoveryRecord>> } | undefined;
  const clearRecovery = () => {
    recovery?.record.close();
    recovery = undefined;
  };
  let opened = false,
    busy = false,
    lastCommand = 0,
    nextPull = 0;
  let pending: { id: number; resolve: (piece: RetainedPiece) => void } | undefined;
  const pull = (position: number, start: number) =>
    new Promise<RetainedPiece>((resolve) => {
      if (pending) throw Error();
      pending = { id: ++nextPull, resolve };
      scope.postMessage({ version: 1, kind: "pull", id: nextPull, position, start });
    });
  const readReviewRecord = async (position: number) => {
    let start = 0,
      name: string | undefined,
      textLength: number | undefined;
    const parts: string[] = [];
    do {
      const piece = await pull(position, start);
      if (
        !piece ||
        typeof piece.name !== "string" ||
        piece.name.length > 256 ||
        !integer(piece.textLength) ||
        piece.textLength < 1 ||
        piece.textLength > RETAINED_MAX_RECORD ||
        !Array.isArray(piece.chunks) ||
        (name !== undefined && (piece.name !== name || piece.textLength !== textLength))
      )
        throw Error();
      name = piece.name;
      textLength = piece.textLength;
      const count = Math.ceil(textLength / RETAINED_CHARS);
      if (piece.chunks.length !== Math.min(RETAINED_BATCH, count - start)) throw Error();
      for (const chunk of piece.chunks) {
        if (
          !chunk ||
          chunk.index !== start ||
          typeof chunk.text !== "string" ||
          chunk.text.length !== Math.min(RETAINED_CHARS, textLength - start * RETAINED_CHARS)
        )
          throw Error();
        parts.push(chunk.text);
        start++;
      }
    } while (start < Math.ceil(textLength / RETAINED_CHARS));
    return { name, text: parts.join("") };
  };
  scope.addEventListener("message", (event) => {
    const message = event.data as RetainedInput | null;
    if (!message || message.version !== 1 || !integer(message.id) || message.id < 1) return;
    if (message.kind === "piece") {
      if (!pending || pending.id !== message.id) return;
      const held = pending;
      pending = undefined;
      held.resolve(message.data);
      return;
    }
    if (message.kind !== "command") return;
    const id = message.id;
    if (busy || id <= lastCommand) {
      scope.postMessage({ version: 1, kind: "result", id, ok: false });
      return;
    }
    lastCommand = id;
    busy = true;
    void (async () => {
      try {
        let data: unknown;
        if (message.action === "open") {
          if (opened || !integer(message.count) || message.count > RETAINED_MAX_COUNT)
            throw Error();
          opened = true;
          if (message.format === "older-backup") {
            if (message.count !== 1) throw Error();
            const record = await readReviewRecord(0);
            if (record.name !== OLDER_BACKUP_RECORD) throw Error();
            older = await openOlderRecoveryRecord(record.text);
          } else if (message.format !== undefined) throw Error();
          else if (message.count)
            collection = await openReviewNativeRecords({
              reviewRecordCount: message.count,
              readReviewRecord,
            });
          data = older
            ? { reviewItemCount: 1, olderFingerprint: older.fingerprint }
            : { reviewItemCount: collection?.items.length ?? 0 };
        } else {
          if (
            !opened ||
            (message.action === "entries"
              ? !validRecoveryPositions(message.entryPositions)
              : !integer(message.start))
          )
            throw Error();
          const items = collection?.items ?? [];
          if (older) {
            if (message.action === "items") data = older.readItems(message.start);
            else {
              if (message.position !== 0) throw Error();
              if (message.action === "preview") data = older.preview(message.start);
              else if (message.action === "entry") data = older.readEntry(message.start);
              else if (message.action === "entries")
                data = readRecoveryBatch(older, message.entryPositions);
              else throw Error();
            }
          } else if (message.action === "items") {
            if (message.start >= items.length && !(message.start === 0 && items.length === 0))
              throw Error();
            data = items
              .slice(message.start, message.start + REVIEW_NATIVE_ITEM_PAGE)
              .map((item, offset) => ({
                position: message.start + offset,
                name: item.name,
                kind: item.kind,
                textLength: item.textLength,
                chunkCount: Math.ceil(item.textLength / REVIEW_NATIVE_READ_CHARS),
              }));
          } else {
            if (!integer(message.position) || !collection) throw Error();
            const item = items[message.position];
            if (!item) throw Error();
            if (recovery && recovery.name !== item.name) clearRecovery();
            if (message.action === "chunks")
              data = await collection.readChunks(item.name, message.start);
            else if (message.action === "preview")
              data = await previewNativeReviewRecord(
                item,
                await collection.read(item.name),
                message.start,
              );
            else if (message.action === "entry" || message.action === "entries") {
              if (!recovery)
                recovery = {
                  name: item.name,
                  record: await openNativeRecoveryRecord(
                    item,
                    await collection.read(item.name),
                    async () => {
                      const memory = items.find((candidate) => candidate.name === "review:memory");
                      if (!memory) throw Error();
                      return { item: memory, raw: await collection!.read(memory.name) };
                    },
                  ),
                };
              data =
                message.action === "entries"
                  ? readRecoveryBatch(recovery.record, message.entryPositions)
                  : recovery.record.readEntry(message.start);
            } else throw Error();
          }
        }
        scope.postMessage({ version: 1, kind: "result", id, ok: true, data });
      } catch {
        older?.close();
        older = undefined;
        clearRecovery();
        collection?.close();
        scope.postMessage({ version: 1, kind: "result", id, ok: false });
      } finally {
        busy = false;
      }
    })();
  });
}
