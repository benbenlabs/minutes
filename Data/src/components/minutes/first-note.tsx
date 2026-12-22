import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NOTE_TEXT_LIMIT } from "@/lib/caption-types";
import {
  fileMatchesNote,
  nameFromLine,
  plainNoteName,
  readNoteCopy,
  textFileIssue,
  type NoteCopy,
} from "@/lib/note-file";
import { FindInNote } from "./find-in-note";
import { Utf8FileError } from "@/lib/read-utf8-file";

// Recovery is a manual copy/discard path with no vault or save action.
type FirstNoteProps = {
  body: string;
  onBack: () => void;
} & (
  | { recovery?: false; onChange: (text: string) => void; onSetup: () => void }
  | { recovery: true; onChange?: never; onSetup?: never }
);

type OpenState =
  | { phase: "reading" | "error" | "opened"; message: string }
  | { phase: "replace"; before: string; copy: NoteCopy };

function requestTextFile(body: string, name: string) {
  try {
    const bytes = new TextEncoder().encode(body);
    // Refuse any silent replacement, including a broken surrogate pair.
    if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== body)
      return "This text can’t be downloaded exactly. Check the characters and try again.";
    const link = document.createElement("a");
    if (!("download" in link)) return "This browser can’t download the file. Keep this tab open.";
    link.download = name;
    const url = URL.createObjectURL(new Blob([bytes], { type: "text/plain;charset=utf-8" }));
    try {
      link.href = url;
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
    return "";
  } catch {
    return "Couldn’t request the download. Keep this tab open and try again.";
  }
}

