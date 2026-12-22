import type { ReviewNativeExportInput } from "./review-vault.ts";
import type { ReviewLibrarySnapshot } from "./review-library.ts";
import { nativeExportInput, serializeReviewLibrary } from "./review-library.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { ReviewDraftRecovery } from "./review-draft-schema.ts";
import { inspectReviewStorageRecord } from "./review-storage-record.ts";
import { inspectReviewDraftRecovery } from "./review-draft-record.ts";
import {
  nativeVaultLibraryFile as F,
  nativeVaultLibraryCatalog as L,
} from "./native-vault.generated.mjs";
import { verifyReviewEvidence } from "./review-evidence.ts";

export const REVIEW_NATIVE_COLLECTION_FORMAT = "minutes-review-collection";
const LEGACY_REVIEW_NATIVE_COLLECTION_FORMAT = "sureminutes-review-collection";
export const REVIEW_NATIVE_PART_CHARS = 4 * 1024 * 1024;
export const REVIEW_NATIVE_READ_CHARS = 64 * 1024;
export const REVIEW_NATIVE_READ_BATCH = 8;
export const REVIEW_NATIVE_ITEM_PAGE = 64;
type RecordSource = NonNullable<ReviewNativeExportInput["reviewRecords"]>;
type Item = { name: string; kind: "library" | "fields" | "draft" | "original"; text: string };
type ManifestItem = Omit<Item, "text"> & { textLength: number; parts: number };
export type NativeReviewRecordInfo = Pick<ManifestItem, "name" | "kind" | "textLength"> & {
  position: number;
  chunkCount: number;
};
const failure = () =>
  new Error(
    "The complete review collection could not be verified. Keep the saved vault, unfinished editors and original files; nothing was replaced.",
  );

// Only the repository's own exact v3 serializer output can share the state.
// Reordering the two outer keys cannot change one byte inside that state.
export function reversedNativeView(memory: string) {
  const prefix = '{"state":';
  const suffix = ',"version":3}';
  if (!memory.startsWith(prefix) || !memory.endsWith(suffix)) throw failure();
  return '{"version":3,"state":' + memory.slice(prefix.length, -suffix.length) + "}";
}
export function matchingNativeView(memory: string, saved: string) {
  const prefix = '{"state":';
  const suffix = ',"version":3}';
  const other = '{"version":3,"state":';
  return (
    memory.length === saved.length &&
    memory.startsWith(prefix) &&
    memory.endsWith(suffix) &&
    (memory === saved ||
      (saved.startsWith(other) &&
        saved.endsWith("}") &&
        memory.slice(prefix.length, -suffix.length) === saved.slice(other.length, -1)))
  );
}

/** Collect caller-owned coherent snapshots, not live repository reads. Both saved
 * and held libraries remain independent versions, including equal meeting IDs.
 * Record-level JSON is split before transport framing; there is no combined
 * JSON string containing every library, draft, original and native source graph.
 * This does not claim that a supplied snapshot includes another tab's later edits. */
export function collectReviewNativeRecords(
  memory: ReviewLibrarySnapshot,
  fields: readonly ReviewFieldDraft[],
  saved: { library: string; drafts: readonly ReviewDraftRecovery[] },
  originals: readonly { kind: "migration" | "legacy"; raw: string }[] = [],
  pendingLibrary?: string,
): RecordSource {
  // Capture before any await. Typed unfinished fields are evidence, never applied.
  return collectSerializedReviewRecords(
    serializeReviewLibrary(nativeExportInput(memory)),
    structuredClone(fields),
    structuredClone(saved),
    structuredClone(originals),
    pendingLibrary,
  );
}

/** Internal writer for immutable library text and private, operation-owned
 * fields and drafts. Validation also applies to the already serialized view. */
