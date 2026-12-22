import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { reviewVaultBackups } from "@/lib/review-persistence";
import { type NativeCopyPreviewReader } from "./native-copy-picker";
import { NativeSourceNavigator, type NativeSourceSelections } from "./native-source-navigator";

type Source = Awaited<ReturnType<typeof reviewVaultBackups.listNativeSources>>[number];
type Reader = Awaited<ReturnType<typeof reviewVaultBackups.openNativeReviewReader>>;
const PAGE = 16;
const EMPTY_SELECTIONS: NativeSourceSelections = new Map();

/** Reuses the selected-copy workflow; browsing never retains, restores or
 * replaces anything. The parent remains dismissible until a real commit. */
export function NativeRetainedBrowser({
  onCommitState,
}: {
  onCommitState: (blocked: boolean) => void;
}) {
  const alive = useRef(true);
  const operation = useRef<AbortController | null>(null);
  const held = useRef<Reader | null>(null);
  const blocked = useRef(false);
  const errorNode = useRef<HTMLParagraphElement | null>(null);
  const sourceLabel = useRef<HTMLSpanElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const [selections, setSelections] = useState(() => new Map<string, NativeSourceSelections>());
  const [sources, setSources] = useState<Source[] | null>(null);
  const [start, setStart] = useState(0);
  const [selected, setSelected] = useState("");
  const [reader, setReader] = useState<NativeCopyPreviewReader | null>(null);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const chosen = sources?.find((source) => source.id === selected);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      operation.current?.abort();
      held.current?.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (!error) return;
    errorNode.current?.focus({ preventScroll: true });
    errorNode.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [error]);
  function resetPreview() {
    held.current?.close();
    held.current = null;
    setReader(null);
    setError("");
    setMessage("");
  }
  function focusSource() {
    const target = sourceLabel.current ?? heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  async function browse(openSource: boolean) {
    if (operation.current || blocked.current) return;
    focusSource();
    const control = new AbortController();
    operation.current = control;
    resetPreview();
    setBusy(true);
    setMessage(
      openSource ? "Opening the verified saved original…" : "Reading saved native backups…",
    );
    try {
      if (openSource) {
        if (!chosen || chosen.state !== "committed") throw Error();
        const next = await reviewVaultBackups.openNativeReviewReader(chosen.id, {
          signal: control.signal,
        });
        if (!alive.current || control.signal.aborted) {
          next.close();
          return;
        }
        held.current = next;
        setReader({
          source: { id: chosen.id },
          counts: {
            documentCount: next.documentCount,
            reviewItemCount: next.reviewItemCount,
            sourceCount: next.sourceCount,
            uploadCount: next.uploadCount,
          },
          previewDocument: next.previewDocument,
          readReviewItems: next.readReviewItems,
          previewReviewItem: next.previewReviewItem,
        });
        setMessage("Original opened read-only. Choose copies below; nothing has been restored.");
      } else {
        const next: Source[] = await reviewVaultBackups.listNativeSources({
          signal: control.signal,
        });
        if (!alive.current || control.signal.aborted) return;
        setSources(next);
        const position = Math.max(
          0,
          next.findIndex((source) => source.id === selected),
        );
        setStart(Math.floor(position / PAGE) * PAGE);
        setSelected(next[position]?.id ?? "");
        setMessage(
          next.length
            ? `${next.length} retained native backup${next.length === 1 ? "" : "s"}. Choose one to preview.`
            : "No native backups have been retained in this vault. You can still open a backup file or inspect older-format originals below.",
        );
      }
    } catch {
      if (alive.current && !control.signal.aborted) {
        held.current?.close();
        held.current = null;
        setMessage("");
        setError(
          "The saved original could not be opened. Nothing was changed or deleted. Resolve any save or conflict warning, then retry. Keep your backup files for recovery.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  const movePage = (next: number) => {
    if (operation.current || blocked.current) return;
    focusSource();
    resetPreview();
    setStart(next);
    setSelected(sources?.[next]?.id ?? "");
  };
  return (
    <section aria-label="Saved native backups" className="space-y-3">
      <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
        Native encrypted originals
      </h3>
      <p className="text-sm text-muted">
        Reopen a backup already saved in this vault—no upload or export-time password needed.
        Originals stay separate from editable copies. Checkbox choices stay in this dialog; Restore
        applies only to the displayed backup.
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || committing}
        onClick={() => void browse(false)}
      >
        {sources === null ? "Browse native originals" : "Refresh native originals"}
      </Button>
      {busy ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            focusSource();
            operation.current?.abort();
            operation.current = null;
            setBusy(false);
            setMessage("Browsing cancelled. Nothing was changed.");
          }}
        >
          Cancel browsing
        </Button>
      ) : null}
      {sources?.length ? (
        <>
          <label className="block space-y-2 text-sm font-semibold">
            <span ref={sourceLabel} tabIndex={-1}>
              Saved native backup
            </span>
            <Select
              aria-label="Saved native backup"
              value={selected}
              disabled={busy || committing}
              className="min-w-0"
              onChange={(event) => {
                resetPreview();
                setSelected(event.target.value);
              }}
            >
              {sources.slice(start, start + PAGE).map((source, index) => (
                <option key={source.id} value={source.id}>
                  {start + index + 1}.{" "}
                  {source.state === "committed"
                    ? `${source.documentCount} meeting snapshots`
                    : "Unfinished original"}{" "}
                  · {source.id.slice(0, 10)}
                </option>
              ))}
            </Select>
          </label>
          {sources.length > PAGE ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || committing || start === 0}
                onClick={() => movePage(Math.max(0, start - PAGE))}
              >
                Previous backups
              </Button>
              <span className="text-sm text-muted">
                {start + 1}–{Math.min(start + PAGE, sources.length)} of {sources.length}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || committing || start + PAGE >= sources.length}
                onClick={() => movePage(start + PAGE)}
              >
                Next backups
              </Button>
            </div>
          ) : null}
          {chosen?.state === "staged" ? (
            <p className="text-sm text-warning">
              This original is unfinished and cannot be opened yet. Backup all preserves its saved
              pieces. Reopen the original file to retry retention; nothing is deleted.
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || committing || chosen?.state !== "committed"}
            onClick={() => void browse(true)}
          >
            Open saved native original
          </Button>
        </>
      ) : null}
      {message ? (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      {error ? (
        <p
          ref={errorNode}
          tabIndex={-1}
          role="alert"
          className="rounded-sm border border-live p-3 text-sm text-live"
        >
          {error}
        </p>
      ) : null}
      {reader ? (
        <NativeSourceNavigator
          key={reader.source.id}
          reader={reader}
          selectionState={{
            values: selections.get(reader.source.id) ?? EMPTY_SELECTIONS,
            change: (key, value) => {
              const copy = structuredClone(value);
              setSelections((before) =>
                new Map(before).set(
                  reader.source.id,
                  new Map(before.get(reader.source.id)).set(key, copy),
                ),
              );
            },
          }}
          onCommitState={(value) => {
            blocked.current = value;
            setCommitting(value);
            onCommitState(value);
          }}
        />
      ) : null}
    </section>
  );
}
