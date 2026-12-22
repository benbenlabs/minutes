import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Download,
  FileJson,
  FolderOpen,
  Pause,
  Pencil,
  Play,
  Save,
  Search,
  SquarePen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  formatClock,
  isManualNote,
  isUntimedText,
  type TranscriptDocumentV2,
} from "@/lib/caption-types";
import type { DemoPlayback } from "@/lib/demo-player";
import { exportTranscript, toMarkdown } from "@/lib/export-transcript";
import { reviewDrafts } from "@/lib/review-drafts";
import { reviewSaveHealth } from "@/lib/review-persistence";
import { cn, copyText } from "@/lib/utils";
import { useMinutes } from "@/store/review";
import { toast } from "sonner";
import { AppearanceControl } from "./appearance-control";
import { OVERVIEW_DRAFT_LABEL } from "./overview-editor";
import { RecentNotes } from "./recent-notes";

// Let longer labels grow in height under text zoom without pushing adjacent actions off-screen.
const actionClass =
  "h-auto min-h-10 min-w-0 gap-1.5 px-1 py-1 whitespace-normal sm:min-h-8 sm:px-3";
const secondaryClass =
  "h-auto min-h-8 min-w-0 px-1 py-1 text-xs whitespace-normal sm:px-3 sm:text-sm";
const exportClass =
  "h-auto min-h-9 min-w-0 gap-1 px-1 py-1 whitespace-normal sm:min-h-8 sm:gap-2 sm:px-3";

type TopBarProps = {
  searchRef: RefObject<HTMLInputElement | null>;
  newNoteRef: RefObject<HTMLButtonElement | null>;
  hasDocument: boolean;
  playback: DemoPlayback;
  onStartDemo: () => void;
  onPause: () => void;
  onResume: () => void;
  onEndSample: () => void;
  onOpenTeams: () => void;
  onOpenFile: () => void;
  onNewNote: () => void;
  onFocusNote?: () => void;
};

type ToolbarModel = { meeting: TranscriptDocumentV2; written: boolean };

export function TopBar(props: TopBarProps) {
  const { playback, hasDocument, newNoteRef, onNewNote, onFocusNote } = props;
  const meeting = useMinutes((state) => state.document);
  const ready = useMinutes((state) => state.hydrated);
  const sample = useMinutes((state) => state.source === "demo");
  const epoch = useMinutes((state) => state.reviewEpoch);
  const written = isManualNote(meeting);
  const drafts = useSyncExternalStore(
    reviewDrafts.subscribe,
    reviewDrafts.getSnapshot,
    reviewDrafts.getServerSnapshot,
  );
  const editing = written && drafts.includes(OVERVIEW_DRAFT_LABEL);
  const filesId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [openFor, show] = useState<number>();
  const expanded = written && openFor === epoch;
  const actions = <ImportActions {...props} disabled={!ready} written={written} />;
  const exports = <ExportActions meeting={meeting} written={written} />;

  function dismiss(event: KeyboardEvent<HTMLElement>) {
    if (expanded && event.key === "Escape") {
      show(undefined);
      trigger.current?.focus();
    }
  }

  return (
    <header className="flex w-full min-w-0 flex-col gap-2 border-b border-border px-4 py-3 sm:px-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <p
          className="min-w-0 flex-[1_1_10rem] font-display text-xl font-semibold wrap-anywhere"
          dir="auto"
        >
          {meeting.title}
        </p>
        <AppearanceControl />
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <ModeStatus ready={ready} written={written} playback={playback} />
          {!written && meeting.startedAt > 0 && !isUntimedText(meeting) && (
            <ReviewTime key={epoch} meeting={meeting} active={playback !== "idle"} />
          )}
          <SaveIndicator hasDocument={hasDocument} editing={editing} />
          <div className="ml-auto flex max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
            <Button
              size="sm"
              ref={newNoteRef}
              disabled={!ready}
              variant={hasDocument ? "outline" : "default"}
              aria-haspopup="dialog"
              onClick={onNewNote}
              className="h-auto min-h-10 min-w-0 gap-1.5 px-2 whitespace-normal sm:min-h-8 sm:px-3"
            >
              <SquarePen
                aria-hidden="true"
                className={cn("size-4 shrink-0", written && "max-[400px]:hidden")}
              />
              New note
            </Button>
            {onFocusNote && <RecentNotes onFocusNote={onFocusNote} />}
            {written && (
              <Button
                variant="outline"
                size="sm"
                ref={trigger}
                aria-controls={filesId}
                aria-expanded={expanded}
                onClick={() => show(expanded ? undefined : epoch)}
                onKeyDown={dismiss}
                className="h-auto min-h-10 min-w-0 gap-1.5 px-2 text-accent-text sm:min-h-8 sm:px-3"
              >
                <FolderOpen aria-hidden="true" className="size-4 max-[400px]:hidden" />
                Files
                <ChevronDown
                  aria-hidden="true"
                  className={cn("size-3.5", expanded && "rotate-180")}
                />
              </Button>
            )}
          </div>
        </div>
      </div>
      {written ? (
        <div
          id={filesId}
          hidden={!expanded}
          role="group"
          aria-label="File actions"
          onKeyDown={dismiss}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border py-3">
            <p className="max-w-xl text-sm text-muted">
              {editing && "Choose Save overview to include your edits. "}
              Copied text and downloaded files are unencrypted. To move a note to the extension,
              download JSON. In Meetings, open Backup &amp; recovery and choose Restore backup.
            </p>
            {exports}
          </div>
          <div className="pt-3">{actions}</div>
        </div>
      ) : (
        actions
      )}
      {sample ? (
        <p className="text-sm text-muted">
          Sample data only. No audio is played or recorded, and no meeting is connected.
        </p>
      ) : (
        !hasDocument && (
          <p className="text-sm text-muted">
            Write a note or review a file here. This vault saves only in this browser. Use the
            Chrome extension to capture Teams captions.
          </p>
        )
      )}
      {hasDocument && (
        <SearchTools searchRef={props.searchRef} meeting={meeting} written={written} />
      )}
    </header>
  );
}

