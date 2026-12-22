import type { TranscriptDocumentV2 } from "./caption-types.ts";
import { inspectReviewDocument } from "./review-storage-record.ts";

type V2ImportResult =
  | { ok: true; document: TranscriptDocumentV2; addedFields: string[] }
  | { ok: false; message: string };

export function importV2Document(value: unknown): V2ImportResult {
  const invalid = (detail: string): V2ImportResult => ({
    ok: false,
    message: `${detail} No data was imported or repaired.`,
  });
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid("This is not a Minutes v2 document.");
  const document = structuredClone(value) as Record<string, unknown>;
  const addedFields: string[] = [];
  const addMissing = (key: string, fallback: unknown) => {
    if (Object.hasOwn(document, key)) return;
    document[key] = fallback;
    addedFields.push(key);
  };
  // Early v2 exports predate these additive review fields. Supply only absent
  // fields, report that addition, and never replace an invalid supplied value.
  addMissing("rawTitle", document.title);
  addMissing("titleSource", "detected");
  addMissing("captureHealth", {
    lastCaptionAt: null,
    lastSavedAt: null,
    lastSavedRevision: 0,
    currentState: document.captureStatus === "ended" ? "ended" : "waiting",
    timeline: [],
    replayWarningCount: 0,
  });
  addMissing("meetingBrief", { overview: "", updatedAt: document.updatedAt });
  addMissing("annotations", []);
  addMissing("corrections", []);
  addMissing("glossary", []);
  const checked = inspectReviewDocument(document);
  if (!checked.ok) return invalid(checked.message);
  // Validation is not normalization: keep the original strings, ordering, IDs,
  // timestamp values, provenance, save/capture evidence and additive fields.
  return { ok: true, document: checked.document, addedFields };
}
