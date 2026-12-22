import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { reviewVaultBackups } from "@/lib/review-persistence";
import {
  NativeCopyPicker,
  type NativeCopyPreviewReader,
  type NativeCopySelection,
} from "./native-copy-picker";
import { NATIVE_SOURCE_PAGE, type NativeSourceInfo } from "@/lib/review-native-path";

type Reader = Awaited<ReturnType<typeof reviewVaultBackups.openNativeReviewReader>>;
export type NativeSourceSelections = ReadonlyMap<string, NativeCopySelection>;
type SelectionState = {
  values: NativeSourceSelections;
  change: (key: string, selection: NativeCopySelection) => void;
};
type Props = {
  reader: NativeCopyPreviewReader;
  onCommitState: (blocked: boolean) => void;
  selectionState?: SelectionState;
};

export function NativeSourceNavigator({ selectionState, ...props }: Props) {
  const [selections, setSelections] = useState(() => new Map<string, NativeCopySelection>());
  // The containing dialog can own choices across root-reader replacements.
  // Standalone file previews keep the same state locally. Never retain readers,
  // preview text or restore authority in this intent-only map.
  const state = selectionState ?? {
    values: selections,
    change: (key: string, value: NativeCopySelection) =>
      setSelections((before) => new Map(before).set(key, structuredClone(value))),
  };
  const rootKey = JSON.stringify([[], null]);
  return props.reader.counts.sourceCount || olderCount(props.reader) ? (
    <NestedSources {...props} selectionState={state} />
  ) : (
    <NativeCopyPicker
      {...props}
      initialSelection={state.values.get(rootKey)}
      onSelectionChange={(value) => state.change(rootKey, value)}
    />
  );
}
function olderCount(reader: NativeCopyPreviewReader) {
  return (
    reader.counts.uploadCount ??
    (reader.counts.committedCount ?? 0) + (reader.counts.stagedCount ?? 0)
  );
}

/** One opened nested worker at a time. Only checkbox intent is kept when moving
 * between sources; private worker caches are closed, never accumulated. */
