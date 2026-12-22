import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isManualNote } from "@/lib/caption-types";
import { reviewDrafts, ReviewDocumentChangeError } from "@/lib/review-drafts";
import { matchesReviewEntry, type ReviewArchiveEntry } from "@/lib/review-library";
import { reviewSaveHealth, reviewVaultAccess } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";

const pageSize = 20;
const titleKey = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleLowerCase();

export function RecentNotes({ onFocusNote }: { onFocusNote: () => void }) {
  const written = useMinutes((state) => isManualNote(state.document));
  const archives = useMinutes((state) => state.archives);
  const hasNotes = useMemo(
    () => written || archives.some((entry) => isManualNote(entry.document)),
    [written, archives],
  );
  const [open, setOpen] = useState(false);
  if (!hasNotes) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-auto min-h-10 min-w-0 px-2 whitespace-normal text-accent-text sm:min-h-8 sm:px-3"
        >
          Recent notes
        </Button>
      </DialogTrigger>
      {open ? <NotePicker onClose={() => setOpen(false)} onFocusNote={onFocusNote} /> : null}
    </Dialog>
  );
}

// The portaled picker owns its filter. Closing clears it, and it never joins
// the review's field backups, transcript query or meeting selection.
function NotePicker({ onClose, onFocusNote }: { onClose: () => void; onFocusNote: () => void }) {
  const document = useMinutes((state) => state.document);
  const archives = useMinutes((state) => state.archives);
  const warnings = useMinutes((state) => state.importWarnings);
  const heading = useRef<HTMLHeadingElement>(null);
  const chosen = useRef(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [message, setMessage] = useState("");
  const notes = useMemo(() => {
    const versions = archives.slice().sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    // Keep the saved version numbers used in Meetings. Even the same ID,
    // revision and timestamps can represent distinct notes.
    const counts = new Map<string, number>();
    const numbers = new Map<string, number>();
    for (let index = versions.length - 1; index >= 0; index--) {
      const entry = versions[index];
      const position = (counts.get(entry.document.id) ?? 0) + 1;
      counts.set(entry.document.id, position);
      numbers.set(entry.key, position);
    }
    const saved = versions
      .filter(
        (entry) => isManualNote(entry.document) && !matchesReviewEntry(entry, document, warnings),
      )
      .sort((a, b) => b.document.startedAt - a.document.startedAt);
    const entries = isManualNote(document) ? [null, ...saved] : saved;
    const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    return entries.map((entry) => {
      const note = entry?.document ?? document;
      const version = entry && (document.id === note.id || (counts.get(note.id) ?? 0) > 1);
      return {
        entry,
        title: note.title,
        search: titleKey(note.title),
        created: Number.isFinite(new Date(note.startedAt).getTime())
          ? format.format(note.startedAt)
          : "Date unavailable",
        label: !entry ? "Current note" : version ? `Saved version ${numbers.get(entry.key)}` : "",
      };
    });
  }, [archives, document, warnings]);
  const filter = titleKey(query);
  const matches = filter ? notes.filter((note) => note.search.includes(filter)) : notes;

  const choose = (entry: ReviewArchiveEntry | null) => {
    const state = useMinutes.getState();
    const access = reviewVaultAccess.getSnapshot();
    if (!state.hydrated || access.phase !== "ready" || access.busy) return;
    if (entry) {
      if (reviewSaveHealth.getSnapshot().state !== "saved") {
        setMessage("Wait for this review to save or retry its save before switching notes.");
        return;
      }
      if (reviewDrafts.getSnapshot().includes("Library backup or restore")) {
        setMessage("Finish the library backup or restore before switching notes.");
        return;
      }
      if (!state.archives.includes(entry)) {
        setMessage("This version is no longer available. Close Recent notes and try again.");
        return;
      }
      try {
        state.openArchive(entry.key);
      } catch (error) {
        if (!(error instanceof ReviewDocumentChangeError)) throw error;
        setMessage(error.message);
        return;
      }
    }
    chosen.current = true;
    onClose();
  };

  return (
    <div
      className="contents"
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        setMessage("Close Recent notes before opening a file.");
      }}
    >
      <DialogContent
        className="flex flex-col overscroll-contain p-4 sm:p-6"
        onOpenAutoFocus={(event) => {
          // Keep the list visible above a phone keyboard until search is requested.
          event.preventDefault();
          heading.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          if (!chosen.current) return;
          event.preventDefault();
          if (reviewSaveHealth.getSnapshot().state !== "conflict") onFocusNote();
        }}
      >
        <DialogTitle ref={heading} tabIndex={-1}>
          Recent notes
        </DialogTitle>
        <DialogDescription>Open a local copy. Originals stay saved.</DialogDescription>
        <Input
          type="search"
          maxLength={240}
          aria-label="Search note titles"
          placeholder="Search note titles"
          autoComplete="off"
          spellCheck={false}
          autoCorrect="off"
          dir="auto"
          className="mt-3 h-10 shrink-0 text-base"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(pageSize);
          }}
        />
        <p role="status" className="mt-2 text-xs text-muted">
          {matches.length
            ? `${matches.length} note${matches.length === 1 ? "" : "s"}`
            : "No matching titles. Try another word."}
        </p>
        {message ? (
          <p role="alert" className="mt-2 text-sm text-warning">
            {message}
          </p>
        ) : null}
        <ul aria-label="Written notes" className="mt-1 min-h-16 overflow-y-auto p-1">
          {matches.slice(0, limit).map(({ entry, title, created, label }) => (
            <li key={entry ? `saved-${entry.key}` : "current"}>
              <button
                type="button"
                aria-current={entry ? undefined : "true"}
                className="w-full rounded-sm border-b border-border px-2 py-3 text-left wrap-anywhere hover:bg-subtle-hover"
                onClick={() => choose(entry)}
              >
                <span dir="auto" className="block text-sm font-semibold text-fg">
                  {title}
                </span>
                <span className="block text-xs text-muted">
                  {label ? (
                    <span className="font-semibold text-accent-text">{label} · </span>
                  ) : null}
                  {created}
                </span>
              </button>
            </li>
          ))}
          {matches.length > limit ? (
            <li>
              <Button type="button" variant="ghost" onClick={() => setLimit(limit + pageSize)}>
                Show more notes
              </Button>
            </li>
          ) : null}
        </ul>
      </DialogContent>
    </div>
  );
}
