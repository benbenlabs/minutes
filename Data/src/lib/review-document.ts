import type { TranscriptDocumentV2 } from "./caption-types.ts";

export function sameReviewValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameReviewValue(item, right[index]))
    );
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => Object.hasOwn(b, key) && sameReviewValue(a[key], b[key]))
  );
}

const startTitles = new Set(["Minutes · transcript review", "SureMinutes · transcript review"]);

/** Only the untouched local start screen is disposable, never a zero-turn meeting. */
export function isReviewPlaceholder(document: TranscriptDocumentV2): boolean {
  if (
    document.id !== "meeting-empty" ||
    !startTitles.has(document.title) ||
    !startTitles.has(document.rawTitle)
  )
    return false;
  const event = document.captureHealth.timeline[0];
  if (!event) return false;
  // The initial event has a generated ID. Compare the complete shape so even
  // additive import fields and recovery evidence keep the review in the library.
  return sameReviewValue(document, {
    schemaVersion: 2,
    id: "meeting-empty",
    title: document.title,
    rawTitle: document.rawTitle,
    titleSource: "detected",
    revision: 0,
    captureStatus: "waiting",
    saveStatus: "saved",
    startedAt: 0,
    updatedAt: 0,
    endedAt: null,
    captureHealth: {
      lastCaptionAt: null,
      lastSavedAt: null,
      lastSavedRevision: 0,
      currentState: "waiting",
      timeline: [{ id: event.id, state: "waiting", at: 0 }],
      replayWarningCount: 0,
    },
    meetingBrief: { overview: "", updatedAt: 0 },
    annotations: [],
    corrections: [],
    glossary: [],
    speakers: [],
    captions: [],
  } satisfies TranscriptDocumentV2);
}
