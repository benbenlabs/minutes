import type { NativeRecoveryEntry } from "./review-native-recovery-entry.ts";
import type { NativeSourceLocation } from "./review-native-path.ts";
import type { openRetainedReviewReader } from "./review-retained-reader.ts";
import { RETAINED_BATCH } from "./review-retained-protocol.ts";
import { prepareReviewVaultRecord } from "./review-storage-record.ts";
import { REVIEW_LIBRARY } from "./review-format-migration.ts";
import {
  sameReviewValue,
  serializeReviewLibrary,
  type ReviewArchiveEntry,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";

export type NativeReviewSelection = NativeSourceLocation & {
  uploadPosition?: number;
  records: { position: number; entryPositions: number[] }[];
};
type Reader = Pick<
  Awaited<ReturnType<typeof openRetainedReviewReader>>,
  "reviewItemCount" | "previewReviewItem" | "readRecoveryEntry" | "readRecoveryEntries"
> & { readonly olderFingerprint?: string };
const invalid = () =>
  new Error("Choose saved versions from a verified retained backup. Nothing was restored.");
const integer = (value: number) => Number.isSafeInteger(value) && value >= 0;

/** Prepare explicit copies only. A generation is a coherent original record's
 * source graph, independent of checkbox order/subset. Never reuse a generation
 * containing edited/colliding entries or an occupied dangling-reference key.
 * No source, current document, journal or storage mutation occurs here. */
export async function prepareNativeReviewCopies(
  current: ReviewLibrarySnapshot,
  selection: NativeReviewSelection,
  reader: Reader,
  options: { assertAvailable: () => void; signal?: AbortSignal },
) {
  const check = () => {
    options.signal?.throwIfAborted();
    options.assertAvailable();
  };
  check();
  const olderFingerprint = reader.olderFingerprint;
  if (olderFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(olderFingerprint)) throw invalid();
  const held = structuredClone(current),
    picked = structuredClone(selection);
  if (
    !picked ||
    typeof picked.sourceId !== "string" ||
    !/^[a-f0-9]{64}$/.test(picked.sourceId) ||
    !Array.isArray(picked.records) ||
    !picked.records.length ||
    new Set(picked.records.map((record) => record?.position)).size !== picked.records.length ||
    picked.records.some(
      (record) =>
        !record ||
        !integer(record.position) ||
        record.position >= reader.reviewItemCount ||
        !Array.isArray(record.entryPositions) ||
        !record.entryPositions.length ||
        new Set(record.entryPositions).size !== record.entryPositions.length ||
        record.entryPositions.some((position) => !integer(position)),
    )
  )
    throw invalid();
  const existing = new Map(held.archives.map((entry) => [entry.key, entry]));
  const additions: ReviewArchiveEntry[] = [];
  let alreadyPresent = 0;
  for (const record of picked.records.sort((a, b) => a.position - b.position)) {
    check();
    const preview = await reader.previewReviewItem(record.position, 0);
    check();
    if (
      preview.originalOnly ||
      record.entryPositions.some((position) => position >= preview.recoveryCount)
    )
      throw invalid();
    if (olderFingerprint && (record.position !== 0 || picked.records.length !== 1)) throw invalid();
    const prefix = olderFingerprint
      ? `restored-${olderFingerprint}-`
      : `restored-native-${picked.sourceId}-review-${record.position}-`;
    const groups = new Map<number, { position: number; entry: ReviewArchiveEntry }[]>();
    for (const entry of held.archives) {
      if (!entry.key.startsWith(prefix)) continue;
      const match = /^(0|[1-9]\d*)-(0|[1-9]\d*)$/.exec(entry.key.slice(prefix.length));
      if (!match) continue;
      const generation = Number(match[1]),
        position = Number(match[2]);
      if (!integer(generation) || !integer(position)) continue;
      const group = groups.get(generation) ?? [];
      group.push({ position, entry });
      groups.set(generation, group);
    }
    const originals = new Map<number, NativeRecoveryEntry>();
    const missing = new Map<string, string>();
    const read = async (position: number) => {
      check();
      let original = originals.get(position);
      if (!original) {
        original = await reader.readRecoveryEntry(record.position, position);
        check();
        if (
          original.recordName !== preview.name ||
          original.entryPosition !== position ||
          original.editsApplied !== false
        )
          throw invalid();
        originals.set(position, original);
      }
      return original;
    };
    const candidate = async (position: number, generation: number) => {
      const original = await read(position);
      const key = (entryPosition: number) => `${prefix}${generation}-${entryPosition}`;
      const references: string[] = [];
      for (const reference of original.references) {
        if (reference.entryPosition !== null) references.push(key(reference.entryPosition));
        else {
          if (olderFingerprint) {
            // The complete older parser supplies the same all-entry ordering as
            // direct file restore. Selection order must not renumber missing refs.
            if (
              !Number.isSafeInteger(reference.missingPosition) ||
              Number(reference.missingPosition) < 0
            )
              throw invalid();
            const absent = `${prefix}${generation}-missing-${reference.missingPosition}`;
            if (existing.has(absent)) return null;
            references.push(absent);
            continue;
          }
          let digest = missing.get(reference.key);
          if (!digest) {
            const bytes = await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(reference.key),
            );
            check();
            digest = Array.from(new Uint8Array(bytes), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join("");
            missing.set(reference.key, digest);
          }
          const absent = `${prefix}${generation}-missing-${digest}`;
          // An absent source must never become authority over a local archive.
          if (existing.has(absent)) return null;
          references.push(absent);
        }
      }
      return {
        ...structuredClone(original.entry),
        key: key(position),
        ...(original.entry.sourceEntryKeys !== undefined ? { sourceEntryKeys: references } : {}),
      };
    };
    const positions = [...record.entryPositions].sort((a, b) => a - b);
    // Selected entries share one fenced command per bounded batch. The worker
    // may return a shorter prefix for large entries; consume only that prefix.
    for (let start = 0; start < positions.length;) {
      check();
      const requested = positions.slice(start, start + RETAINED_BATCH);
      const batch = await reader.readRecoveryEntries(record.position, requested);
      check();
      if (
        !Array.isArray(batch) ||
        !batch.length ||
        batch.length > requested.length ||
        Array.from(batch).some(
          (entry, i) =>
            entry?.recordName !== preview.name ||
            entry.entryPosition !== requested[i] ||
            entry.editsApplied !== false,
        )
      )
        throw invalid();
      for (const entry of batch) originals.set(entry.entryPosition, entry);
      start += batch.length;
    }
    // Prefer compatible generations already containing selected copies. Search
    // past deleted early generations before allocating a fresh one.
    const generations = [...groups.keys()].sort((a, b) => {
      const score = (generation: number) =>
        groups.get(generation)!.filter((entry) => positions.includes(entry.position)).length;
      return score(b) - score(a) || a - b;
    });
    let free = 0;
    while (groups.has(free)) free++;
    // A collision at a generated missing-source key can occupy a generation
    // without a normal entry. At most existing.size such slots can be occupied.
    for (let offset = 0; offset <= existing.size; offset++)
      if (!groups.has(free + offset)) generations.push(free + offset);
    let copies: ReviewArchiveEntry[] | undefined;
    for (const generation of generations) {
      check();
      let compatible = true;
      for (const saved of groups.get(generation) ?? []) {
        if (
          saved.position >= preview.recoveryCount ||
          !sameReviewValue(saved.entry, await candidate(saved.position, generation))
        ) {
          compatible = false;
          break;
        }
      }
      if (!compatible) continue;
      const proposed: ReviewArchiveEntry[] = [];
      for (const position of positions) {
        const copy = await candidate(position, generation);
        if (!copy) {
          compatible = false;
          break;
        }
        proposed.push(copy);
      }
      if (compatible) {
        copies = proposed;
        break;
      }
    }
    if (!copies) throw invalid();
    for (const copy of copies) {
      if (existing.has(copy.key)) alreadyPresent++;
      else {
        additions.push(copy);
        existing.set(copy.key, copy);
      }
    }
  }
  const library = { ...held, archives: [...additions, ...held.archives] };
  // Retained sources require native ownership; include its actual framing bytes.
  prepareReviewVaultRecord(REVIEW_LIBRARY, serializeReviewLibrary(library), true);
  check();
  return { library, added: additions.length, alreadyPresent, evidenceChanged: false };
}
