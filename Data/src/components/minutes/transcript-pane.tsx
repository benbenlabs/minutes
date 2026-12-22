import {
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FolderOpen, NotebookPen, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import * as captions from "@/lib/caption-types";
import type { CorrectionRecovery } from "@/lib/correction-draft-controller";
import { speakerDotClass, speakerTextClass } from "@/lib/speaker-color";
import { cn } from "@/lib/utils";
import { useMinutes } from "@/store/review";
import { CaptureHealthTimeline } from "./capture-health-timeline";
import { CorrectionDialog } from "./correction-dialog";
import { MeetingBrief } from "./meeting-brief";
import { SpeakerIcon } from "./speaker-icon";
import { useReviewDraft } from "./use-review-draft";

type PaneProps = {
  hasDocument: boolean;
  samplePlaying?: boolean;
  onStartDemo(): void;
  onOpenFile(): void;
  readingRef: RefObject<HTMLDivElement | null>;
  onRecoveryClose?(): void;
  recovery?: CorrectionRecovery | null;
};

const pageSize = 300;
type Meeting = captions.TranscriptDocumentV2;
type Row = {
  turn: captions.CaptionTurn;
  speaker?: captions.Speaker;
  name: string;
  text: string;
  linked: captions.TranscriptAnnotation[];
  edited: boolean;
};

// Build lookup tables once per review revision. Search and paging share the same resolved text.
function prepareRows(meeting: Meeting) {
  const speakers = captions.indexById(meeting.speakers);
  const edits = new Set(meeting.corrections.map((item) => item.turnId));
  const links = new Map<string, Row["linked"]>();
  for (const item of meeting.annotations) {
    for (const turn of item.turnIds) {
      if (!links.has(turn)) links.set(turn, []);
      links.get(turn)!.push(item);
    }
  }
  const resolve = captions.createResolvedTextResolver(meeting);
  return meeting.captions.map((turn): Row => {
    const speaker = turn.speakerId ? speakers.get(turn.speakerId) : undefined;
    return {
      turn,
      speaker,
      name: speaker?.displayName || turn.rawSpeakerLabel,
      text: resolve(turn),
      edited: edits.has(turn.id),
      linked: links.get(turn.id) ?? [],
    };
  });
}

function useResults(meeting: Meeting) {
  const rows = useMemo(() => prepareRows(meeting), [meeting]);
  const speaker = useMinutes((s) => s.filterSpeaker);
  const search = useMinutes((s) => s.query);
  const phrase = useDeferredValue(search.trim().toLocaleLowerCase());
  const results = useMemo(() => {
    const found = (value: string) => value.toLocaleLowerCase().includes(phrase);
    return rows.filter((row) => {
      if (speaker && row.turn.speakerId !== speaker) return false;
      if (!phrase || found(row.text) || found(row.name) || found(row.turn.text)) return true;
      return row.linked.some((note) => found(note.text));
    });
  }, [rows, speaker, phrase]);
  return { results, speaker, phrase };
}

export function TranscriptPane(props: PaneProps) {
  const meeting = useMinutes((s) => s.document);
  const epoch = useMinutes((s) => s.reviewEpoch);
  const selected = useMinutes((s) => s.selectedTurnIds);
  const { results, phrase, speaker } = useResults(meeting);
  const [target, edit] = useState<string>();
  const { recovery, samplePlaying, hasDocument, onRecoveryClose } = props;
  const pending = recovery?.snapshot.edits[0];
  const correction = pending?.kind === "correction" ? pending.turnId : target;
  useReviewDraft(
    !!correction,
    "Transcript correction editor",
    "Save or close the transcript correction before changing meetings.",
  );

  const key = JSON.stringify([epoch, meeting.id]);
  const manual = captions.isManualNote(meeting);
  const total = meeting.captions.length;
  const reading = !manual && total > 0;
  const brief = manual || reading || hasDocument;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {reading && (
        <p
          role="status"
          aria-live="polite"
          className="border-b border-border px-4 py-2 text-xs text-muted sm:px-8"
        >
          {results.length === total
            ? `${total} ${total === 1 ? "turn" : "turns"}`
            : `${results.length} of ${total} turns`}
          {speaker && " · speaker filter active"}
        </p>
      )}
      <ImportWarnings />
      {manual ? (
        <NoteHeading timestamp={meeting.startedAt} />
      ) : (
        brief && <CaptureHealthTimeline key={`health-${key}`} document={meeting} />
      )}
      {brief && (
        <MeetingBrief
          key={`brief-${key}`}
          onRecoveryClose={onRecoveryClose}
          recovery={pending?.kind === "overview" ? (recovery ?? undefined) : undefined}
        />
      )}
      {!manual && !total && <EmptyPane {...props} />}
      {reading && selected.length > 0 && <Selection ids={selected} edit={edit} />}
      {reading && (
        <ReadingList
          key={JSON.stringify([key, speaker, phrase])}
          rows={results}
          reader={props.readingRef}
          followTail={!!samplePlaying && !phrase && !speaker}
          meeting={meeting}
        />
      )}
      {reading && correction && (
        <CorrectionDialog
          key={JSON.stringify([key, correction, recovery?.anchor.draftId])}
          turnId={correction}
          recovery={pending?.kind === "correction" ? (recovery ?? undefined) : undefined}
          onClose={() => {
            edit(undefined);
            onRecoveryClose?.();
          }}
        />
      )}
    </div>
  );
}

