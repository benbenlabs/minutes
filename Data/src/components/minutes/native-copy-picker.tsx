import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { NativeReviewFileReader } from "@/lib/review-native-reader-client";
import type { NativeDocumentPreview } from "@/lib/review-native-worker-runtime";
import type { NativeReviewRecordInfo } from "@/lib/review-native-collection";
import type { NativeReviewPreview } from "@/lib/review-native-preview";
import { reviewSaveHealth } from "@/lib/review-persistence";
import {
  reviewLibrarySnapshot,
  sameReviewValue,
  type ReviewLibrarySnapshot,
} from "@/lib/review-library";
import { useMinutes } from "@/store/review";

const DOCUMENT_PAGE = 16;
const RECORD_PAGE = 64;
const ENTRY_PAGE = 32;
export type NativeCopyPreviewReader = Pick<
  NativeReviewFileReader,
  "previewDocument" | "readReviewItems" | "previewReviewItem"
> & {
  source: { id: string; sourcePath?: readonly number[]; uploadPosition?: number };
  counts: {
    documentCount: number;
    reviewItemCount: number;
    sourceCount?: number;
    uploadCount?: number;
    committedCount?: number;
    stagedCount?: number;
  };
};
export type NativeCopySelection = {
  mode: "reviews" | "documents";
  documents: number[];
  reviews: Record<number, number[]>;
};
function recordLabel(item: Pick<NativeReviewRecordInfo, "name" | "kind">) {
  const names: Record<string, string> = {
    "review:memory": "Open review and meetings at backup time",
    "review:saved": "Last confirmed saved review and meetings",
    "review:pending": "Unconfirmed review and meetings",
    "review:fields": "Unfinished form values",
    "review:original:migration": "Original from before vault setup",
    "review:original:legacy": "Original from older version history",
    "review:older-backup": "Meetings and unfinished work in this older backup",
  };
  return (
    names[item.name] ??
    (item.kind === "draft"
      ? `Unfinished editor ${Number(item.name.split(":").at(-1)) + 1}`
      : item.name)
  );
}

/** Selection is intent, not authority. Product actions re-read the retained
 * source and recheck the exact current library before making confirmed copies. */
