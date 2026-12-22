import { useRef, useState, useEffect } from "react";
import { toast } from "sonner";
import { DialogContent, DialogTitle, Dialog, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { isManualNote } from "@/lib/caption-types";
import { exportTranscript } from "@/lib/export-transcript";
import { importTranscriptText, importTranscriptFile, type ImportMode } from "@/lib/import-file";
import { copyTeamsScript } from "@/lib/teams-injector";
import { useMinutes } from "@/store/review";
import { useReviewDraft } from "./use-review-draft";

type ImportProps = { open: boolean; onOpenChange(open: boolean): void };
type Issue = { message: string; action: string };
type Progress = { phase: "idle" | "reading" } | { phase: "failed"; issue: Issue };

// Read old local drafts for recovery. Changes stay in memory.
function recoverPaste() {
  try {
    for (const key of ["minutes:last-paste", "byline:last-paste"]) {
      const saved = window.localStorage.getItem(key);
      if (saved !== null) return saved;
    }
  } catch {
    // Storage can be unavailable in private windows.
  }
  return "";
}

function useImport(onOpenChange: ImportProps["onOpenChange"]) {
  const [progress, update] = useState<Progress>({ phase: "idle" });
  const inFlight = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      const request = inFlight.current;
      inFlight.current = null;
      request?.abort();
    },
    [],
  );

  async function read(source: File | string, mode: ImportMode) {
    if (inFlight.current) return;
    const request = new AbortController();
    inFlight.current = request;
    update({ phase: "reading" });
    const options = { mode, signal: request.signal };
    try {
      const result =
        typeof source === "string"
          ? await importTranscriptText(source, options)
          : await importTranscriptFile(source, options);
      if (request.signal.aborted || request !== inFlight.current) return;
      if (!result.ok) {
        update({ phase: "failed", issue: result.error });
        return;
      }
      const verb = mode === "merge" ? "Merged" : "Imported";
      const item = isManualNote(result.document)
        ? "written note"
        : `review · ${result.document.captions.length} turns`;
      update({ phase: "idle" });
      onOpenChange(false);
      toast.success(`${verb} ${item}`, { description: result.warnings[0]?.message });
    } catch {
      if (request.signal.aborted || request !== inFlight.current) return;
      update({
        phase: "failed",
        issue: {
          message: "Import could not be confirmed.",
          action: "Keep the incoming file and export the current review before retrying.",
        },
      });
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  }

  function cancel() {
    const request = inFlight.current;
    if (!request) return;
    inFlight.current = null;
    request.abort();
    update({
      phase: "failed",
      issue: {
        message: "Import cancelled. Nothing from this import was applied.",
        action: "Your pasted text is still here. Keep the source file if you need it later.",
      },
    });
  }
  function toggle(next: boolean) {
    if (inFlight.current === null) onOpenChange(next);
  }
  return { read, progress, toggle, cancel };
}

