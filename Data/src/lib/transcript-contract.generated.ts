/* This file is generated from ../../session.js. Do not edit by hand. */
/* canonical-sha256: 4c4b0e435c7d4667d243ca7dd578c04d07fcaf0c5b40c9b295cf904767c574c3 */

export const TRANSCRIPT_SCHEMA_VERSION = 2 as const;
export const MINUTES_EXTENSION_VERSION = "3.0.1" as const;
export const MINUTES_PROTOCOL_VERSION = 2 as const;
export const CAPTION_CHUNK_SIZE = 100 as const;

export type CaptureStatus = "waiting" | "capturing" | "paused" | "ended";
export type SaveStatus = "saved" | "saving" | "error";
export const SPEAKER_KIND_LABELS = {
  "person": "Person",
  "room": "Conference room",
  "dial-in": "Dial-in",
  "group": "Shared device or group",
  "unknown": "Unknown"
} as const;
export type SpeakerKind = keyof typeof SPEAKER_KIND_LABELS;
export const SPEAKER_KINDS = Object.keys(SPEAKER_KIND_LABELS) as SpeakerKind[];
export type CaptureHealthState =
  | "waiting"
  | "captions-active"
  | "captions-off"
  | "selector-warning"
  | "meeting-unavailable"
  | "paused"
  | "ended"
  | "storage-error";
export type AnnotationKind =
  | "highlight"
  | "bookmark"
  | "decision"
  | "question"
  | "action";

export type Speaker = {
  id: string;
  kind: SpeakerKind;
  displayName: string;
  rawLabels: string[];
};

export type CaptionTurn = {
  id: string;
  sourceTurnId: string;
  rawSpeakerLabel: string;
  speakerId?: string;
  text: string;
  at: number;
  updatedAt: number;
};

export type CaptureHealth = {
  lastCaptionAt: number | null;
  lastSavedAt: number | null;
  lastSavedRevision: number;
  currentState: CaptureHealthState;
  timeline: Array<{ id: string; state: CaptureHealthState; at: number }>;
  replayWarningCount: number;
};

export type TranscriptAnnotation = {
  id: string;
  kind: AnnotationKind;
  text: string;
  turnIds: string[];
  done: boolean;
  createdAt: number;
  updatedAt: number;
};

export type TranscriptCorrection = {
  turnId: string;
  text: string;
  updatedAt: number;
};

export type GlossaryEntry = {
  id: string;
  term: string;
  replacement: string;
  createdAt: number;
  updatedAt: number;
};

export type TranscriptDocumentV2 = {
  schemaVersion: 2;
  id: string;
  title: string;
  rawTitle: string;
  titleSource: "detected" | "custom";
  revision: number;
  captureStatus: CaptureStatus;
  saveStatus: SaveStatus;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  captureHealth: CaptureHealth;
  meetingBrief: { overview: string; updatedAt: number };
  annotations: TranscriptAnnotation[];
  corrections: TranscriptCorrection[];
  glossary: GlossaryEntry[];
  captionDelivery?: { unconfirmedCount: number; updatedAt: number };
  recoverySnapshots?: Array<{
    sourceSessionId: string;
    sourceRevision: number;
    snapshotUpdatedAt: number;
    recoveredAt: number;
  }>;
  provenance?: {
    kind: "combined";
    sourceSessionIds: string[];
    combinedAt: number;
  };
  speakers: Speaker[];
  captions: CaptionTurn[];
};

export function isTranscriptDocumentV2(value: unknown): value is TranscriptDocumentV2 {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<TranscriptDocumentV2>;
  return (
    candidate.schemaVersion === TRANSCRIPT_SCHEMA_VERSION &&
    typeof candidate.id === "string" &&
    typeof candidate.title === "string" &&
    Array.isArray(candidate.speakers) &&
    Array.isArray(candidate.captions)
  );
}

export const captionDeliveryWarning = function captionDeliveryWarning(document: Pick<TranscriptDocumentV2, "captionDelivery">) {
    const count = document.captionDelivery?.unconfirmedCount || 0;
    return count > 0
      ? `Caption delivery unconfirmed: ${count} observation(s) lacked save confirmation. Some speech may be missing; check recovery copies.`
      : "";
  };
export const combinedCaptionDelivery = function combinedCaptionDelivery(documents: Array<Pick<TranscriptDocumentV2, "captionDelivery">>) {
    const evidence = documents
      .map((document) => document.captionDelivery)
      .filter((entry): entry is NonNullable<TranscriptDocumentV2["captionDelivery"]> => Boolean(entry));
    if (!evidence.length) return undefined;
    return {
      unconfirmedCount: evidence.reduce(
        (total, entry) => total + entry.unconfirmedCount,
        0,
      ),
      updatedAt: Math.max(...evidence.map((entry) => entry.updatedAt)),
    };
  };