function NestedSources({
  reader: root,
  onCommitState,
  selectionState,
}: Props & { selectionState: SelectionState }) {
  const sourceLabelId = useId();
  const alive = useRef(true);
  const held = useRef<Reader | null>(null);
  const operation = useRef<AbortController | null>(null);
  const blocked = useRef(false);
  const heading = useRef<HTMLParagraphElement | null>(null);
  const sourceLabel = useRef<HTMLSpanElement | null>(null);
  const errorNode = useRef<HTMLParagraphElement | null>(null);
  const [reader, setReader] = useState(root);
  const [path, setPath] = useState<readonly number[]>([]);
  const [uploadPosition, setUploadPosition] = useState<number | undefined>();
  const [pageKind, setPageKind] = useState<"native" | "older">("native");
  const [page, setPage] = useState<NativeSourceInfo[] | null>(null);
  const [start, setStart] = useState(0);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const key = JSON.stringify([path, uploadPosition ?? null]);
  const nativeCount = reader.counts.sourceCount ?? 0;
  const uploads = olderCount(reader);
  const count = pageKind === "older" ? uploads : nativeCount;
  const chosen = page?.find((source) => String(source.position) === selected);
  useLayoutEffect(() => {
    if (!error) return;
    errorNode.current?.focus({ preventScroll: true });
    errorNode.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [error]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      operation.current?.abort();
      held.current?.close();
    };
  }, []);

  function focusContext(listing: boolean) {
    const target = (listing && sourceLabel.current) || heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  async function navigate(
    nextPath: readonly number[],
    pageStart?: number,
    kind: "native" | "older" = "native",
    nextUpload?: number,
  ) {
    if (operation.current || blocked.current) return;
    // Orient before disabling/removing controls. Async completion must not
    // steal focus if the user subsequently moves to Cancel or another control.
    focusContext(pageStart !== undefined);
    const control = new AbortController();
    operation.current = control;
    setBusy(true);
    setError("");
    setMessage(
      pageStart === undefined
        ? "Opening the verified backup inside this original…"
        : "Reading backups inside this original…",
    );
    let opened: Reader | null = null;
    try {
      const source =
        held.current && JSON.stringify([nextPath, nextUpload ?? null]) === key
          ? held.current
          : (opened = await reviewVaultBackups.openNativeReviewReader(root.source.id, {
              sourcePath: nextPath,
              uploadPosition: nextUpload,
              signal: control.signal,
            }));
      const items =
        pageStart === undefined
          ? null
          : kind === "older"
            ? await source.readUploads(pageStart)
            : await source.readSources(pageStart);
      if (!alive.current || control.signal.aborted) {
        opened?.close();
        return;
      }
      if (opened) {
        held.current?.close();
        held.current = opened;
      }
      // A retry can replace a cancelled worker at the same path. Update its
      // preview methods without resetting checkbox intent or the current view.
      setReader({
        source: {
          id: root.source.id,
          sourcePath: source.sourcePath,
          uploadPosition: source.uploadPosition,
        },
        counts: {
          documentCount: source.documentCount,
          reviewItemCount: source.reviewItemCount,
          sourceCount: source.sourceCount,
          uploadCount: source.uploadCount,
        },
        previewDocument: source.previewDocument,
        readReviewItems: source.readReviewItems,
        previewReviewItem: source.previewReviewItem,
      });
      if (pageStart === undefined) {
        setPath(source.sourcePath);
        setUploadPosition(source.uploadPosition);
        setPage(null);
        setStart(0);
        setSelected("");
        setMessage("Opened read-only. Choose copies from this backup; the original stays intact.");
      } else {
        setPageKind(kind);
        setPage(items);
        setStart(pageStart);
        setSelected(String(items?.[0]?.position ?? ""));
        setMessage(
          "Choose a complete backup below. Browsing has not restored or changed anything.",
        );
      }
    } catch {
      opened?.close();
      if (alive.current && !control.signal.aborted) {
        held.current?.close();
        held.current = null;
        setMessage("");
        setError(
          "This backup could not be opened. Your originals and checkbox selections are kept. Resolve any save or conflict warning, then reopen the original to retry.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section aria-label="Backup contents" className="space-y-4">
      <p ref={heading} tabIndex={-1} className="break-words text-sm font-semibold">
        Saved original{path.map((position) => ` / Backup ${position + 1}`).join("")}
        {uploadPosition !== undefined ? ` / Older backup ${uploadPosition + 1}` : ""}
      </p>
      <p className="text-sm text-muted">
        Restore applies only to copies selected in the displayed backup. Checkbox selections are
        kept while you browse; nothing is applied automatically.
      </p>
      <fieldset disabled={busy || committing} className="min-w-0 space-y-3">
        {path.length || uploadPosition !== undefined ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate(uploadPosition === undefined ? path.slice(0, -1) : path)}
          >
            Back to containing backup
          </Button>
        ) : null}
        {nativeCount ? (
          <Button size="sm" variant="outline" onClick={() => void navigate(path, 0)}>
            Browse backups inside this original ({nativeCount})
          </Button>
        ) : (
          <p className="text-sm text-muted">No further native backups inside this backup.</p>
        )}
        {uploads ? (
          <Button size="sm" variant="outline" onClick={() => void navigate(path, 0, "older")}>
            Browse older backups ({uploads})
          </Button>
        ) : null}
        {page?.length ? (
          <>
            <label className="block space-y-2 text-sm font-semibold">
              <span id={sourceLabelId} ref={sourceLabel} tabIndex={-1}>
                {pageKind === "older"
                  ? "Older backup inside this original"
                  : "Backup inside this original"}
              </span>
              <Select
                aria-labelledby={sourceLabelId}
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
                className="min-w-0"
              >
                {page.map((source) => (
                  <option key={source.position} value={source.position}>
                    {pageKind === "older" ? "Older backup" : "Backup"} {source.position + 1} ·{" "}
                    {source.state === "committed" ? "Complete" : "Unfinished"} ·{" "}
                    {source.id.slice(0, 10)}
                  </option>
                ))}
              </Select>
            </label>
            {count > NATIVE_SOURCE_PAGE ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={start === 0}
                  onClick={() =>
                    void navigate(path, Math.max(0, start - NATIVE_SOURCE_PAGE), pageKind)
                  }
                >
                  Previous embedded backups
                </Button>
                <span className="text-sm text-muted">
                  {start + 1}–{start + page.length} of {count}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={start + page.length >= count}
                  onClick={() => void navigate(path, start + page.length, pageKind)}
                >
                  Next embedded backups
                </Button>
              </div>
            ) : null}
            {chosen?.state === "staged" ? (
              <p className="text-sm text-warning">
                This embedded backup is unfinished and cannot be opened. Its saved pieces remain in
                Backup all; keep the original file to retry retention.
              </p>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={chosen?.state !== "committed"}
              onClick={() =>
                chosen &&
                void (pageKind === "older"
                  ? navigate(path, undefined, "older", chosen.position)
                  : navigate([...path, chosen.position]))
              }
            >
              {pageKind === "older" ? "Open older backup" : "Open embedded backup"}
            </Button>
          </>
        ) : null}
      </fieldset>
      {busy ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            focusContext(false);
            operation.current?.abort();
            operation.current = null;
            held.current?.close();
            held.current = null;
            setBusy(false);
            setMessage("Browsing cancelled. Originals and checkbox selections are kept.");
          }}
        >
          Cancel nested browsing
        </Button>
      ) : null}
      {message ? (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      {error ? (
        <p ref={errorNode} tabIndex={-1} role="alert" className="text-sm text-live">
          {error}
        </p>
      ) : null}
      <fieldset disabled={busy} className="min-w-0">
        <NativeCopyPicker
          key={key}
          reader={reader}
          initialSelection={selectionState.values.get(key)}
          onSelectionChange={(value) => selectionState.change(key, value)}
          onCommitState={(value) => {
            blocked.current = value;
            setCommitting(value);
            onCommitState(value);
          }}
        />
      </fieldset>
    </section>
  );
}