function ModeStatus({
  playback,
  written,
  ready,
}: {
  playback: DemoPlayback;
  written: boolean;
  ready: boolean;
}) {
  const names = { idle: "Review mode", playing: "Sample playing", paused: "Sample paused" };
  const playing = playback === "playing";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-semibold",
        written && "max-sm:sr-only",
        playing ? "text-fg" : "text-subtle",
      )}
    >
      <span className={cn("size-1.5 rounded-full", playing ? "bg-accent" : "bg-subtle")} />
      {ready ? names[playback] : "Loading review"}
    </span>
  );
}

function ReviewTime({ meeting, active }: { meeting: TranscriptDocumentV2; active: boolean }) {
  const [clock, tick] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => tick(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [active]);
  const last = meeting.endedAt ?? meeting.captions.at(-1)?.at ?? meeting.startedAt;
  return (
    <span className="font-mono tabular-nums">
      {formatClock((active ? clock : last) - meeting.startedAt)}
    </span>
  );
}

const saveLabels = {
  saved: "Review saved locally",
  saving: "Saving review…",
  error: "Review not saved — retry",
  conflict: "Review not saved — another tab changed the library",
};

function SaveIndicator({ editing, hasDocument }: { editing: boolean; hasDocument: boolean }) {
  const { subscribe, getSnapshot, getServerSnapshot } = reviewSaveHealth;
  const status = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const show = hasDocument || status.state === "error";
  const label =
    status.state === "saved" && editing ? "Editing overview draft" : saveLabels[status.state];
  const saved =
    !editing && status.lastSavedAt
      ? `Saved ${new Date(status.lastSavedAt).toLocaleTimeString()}`
      : label;
  const marks = {
    saving: <Save className="size-3.5" aria-hidden="true" />,
    conflict: <AlertTriangle className="size-3.5 text-warning" aria-hidden="true" />,
    saved: editing ? (
      <Pencil className="size-3.5 text-accent-text" aria-hidden="true" />
    ) : (
      <Check className="size-3.5 text-ok" aria-hidden="true" />
    ),
  };

  return (
    <>
      {show &&
        (status.state === "error" ? (
          <button
            type="button"
            title={status.error || label}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-sm border border-warning px-2 text-left font-semibold text-fg hover:bg-subtle-hover"
            onClick={async () => {
              const confirmed = await reviewSaveHealth.retry();
              if (!confirmed) toast.error("Review is still not saved");
              else toast.success(saveLabels.saved);
            }}
          >
            <AlertTriangle className="size-3.5 text-warning" aria-hidden="true" />
            {label}
          </button>
        ) : (
          <span title={saved} className="inline-flex items-center gap-1.5">
            {marks[status.state]}
            {label}
          </span>
        ))}
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {show ? label : ""}
      </span>
    </>
  );
}