function Selection({ ids, edit }: { ids: string[]; edit(id: string): void }) {
  const clear = useMinutes((s) => s.clearSelection);
  const single = ids.length === 1;
  return (
    <div
      role="region"
      aria-label="Selected transcript turns"
      className="flex min-h-10 flex-wrap items-center gap-2 border-b border-border bg-elevated px-4 py-2 sm:px-8"
    >
      <strong className="mr-auto text-xs text-fg">
        {ids.length} {single ? "turn" : "turns"} selected
      </strong>
      <Button
        variant="outline"
        size="sm"
        onClick={() => edit(ids[0])}
        disabled={!single}
        title={single ? undefined : "Select exactly one turn to correct"}
      >
        Correct text
      </Button>
      <Button variant="ghost" size="sm" onClick={clear}>
        Clear selection
      </Button>
    </div>
  );
}

type ReadingProps = {
  rows: Row[];
  reader: PaneProps["readingRef"];
  meeting: Meeting;
  followTail: boolean;
};

function ReadingList({ rows, reader, meeting, followTail }: ReadingProps) {
  const following = useMinutes((s) => s.stickToLive);
  const follow = useMinutes((s) => s.setStickToLive);
  const selections = useMinutes((s) => s.selectedTurnIds);
  const select = useMinutes((s) => s.setTurnSelection);
  const checked = useMemo(() => new Set(selections), [selections]);
  const words = useMemo(() => rows.reduce((n, row) => n + captions.wordCount(row.text), 0), [rows]);
  const [capacity, setCapacity] = useState(pageSize);
  const [pinned, pin] = useState<number | null>(() => (following ? null : rows.length));
  const anchor = useRef<string | null>(null);
  const before = useRef<{ height: number; top: number } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const limit = !following && pinned !== null ? Math.min(pinned, rows.length) : rows.length;
  const end = followTail && rows.length > capacity ? limit : Math.min(capacity, rows.length);
  const start = followTail ? Math.max(0, end - capacity) : 0;
  const more = Math.min(pageSize, followTail ? start : rows.length - end);
  const shown = rows.slice(start, end);

  useLayoutEffect(() => {
    const scroll = reader.current;
    const previous = before.current;
    before.current = null;
    if (scroll && previous) {
      scroll.scrollTop = previous.top + scroll.scrollHeight - previous.height;
    }
  }, [capacity, reader]);

  useLayoutEffect(() => {
    // Filtered views start at the first result. A jump to the live edge must
    // not emit intermediate scroll events that detach following again.
    if (followTail && following) {
      bottom.current?.scrollIntoView({ block: "end", behavior: "instant" });
    }
  }, [followTail, following, meeting.captions.length]);

  function loadPage() {
    const scroll = reader.current;
    if (followTail && scroll)
      before.current = { height: scroll.scrollHeight, top: scroll.scrollTop };
    setCapacity((size) => size + pageSize);
  }

  function toggle(index: number, on: boolean, extend: boolean) {
    const id = shown[index].turn.id;
    const other = extend ? shown.findIndex((row) => row.turn.id === anchor.current) : -1;
    anchor.current = id;
    if (other < 0) return select([id], on);
    const block = shown.slice(Math.min(index, other), 1 + Math.max(index, other));
    select(
      block.map((row) => row.turn.id),
      on,
    );
  }

  return (
    <>
      {more > 0 && (
        <div className="flex min-h-10 items-center justify-between gap-3 border-b border-border px-4 py-1.5 text-xs text-muted sm:px-8">
          <p>
            {start + 1}–{end} of {rows.length} matching turns shown
          </p>
          <button
            type="button"
            className="min-h-8 shrink-0 rounded-sm px-2 font-semibold text-fg underline underline-offset-4"
            onClick={loadPage}
          >
            {followTail ? `Load ${more} earlier` : `Show ${more} more`}
          </button>
        </div>
      )}
      <div
        ref={reader}
        role="region"
        aria-label="Transcript reading"
        tabIndex={-1}
        className="min-h-0 flex-1 scroll-mt-16 overflow-y-auto px-4 py-5 sm:px-8"
        onScroll={({ currentTarget: viewport }) => {
          const nearEnd = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 80;
          if (nearEnd === following) return;
          pin(nearEnd ? null : rows.length);
          follow(nearEnd);
        }}
      >
        {!rows.length ? (
          <div className="flex min-h-56 flex-col items-center justify-center px-4 text-center">
            <p className="font-display text-xl">No matching turns</p>
            <p className="mt-2 text-sm text-muted">
              Check the spelling or choose all speakers to search the full transcript.
            </p>
          </div>
        ) : (
          <ol className="mx-auto flex max-w-2xl flex-col gap-5" aria-label="Transcript turns">
            {shown.map((row, i) => (
              <TurnLine
                key={row.turn.id}
                row={row}
                prior={rows[start + i - 1]?.turn}
                number={start + i + 1}
                origin={meeting.startedAt}
                checked={checked.has(row.turn.id)}
                choose={(value, range) => toggle(i, value, range)}
              />
            ))}
          </ol>
        )}
        <div ref={bottom} />
      </div>
      {followTail && !following && meeting.captureStatus === "capturing" && (
        <button
          type="button"
          className="absolute bottom-4 left-1/2 min-h-8 -translate-x-1/2 rounded-full border border-border bg-surface px-4 py-1 text-sm font-semibold text-fg shadow-8 hover:border-border-hover hover:bg-surface-hover"
          onClick={() => {
            setCapacity(pageSize);
            pin(null);
            follow(true);
          }}
        >
          Jump to latest sample
        </button>
      )}
      <p className="sr-only">
        {rows.length} turns, {words} words
      </p>
    </>
  );
}

