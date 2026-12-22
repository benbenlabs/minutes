const entries = new Map<symbol, string>();
// In-memory transition fences; never serialized with a transcript or credential.
const documentGuards = new Map<symbol, string>();
const IDENTITY_HINT =
  "Save or discard the speaker identity edit in People before changing meetings.";

export class ReviewDocumentChangeError extends Error {
  constructor(hints: Iterable<string> = [IDENTITY_HINT]) {
    super(
      `${[...new Set(hints)].join(" ")} Some unfinished edits may exist only in this tab; keep it open until saved or copied.`,
    );
    this.name = "ReviewDocumentChangeError";
  }
}

export function assertReviewDocumentChangeAllowed() {
  if (documentGuards.size) throw new ReviewDocumentChangeError(documentGuards.values());
}
let snapshot: readonly string[] = [];
const listeners = new Set<() => void>();
export const reviewDrafts = {
  getSnapshot: () => snapshot,
  getServerSnapshot: () => EMPTY,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  set(id: symbol, label: string | null, blocksDocumentChange: boolean | string = false) {
    if (label !== null && blocksDocumentChange)
      documentGuards.set(
        id,
        typeof blocksDocumentChange === "string" ? blocksDocumentChange : IDENTITY_HINT,
      );
    else documentGuards.delete(id);
    if (label === null) entries.delete(id);
    else entries.set(id, label);
    const next = [...new Set(entries.values())];
    if (next.join("\0") === snapshot.join("\0")) return;
    snapshot = next;
    for (const listener of listeners) listener();
  },
};
const EMPTY: readonly string[] = [];
