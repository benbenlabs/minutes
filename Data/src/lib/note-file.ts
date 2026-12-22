import { NOTE_TEXT_LIMIT } from "./caption-types.ts";
import { isProjectBackup, readUtf8File } from "./read-utf8-file.ts";

export function textFileIssue(body: string) {
  // Match written-note validation without creating a review or deriving a title.
  const unsafe = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069\ufeff\ufffe\uffff]/u;
  if (unsafe.test(body.replace(/[\t\n]/g, "")))
    return "Remove invalid or hidden control characters before downloading.";
  if (!/\P{White_Space}/u.test(body.replace(/\p{Default_Ignorable_Code_Point}/gu, "")))
    return "Write a note to download it.";
  return "";
}

export type NoteCopy = { text: string; adjusted: boolean };
export async function readNoteCopy(
  file: File,
  signal: AbortSignal,
): Promise<NoteCopy | { error: string }> {
  if (!/\.txt$/i.test(file.name)) return { error: "Choose a plain text file ending in .txt." };
  const tooLong =
    "Choose a shorter note. The limit is " + NOTE_TEXT_LIMIT.toLocaleString() + " characters.";
  // At most three UTF-8 bytes per UTF-16 unit, plus an optional leading BOM.
  if (file.size > NOTE_TEXT_LIMIT * 3 + 3) return { error: tooLong };
  if (!file.size) return { error: "That file is empty. Choose another text file." };
  // A note may start with the eight letters and digits used by a project file.
  // Check the following byte too, as for pasted text, before decoding the body.
  if (await isProjectBackup(file, signal)) {
    const next = new Uint8Array(await file.slice(8, 9).arrayBuffer());
    if (next[0] === 0)
      return { error: "Use Restore project in the extension for project backups." };
  }

  const source = await readUtf8File(file, signal);
  // Normalize only the file marker and line endings that a textarea cannot retain.
  const text = source.replace(/^\ufeff/u, "").replace(/\r\n?/g, "\n");
  if (text.length > NOTE_TEXT_LIMIT) return { error: tooLong };
  if (textFileIssue(text))
    return { error: "Choose a file with visible text and no hidden control characters." };
  return { text, adjusted: text !== source };
}

// A download is public outside the vault. Don't put any note text in its
// name without a separate, visible choice. A fixed prefix and extension keep
// reserved names and deceptive extensions out of the suggestion.
export const plainNoteName = "Minutes-note.txt";
export function nameFromLine(text: string) {
  const first = text.split("\n").find((line) => /\S/u.test(line));
  if (!first) return "";
  const readable = first
    .normalize("NFC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trimEnd();
  if (!readable || typeof Intl.Segmenter !== "function") return "";
  let stem = "";
  const utf8 = new TextEncoder();
  for (const { segment } of new Intl.Segmenter().segment(readable)) {
    if (
      stem.length + segment.length > 48 ||
      utf8.encode((stem + segment).normalize("NFD")).length > 160
    )
      break;
    stem += segment;
  }
  return stem ? "Minutes-" + stem.trimEnd() + ".txt" : "";
}

export async function fileMatchesNote(file: Blob, text: string) {
  // Only a file exactly the size of this bounded note needs reading.
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length || bytes.length !== file.size) return false;
  const saved = new Uint8Array(await file.arrayBuffer());
  return saved.length === bytes.length && bytes.every((byte, i) => byte === saved[i]);
}

type NoteMatch = { start: number; end: number };

/** Literal, case-insensitive, non-overlapping results in source UTF-16 offsets.
 * Use the same positions as setSelectionRange, even after a capital dotted I.
 * No expression, regular or otherwise, is accepted from the search field. */
export function findNoteText(text: string, query: string): NoteMatch[] {
  if (!text || text.length > NOTE_TEXT_LIMIT || query.length > 128) return [];
  const needle = query.trim();
  if (!needle) return [];
  const literal = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const result: NoteMatch[] = [];
  for (const match of text.matchAll(new RegExp(literal, "giu")))
    result.push({ start: match.index, end: match.index + match[0].length });
  return result;
}

export function noteMatchContext(text: string, hit: NoteMatch) {
  let from = Math.max(0, hit.start - 68);
  let to = Math.min(text.length, hit.end + 96);
  if (from > 0 && /[\uDC00-\uDFFF]/u.test(text[from])) from--;
  if (to < text.length && /[\uDC00-\uDFFF]/u.test(text[to])) to++;
  return {
    line: 1 + (text.slice(0, hit.start).match(/\n/g)?.length || 0),
    before: (from ? "…" : "") + text.slice(from, hit.start),
    after: text.slice(hit.end, to) + (to < text.length ? "…" : ""),
  };
}
