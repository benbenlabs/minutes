import { importV2Document } from "./import-v2-document.ts";
import type { NativeSourceLocation } from "./review-native-path.ts";
import { captionDeliveryWarning } from "./transcript-contract.generated.ts";
import { prepareReviewVaultRecord } from "./review-storage-record.ts";
import { REVIEW_LIBRARY } from "./review-format-migration.ts";
import {
  sameReviewValue,
  serializeReviewLibrary,
  type ReviewArchiveEntry,
  type ReviewLibrarySnapshot,
} from "./review-library.ts";

export type NativeMeetingSelection = NativeSourceLocation & { positions: number[] };
type RetainedReader = {
  readonly documentCount: number;
  readDocument: (position: number) => Promise<unknown>;
};
const invalid = () =>
  new Error(
    "Choose valid meeting positions from a verified retained backup. Nothing was restored.",
  );

/** Prepare only explicitly selected public meeting copies. Caller must open a
 * committed source, not trust documents supplied by the selection/UI. Original
 * review records/drafts/nested evidence remain retained separately and are not
 * claimed recovered by this operation. No current-document replacement or writes.
 */
export async function prepareNativeMeetingCopies(
  current: ReviewLibrarySnapshot,
  selection: NativeMeetingSelection,
  reader: RetainedReader,
  options: { assertAvailable: () => void; signal?: AbortSignal },
) {
  const { assertAvailable, signal } = options;
  const check = () => {
    signal?.throwIfAborted();
    assertAvailable();
  };
  check();
  const held = structuredClone(current);
  const picked = structuredClone(selection);
  if (
    !picked ||
    !/^[a-f0-9]{64}$/.test(picked.sourceId) ||
    !Array.isArray(picked.positions) ||
    !picked.positions.length ||
    new Set(picked.positions).size !== picked.positions.length ||
    picked.positions.some(
      (position) =>
        !Number.isSafeInteger(position) || position < 0 || position >= reader.documentCount,
    )
  )
    throw invalid();
  // Order comes from the backup, never the order checkboxes happened to be clicked.
  const positions = [...picked.positions].sort((a, b) => a - b);
  const existing = new Map(held.archives.map((entry) => [entry.key, entry]));
  const additions: ReviewArchiveEntry[] = [];
  let alreadyPresent = 0;
  for (const position of positions) {
    check();
    const original = await reader.readDocument(position);
    check();
    const parsed = importV2Document(original);
    if (!parsed.ok) throw new Error(parsed.message);
    const candidate: ReviewArchiveEntry = {
      key: "",
      savedAt: null,
      document: parsed.document,
      importWarnings: parsed.addedFields.length
        ? [
            {
              code: "metadata-defaulted",
              message:
                "This older document lacked optional review metadata. Empty fields were added; missing capture history does not prove an uninterrupted meeting.",
            },
          ]
        : [],
    };
    const delivery = captionDeliveryWarning(candidate.document);
    if (delivery)
      candidate.importWarnings.push({ code: "caption-delivery-unconfirmed", message: delivery });
    // Namespace by source and ORIGINAL position, independent of selected subset.
    // If a recovered copy was edited, keep it and create/reuse another exact copy.
    // Look past deleted earlier generations before allocating a free key.
    const prefix = `restored-native-${picked.sourceId}-document-${position}-`;
    const identical = held.archives.some((saved) => {
      if (!saved.key.startsWith(prefix)) return false;
      const suffix = saved.key.slice(prefix.length);
      const generation = Number(suffix);
      if (!Number.isSafeInteger(generation) || generation < 0 || String(generation) !== suffix)
        return false;
      return sameReviewValue(saved, { ...candidate, key: saved.key });
    });
    if (identical) alreadyPresent++;
    else {
      let generation = 0;
      while (existing.has(`${prefix}${generation}`)) generation++;
      candidate.key = `${prefix}${generation}`;
      additions.push(candidate);
    }
  }
  const library = { ...held, archives: [...additions, ...held.archives] };
  // Native container capacity does not imply every selection fits an editable
  // local review record. Refuse before mutation; the complete original remains.
  prepareReviewVaultRecord(REVIEW_LIBRARY, serializeReviewLibrary(library), true);
  check();
  return { library, added: additions.length, alreadyPresent, evidenceChanged: false };
}