type TurnProps = {
  row: Row;
  prior?: captions.CaptionTurn;
  number: number;
  origin: number;
  checked: boolean;
  choose(on: boolean, extend: boolean): void;
};

function TurnLine({ row, prior, number, origin, checked, choose }: TurnProps) {
  const { turn, name, speaker, linked, edited, text } = row;
  const source = captions.importedTurnSource(turn);
  const named = !source || !!turn.speakerId || !!turn.rawSpeakerLabel;
  const identity = (item: captions.CaptionTurn) => item.speakerId || `raw:${item.rawSpeakerLabel}`;
  const continued =
    prior &&
    identity(turn) === identity(prior) &&
    captions.importedTurnSource(prior)?.label === source?.label;
  const token = speaker?.id || turn.rawSpeakerLabel;
  const kind = speaker?.kind ?? "unknown";
  const description = named
    ? `Select turn by ${name}`
    : `Select ${source?.label.toLowerCase()} line ${number}`;

  return (
    <li
      id={`transcript-${turn.id}`}
      className={cn(
        "grid gap-3",
        named ? "grid-cols-[24px_36px_minmax(0,1fr)]" : "grid-cols-[24px_minmax(0,1fr)]",
        continued ? "mt-[-8px]" : "pt-1",
      )}
    >
      <input
        type="checkbox"
        aria-label={description}
        checked={checked}
        title="Shift-click another visible turn to select a range"
        className="mt-2 size-5 accent-live"
        onChange={({ currentTarget, nativeEvent }) =>
          choose(currentTarget.checked, "shiftKey" in nativeEvent && nativeEvent.shiftKey === true)
        }
      />
      {named && (
        <div aria-hidden="true" className="w-9 shrink-0">
          {!continued && (
            <span
              className={cn(
                "speaker-avatar mt-0.5 flex size-9 items-center justify-center rounded-sm text-avatar-fg",
                speakerDotClass(token),
              )}
            >
              <SpeakerIcon kind={speaker?.kind} />
            </span>
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        {!continued && (
          <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs">
            {named && (
              <span className={cn("text-sm font-semibold", speakerTextClass(token))}>{name}</span>
            )}
            {source && <span className="font-semibold text-muted">{source.label}</span>}
            {!source?.untimed && (
              <time className="font-mono text-subtle tabular-nums">
                {captions.formatElapsed(turn.at, origin)}
              </time>
            )}
            {named && kind !== "person" && (
              <span className="inline-flex min-h-4 items-center rounded-full border border-border-strong px-1.5 font-semibold text-muted">
                {kind === "unknown" ? "Needs attribution" : captions.SPEAKER_KIND_LABELS[kind]}
              </span>
            )}
          </div>
        )}
        <p dir={source ? "auto" : undefined} className="transcript-copy text-sm text-fg">
          {text}
        </p>
        {edited && (
          <details className="mt-1 text-xs text-muted">
            <summary className="inline-flex min-h-8 cursor-pointer items-center rounded-sm font-semibold underline underline-offset-4">
              Edited · original retained
            </summary>
            <p className="transcript-copy border-l-2 border-border pl-2">{turn.text}</p>
          </details>
        )}
        {linked.length > 0 && (
          <ul aria-label="Linked Meeting Brief items" className="mt-2 flex flex-wrap gap-1">
            {linked.map(({ id, kind }) => (
              <li
                key={id}
                className="inline-flex min-h-5 items-center rounded-full border border-border-strong px-2 text-xs font-semibold text-muted"
              >
                {kind === "question" ? "Open question" : kind[0].toUpperCase() + kind.slice(1)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function NoteHeading({ timestamp }: { timestamp: number }) {
  const creation = new Date(timestamp);
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-8 sm:pt-5">
      <h1
        className="flex items-center gap-2 font-display text-base font-semibold"
        id="written-note-title"
      >
        <NotebookPen aria-hidden="true" className="size-5 shrink-0 text-accent-text" />
        Written note
      </h1>
      <time className="text-xs text-muted" dateTime={creation.toISOString()}>
        Created {creation.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
      </time>
    </header>
  );
}

function EmptyPane({ samplePlaying, hasDocument, onOpenFile, onStartDemo }: PaneProps) {
  const ready = useMinutes((s) => s.hydrated);
  const [heading, hint] = samplePlaying
    ? [
        "Your sample will appear here",
        "Sample captions appear as playback progresses. Choose Resume sample if playback is paused.",
      ]
    : hasDocument
      ? [
          "No caption turns in this meeting",
          "This file has no captured speech. You can still edit and export the meeting details and Brief. For future meetings, enable live captions in Teams while using the extension.",
        ]
      : [
          "Your meeting, ready to review",
          "Choose New note to start writing, or open a Minutes export to review speakers, decisions and next steps.",
        ];
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
      <h1 className="font-display text-2xl">{heading}</h1>
      <p className="mt-2 max-w-md text-sm text-muted">{hint}</p>
      {!samplePlaying && !hasDocument && (
        <>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button onClick={onOpenFile} disabled={!ready}>
              <FolderOpen aria-hidden="true" className="size-4" />
              Open transcript
            </Button>
            <Button onClick={onStartDemo} disabled={!ready} variant="outline">
              <Play aria-hidden="true" className="size-4" />
              Play sample standup
            </Button>
          </div>
          <p className="mt-4 max-w-md text-xs text-muted">
            You can also drop a JSON or Markdown file here. No account required. This browser and
            the extension have separate vaults.
          </p>
        </>
      )}
    </div>
  );
}

function ImportWarnings() {
  const suggestions = useMinutes((s) => s.importWarnings);
  if (!suggestions.length) return null;
  return (
    <details className="mx-4 mt-3 rounded-sm border border-warning bg-elevated px-3 text-xs sm:mx-8">
      <summary className="flex min-h-8 cursor-pointer items-center justify-between gap-3 font-semibold">
        <span>Review suggestions</span>
        <span className="text-subtle">{suggestions.length}</span>
      </summary>
      <p className="pb-2 text-subtle">
        Minutes kept the imported text. Review these suggestions before making changes.
      </p>
      <ul className="list-disc space-y-1 pb-3 pl-4 text-fg">
        {suggestions.map(({ code, message }, i) => (
          <li key={`${i}-${code}`}>{message}</li>
        ))}
      </ul>
    </details>
  );
}
