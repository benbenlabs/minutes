import type { TranscriptDocumentV2 } from "./caption-types.ts";

export type NativeDocumentPreview = {
  position: number;
  title: string;
  titleTruncated: boolean;
  turnCount: number;
  startedAt: number;
};

/** Metadata only, after the caller authenticates and validates the document.
 * Keep file and retained-source previews identical without leaking captions. */
export function nativeDocumentPreview(
  document: TranscriptDocumentV2,
  position: number,
): NativeDocumentPreview {
  if (!Number.isSafeInteger(position) || position < 0)
    throw new Error("Choose a valid meeting position.");
  let end = Math.min(document.title.length, 240);
  if (end < document.title.length && /[\uD800-\uDBFF]/.test(document.title[end - 1]!)) end--;
  return {
    position,
    title: document.title.slice(0, end),
    titleTruncated: end < document.title.length,
    turnCount: document.captions.length,
    startedAt: document.startedAt,
  };
}