function ImportActions(props: TopBarProps & { written: boolean; disabled: boolean }) {
  const { hasDocument, disabled, written, playback } = props;
  const inSample = playback !== "idle";
  const paused = playback === "paused";
  const icon = "hidden size-4 shrink-0 min-[360px]:block";
  const PlaybackIcon = paused ? Play : Pause;
  return (
    <div className="grid min-w-0 grid-cols-2 gap-x-2 gap-y-1 sm:flex sm:flex-wrap sm:items-center">
      {hasDocument && (
        <Button
          onClick={props.onOpenFile}
          disabled={disabled}
          size="sm"
          className={actionClass}
          variant={written ? "outline" : "default"}
        >
          <FolderOpen aria-hidden="true" className={icon} />
          Open transcript
        </Button>
      )}
      <Button
        size="sm"
        onClick={props.onOpenTeams}
        aria-haspopup="dialog"
        variant="outline"
        className={actionClass}
        disabled={disabled}
      >
        <ClipboardPaste aria-hidden="true" className={icon} />
        Paste or merge
      </Button>
      {inSample ? (
        <>
          <Button
            size="sm"
            onClick={paused ? props.onResume : props.onPause}
            className={actionClass}
            variant={paused ? "default" : "outline"}
          >
            <PlaybackIcon aria-hidden="true" className="size-3.5 shrink-0" />
            {paused ? "Resume sample" : "Pause sample"}
          </Button>
          <Button className={actionClass} onClick={props.onEndSample} size="sm" variant="ghost">
            End sample
          </Button>
        </>
      ) : (
        hasDocument && (
          <Button
            disabled={disabled}
            onClick={props.onStartDemo}
            className={secondaryClass}
            size="sm"
            variant="ghost"
          >
            Play sample standup
          </Button>
        )
      )}
      <Button
        size="sm"
        asChild
        variant="ghost"
        className={cn(secondaryClass, "text-accent-text sm:ml-auto", inSample && "col-span-2")}
      >
        <a href="/download/" rel="noopener noreferrer" target="_blank">
          Chrome setup
        </a>
      </Button>
    </div>
  );
}

function ExportActions({ meeting, written }: ToolbarModel) {
  const copy = async () => {
    if (await copyText(toMarkdown(meeting)))
      toast.success(written ? "Note copied" : "Transcript copied");
    else toast.error("Copy failed. Try Markdown export.");
  };
  const menu = [
    { title: "Copy", Icon: Copy, run: copy },
    { title: "Markdown", Icon: Download, run: () => exportTranscript("md", meeting) },
    { title: "JSON", Icon: FileJson, run: () => exportTranscript("json", meeting) },
  ];
  return (
    <div
      className={cn(
        "grid grid-cols-[1fr_1.4fr_1fr] gap-1 sm:flex sm:gap-2",
        written && "min-w-0 wrap-anywhere max-sm:w-full sm:flex-wrap",
      )}
    >
      {menu.map(({ title, Icon, run }) => (
        <Button key={title} onClick={run} className={exportClass} size="sm" variant="subtle">
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          {title}
        </Button>
      ))}
    </div>
  );
}

function SearchTools({
  searchRef,
  meeting,
  written,
}: ToolbarModel & Pick<TopBarProps, "searchRef">) {
  const phrase = useMinutes((state) => state.query);
  const speakerId = useMinutes((state) => state.filterSpeaker);
  const search = useMinutes((state) => state.setQuery);
  const choose = useMinutes((state) => state.setFilterSpeaker);
  const person = speakerId ? meeting.speakers.find((item) => item.id === speakerId) : undefined;
  function reset(all: boolean) {
    if (all) search("");
    choose(null);
    searchRef.current?.focus();
  }
  return (
    <>
      {!written && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {meeting.captions.length > 0 && (
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
              />
              <Input
                aria-label="Search transcript"
                ref={searchRef}
                className="h-10 pl-9 sm:h-8"
                placeholder="Search names or words"
                value={phrase}
                onChange={(event) => search(event.currentTarget.value)}
                aria-describedby={speakerId ? "review-speaker-filter" : undefined}
              />
            </div>
          )}
          <ExportActions meeting={meeting} written={false} />
        </div>
      )}
      {(phrase || speakerId) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {speakerId && (
            <div
              role="group"
              className="flex min-w-0 flex-wrap items-center gap-2"
              aria-label="Speaker filter"
            >
              <span className="min-w-0 break-words text-muted" id="review-speaker-filter">
                Speaker: {person?.displayName || "Unavailable speaker"}
              </span>
              <Button size="sm" variant="ghost" onClick={() => reset(false)}>
                Clear speaker filter
              </Button>
            </div>
          )}
          {phrase && (
            <Button size="sm" variant="ghost" onClick={() => reset(true)}>
              Clear search &amp; filters
            </Button>
          )}
        </div>
      )}
    </>
  );
}
