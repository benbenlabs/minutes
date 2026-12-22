import type { TranscriptDocumentV2 } from "./caption-types.ts";
import { importV2Document } from "./import-v2-document.ts";

export type MergeConflict = { path: string; reason: string };
export type TranscriptMergeResult =
  | { ok: true; document: TranscriptDocumentV2; changed: boolean }
  | { ok: false; error: string; conflicts: MergeConflict[] };

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function conflictLabel(path: string) {
  if (path === "document") return "document references";
  if (path === "glossary") return "terminology entries";
  const parts = JSON.parse(path) as string[];
  const records: Record<string, string> = {
    captions: "Caption",
    speakers: "Speaker",
    annotations: "Note",
    corrections: "Correction",
    glossary: "Terminology entry",
  };
  if (Object.hasOwn(records, parts[0]))
    return `${records[parts[0]]}${parts[1] ? ` ${parts[1]}` : " order"}${parts[2] ? ` (${parts[2]})` : ""}`;
  if (parts[0] === "meetingBrief") return "Meeting Brief";
  if (parts[0] === "captureHealth") return "capture history";
  return parts.join(" → ");
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, index) => equal(value, b[index]));
  if (!object(a) || !object(b)) return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]))
  );
}

function subsequence(earlier: string[], later: string[]) {
  let cursor = 0;
  for (const id of later) if (id === earlier[cursor]) cursor += 1;
  return cursor === earlier.length;
}

// A longer, identity-consistent capture window can supply its source health
// snapshot. Wall-clock recency alone is not permission to replace evidence.
function extendsCapture(a: TranscriptDocumentV2, b: TranscriptDocumentV2) {
  return (
    (a.captions.length > b.captions.length ||
      a.captureHealth.timeline.length > b.captureHealth.timeline.length) &&
    subsequence(
      b.captions.map((turn) => turn.id),
      a.captions.map((turn) => turn.id),
    ) &&
    subsequence(
      b.captureHealth.timeline.map((event) => event.id),
      a.captureHealth.timeline.map((event) => event.id),
    ) &&
    (a.captureHealth.lastCaptionAt ?? -1) >= (b.captureHealth.lastCaptionAt ?? -1)
  );
}

const sequenceKeys: Record<string, string> = {
  speakers: "id",
  captions: "id",
  annotations: "id",
  corrections: "turnId",
  glossary: "id",
};
const captureFields = new Set([
  "captureStatus",
  "saveStatus",
  "endedAt",
  "captureHealth.lastCaptionAt",
  "captureHealth.lastSavedAt",
  "captureHealth.lastSavedRevision",
  "captureHealth.currentState",
  "captureHealth.replayWarningCount",
]);