export function collectSerializedReviewRecords(
  memoryRaw: string,
  fieldCopy: readonly ReviewFieldDraft[],
  savedCopy: { library: string; drafts: readonly ReviewDraftRecovery[] },
  originalCopies: readonly { kind: "migration" | "legacy"; raw: string }[],
  pendingLibrary?: string,
): RecordSource & { views(signal: AbortSignal): Iterable<ReviewLibrarySnapshot> } {
  // The native catalog requests documents before record parts. Remember only
  // the exact immutable strings validated during this export, never a parsed
  // document graph, a meeting ID or a success from an earlier attempt.
  const inspected = new Set<string>();
  const inspectLibrary = (raw: string) => {
    const { sourceVersion, record } = inspectReviewStorageRecord(raw);
    // Keep migration and recovery-evidence verification on their full paths.
    if (sourceVersion === 3 && record.state.reviewEvidence === undefined) inspected.add(raw);
    return record.state;
  };
  return {
    *views(signal) {
      // memoryRaw is the repository's synchronous serializeReviewLibrary output.
      // The saved text has already passed independent authentication and schema
      // validation. Its outer v3 keys may be in either order. Only share a graph
      // if the entire serialized state matches, including unknown inner fields.
      // Both original strings and every catalog position are still written.
      const saved = savedCopy.library;
      const same = matchingNativeView(memoryRaw, saved);
      const texts = [memoryRaw, saved];
      if (pendingLibrary !== undefined) texts.push(pendingLibrary);
      for (let i = 0; i < texts.length; i++) {
        signal.throwIfAborted();
        const view = inspectLibrary(texts[i]!);
        yield view;
        if (i === 0 && same && inspected.has(memoryRaw)) {
          signal.throwIfAborted();
          inspected.add(saved);
          yield view;
          i++;
        }
      }
    },
    async exportRecords(visit, options) {
      const check = () => options.signal.throwIfAborted();
      const manifest: { format: string; version: number; items: ManifestItem[] } = {
        format: REVIEW_NATIVE_COLLECTION_FORMAT,
        version: 1,
        items: [],
      };
      const names = new Set<string>();
      try {
        check();
        const add = async (item: Item) => {
          check();
          if (names.has(item.name) || !item.text.length || item.text.length > F.MAX_FILE_BYTES)
            throw failure();
          names.add(item.name);
          const parts = Math.ceil(item.text.length / REVIEW_NATIVE_PART_CHARS);
          manifest.items.push({
            name: item.name,
            kind: item.kind,
            textLength: item.text.length,
            parts,
          });
          for (let index = 0; index < parts; index++) {
            check();
            await visit({
              name: `${item.name}:part:${index}`,
              // JSON escaping preserves UTF-16 split surrogates exactly. A part
              // is at most 24 MiB of JSON even for all control characters.
              text: JSON.stringify(
                item.text.slice(
                  index * REVIEW_NATIVE_PART_CHARS,
                  (index + 1) * REVIEW_NATIVE_PART_CHARS,
                ),
              ),
            });
            check();
          }
        };
        // Verify saved envelopes but retain their exact spelling, not writeValue.
        const verifyLibrary = async (raw: string) => {
          check();
          if (inspected.has(raw)) return;
          const { record } = inspectReviewStorageRecord(raw);
          if (record.state.reviewEvidence !== undefined)
            await verifyReviewEvidence(record.state.reviewEvidence);
        };
        await verifyLibrary(savedCopy.library);
        await verifyLibrary(memoryRaw);
        if (
          !Array.isArray(fieldCopy) ||
          fieldCopy.some(
            (field) =>
              !field ||
              Object.keys(field).length !== 2 ||
              typeof field.label !== "string" ||
              typeof field.value !== "string",
          )
        )
          throw failure();
        await add({ name: "review:memory", kind: "library", text: memoryRaw });
        await add({ name: "review:saved", kind: "library", text: savedCopy.library });
        if (pendingLibrary !== undefined) {
          await verifyLibrary(pendingLibrary);
          await add({ name: "review:pending", kind: "library", text: pendingLibrary });
        }
        await add({ name: "review:fields", kind: "fields", text: JSON.stringify(fieldCopy) });
        for (let i = 0; i < savedCopy.drafts.length; i++) {
          const draft = savedCopy.drafts[i]!;
          await inspectReviewDraftRecovery(draft.anchor, draft.snapshot, null);
          await add({ name: `review:draft:${i}`, kind: "draft", text: JSON.stringify(draft) });
        }
        for (const original of originalCopies) {
          if (!["migration", "legacy"].includes(original.kind)) throw failure();
          await verifyLibrary(original.raw);
          await add({
            name: `review:original:${original.kind}`,
            kind: "original",
            text: original.raw,
          });
        }
        await visit({ name: "review:manifest", text: JSON.stringify(manifest) });
        check();
      } catch {
        check();
        throw failure();
      }
    },
  };
}

/** Authenticated native reader only. Validate every name/part before exposing
 * one logical record; unknown/double/missing pieces cannot disappear silently.
 * Typed restoration still validates the library/draft contract separately. */
