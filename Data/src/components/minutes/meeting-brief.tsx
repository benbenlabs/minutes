import { useMemo, useState, useId } from "react";
import { Link2, Plus, Copy } from "lucide-react";
import { toast } from "sonner";
import * as transcript from "@/lib/caption-types";
import { useMinutes } from "@/store/review";
import { copyText } from "@/lib/utils";
import type { TextDraftRecovery } from "@/lib/correction-draft-controller";
import { Button } from "@/components/ui/button";
import { DialogTitle, DialogContent, Dialog, DialogDescription } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { OverviewEditor } from "./overview-editor";
import { useReviewDraft } from "./use-review-draft";

type BriefProps = {
  onRecoveryClose?(): void;
  recovery?: TextDraftRecovery;
};
type Entry = transcript.TranscriptAnnotation;
type Edit = Pick<Entry, "kind" | "text" | "turnIds" | "done"> & Partial<Pick<Entry, "id">>;
type Meeting = transcript.TranscriptDocumentV2;
const categories = {
  highlight: "Highlight",
  bookmark: "Bookmark",
  decision: "Decision",
  question: "Open question",
  action: "Action item",
} satisfies Record<Entry["kind"], string>;
const kinds = Object.keys(categories) as Entry["kind"][];

function count(n: number, label: string) {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

function fromSelection(meeting: Meeting, turnIds: string[]): Edit {
  const items = transcript.indexById(meeting.captions);
  const resolve = transcript.createResolvedTextResolver(meeting);
  const parts: string[] = [];
  for (const id of turnIds) {
    const turn = items.get(id);
    if (turn) parts.push(resolve(turn));
  }
  return { kind: "highlight", turnIds: turnIds.slice(), done: false, text: parts.join(" ") };
}

function meetingStats(meeting: Meeting) {
  const turns = meeting.captions.length;
  if (transcript.isUntimedText(meeting)) return count(turns, "line") + " of untimed text";
  const elapsed = (meeting.endedAt || meeting.updatedAt) - meeting.startedAt;
  return [
    count(meeting.speakers.length, "observed speaker"),
    transcript.formatClock(Math.max(0, elapsed)),
    count(turns, "turn"),
  ].join(" · ");
}

export function MeetingBrief(props: BriefProps) {
  const meeting = useMinutes((s) => s.document);
  const selection = useMinutes((s) => s.selectedTurnIds);
  const note = transcript.isManualNote(meeting);
  const title = note ? "Brief" : "Meeting Brief";
  const [editing, setEditing] = useState<Edit>();
  const [expanded, expand] = useState(meeting.captureStatus === "ended");
  const [instruction, changeInstruction] = useState("");
  const stats = useMemo(() => (note ? null : meetingStats(meeting)), [note, meeting]);
  const groups = useMemo(
    () =>
      kinds.map((kind) => ({
        kind,
        entries: meeting.annotations.filter((item) => item.kind === kind),
      })),
    [meeting.annotations],
  );

  useReviewDraft(
    !!editing || !!instruction,
    "Meeting Brief",
    "Finish unfinished work in Meeting Brief before changing meetings. Save or cancel the Brief item and clear any custom instruction after copying what you need.",
  );

  function begin(seed?: Entry | string[]) {
    expand(true);
    if (editing) {
      toast.message("Save or cancel the open Brief item before starting another.");
      return;
    }
    if (Array.isArray(seed)) setEditing(fromSelection(meeting, seed));
    else if (seed) setEditing({ ...seed, turnIds: seed.turnIds.slice() });
    else setEditing({ kind: "highlight", text: "", done: false, turnIds: [] });
  }

  const overview = (
    <OverviewEditor
      {...props}
      writtenNote={note}
      key={props.recovery?.anchor.draftId ?? "overview"}
    />
  );
  const summary = note ? (expanded ? "Hide" : "Show") : count(meeting.annotations.length, "item");
  const open = expanded || (!note && !!props.recovery);
  return (
    <section
      aria-labelledby={note ? "written-note-title" : "brief-title"}
      className={note ? "px-4 pb-4 sm:px-8" : "border-b border-border px-4 py-3 sm:px-8"}
    >
      {selection.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-accent/50 bg-elevated px-3 py-2">
          <p className="text-xs text-fg">{count(selection.length, "turn")} ready to link</p>
          <Button size="sm" onClick={() => begin(selection)} variant="outline">
            <Link2 aria-hidden="true" className="size-4" />
            Add selected to brief
          </Button>
        </div>
      )}
      {note && overview}
      <details
        open={open}
        onToggle={({ currentTarget }) => expand(currentTarget.open)}
        className={note ? "mt-4 border-t border-border pt-3" : undefined}
      >
        <summary className="flex min-h-8 cursor-pointer items-center justify-between gap-3 rounded-sm text-sm">
          <span className="font-semibold text-fg" id="brief-title">
            {note ? "Brief · next steps" : "Meeting Brief · decisions and follow-through"}
          </span>
          <span className="shrink-0 text-xs text-subtle">{summary}</span>
        </summary>
        <div className={note ? "pt-2" : "pb-2 pt-3"}>
          {!note && (
            <>
              <p className="text-xs text-muted">{stats}</p>
              {overview}
            </>
          )}
          <div className={`grid gap-3 empty:hidden sm:grid-cols-2 ${note ? "" : "mt-5"}`}>
            {groups.map(({ kind, entries }) =>
              note && !entries.length ? null : (
                <section
                  key={kind}
                  className={
                    note
                      ? "min-w-0 rounded-sm border border-border bg-elevated p-3 wrap-anywhere only:col-span-full"
                      : "rounded-sm border border-border bg-elevated p-3"
                  }
                >
                  <h3 className="text-xs font-semibold text-fg">{categories[kind]}s</h3>
                  {entries.length ? (
                    <ul className="mt-2 space-y-2">
                      {entries.map((entry) => (
                        <BriefItem key={entry.id} item={entry} note={note} edit={begin} />
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-subtle">None yet</p>
                  )}
                </section>
              ),
            )}
          </div>
          {note && !editing && meeting.annotations.length === 0 && (
            <p className="text-sm text-muted">
              Keep highlights, decisions and action items alongside your note.
            </p>
          )}
          {editing ? (
            <EditItem
              initial={editing}
              title={title}
              note={note}
              close={() => setEditing(undefined)}
            />
          ) : (
            <Button size="sm" onClick={() => begin()} className="mt-4" variant="outline">
              <Plus aria-hidden="true" className="size-4" />
              Add to brief
            </Button>
          )}
          <CopyComposer meeting={meeting} instruction={instruction} change={changeInstruction} />
        </div>
      </details>
    </section>
  );
}

function BriefItem({ item, note, edit }: { item: Entry; note: boolean; edit(entry: Entry): void }) {
  const upsert = useMinutes((s) => s.upsertAnnotation);
  const remove = useMinutes((s) => s.removeAnnotation);
  const { text, done, turnIds } = item;
  const dir = note ? "auto" : undefined;
  const first = turnIds[0];
  const action = "min-h-8 rounded-sm px-2 text-xs font-semibold underline underline-offset-4";
  const jump = () =>
    document
      .getElementById(`transcript-${first}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });

  return (
    <li className="border-t border-border pt-2 text-sm text-fg first:border-0 first:pt-0">
      {item.kind !== "action" ? (
        <p dir={dir}>{text}</p>
      ) : (
        <label
          className={
            note
              ? "flex min-h-8 cursor-pointer items-center gap-2"
              : "flex min-h-8 items-start gap-2"
          }
        >
          <input
            type="checkbox"
            aria-label={`${done ? "Reopen" : "Complete"} ${text}`}
            checked={done}
            onChange={(event) => upsert({ ...item, done: event.currentTarget.checked })}
            className={
              note
                ? "size-5 shrink-0 cursor-pointer accent-accent"
                : "mt-2 size-5 shrink-0 accent-live"
            }
          />
          <span dir={dir} className={done ? "text-muted line-through" : undefined}>
            {text}
          </span>
        </label>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        {first && (
          <button type="button" className={action} onClick={jump}>
            Jump
          </button>
        )}
        <button type="button" onClick={() => edit(item)} className={action}>
          Edit
        </button>
        <button
          type="button"
          className={action + " text-live"}
          onClick={() => {
            remove(item.id);
            toast.success(note ? "Brief item removed" : "Meeting Brief item removed");
          }}
        >
          Remove
        </button>
      </div>
    </li>
  );
}

type EditorProps = { initial: Edit; title: string; note: boolean; close(): void };

function EditItem({ initial, title, note, close }: EditorProps) {
  const save = useMinutes((s) => s.upsertAnnotation);
  const [text, typeText] = useState(initial.text);
  const [kind, choose] = useState(initial.kind);
  const prefix = useId();
  const field = "mt-3 block text-xs font-semibold text-muted";
  const links = initial.turnIds.length;
  return (
    <form
      className="mt-4 rounded-sm border border-border-strong bg-elevated p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!save({ ...initial, text, kind })) {
          toast.error("Add text before saving this Brief item");
          return;
        }
        close();
        toast.message(`${title} item updated`);
      }}
    >
      <p className="text-sm font-semibold text-fg">
        {initial.id ? `Edit ${title} item` : `Add to ${title}`}
      </p>
      <label className={field} htmlFor={prefix + "-type"}>
        Type
      </label>
      <Select
        id={prefix + "-type"}
        value={kind}
        onChange={(event) => choose(event.currentTarget.value as Entry["kind"])}
        className="mt-1 min-h-8 w-full rounded-sm border border-border bg-surface px-3 text-sm text-fg"
      >
        {kinds.map((value) => (
          <option key={value} value={value}>
            {categories[value]}
          </option>
        ))}
      </Select>
      <label className={field} htmlFor={prefix}>
        Text
      </label>
      <Textarea
        id={prefix}
        autoFocus
        required
        rows={4}
        dir={note ? "auto" : undefined}
        className="mt-1 min-h-24"
        value={text}
        onChange={(event) => typeText(event.currentTarget.value)}
      />
      {links > 0 && (
        <p className="mt-2 text-xs text-subtle">Linked to {count(links, "selected turn")}.</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" type="submit">
          Save
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const templates: Record<transcript.AiReadyTemplate, string> = {
  summary: "Factual summary",
  "decisions-actions": "Decisions and actions",
  process: "Process document",
  custom: "Custom instruction",
};

type ComposerProps = { meeting: Meeting; instruction: string; change(value: string): void };

function CopyComposer({ meeting, instruction, change }: ComposerProps) {
  const id = useId();
  const [choice, choose] = useState<transcript.AiReadyTemplate>("summary");
  const [output, preview] = useState("");
  const lacksText = meeting.captions.length === 0 && !meeting.meetingBrief.overview.trim();
  const custom = choice === "custom";
  const help = lacksText
    ? "Save some text in Overview to preview a copy. A title or Brief item alone isn’t included."
    : transcript.isManualNote(meeting)
      ? "The preview includes your title, creation date and saved overview. Separate Brief items stay out of the copy."
      : null;
  return (
    <>
      <details className="mt-4 rounded-sm border border-border px-3">
        <summary className="flex min-h-8 cursor-pointer items-center text-xs font-semibold text-fg">
          AI-ready copy · nothing is sent
        </summary>
        <div className="pb-3">
          <label className="block text-xs text-muted" htmlFor={id}>
            Template
          </label>
          <Select
            value={choice}
            className="mt-1"
            id={id}
            onChange={(event) => choose(event.currentTarget.value as transcript.AiReadyTemplate)}
          >
            {Object.entries(templates).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </Select>
          <div className={custom ? "mt-3 block text-xs text-muted" : "hidden"} hidden={!custom}>
            <label htmlFor={id + "-instruction"}>Custom instruction</label>
            <Textarea
              id={id + "-instruction"}
              value={instruction}
              maxLength={1000}
              rows={3}
              className="mt-1 min-h-20"
              onChange={(event) => change(event.currentTarget.value)}
            />
          </div>
          {instruction && (
            <Button size="sm" variant="ghost" className="mt-3" onClick={() => change("")}>
              Clear custom instruction
            </Button>
          )}
          {help && <p className="mt-3 text-xs text-muted">{help}</p>}
          <Button
            className="mt-3"
            size="sm"
            disabled={lacksText}
            onClick={() => preview(transcript.aiReadyTemplate(meeting, choice, instruction))}
          >
            Preview exact copy
          </Button>
        </div>
      </details>
      <Dialog
        open={!!output}
        onOpenChange={(open) => {
          if (!open) preview("");
        }}
      >
        <DialogContent className="w-[min(720px,calc(100vw-24px))]">
          <DialogTitle>Exact AI-ready copy</DialogTitle>
          <DialogDescription>
            Review this text before pasting it anywhere. Minutes sends nothing.
          </DialogDescription>
          <Textarea
            className="mt-4 min-h-72 font-mono text-xs"
            readOnly
            aria-label="AI-ready text preview"
            value={output}
            rows={16}
          />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              onClick={async () => {
                if (await copyText(output))
                  toast.success("Exact AI-ready text copied. Nothing was sent.");
                else toast.error("Copy failed");
              }}
            >
              <Copy aria-hidden="true" className="size-4" />
              Copy text
            </Button>
            <Button onClick={() => preview("")} variant="ghost">
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