export function NativeCopyPicker({
  reader,
  onCommitState,
  initialSelection,
  onSelectionChange,
}: {
  reader: NativeCopyPreviewReader;
  onCommitState: (blocked: boolean) => void;
  initialSelection?: NativeCopySelection;
  onSelectionChange?: (selection: NativeCopySelection) => void;
}) {
  const alive = useRef(true);
  const operation = useRef<AbortController | null>(null);
  const pendingLibrary = useRef<ReviewLibrarySnapshot | null>(null);
  const expected = useRef<ReviewLibrarySnapshot | null>(null);
  if (expected.current === null) expected.current = reviewLibrarySnapshot(useMinutes.getState());
  const errorNode = useRef<HTMLParagraphElement | null>(null);
  const entryPageHeading = useRef<HTMLLegendElement | null>(null);
  const documentPageHeading = useRef<HTMLLegendElement | null>(null);
  const recordPageHeading = useRef<HTMLSpanElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [canCancel, setCanCancel] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"reviews" | "documents">(
    initialSelection?.mode ?? (reader.counts.reviewItemCount ? "reviews" : "documents"),
  );
  const [records, setRecords] = useState<NativeReviewRecordInfo[]>([]);
  const [recordStart, setRecordStart] = useState(0);
  const [recordPosition, setRecordPosition] = useState(0);
  const [preview, setPreview] = useState<NativeReviewPreview | null>(null);
  const [documents, setDocuments] = useState<NativeDocumentPreview[]>([]);
  const [documentStart, setDocumentStart] = useState(0);
  const [selectedDocuments, setSelectedDocuments] = useState<number[]>(
    initialSelection?.documents ?? [],
  );
  const [selectedReviews, setSelectedReviews] = useState<Record<number, number[]>>(
    initialSelection?.reviews ?? {},
  );
  const selectedCount =
    mode === "documents"
      ? selectedDocuments.length
      : Object.values(selectedReviews).reduce((sum, entries) => sum + entries.length, 0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      operation.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (!error) return;
    errorNode.current?.focus({ preventScroll: true });
    errorNode.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [error]);

  async function browse(action: () => Promise<void>, focusTarget: HTMLElement | null = null) {
    if (operation.current || pending) return;
    // Move focus before disabling pagination. Keep this node mounted during the
    // read; completion must not steal focus if the user moves elsewhere meanwhile.
    focusTarget?.focus({ preventScroll: true });
    focusTarget?.scrollIntoView({ block: "nearest", behavior: "instant" });
    const control = new AbortController();
    operation.current = control;
    setBusy(true);
    setError("");
    setMessage("Reading a verified preview. No meeting copies are being added…");
    try {
      await action();
      if (alive.current) setMessage("Preview only. Choose the copies you want to add to Meetings.");
    } catch {
      if (alive.current) {
        setMessage("");
        setError(
          "This preview could not be read. Your selections and saved original are kept. Retry, or close and reopen the backup.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  const loadRecords = (start: number, focusTarget: HTMLElement | null = null) =>
    browse(async () => {
      const items = await reader.readReviewItems(start);
      if (!alive.current) return;
      const position = items[0]?.position ?? start;
      const next = items.length ? await reader.previewReviewItem(position, 0) : null;
      if (!alive.current) return;
      // A page is one visible unit. Do not switch the list/record identity until
      // its first preview also succeeds; failure keeps the previous context.
      setRecords(items);
      setRecordStart(start);
      setRecordPosition(position);
      setPreview(next);
    }, focusTarget);
  const loadRecord = (position: number, start = 0, focusTarget: HTMLElement | null = null) =>
    browse(async () => {
      const next = await reader.previewReviewItem(position, start);
      if (!alive.current) return;
      // Commit the record identity and its verified preview together. A failed
      // read leaves the previous page and its selection context intact.
      setRecordPosition(position);
      setPreview(next);
    }, focusTarget);
  const loadDocuments = (start: number, focusTarget: HTMLElement | null = null) =>
    browse(async () => {
      const page: NativeDocumentPreview[] = [];
      for (
        let position = start;
        position < Math.min(start + DOCUMENT_PAGE, reader.counts.documentCount);
        position++
      ) {
        page.push(await reader.previewDocument(position));
        if (!alive.current) return;
      }
      setDocuments(page);
      setDocumentStart(start);
    }, focusTarget);
  function toggleReview(position: number, checked: boolean) {
    const entries = selectedReviews[recordPosition] ?? [];
    const reviews = {
      ...selectedReviews,
      [recordPosition]: checked
        ? [...new Set([...entries, position])]
        : entries.filter((entry) => entry !== position),
    };
    setSelectedReviews(reviews);
    onSelectionChange?.({ mode, documents: selectedDocuments, reviews });
  }

  async function restore() {
    if (operation.current || (!selectedCount && !pending)) return;
    const control = new AbortController();
    operation.current = control;
    setBusy(true);
    setError("");
    onCommitState(true);
    setCanCancel(!pending);
    setMessage(
      pending
        ? "Retrying the exact saved copies. Please keep this dialog open…"
        : "Verifying selected copies. You can cancel before saving starts…",
    );
    let unresolved = pending;
    try {
      if (pending) {
        const held = pendingLibrary.current;
        if (
          !held ||
          !sameReviewValue(reviewLibrarySnapshot(useMinutes.getState()), held) ||
          !(await reviewSaveHealth.retry()) ||
          !(await reviewSaveHealth.confirmLibrary(held))
        )
          throw new Error("Unconfirmed save");
        if (!alive.current) return;
        setMessage(
          "Selected copies confirmed saved in Meetings. The current review and original backup were kept; unfinished edits were not applied.",
        );
      } else {
        const options = {
          signal: control.signal,
          onCommit: () => {
            setCanCancel(false);
            setMessage(
              "Saving selected copies. This commit cannot be cancelled; keep the dialog open…",
            );
          },
        };
        const state = useMinutes.getState();
        const result =
          mode === "documents"
            ? await state.restoreNativeMeetings(
                {
                  sourceId: reader.source.id,
                  sourcePath: reader.source.sourcePath,
                  positions: [...selectedDocuments],
                },
                expected.current!,
                options,
              )
            : await state.restoreNativeReviews(
                {
                  sourceId: reader.source.id,
                  sourcePath: reader.source.sourcePath,
                  uploadPosition: reader.source.uploadPosition,
                  records: Object.entries(selectedReviews)
                    .filter(([, positions]) => positions.length)
                    .map(([position, entryPositions]) => ({
                      position: Number(position),
                      entryPositions: [...entryPositions],
                    })),
                },
                expected.current!,
                options,
              );
        if (!alive.current) return;
        if (!result.ok) {
          unresolved = result.pending;
          if (result.pending) pendingLibrary.current = reviewLibrarySnapshot(useMinutes.getState());
          setMessage("");
          setError(
            control.signal.aborted && !result.pending
              ? "Preparation cancelled. No meeting copies were added; your selection and saved original are kept."
              : result.message,
          );
          return;
        }
        setMessage(
          `${result.added} ${result.added === 1 ? "copy" : "copies"} added to Meetings · ${result.alreadyPresent} already present. The current review and original backup were kept. Unfinished edits were not applied.`,
        );
      }
      unresolved = false;
      pendingLibrary.current = null;
      expected.current = reviewLibrarySnapshot(useMinutes.getState());
    } catch {
      if (alive.current) {
        setMessage("");
        setError(
          "The copies could not be confirmed saved. Keep this tab and backup open, then retry the save. Your original backup is retained.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
        setCanCancel(false);
        setPending(unresolved);
        // A peer conflict must allow returning to the existing conflict/recovery
        // screen, not trap the user behind a permanently disabled modal.
        onCommitState(unresolved && reviewSaveHealth.getSnapshot().state !== "conflict");
      }
    }
  }

  return (
    <section
      aria-label="Choose native recovery copies"
      className="space-y-4 border-t border-border pt-4"
    >
      <h3 className="text-base font-semibold">Choose copies to restore</h3>
      <p className="text-sm text-muted">
        Add separate copies to Meetings. Saved review versions can include unfinished fields or
        editor drafts for inspection; they never apply themselves. Snapshots with the same meeting
        ID remain separate.
      </p>
      <label className="block space-y-2 text-sm font-semibold">
        <span>Recovery content</span>
        <Select
          aria-label="Recovery content"
          value={mode}
          disabled={busy || pending}
          onChange={(event) => {
            const next = event.target.value as typeof mode;
            setMode(next);
            onSelectionChange?.({
              mode: next,
              documents: selectedDocuments,
              reviews: selectedReviews,
            });
            setMessage("");
          }}
        >
          <option value="reviews">
            Saved reviews and unfinished edits ({reader.counts.reviewItemCount} records)
          </option>
          <option value="documents">Meeting snapshots ({reader.counts.documentCount})</option>
        </Select>
      </label>
      {mode === "documents" ? (
        <>
          <p className="text-sm text-muted">
            Meeting snapshots contain document data, not the separate unfinished form/editor records
            above.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || pending || !reader.counts.documentCount}
            onClick={() => void loadDocuments(documentStart)}
          >
            Preview meeting snapshots
          </Button>
          {!reader.counts.documentCount ? (
            <p className="text-sm text-muted">No meeting snapshots in this source.</p>
          ) : null}
          {documents.length ? (
            <fieldset className="space-y-2" disabled={busy || pending}>
              <legend
                ref={documentPageHeading}
                tabIndex={-1}
                className="mb-2 text-sm font-semibold"
              >
                Snapshots {documentStart + 1}–{documentStart + documents.length} of{" "}
                {reader.counts.documentCount}
              </legend>
              {documents.map((entry) => (
                <label key={entry.position} className="flex min-h-8 items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-5 shrink-0"
                    checked={selectedDocuments.includes(entry.position)}
                    onChange={(event) => {
                      const documents = event.target.checked
                        ? [...new Set([...selectedDocuments, entry.position])]
                        : selectedDocuments.filter((position) => position !== entry.position);
                      setSelectedDocuments(documents);
                      onSelectionChange?.({ mode, documents, reviews: selectedReviews });
                    }}
                  />
                  <span className="min-w-0 break-words">
                    {entry.position + 1}. {entry.title}
                    {entry.titleTruncated ? "…" : ""}
                    <span className="block text-muted">
                      {entry.turnCount} turns · {new Date(entry.startedAt).toLocaleString()}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || pending || documentStart === 0}
              onClick={() =>
                void loadDocuments(
                  Math.max(0, documentStart - DOCUMENT_PAGE),
                  documentPageHeading.current,
                )
              }
            >
              Previous snapshots
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={
                busy ||
                pending ||
                !documents.length ||
                documentStart + documents.length >= reader.counts.documentCount
              }
              onClick={() =>
                void loadDocuments(documentStart + documents.length, documentPageHeading.current)
              }
            >
              Next snapshots
            </Button>
          </div>
        </>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || pending || !reader.counts.reviewItemCount}
            onClick={() => void loadRecords(recordStart)}
          >
            Preview review records
          </Button>
          {!reader.counts.reviewItemCount ? (
            <p className="text-sm text-muted">
              No separate review records in this source. Choose Meeting snapshots to inspect
              available documents.
            </p>
          ) : null}
          {records.length ? (
            <>
              <label className="block space-y-2 text-sm font-semibold">
                <span ref={recordPageHeading} tabIndex={-1}>
                  Review record
                </span>
                <Select
                  aria-label="Review record"
                  value={recordPosition}
                  disabled={busy || pending}
                  onChange={(event) => void loadRecord(Number(event.target.value))}
                >
                  {records.map((item) => (
                    <option key={item.position} value={item.position}>
                      {item.position + 1}. {recordLabel(item)}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || pending || !recordStart}
                  onClick={() =>
                    void loadRecords(
                      Math.max(0, recordStart - RECORD_PAGE),
                      recordPageHeading.current,
                    )
                  }
                >
                  Previous records
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    busy || pending || recordStart + records.length >= reader.counts.reviewItemCount
                  }
                  onClick={() =>
                    void loadRecords(recordStart + records.length, recordPageHeading.current)
                  }
                >
                  Next records
                </Button>
              </div>
            </>
          ) : null}
          {preview ? (
            <>
              {preview.warnings?.length ? (
                <ul className="list-disc space-y-2 pl-5 text-sm text-muted">
                  {preview.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              ) : null}
              {preview.originalOnly ? (
                <p className="text-sm text-muted">
                  Original-only evidence is retained in the encrypted backup. It cannot be applied
                  as a typed review or draft here.
                </p>
              ) : (
                <>
                  {preview.kind === "draft" ? (
                    <label className="flex min-h-8 items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 size-5 shrink-0"
                        disabled={busy || pending}
                        checked={(selectedReviews[recordPosition] ?? []).includes(0)}
                        onChange={(event) => toggleReview(0, event.target.checked)}
                      />
                      <span>
                        Keep this entire unfinished editor as one review copy ({preview.total}{" "}
                        edits). No edits will be applied.
                      </span>
                    </label>
                  ) : null}
                  <fieldset className="space-y-3" disabled={busy || pending}>
                    <legend
                      ref={entryPageHeading}
                      tabIndex={-1}
                      className="mb-2 text-sm font-semibold"
                    >
                      {preview.total
                        ? `Showing ${preview.start + 1}–${preview.start + preview.entries.length} of ${preview.total}`
                        : "No entries in this record"}
                    </legend>
                    {preview.entries.map((entry) => (
                      <div key={entry.position} className="text-sm">
                        {entry.kind === "meeting" ? (
                          <label className="flex min-h-8 items-start gap-3">
                            <input
                              type="checkbox"
                              className="mt-1 size-5 shrink-0"
                              checked={(selectedReviews[recordPosition] ?? []).includes(
                                entry.position,
                              )}
                              onChange={(event) =>
                                toggleReview(entry.position, event.target.checked)
                              }
                            />
                            <span className="min-w-0 break-words">
                              {entry.position + 1}. {entry.title.preview}
                              {entry.title.truncated ? "…" : ""}
                              <span className="block text-muted">
                                {entry.turnCount} turns · {entry.fieldCount} unfinished fields
                                {entry.hasEditorDraft ? " · unfinished editor" : ""}
                              </span>
                            </span>
                          </label>
                        ) : entry.kind === "field" ? (
                          <label className="flex min-h-8 items-start gap-3">
                            <input
                              type="checkbox"
                              className="mt-1 size-5 shrink-0"
                              checked={(selectedReviews[recordPosition] ?? []).includes(
                                entry.position,
                              )}
                              onChange={(event) =>
                                toggleReview(entry.position, event.target.checked)
                              }
                            />
                            <span className="min-w-0 break-words">
                              {entry.position + 1}. {entry.label.preview}
                              {entry.label.truncated ? "…" : ""}
                              <span className="block whitespace-pre-wrap text-muted">
                                {entry.value.preview || "(Empty value)"}
                                {entry.value.truncated
                                  ? "… (preview shortened; full value is kept)"
                                  : ""}
                              </span>
                            </span>
                          </label>
                        ) : (
                          <p className="whitespace-pre-wrap break-words text-muted">
                            {entry.kind === "overview" ? "Overview" : "Correction"}:{" "}
                            {entry.value.preview || "(Empty value)"}
                            {entry.value.truncated
                              ? "… (preview shortened; full value is kept)"
                              : ""}
                          </p>
                        )}
                      </div>
                    ))}
                  </fieldset>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || pending || preview.start === 0}
                      onClick={() =>
                        void loadRecord(
                          recordPosition,
                          Math.max(0, preview.start - ENTRY_PAGE),
                          entryPageHeading.current,
                        )
                      }
                    >
                      Previous entries
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        busy || pending || preview.start + preview.entries.length >= preview.total
                      }
                      onClick={() =>
                        void loadRecord(
                          recordPosition,
                          preview.start + preview.entries.length,
                          entryPageHeading.current,
                        )
                      }
                    >
                      Next entries
                    </Button>
                  </div>
                </>
              )}
            </>
          ) : null}
        </>
      )}
      <p className="text-sm font-semibold tabular-nums">
        {selectedCount} {mode === "reviews" ? "review" : "meeting"}{" "}
        {selectedCount === 1 ? "copy" : "copies"} selected across all pages in this category.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || (!selectedCount && !pending)} onClick={() => void restore()}>
          {pending ? "Retry copy save" : "Restore selected copies"}
        </Button>
        <Button
          variant="outline"
          disabled={busy || pending || !selectedCount}
          onClick={() => {
            if (mode === "documents") setSelectedDocuments([]);
            else setSelectedReviews({});
            onSelectionChange?.({
              mode,
              documents: mode === "documents" ? [] : selectedDocuments,
              reviews: mode === "reviews" ? {} : selectedReviews,
            });
          }}
        >
          Clear selection
        </Button>
        {busy && canCancel ? (
          <Button variant="outline" onClick={() => operation.current?.abort()}>
            Cancel preparation
          </Button>
        ) : null}
      </div>
      {message ? (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      {error ? (
        <p ref={errorNode} role="alert" tabIndex={-1} className="text-sm text-live">
          {error}
        </p>
      ) : null}
      {pending ? (
        <p className="text-sm text-warning">
          Copy save is unresolved. Keep this tab open and retry. If another tab changed the vault,
          close this dialog to use the conflict recovery screen.
        </p>
      ) : null}
    </section>
  );
}