export async function openReviewNativeRecords(
  reader: {
    reviewRecordCount: number;
    readReviewRecord: (position: number) => Promise<{ name: string; text: string }>;
  },
  signal?: AbortSignal,
) {
  let closed = false;
  let cached: { name: string; part: number; text: string } | null = null;
  const close = () => {
    closed = true;
    cached = null;
    signal?.removeEventListener("abort", close);
  };
  const check = () => {
    signal?.throwIfAborted();
    if (closed) throw new DOMException("Review records are closed.", "AbortError");
  };
  const positions = new Map<string, number>();
  const lengths = new Map<string, number>();
  let manifest: { format: string; version: number; items: ManifestItem[] } | undefined;
  try {
    if (
      !Number.isSafeInteger(reader.reviewRecordCount) ||
      reader.reviewRecordCount < 1 ||
      // Logical record names may share physical payloads. Bound by the semantic
      // catalog, not the transport's much smaller count of distinct entries.
      reader.reviewRecordCount > L.MAX_CATALOG_BYTES
    )
      throw failure();
    for (let i = 0; i < reader.reviewRecordCount; i++) {
      check();
      const record = await reader.readReviewRecord(i);
      if (positions.has(record.name)) throw failure();
      positions.set(record.name, i);
      if (record.name === "review:manifest") manifest = JSON.parse(record.text);
      else {
        const part: unknown = JSON.parse(record.text);
        if (typeof part !== "string" || part.length > REVIEW_NATIVE_PART_CHARS) throw failure();
        lengths.set(record.name, part.length);
      }
    }
    if (
      !manifest ||
      ![REVIEW_NATIVE_COLLECTION_FORMAT, LEGACY_REVIEW_NATIVE_COLLECTION_FORMAT].includes(
        manifest.format,
      ) ||
      manifest.version !== 1 ||
      Object.keys(manifest).length !== 3 ||
      !Array.isArray(manifest.items)
    )
      throw failure();
    const names = new Set<string>();
    let expected = 1;
    for (const item of manifest.items) {
      if (
        !item ||
        Object.keys(item).length !== 4 ||
        typeof item.name !== "string" ||
        !/^review:(?:memory|saved|pending|fields|draft:\d+|original:(?:migration|legacy))$/.test(
          item.name,
        ) ||
        !["library", "fields", "draft", "original"].includes(item.kind) ||
        names.has(item.name) ||
        !Number.isSafeInteger(item.textLength) ||
        item.textLength < 1 ||
        item.textLength > F.MAX_FILE_BYTES ||
        item.parts !== Math.ceil(item.textLength / REVIEW_NATIVE_PART_CHARS)
      )
        throw failure();
      const kind =
        item.name === "review:fields"
          ? "fields"
          : item.name.startsWith("review:draft:")
            ? "draft"
            : item.name.startsWith("review:original:")
              ? "original"
              : "library";
      if (item.kind !== kind) throw failure();
      names.add(item.name);
      for (let i = 0; i < item.parts; i++) {
        if (
          !positions.has(`${item.name}:part:${i}`) ||
          lengths.get(`${item.name}:part:${i}`) !==
            Math.min(REVIEW_NATIVE_PART_CHARS, item.textLength - i * REVIEW_NATIVE_PART_CHARS)
        )
          throw failure();
        expected++;
      }
    }
    if (
      expected !== positions.size ||
      !names.has("review:memory") ||
      !names.has("review:saved") ||
      !names.has("review:fields")
    )
      throw failure();
    check();
    const items = structuredClone(manifest.items);
    const readPart = async (item: ManifestItem, index: number): Promise<string> => {
      check();
      if (cached?.name === item.name && cached.part === index) return cached.text;
      cached = null;
      const record = await reader.readReviewRecord(positions.get(`${item.name}:part:${index}`)!);
      check();
      if (record.name !== `${item.name}:part:${index}`) throw failure();
      const part: unknown = JSON.parse(record.text);
      if (
        typeof part !== "string" ||
        part.length !==
          Math.min(REVIEW_NATIVE_PART_CHARS, item.textLength - index * REVIEW_NATIVE_PART_CHARS)
      )
        throw failure();
      cached = { name: item.name, part: index, text: part };
      return part;
    };
    signal?.addEventListener("abort", close, { once: true });
    check();
    return Object.freeze({
      get items() {
        check();
        return structuredClone(items);
      },
      close,
      async readChunks(name: string, start: number) {
        try {
          check();
          const item = items.find((candidate) => candidate.name === name);
          const count = item ? Math.ceil(item.textLength / REVIEW_NATIVE_READ_CHARS) : 0;
          if (!item || !Number.isSafeInteger(start) || start < 0 || start >= count) throw failure();
          const chunks: { index: number; text: string }[] = [];
          for (
            let index = start;
            index < Math.min(start + REVIEW_NATIVE_READ_BATCH, count);
            index++
          ) {
            check();
            const offset = index * REVIEW_NATIVE_READ_CHARS;
            const part = await readPart(item, Math.floor(offset / REVIEW_NATIVE_PART_CHARS));
            const local = offset % REVIEW_NATIVE_PART_CHARS;
            chunks.push({ index, text: part.slice(local, local + REVIEW_NATIVE_READ_CHARS) });
          }
          check();
          return chunks;
        } catch {
          check();
          throw failure();
        }
      },
      async read(name: string) {
        try {
          check();
          const item = items.find((candidate) => candidate.name === name);
          if (!item) throw failure();
          const parts: string[] = [];
          for (let i = 0; i < item.parts; i++) {
            check();
            parts.push(await readPart(item, i));
          }
          check();
          return parts.join("");
        } catch {
          check();
          throw failure();
        }
      },
    });
  } catch {
    check();
    throw failure();
  }
}