export function TeamsDialog({ open, onOpenChange }: ImportProps) {
  const [text, change] = useState(recoverPaste);
  const [mode, setMode] = useState<ImportMode>("replace");
  const { read, progress, toggle, cancel } = useImport(onOpenChange);
  const busy = progress.phase === "reading";
  const merging = mode === "merge";
  useReviewDraft(!!text || busy, "Pasted transcript draft");

  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogContent
        closeDisabled={busy}
        aria-busy={busy}
        className="flex flex-col overflow-hidden p-0"
      >
        <div className="shrink-0 border-b border-border px-6 pt-6 pb-4">
          <DialogTitle>Import transcript</DialogTitle>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-6 pt-4 pb-6">
          <DialogDescription>
            Paste or choose a Minutes export. JSON preserves written notes and the most review
            details. Import opens the new file. Export the current review as JSON first to keep a
            separate copy.
          </DialogDescription>
          <FileChoice disabled={busy} pick={(file) => void read(file, mode)} />
          <label className="mt-5 block text-xs font-semibold text-muted" htmlFor="import-paste">
            Or paste
          </label>
          <Textarea
            rows={5}
            spellCheck={false}
            id="import-paste"
            dir="auto"
            className="mt-2 font-mono text-xs"
            disabled={busy}
            value={text}
            placeholder="**Sam** We agreed to open on Friday."
            onChange={(event) => change(event.currentTarget.value)}
          />
          <label className="mt-3 flex min-h-8 items-center gap-2 text-xs text-muted">
            <input
              className="size-5 accent-live"
              type="checkbox"
              checked={merging}
              disabled={busy}
              onChange={(event) => setMode(event.currentTarget.checked ? "merge" : "replace")}
            />
            Merge only when the imported meeting ID matches this session
          </label>
          <p className="mt-3 text-sm text-muted">
            New pasted drafts stay in this tab. Older recovery copies may remain unencrypted in this
            browser.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            disabled={!text || busy}
            onClick={() => change("")}
          >
            Clear this pasted draft
          </Button>
          {merging && (
            <p className="mt-2 text-xs text-muted">
              Merge adds nonconflicting captions and review details. It never applies deletions or
              guesses between competing edits.
            </p>
          )}
          {progress.phase === "failed" && <ImportProblem {...progress.issue} />}
          <AdvancedCapture disabled={busy} />
        </div>
        <div className="flex shrink-0 justify-end border-t border-border px-6 py-4">
          {busy && (
            <Button onClick={cancel} variant="outline" className="mr-2 min-h-8">
              Cancel import
            </Button>
          )}
          <Button
            className="min-h-8"
            size="sm"
            disabled={busy}
            onClick={() => void read(text, mode)}
          >
            {busy ? "Importing…" : merging ? "Merge paste" : "Import paste"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FileChoice({ disabled, pick }: { disabled: boolean; pick(file: File): void }) {
  return (
    <label className="mt-5 flex cursor-pointer flex-col gap-2 rounded-sm border border-dashed border-border-strong bg-elevated px-4 py-4">
      <span className="text-sm font-semibold text-fg">Choose transcript file</span>
      <span className="text-xs text-muted">
        Minutes JSON, Markdown or formatted text. Use the extension for VTT and SRT.
      </span>
      <input
        type="file"
        accept=".md,.txt,.json,text/markdown,text/plain"
        disabled={disabled}
        aria-label="Choose transcript file"
        className="mt-1 block w-full text-sm text-fg file:mr-3 file:rounded-sm file:border-0 file:bg-accent file:px-3 file:py-2 file:text-sm file:font-semibold file:text-accent-fg"
        onChange={({ currentTarget }) => {
          const selected = currentTarget.files?.item(0);
          currentTarget.value = "";
          if (selected) pick(selected);
        }}
      />
    </label>
  );
}

function ImportProblem({ message, action }: Issue) {
  return (
    <div
      className="mt-4 space-y-3 rounded-sm border border-border-strong bg-elevated p-4 text-sm text-fg"
      role="alert"
    >
      <p className="break-words font-semibold">{message}</p>
      <p className="text-muted">{action}</p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => exportTranscript("json", useMinutes.getState().document)}
      >
        Export current JSON
      </Button>
    </div>
  );
}

function AdvancedCapture({ disabled }: { disabled: boolean }) {
  async function copy() {
    if (await copyTeamsScript()) toast.success("Console script copied.");
    else toast.error("Clipboard blocked. Use the Chrome extension for live capture.");
  }
  return (
    <details className="mt-6 border-t border-border pt-4">
      <summary className="min-h-8 cursor-pointer rounded-sm py-2 text-sm font-semibold text-muted">
        Advanced Teams capture
      </summary>
      <p className="mt-1 text-sm text-muted">
        Use the Chrome extension in your Teams tab for dependable saving. The optional console
        script works only in supported Teams browser tabs and stops on refresh. Starting or resuming
        may collect captions still on screen, including lines from a pause. End capture for private
        discussions. Check permission for every visible line and run only code you understand and
        trust.
      </p>
      <Button size="sm" variant="outline" disabled={disabled} onClick={copy} className="mt-3">
        Copy console script
      </Button>
    </details>
  );
}