export function mergeTranscriptDocuments(
  current: TranscriptDocumentV2,
  incoming: TranscriptDocumentV2,
): TranscriptMergeResult {
  const conflicts: MergeConflict[] = [];
  const reject = (error: string): TranscriptMergeResult => ({ ok: false, error, conflicts });
  for (const [label, document] of [
    ["Current review", current],
    ["Imported file", incoming],
  ] as const) {
    try {
      const checked = importV2Document(document);
      if (!checked.ok || checked.addedFields.length)
        return reject(`${label} needs validation before merging. No reviews were changed.`);
    } catch {
      return reject(`${label} is not a supported document. No reviews were changed.`);
    }
  }
  if (current.id !== incoming.id)
    return reject("Meeting IDs do not match. No reviews were changed.");
  if (equal(current, incoming))
    return { ok: true, document: structuredClone(current), changed: false };

  const captureSource = extendsCapture(incoming, current)
    ? incoming
    : extendsCapture(current, incoming)
      ? current
      : null;
  const conflict = (path: string, reason: string) => {
    conflicts.push({ path, reason });
  };

  // Union by stable record identity, never by text or timestamp. Every adjacency
  // from both inputs is retained. A cycle is contradictory order, not a license
  // to sort the transcript or append an older middle window to its tail.
  const mergeSequence = (a: unknown[], b: unknown[], path: string[], key: string): unknown[] => {
    const id = (item: unknown) => (item as Record<string, string>)[key];
    const left = new Map(a.map((item) => [id(item), item]));
    const right = new Map(b.map((item) => [id(item), item]));
    const identities = [...new Set([...left.keys(), ...right.keys()])];
    const edges = new Map(identities.map((value) => [value, new Set<string>()]));
    const degree = new Map(identities.map((value) => [value, 0]));
    for (const sequence of [a, b])
      for (let index = 1; index < sequence.length; index++) {
        const before = id(sequence[index - 1]);
        const after = id(sequence[index]);
        if (edges.get(before)!.has(after)) continue;
        edges.get(before)!.add(after);
        degree.set(after, degree.get(after)! + 1);
      }
    const rank = new Map(identities.map((value, index) => [value, index]));
    const ready = identities.filter((value) => degree.get(value) === 0);
    const ordered: unknown[] = [];
    while (ready.length) {
      ready.sort((x, y) => {
        // Timestamps place otherwise-unconstrained caption windows. They never
        // override an ordering edge supplied by either source document.
        if (path.length === 1 && path[0] === "captions") {
          const at = (value: string) => (left.get(value) ?? right.get(value)) as { at: number };
          const difference = at(x).at - at(y).at;
          if (difference) return difference;
        }
        return rank.get(x)! - rank.get(y)!;
      });
      const value = ready.shift()!;
      ordered.push(
        left.has(value) && right.has(value)
          ? merge(left.get(value), right.get(value), [...path, value])
          : structuredClone(left.get(value) ?? right.get(value)),
      );
      for (const next of edges.get(value)!) {
        degree.set(next, degree.get(next)! - 1);
        if (!degree.get(next)) ready.push(next);
      }
    }
    if (ordered.length !== identities.length)
      conflict(JSON.stringify(path), "The two versions disagree on record order.");
    return ordered;
  };

  const merge = (a: unknown, b: unknown, path: string[]): unknown => {
    if (equal(a, b)) return structuredClone(a);
    if (path.length === 1 && (path[0] === "revision" || path[0] === "updatedAt")) return a;
    if (
      captureSource &&
      ((path.length === 1 && ["captureStatus", "saveStatus", "endedAt"].includes(path[0])) ||
        (path.length === 2 &&
          path[0] === "captureHealth" &&
          captureFields.has(`captureHealth.${path[1]}`)))
    ) {
      const source = path.length === 2 ? captureSource.captureHealth : captureSource;
      return Reflect.get(source, path.at(-1)!);
    }
    if (
      ((path.length === 2 && path[0] === "meetingBrief" && path[1] === "updatedAt") ||
        (path.length === 3 &&
          ["captions", "annotations", "corrections", "glossary"].includes(path[0]) &&
          path[2] === "updatedAt")) &&
      typeof a === "number" &&
      typeof b === "number"
    )
      return Math.max(a, b);
    if (
      path.length === 2 &&
      path[0] === "meetingBrief" &&
      path[1] === "overview" &&
      (a === "" || b === "")
    )
      return a || b;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (path.length === 1 && Object.hasOwn(sequenceKeys, path[0]))
        return mergeSequence(a, b, path, sequenceKeys[path[0]]);
      if (path.length === 2 && path[0] === "captureHealth" && path[1] === "timeline")
        return mergeSequence(a, b, path, "id");
      // Alias arrays can contain intentional duplicates; only an exact prefix
      // extension is unambiguous. Unknown array semantics are never guessed.
      if (path.length === 3 && path[0] === "speakers" && path[2] === "rawLabels") {
        if (a.every((value, index) => equal(value, b[index]))) return structuredClone(b);
        if (b.every((value, index) => equal(value, a[index]))) return structuredClone(a);
      }
    } else if (object(a) && object(b)) {
      return Object.fromEntries(
        [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [
          key,
          Object.hasOwn(a, key) && Object.hasOwn(b, key)
            ? merge(a[key], b[key], [...path, key])
            : structuredClone(Object.hasOwn(a, key) ? a[key] : b[key]),
        ]),
      );
    }
    conflict(JSON.stringify(path), "Both versions supply different values.");
    return structuredClone(a); // Never returned as success when any conflict exists.
  };

  const next = merge(current, incoming, []) as TranscriptDocumentV2;
  const checked = importV2Document(next);
  if (!checked.ok) conflict("document", checked.message);
  const terms = new Map<string, string>();
  for (const entry of next.glossary) {
    const key = entry.term.toLocaleLowerCase();
    if (terms.has(key) && terms.get(key) !== entry.id)
      conflict("glossary", "Multiple entry IDs define the same terminology term.");
    terms.set(key, entry.id);
  }
  if (conflicts.length)
    return reject(
      `Merge needs review: ${conflicts
        .slice(0, 4)
        .map((item) => conflictLabel(item.path))
        .join(
          ", ",
        )}${conflicts.length > 4 ? ` and ${conflicts.length - 4} more` : ""}. Nothing was merged or deleted.`,
    );
  if (equal(next, current)) return { ok: true, document: structuredClone(current), changed: false };
  const revision = Math.max(current.revision, incoming.revision) + 1;
  if (!Number.isSafeInteger(revision))
    return reject("The revision limit prevents this merge. No reviews were changed.");
  next.revision = revision;
  next.updatedAt = Math.max(Date.now(), current.updatedAt, incoming.updatedAt);
  return { ok: true, document: next, changed: true };
}