export function FirstNote({ body, onChange, onBack, onSetup, recovery }: FirstNoteProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController | null>(null);
  const [opening, setOpening] = useState<OpenState | null>(null);
  const replacement = opening?.phase === "replace" ? opening : null;
  const [discard, setDiscard] = useState(false);
  const deciding = discard || !!replacement;
  const [fileStatus, setFileStatus] = useState("");
  const [fileName, setFileName] = useState(plainNoteName);
  const [requested, setRequested] = useState(false);
  const check = useRef(0);
  function clearFile(name = plainNoteName) {
    check.current++;
    setFileStatus("");
    setRequested(false);
    setFileName(name);
  }
  async function verify(file: File) {
    const ticket = ++check.current;
    const current = () => ticket === check.current && field.current?.value === body;
    setFileStatus("Checking the selected file on this device…");
    try {
      const matches = await fileMatchesNote(file, body);
      if (current())
        setFileStatus(
          matches
            ? "Verified. The file matches this note exactly. Keep it private."
            : "This file differs from the note. Check the file you chose or download a new copy.",
        );
    } catch {
      if (current())
        setFileStatus("Couldn’t read the file. Keep this tab open and choose another copy.");
    }
  }
  const cancelOpen = useCallback(() => {
    reading.current?.abort();
    reading.current = null;
    setOpening(null);
  }, []);
  useLayoutEffect(() => {
    window.addEventListener("pagehide", cancelOpen);
    return () => {
      window.removeEventListener("pagehide", cancelOpen);
      reading.current?.abort();
    };
  }, [cancelOpen]);

  function applyCopy(copy: NoteCopy, before: string) {
    if (!onChange || field.current?.value !== before || body !== before) {
      setOpening({ phase: "error", message: "Your note changed. Choose the file again." });
      return;
    }
    clearFile();
    onChange(copy.text);
    setOpening({
      phase: "opened",
      message: copy.adjusted
        ? "Opened an unsaved copy with standard line breaks and no UTF-8 marker. Your file is unchanged."
        : "Opened an unsaved copy. Edits here won’t change your file.",
    });
  }
  async function openFile(file: File) {
    if (recovery || deciding || field.current?.value !== body) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setOpening({ phase: "reading", message: "Opening a copy on this device…" });
    try {
      const result = await readNoteCopy(file, controller.signal);
      if (controller.signal.aborted) return;
      if ("error" in result) setOpening({ phase: "error", message: result.error });
      else if (body && result.text !== body) {
        clearFile();
        setOpening({ phase: "replace", before: body, copy: result });
      } else applyCopy(result, body);
    } catch (error) {
      if (!controller.signal.aborted)
        setOpening({
          phase: "error",
          message:
            error instanceof Utf8FileError
              ? "This file isn’t valid UTF-8. Choose a UTF-8 text file."
              : "Couldn’t read the file. Try again or choose another copy.",
        });
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }
  const overLimit = !recovery && body.length > NOTE_TEXT_LIMIT;
  const fileIssue = recovery || deciding || overLimit ? "" : textFileIssue(body);
  useLayoutEffect(() => {
    if (deciding) keep.current?.focus();
    else field.current?.focus();
  }, [deciding]);
  useLayoutEffect(() => {
    const editor = field.current;
    if (editor && opening?.phase === "opened") {
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    }
  }, [opening]);

  const back = () => {
    cancelOpen();
    clearFile();
    if (body) setDiscard(true);
    else onBack();
  };
  const keepEditing = () => {
    cancelOpen();
    setDiscard(false);
    field.current?.focus();
  };
  return (
    <section
      aria-labelledby="first-note-heading"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.repeat) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (deciding || opening?.phase === "reading") keepEditing();
          else back();
        } else if (
          event.target === field.current &&
          !recovery &&
          !deciding &&
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          onSetup();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h1 id="first-note-heading" className="font-display text-2xl leading-8">
          <label htmlFor="first-note">{recovery ? "Your unsaved note" : "Your note"}</label>
        </h1>
        {!recovery && !deciding && (
          <>
            <input
              ref={picker}
              id="first-note-open"
              hidden
              type="file"
              accept=".txt,text/plain"
              aria-label="Open a text file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void openFile(file);
                else cancelOpen();
              }}
            />
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 px-2 text-sm text-accent-text"
              aria-describedby="first-note-open-help"
              onClick={() => {
                if (opening?.phase === "reading") return keepEditing();
                cancelOpen();
                try {
                  picker.current?.click();
                } catch {
                  setOpening({ phase: "error", message: "Couldn’t choose a file. Try again." });
                }
              }}
            >
              {opening?.phase === "reading" ? "Cancel opening" : "Open .txt"}
            </Button>
            <span id="first-note-open-help" className="sr-only">
              Open a copy in this tab. No upload. Your file stays unchanged.
            </span>
          </>
        )}
        {!recovery && !deciding && opening?.phase !== "reading" && (
          <FindInNote text={body} editorId="first-note" />
        )}
      </div>
      <p id="first-note-hint" className="mt-2 text-sm text-muted">
        {recovery
          ? "The vault changed or couldn’t open your note. This text exists only in this tab. Copy it somewhere private before discarding it to continue."
          : "Unsaved. Download a copy or set up a vault before closing or reloading."}
      </p>
      {!recovery && (
        <p id="first-note-open-status" role="status" className="mt-2 text-sm text-muted empty:mt-0">
          {opening && opening.phase !== "replace" ? opening.message : ""}
        </p>
      )}
      <Textarea
        ref={field}
        id="first-note"
        rows={7}
        dir="auto"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        readOnly={deciding || recovery}
        aria-describedby={overLimit ? "first-note-hint first-note-limit" : "first-note-hint"}
        placeholder="What do you want to remember?"
        value={body}
        onChange={(event) => {
          cancelOpen();
          clearFile();
          onChange?.(event.target.value);
        }}
        className="mt-3 block min-h-36 p-3 text-base leading-6 sm:min-h-64"
      />
      {overLimit ? (
        <p id="first-note-limit" role="alert" className="mt-2 text-sm text-warning">
          Shorten to {NOTE_TEXT_LIMIT.toLocaleString()} characters before saving.
        </p>
      ) : null}
      {deciding ? (
        <>
          {replacement && (
            <div className="mt-4 rounded-lg border border-border-subtle p-3 text-sm">
              <p id="first-note-incoming-label" className="mb-1 font-semibold">
                Incoming text · {replacement.copy.text.length.toLocaleString()} characters
              </p>
              <div
                id="first-note-incoming"
                role="region"
                tabIndex={0}
                aria-labelledby="first-note-incoming-label"
                dir="auto"
                className="max-h-28 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {replacement.copy.text}
              </div>
            </div>
          )}
          <p id="discard-first-note" role="alert" className="mt-4 text-sm font-semibold">
            {replacement
              ? "Replace your unsaved note? You’ll lose the current text."
              : "Discard this unsaved note?"}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button ref={keep} aria-describedby="discard-first-note" onClick={keepEditing}>
              {recovery ? "Keep note" : "Keep editing"}
            </Button>
            <Button
              variant="outline"
              aria-describedby="discard-first-note"
              onClick={() => {
                if (replacement) applyCopy(replacement.copy, replacement.before);
                else onBack();
              }}
            >
              {replacement ? "Replace note" : "Discard"}
            </Button>
          </div>
        </>
      ) : recovery ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            onClick={() => {
              field.current?.focus();
              field.current?.select();
            }}
          >
            Select text
          </Button>
          <Button variant="outline" onClick={back}>
            Discard note
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap justify-between gap-2">
            <Button variant="ghost" className="px-2 text-sm" onClick={back}>
              Back to examples
            </Button>
            <Button
              className="px-3 text-sm"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              onClick={onSetup}
            >
              Set up to save
            </Button>
          </div>
          <details
            className="mt-3 border-t border-border-subtle text-sm"
            onToggle={(event) => {
              if (!event.currentTarget.open) clearFile();
            }}
          >
            <summary className="min-h-11 cursor-pointer rounded-sm py-3 font-semibold text-accent-text">
              Keep a text file
            </summary>
            <p id="first-note-file-warning" className="text-warning">
              No setup needed. <strong>This file is unencrypted.</strong> Anyone with it can read
              your note. Later edits won’t update the file.
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2">
              <bdi
                id="first-note-filename"
                className="min-w-0 font-semibold [overflow-wrap:anywhere]"
              >
                {fileName}
              </bdi>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 px-2 text-sm"
                aria-describedby="first-note-filename"
                disabled={overLimit || !!fileIssue}
                onClick={() => {
                  if (overLimit || fileIssue || field.current?.value !== body) return;
                  if (fileName !== plainNoteName) {
                    clearFile();
                    return;
                  }
                  const suggested = nameFromLine(body);
                  if (!suggested || suggested === plainNoteName) {
                    setFileStatus(
                      "The first line gives no new file name. You can use the default.",
                    );
                    return;
                  }
                  clearFile(suggested);
                }}
              >
                {fileName === plainNoteName ? "Use first line" : "Use default name"}
              </Button>
            </div>
            <Button
              type="button"
              variant="outline"
              className="mt-2 min-h-11 px-3 text-sm"
              aria-describedby={
                overLimit
                  ? "first-note-filename first-note-file-warning first-note-limit"
                  : "first-note-filename first-note-file-warning first-note-file-status"
              }
              disabled={overLimit || !!fileIssue}
              onClick={(event) => {
                if (overLimit || fileIssue || !event.currentTarget.closest("details")?.open) return;
                if (field.current?.value !== body) {
                  setFileStatus("Your note changed. Check the text and try again.");
                  return;
                }
                check.current++;
                const error = requestTextFile(body, fileName);
                setRequested(!error);
                setFileStatus(
                  error ||
                    "Download requested. Check " +
                      fileName +
                      " in Downloads before closing this tab.",
                );
              }}
            >
              Download unencrypted .txt
            </Button>
            <p
              id="first-note-file-status"
              role="status"
              className="mt-2 text-muted empty:mt-0 [overflow-wrap:anywhere]"
            >
              {fileIssue || fileStatus}
            </p>
            {requested && (
              <div className="mt-2">
                <label htmlFor="first-note-check" className="font-semibold">
                  Check saved file (optional)
                </label>
                <input
                  type="file"
                  accept=".txt,text/plain"
                  id="first-note-check"
                  aria-describedby="first-note-check-help first-note-file-status"
                  className="mt-1 block min-h-11 w-full min-w-0 rounded-sm border border-border-strong bg-bg px-2 py-2 text-sm text-fg"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (
                      file &&
                      requested &&
                      event.currentTarget.closest("details")?.open &&
                      field.current?.value === body
                    )
                      void verify(file);
                  }}
                />
                <p id="first-note-check-help" className="mt-1 text-muted">
                  Select the downloaded text file to compare it here. No upload.
                </p>
              </div>
            )}
          </details>
        </>
      )}
    </section>
  );
}
