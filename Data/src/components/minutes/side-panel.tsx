import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useReviewDraft } from "./use-review-draft";
import { ChevronDown, Combine, Download, FileJson, FileText, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { exportTranscript, toMarkdown } from "@/lib/export-transcript";
import {
  isManualNote,
  speakerStats,
  SPEAKER_KINDS,
  SPEAKER_KIND_LABELS,
  type SpeakerKind,
} from "@/lib/caption-types";
import { speakerDotClass } from "@/lib/speaker-color";
import { cn, copyText } from "@/lib/utils";
import { useMinutes } from "@/store/review";
import { LibraryBackupControls } from "./library-backup-controls";
import { PortableDraftPreview } from "./portable-draft-preview";
import type { PortableEditorRequest } from "./portable-editor-dialog";
import type { ReviewFieldDraft } from "@/lib/review-field-drafts";
import { ReviewDocumentChangeError } from "@/lib/review-drafts";

export type PanelView = "people" | "meetings";
const IDENTITY_NAME_ERROR =
  "Enter a display name before saving. Your other identity choices are kept.";

export function SidePanel({
  toolsRef,
  view,
  setView,
  onShowTurns,
  hasDocument,
  readFieldDrafts,
  onRecoverPortable,
}: {
  toolsRef: RefObject<HTMLElement | null>;
  view: PanelView;
  setView: (view: PanelView) => void;
  onShowTurns: () => void;
  hasDocument: boolean;
  readFieldDrafts: () => ReviewFieldDraft[];
  onRecoverPortable: (request: PortableEditorRequest) => void;
}) {
  const document = useMinutes((state) => state.document);
  const archives = useMinutes((state) => state.archives);
  const openArchive = useMinutes((state) => state.openArchive);
  const deleteArchive = useMinutes((state) => state.deleteArchive);
  const combineArchives = useMinutes((state) => state.combineArchives);
  const deleteCombinedSources = useMinutes((state) => state.deleteCombinedSources);
  const writtenNote = isManualNote(document);
  const showPeople = hasDocument && !writtenNote;
  const activeView = showPeople ? view : "meetings";
  const backupId = useId();
  const [backupOpen, setBackupOpen] = useState(false);
  const identityMessageId = useId();
  const [identityMessage, setIdentityMessage] = useState("");
  const [selectedMeetingIds, setSelectedMeetingIds] = useState<string[]>([]);
  const { meetings, versionLabels, meetingCount } = useMemo(() => {
    const groups = new Map<string, typeof archives>();
    for (const entry of archives) {
      const group = groups.get(entry.document.id) || [];
      group.push(entry);
      groups.set(entry.document.id, group);
    }
    const activity = (entries: typeof archives) =>
      entries.reduce(
        (latest, entry) =>
          Math.max(
            latest,
            entry.document.provenance?.kind === "combined"
              ? entry.document.provenance.combinedAt
              : entry.document.startedAt,
          ),
        0,
      );
    const ordered = [...groups.values()].sort((left, right) => activity(right) - activity(left));
    const labels = new Map<string, { position: number; count: number }>();
    const all = ordered.flatMap((group) =>
      group
        .slice()
        .sort((left, right) => (right.savedAt ?? 0) - (left.savedAt ?? 0))
        .map((entry, index) => {
          labels.set(entry.key, { position: group.length - index, count: group.length });
          return entry;
        }),
    );
    return { meetings: all, versionLabels: labels, meetingCount: groups.size };
  }, [archives]);
  const archivesById = useMemo(
    () => new Map(archives.map((entry) => [entry.key, entry])),
    [archives],
  );
  const selectedMeetings = selectedMeetingIds.filter((id) => archivesById.has(id));

  const combineSelectedMeetings = () => {
    const result = combineArchives(selectedMeetings);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setSelectedMeetingIds([]);
    toast.success(
      `${result.document.captions.length} turns combined. Originals were kept.${
        result.warnings.length
          ? ` ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}.`
          : ""
      }`,
    );
  };

  return (
    <aside
      ref={toolsRef}
      tabIndex={-1}
      aria-label={writtenNote ? "Saved meetings and notes" : "People and meetings"}
      className={cn(
        "flex w-full scroll-mt-16 flex-col overflow-hidden rounded-sm border border-border bg-surface lg:w-80 lg:shrink-0",
        !showPeople && "self-start",
      )}
    >
      {showPeople ? (
        <div
          className="grid grid-cols-2 border-b border-border-subtle px-3"
          role="tablist"
          aria-label="Review tools"
        >
          {(["people", "meetings"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={activeView === item}
              onClick={() => setView(item)}
              className={cn(
                // Fluent TabList, horizontal medium: a circular brand indicator inset
                // from each side; hover shows a neutral indicator.
                "relative min-h-8 rounded-sm px-2.5 py-1.5 text-sm capitalize after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-full after:content-['']",
                activeView === item
                  ? "font-semibold text-fg after:bg-brand-stroke"
                  : "text-muted hover:text-fg hover:after:bg-border-hover",
              )}
            >
              {item}
              {item === "meetings" && meetingCount ? ` · ${meetingCount}` : ""}
            </button>
          ))}
        </div>
      ) : (
        <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">
          {writtenNote ? "Saved meetings and notes" : "Saved meetings"}
          {meetingCount ? ` · ${meetingCount}` : ""}
        </h2>
      )}

      {identityMessage ? (
        <p id={identityMessageId} role="status" className="px-4 py-3 text-sm text-warning">
          {identityMessage}
        </p>
      ) : null}

      {showPeople && (
        <PeopleTools
          hidden={activeView !== "people"}
          onShowTurns={onShowTurns}
          message={identityMessage}
          messageId={identityMessageId}
          notify={setIdentityMessage}
        />
      )}
      {activeView === "meetings" ? (
        <div className="max-h-[calc(100dvh-13rem)] overflow-y-auto p-4">
          {showPeople ? <h2 className="text-xs font-semibold text-subtle">Meetings</h2> : null}
          <p className="mt-1 text-xs text-muted">
            {writtenNote
              ? "Opening a saved version keeps the original here. Copied text and individual Markdown and JSON exports are unencrypted."
              : "Opening another file keeps the previous review here. You can open a working copy of any saved version. Saved versions stay in this browser until you delete them."}
          </p>
          {meetings.length > 1 ? (
            <p className="mt-2 text-xs text-muted">
              To combine related meetings, select one saved version per meeting. Every turn is kept
              and ordered by timestamp.
            </p>
          ) : null}
          {writtenNote ? (
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-expanded={backupOpen}
              aria-controls={backupId}
              className="mt-3 h-auto min-h-10 w-full justify-between whitespace-normal"
              onClick={() => setBackupOpen((open) => !open)}
            >
              Backup and restore
              <ChevronDown
                className={cn("size-4 shrink-0", backupOpen && "rotate-180")}
                aria-hidden="true"
              />
            </Button>
          ) : null}
          <div id={backupId} hidden={writtenNote && !backupOpen}>
            <LibraryBackupControls readFieldDrafts={readFieldDrafts} />
          </div>
          {selectedMeetings.length >= 2 ? (
            <section
              className="mt-4 rounded-sm border border-border bg-elevated p-3"
              aria-label="Combine selected meetings"
            >
              <p className="text-sm font-semibold text-fg">
                {selectedMeetings.length} saved versions selected
              </p>
              <p className="mt-1 text-xs text-muted">
                Every turn is preserved and ordered by timestamp.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={combineSelectedMeetings}>
                  <Combine className="size-4" aria-hidden="true" />
                  Combine
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelectedMeetingIds([])}>
                  Clear
                </Button>
              </div>
            </section>
          ) : null}
          <ul className="mt-4 flex flex-col gap-2">
            {meetings.length === 0 ? (
              <li className="text-sm text-muted">
                {writtenNote ? "No other saved versions yet." : "No archived meetings yet."}
              </li>
            ) : null}
            {meetings.map((entry) => {
              const meeting = entry.document;
              const version = versionLabels.get(entry.key)!;
              const versionLabel =
                version.count > 1 || document.id === meeting.id
                  ? `Saved version ${version.position}`
                  : "";
              const actionLabel = `${meeting.title}${versionLabel ? `, ${versionLabel.toLowerCase()}` : ""}`;
              const sourceIds = entry.sourceEntryKeys || [];
              const existingSourceIds = sourceIds.filter((sourceId) => archivesById.has(sourceId));
              return (
                <li
                  key={entry.key}
                  data-review-key={entry.key}
                  className="rounded-sm border border-border p-3"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <label className="flex min-h-8 shrink-0 cursor-pointer items-center">
                      <input
                        type="checkbox"
                        className="size-5 accent-accent"
                        checked={selectedMeetings.includes(entry.key)}
                        aria-label={`Select ${actionLabel} for combining`}
                        onChange={(event) =>
                          setSelectedMeetingIds((current) =>
                            event.target.checked
                              ? [...new Set([...current, entry.key])]
                              : current.filter((id) => id !== entry.key),
                          )
                        }
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <p
                        dir={writtenNote ? "auto" : undefined}
                        className="break-words text-sm font-semibold text-fg"
                      >
                        {meeting.title}
                      </p>
                      {versionLabel ? (
                        <p className="mt-1 text-xs text-muted">
                          {versionLabel} · source revision {meeting.revision}
                        </p>
                      ) : null}
                      {versionLabel && entry.savedAt !== null ? (
                        <p className="mt-1 text-xs text-muted">
                          Kept {new Date(entry.savedAt).toLocaleString()}
                        </p>
                      ) : null}
                      {entry.importWarnings.length ? (
                        <p className="mt-1 text-xs text-muted">
                          {entry.importWarnings.length} review suggestion
                          {entry.importWarnings.length === 1 ? "" : "s"}
                        </p>
                      ) : null}
                      <p className="mt-1 text-xs text-subtle">
                        {new Date(meeting.startedAt).toLocaleString()} ·{" "}
                        {isManualNote(meeting)
                          ? "Written note"
                          : `${meeting.captions.length} turns`}
                      </p>
                      {sourceIds.length ? (
                        <p className="mt-1 text-xs text-muted">
                          Combined from {sourceIds.length} meetings · originals{" "}
                          {existingSourceIds.length ? "kept" : "removed"}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {entry.recoveredEditorDraft ? (
                    <PortableDraftPreview
                      recovery={entry.recoveredEditorDraft}
                      onEditField={(fieldIndex, trigger) =>
                        onRecoverPortable({ entry, fieldIndex, trigger })
                      }
                    />
                  ) : null}
                  {entry.recoveredFieldDrafts?.length ? (
                    <details className="mt-2 rounded-sm border border-border bg-elevated px-3">
                      <summary className="min-h-8 cursor-pointer py-3 text-sm font-semibold">
                        Recovered form text · {entry.recoveredFieldDrafts.length}
                      </summary>
                      <p className="mb-3 text-xs text-muted">
                        Unfinished form values, not applied to the transcript. Backup all preserves
                        these notes; individual meeting JSON exports contain the transcript only.
                      </p>
                      <dl
                        className="mb-3 max-h-64 space-y-3 overflow-y-auto text-sm"
                        aria-label="Recovered form values"
                      >
                        {entry.recoveredFieldDrafts.map((field, index) => (
                          <div key={index}>
                            <dt className="break-words font-semibold">{field.label}</dt>
                            <dd className="whitespace-pre-wrap break-words text-muted">
                              {field.value || "(Empty)"}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Open ${actionLabel}`}
                      onClick={() => {
                        try {
                          openArchive(entry.key);
                          setIdentityMessage("");
                        } catch (error) {
                          if (!(error instanceof ReviewDocumentChangeError)) throw error;
                          setIdentityMessage(error.message);
                        }
                      }}
                    >
                      Open
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Copy ${actionLabel}`}
                      onClick={async () => {
                        const copied = await copyText(toMarkdown(meeting));
                        toast[copied ? "success" : "error"](
                          copied
                            ? isManualNote(meeting)
                              ? "Note copied"
                              : "Meeting copied"
                            : "Copy failed — use Markdown export instead",
                        );
                      }}
                    >
                      <FileText className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Export ${actionLabel} as Markdown`}
                      onClick={() => exportTranscript("md", meeting)}
                    >
                      <Download className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Export ${actionLabel} as JSON`}
                      onClick={() => exportTranscript("json", meeting)}
                    >
                      <FileJson className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="text-live"
                      aria-label={`Delete ${actionLabel}`}
                      onClick={() => {
                        if (
                          !confirm(
                            `Delete “${actionLabel}”? Only this saved version and its recovery notes will be removed. Other versions and your current review are kept. This cannot be undone.`,
                          )
                        )
                          return;
                        deleteArchive(entry.key);
                        setSelectedMeetingIds((current) =>
                          current.filter((id) => id !== entry.key),
                        );
                        toast.success("Saved version deleted. Your current review was kept.");
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                    {existingSourceIds.length ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-live"
                        onClick={() => {
                          const sourceTurns = existingSourceIds.reduce(
                            (total, sourceId) =>
                              total + (archivesById.get(sourceId)?.document.captions.length || 0),
                            0,
                          );
                          if (
                            !confirm(
                              `Permanently delete ${existingSourceIds.length} original meeting${existingSourceIds.length === 1 ? "" : "s"} (${sourceTurns} turns) used to create “${meeting.title}”? The ${meeting.captions.length}-turn combined copy will be kept. This cannot be undone.`,
                            )
                          )
                            return;
                          const cleanup = deleteCombinedSources(entry.key);
                          setSelectedMeetingIds((current) =>
                            current.filter((id) => !existingSourceIds.includes(id)),
                          );
                          toast.success(
                            `${cleanup.deleted} original meeting${cleanup.deleted === 1 ? "" : "s"} deleted. The combined copy was kept.`,
                          );
                        }}
                      >
                        Delete originals…
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

type PersonToolsProps = {
  hidden: boolean;
  message: string;
  messageId: string;
  notify(message: string): void;
  onShowTurns(): void;
};

type IdentityEditor = { id: string; expanded: boolean };
type PersonStat = ReturnType<typeof speakerStats>[number];
const fieldCaption = "block text-xs text-muted";
const unfinished =
  "Apply or discard the unfinished assignment or terminology edit in People before changing meetings.";

function PeopleTools({ hidden, notify, message, messageId, onShowTurns }: PersonToolsProps) {
  const meeting = useMinutes((s) => s.document);
  const stats = useMemo(() => speakerStats(meeting), [meeting]);
  const filter = useMinutes((s) => s.filterSpeaker);
  const choose = useMinutes((s) => s.setFilterSpeaker);
  const [editor, show] = useState<IdentityEditor>();
  useReviewDraft(!!editor, "Speaker identity editor", true);

  function toggle(id: string) {
    if (editor && editor.id !== id) {
      notify(
        "Save or discard the open identity edit before editing another speaker. Your entered values are kept in People.",
      );
      return;
    }
    notify("");
    show({ id, expanded: !editor?.expanded });
  }

  // Keeping the subtree mounted makes collapsed fields available to conflict backup.
  return (
    <div className="max-h-[calc(100dvh-13rem)] overflow-y-auto p-4" hidden={hidden}>
      <h2 className="text-xs font-semibold text-subtle">People</h2>
      <p className="mt-1 text-xs text-muted">
        Rooms, dial-ins, shared devices, and unknown labels stay out of individual word share.
      </p>
      <Assignment onDiscard={() => notify("")} />
      <ul className="mt-4 flex flex-col gap-2">
        {!stats.length && <li className="text-sm text-muted">No speakers yet.</li>}
        {stats.map((stat) => {
          const id = stat.speaker.id;
          const active = id === filter;
          return (
            <SpeakerCard
              key={JSON.stringify([meeting.id, id])}
              stat={stat}
              active={active}
              errorId={message === IDENTITY_NAME_ERROR ? messageId : undefined}
              expanded={editor?.id === id ? editor.expanded : undefined}
              toggle={() => toggle(id)}
              notify={notify}
              close={() => {
                show(undefined);
                notify("");
              }}
              filter={() => {
                choose(active ? null : id);
                onShowTurns();
              }}
            />
          );
        })}
      </ul>
      <Terminology onDiscard={() => notify("")} />
    </div>
  );
}

function Assignment({ onDiscard }: { onDiscard(): void }) {
  const ids = useMinutes((s) => s.selectedTurnIds);
  const choices = useMinutes((s) => s.document.speakers);
  const assign = useMinutes((s) => s.assignTurns);
  const deselect = useMinutes((s) => s.clearSelection);
  const [existing, pick] = useState("");
  const [name, typeName] = useState("");
  const dirty = !!(existing || name);
  useReviewDraft(dirty, "People or terminology editor", unfinished);

  function reset() {
    pick("");
    typeName("");
  }
  function apply() {
    if (!ids.length) return;
    if (!existing && !name.trim()) {
      toast.error("Choose a person or enter a new name");
      return;
    }
    const target = existing ? { speakerId: existing } : { displayName: name };
    assign(ids, target);
    reset();
    toast.message("Speaker assignment updated");
  }

  if (!ids.length && !dirty) {
    return (
      <p className="mt-4 rounded-sm border border-border px-3 py-2 text-xs text-muted">
        Select one or more turns in the transcript to correct attribution.
      </p>
    );
  }
  return (
    <section className="mt-4 rounded-sm border border-border bg-elevated p-3">
      <p className="text-sm font-semibold">
        Assign {ids.length} selected {ids.length === 1 ? "turn" : "turns"}
      </p>
      <label className={fieldCaption + " mt-3"}>
        Existing person
        <Select
          className="mt-1"
          value={existing}
          onChange={(event) => pick(event.currentTarget.value)}
        >
          <option value="">Choose a person</option>
          {choices
            .filter((item) => item.kind === "person")
            .map(({ id, displayName }) => (
              <option key={id} value={id}>
                {displayName}
              </option>
            ))}
        </Select>
      </label>
      <label className={fieldCaption + " mt-3"}>
        Or create a person
        <Input
          className="mt-1"
          placeholder="Full name"
          value={name}
          onChange={(event) => typeName(event.currentTarget.value)}
        />
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={!ids.length} onClick={apply}>
          Apply
        </Button>
        <Button onClick={deselect} variant="ghost" size="sm">
          Clear
        </Button>
        {dirty && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              reset();
              onDiscard();
            }}
          >
            Discard assignment
          </Button>
        )}
      </div>
      {!ids.length && (
        <p className="mt-2 text-xs text-muted">
          Select turns in the transcript to apply this assignment, or discard it.
        </p>
      )}
    </section>
  );
}

type CardProps = {
  stat: PersonStat;
  active: boolean;
  expanded?: boolean;
  errorId?: string;
  filter(): void;
  toggle(): void;
  notify(text: string): void;
  close(): void;
};

function SpeakerCard({
  stat,
  active,
  expanded,
  errorId,
  filter,
  toggle,
  notify,
  close,
}: CardProps) {
  const { speaker, words, share, turns } = stat;
  const button = useRef<HTMLButtonElement>(null);
  const detail =
    speaker.kind === "person" ? Math.round(100 * share) + "%" : SPEAKER_KIND_LABELS[speaker.kind];
  return (
    <li className="rounded-sm border border-border p-2">
      <div className="flex items-center gap-1">
        <button
          onClick={filter}
          type="button"
          aria-pressed={active}
          className={cn(
            "flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 text-left",
            active ? "bg-elevated" : "hover:bg-subtle-hover",
          )}
        >
          <span
            aria-hidden="true"
            className={cn("size-2.5 shrink-0 rounded-full", speakerDotClass(speaker.id))}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{speaker.displayName}</span>
            <span className="block text-xs text-subtle">
              {turns} {turns === 1 ? "turn" : "turns"} · {words} words · {detail}
            </span>
            <span className="block text-xs font-semibold underline underline-offset-4">
              {active ? "Clear transcript filter" : "Show turns"}
            </span>
          </span>
        </button>
        <button
          ref={button}
          type="button"
          onClick={toggle}
          aria-label={`Edit ${speaker.displayName}`}
          aria-expanded={!!expanded}
          className="flex size-8 shrink-0 items-center justify-center rounded-sm text-subtle hover:bg-subtle-hover hover:text-fg"
        >
          <Pencil aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      {expanded !== undefined && (
        <IdentityForm
          speaker={speaker}
          expanded={expanded}
          errorId={errorId}
          notify={notify}
          finish={() => {
            button.current?.focus();
            close();
          }}
        />
      )}
    </li>
  );
}

type IdentityProps = Pick<CardProps, "notify" | "errorId"> & {
  speaker: PersonStat["speaker"];
  expanded: boolean;
  finish(): void;
};

function IdentityForm({ speaker, expanded, errorId, finish, notify }: IdentityProps) {
  const update = useMinutes((s) => s.updateSpeakerIdentity);
  const speakers = useMinutes((s) => s.document.speakers);
  const [displayName, rename] = useState(speaker.displayName);
  const [kind, setKind] = useState(speaker.kind);
  const [labels, merge] = useState<string[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const others = speakers.flatMap((item) => (item.id === speaker.id ? [] : item.rawLabels));
  useLayoutEffect(() => {
    if (!errorId) return;
    const target = field.current;
    target?.focus();
    target?.scrollIntoView({ inline: "nearest", block: "center", behavior: "instant" });
  }, [errorId]);

  return (
    <form
      className="mt-2 border-t border-border px-1 pt-3"
      hidden={!expanded}
      onSubmit={(event) => {
        event.preventDefault();
        if (!displayName.trim()) {
          notify(IDENTITY_NAME_ERROR);
          return;
        }
        update({ speakerId: speaker.id, displayName, kind, rawLabels: labels });
        finish();
        toast.message("Speaker identity updated");
      }}
    >
      <label className={fieldCaption}>
        Display name
        <Input
          name="displayName"
          required
          ref={field}
          className="mt-1"
          value={displayName}
          aria-invalid={errorId ? true : undefined}
          aria-describedby={errorId}
          placeholder="Person, room, or team name"
          onChange={(event) => {
            const next = event.currentTarget.value;
            rename(next);
            if (errorId && next.trim()) notify("");
          }}
        />
      </label>
      <label className={fieldCaption + " mt-3"}>
        Speaker source
        <Select
          className="mt-1"
          value={kind}
          name="kind"
          onChange={(event) => setKind(event.currentTarget.value as SpeakerKind)}
        >
          {SPEAKER_KINDS.map((value) => (
            <option key={value} value={value}>
              {SPEAKER_KIND_LABELS[value]}
            </option>
          ))}
        </Select>
      </label>
      <p className="mt-3 text-xs text-muted">
        Use a person, room, or team name. Changes apply only to this meeting.
      </p>
      <p className="mt-2 text-xs text-muted">
        Unsaved identity edit · kept in this tab only until you save. Keep this tab open.
      </p>
      <p className="mt-2 text-xs text-muted">Original Teams labels (kept)</p>
      <ul className="mt-1 list-inside list-disc break-words text-xs text-muted">
        {speaker.rawLabels.map((name, i) => (
          <li key={i}>{name}</li>
        ))}
      </ul>
      {others.length > 0 && (
        <details className="mt-3">
          <summary className="min-h-8 cursor-pointer py-2 text-xs text-muted">
            Also merge other Teams labels…
          </summary>
          <p className="text-xs text-muted">
            Only select labels for this same person or shared source.
          </p>
          <fieldset>
            <legend className="text-xs text-muted">Merge stable Teams labels</legend>
            <div className="mt-2 flex flex-col gap-1">
              {others.map((name, i) => (
                <label key={i} className="flex min-h-8 items-center gap-2 text-xs text-fg">
                  <input
                    type="checkbox"
                    name="rawLabel"
                    className="size-5 accent-live"
                    value={name}
                    checked={labels.includes(name)}
                    onChange={(event) => {
                      const add = event.currentTarget.checked;
                      merge((previous) =>
                        add ? [...previous, name] : previous.filter((item) => item !== name),
                      );
                    }}
                  />
                  {name}
                </label>
              ))}
            </div>
          </fieldset>
        </details>
      )}
      <Button size="sm" className="mt-3" type="submit">
        Save identity
      </Button>
      <Button size="sm" className="mt-3" type="button" variant="ghost" onClick={finish}>
        Discard identity edit
      </Button>
    </form>
  );
}

const glossaryInputs = [
  { key: "term", label: "Captured term", limit: 240, example: "A P I" },
  { key: "replacement", label: "Show as", limit: 1000, example: "API" },
] as const;
const emptyTerm = { term: "", replacement: "" };

function Terminology({ onDiscard }: { onDiscard(): void }) {
  const entries = useMinutes((s) => s.document.glossary);
  const store = useMinutes((s) => s.upsertGlossaryEntry);
  const remove = useMinutes((s) => s.removeGlossaryEntry);
  const [pair, revise] = useState(emptyTerm);
  const dirty = !!(pair.term || pair.replacement);
  useReviewDraft(dirty, "People or terminology editor", unfinished);

  return (
    <section aria-labelledby="glossary-title" className="mt-6 border-t border-border pt-5">
      <h2 className="text-xs font-semibold text-subtle" id="glossary-title">
        Terminology
      </h2>
      <p className="mt-1 text-xs text-muted">
        Change how a term appears throughout this meeting. Minutes keeps the original captions.
      </p>
      <form
        className="mt-3 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (store(pair)) {
            revise(emptyTerm);
            toast.success("Glossary replacement added");
          } else {
            toast.error("Enter a term and its preferred replacement");
          }
        }}
      >
        {glossaryInputs.map(({ key, label, limit, example }) => (
          <label key={key} className={fieldCaption}>
            {label}
            <Input
              className="mt-1"
              value={pair[key]}
              maxLength={limit}
              placeholder={example}
              onChange={(event) => revise({ ...pair, [key]: event.currentTarget.value })}
            />
          </label>
        ))}
        <Button size="sm" type="submit" variant="outline">
          Add replacement
        </Button>
        {dirty && (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => {
              revise(emptyTerm);
              onDiscard();
            }}
          >
            Discard terminology edit
          </Button>
        )}
      </form>
      {!entries.length ? (
        <p className="mt-3 text-xs text-subtle">No replacements yet.</p>
      ) : (
        <ul aria-label="Terminology replacements" className="mt-3 space-y-2">
          {entries.map(({ id, term, replacement }) => (
            <li
              className="flex min-h-8 items-center justify-between gap-2 rounded-sm border border-border px-3 py-1"
              key={id}
            >
              <span className="min-w-0 text-xs text-fg">
                <span className="font-semibold">{term}</span> → {replacement}
              </span>
              <button
                type="button"
                aria-label={`Remove glossary entry ${term}`}
                className="flex size-8 shrink-0 items-center justify-center rounded-sm text-live hover:bg-subtle-hover"
                onClick={() => {
                  remove(id);
                  toast.success("Glossary replacement removed");
                }}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
