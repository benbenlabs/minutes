import { useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronUp, ChevronDown, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NOTE_TEXT_LIMIT } from "@/lib/caption-types";
import { findNoteText, noteMatchContext } from "@/lib/note-file";

// Selecting text in a textarea can leave the viewport at the old caret.
// Measure the match once on an explicit jump, using the field's actual wrap
// width (excluding the scrollbar). Keep the copy out of page text, form
// controls, and the accessibility tree. Never rewrite the value or undo stack.
function revealMatch(editor: HTMLTextAreaElement, start: number, end: number) {
  if (editor.scrollHeight <= editor.clientHeight) return;
  const host = document.createElement("div");
  host.inert = true;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;inset:0 auto auto 0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
  const mirror = document.createElement("div");
  host.attachShadow({ mode: "closed" }).append(mirror);
  const css = getComputedStyle(editor);
  for (const property of [
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "font-stretch",
    "letter-spacing",
    "line-height",
    "word-spacing",
    "tab-size",
    "white-space",
    "overflow-wrap",
    "word-break",
    "direction",
    "unicode-bidi",
    "text-indent",
    "text-transform",
    "padding-left",
    "padding-right",
    "padding-top",
  ]) {
    mirror.style.setProperty(property, css.getPropertyValue(property));
  }
  mirror.style.boxSizing = "border-box";
  mirror.style.width = editor.clientWidth + "px";
  const value = document.createTextNode(editor.value);
  mirror.append(value);
  document.body.append(host);
  try {
    const range = document.createRange();
    range.setStart(value, start);
    range.setEnd(value, end);
    const rect = range.getClientRects()[0];
    if (rect) {
      editor.scrollTop =
        rect.top - mirror.getBoundingClientRect().top + (rect.height - editor.clientHeight) / 2;
    }
  } finally {
    host.remove();
  }
}

// The browser's Find feature may not expose matches inside an editable field.
// Search the current text only while requested. Nothing enters the file,
// history, draft controller, URL, or transcript search.
export function FindInNote({ text, editorId }: { text: string; editorId: string }) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState<{ body: string; query: string; index: number } | null>(null);
  const query = search?.query || "";
  const hits = useMemo(() => (query ? findNoteText(text, query) : []), [query, text]);
  if (search && search.body !== text) {
    // The text can be replaced by a file, or the writer may resume editing.
    setSearch(null);
  }
  if (!text || text.length > NOTE_TEXT_LIMIT) return null;
  const active = search && search.body === text ? search : null;
  const hit = active && hits[active.index];
  const context = hit ? noteMatchContext(text, hit) : null;
  function close() {
    setSearch(null);
    toggle.current?.focus({ preventScroll: true });
  }
  function move(delta: number) {
    setSearch((current) =>
      current && hits.length > 1
        ? { ...current, index: (current.index + hits.length + delta) % hits.length }
        : current,
    );
  }
  function locate() {
    const editor = document.getElementById(editorId);
    if (!hit || !(editor instanceof HTMLTextAreaElement) || editor.value !== text) return;
    flushSync(() => setSearch(null));
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(hit.start, hit.end);
    revealMatch(editor, hit.start, hit.end);
    editor.scrollIntoView({ block: "center", behavior: "instant" });
  }
  return (
    <>
      <Button
        ref={toggle}
        type="button"
        variant="ghost"
        className="min-h-11 gap-1.5 px-2 text-sm text-accent-text"
        aria-expanded={!!active}
        aria-label={active ? "Close note search" : "Find in note"}
        aria-controls={active ? id : undefined}
        onClick={() => (active ? close() : setSearch({ body: text, query: "", index: 0 }))}
      >
        {active ? (
          <X className="size-4" aria-hidden="true" />
        ) : (
          <Search className="size-4" aria-hidden="true" />
        )}
        {active ? "Close" : "Find"}
      </Button>
      {active && (
        <div
          role="search"
          id={id}
          aria-label="Find in note"
          className="order-last mt-1 min-w-0 basis-full rounded-md border border-border bg-elevated p-2 text-sm"
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            }
          }}
        >
          <div className="flex items-center gap-1">
            <Input
              type="search"
              aria-label="Words to find"
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              autoCapitalize="none"
              dir="auto"
              enterKeyHint="search"
              value={active.query}
              placeholder="Find a word or phrase"
              maxLength={128}
              className="h-11 min-w-0 flex-1 text-base"
              onChange={(event) => setSearch({ body: text, query: event.target.value, index: 0 })}
            />
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-11"
              aria-label="Previous note match"
              title="Previous match (Shift+Enter)"
              disabled={hits.length < 2}
              onClick={() => move(-1)}
            >
              <ChevronUp aria-hidden="true" className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-11"
              aria-label="Next note match"
              title="Next match (Enter)"
              disabled={hits.length < 2}
              onClick={() => move(1)}
            >
              <ChevronDown aria-hidden="true" className="size-4" />
            </Button>
          </div>
          <div role="status" aria-atomic="true">
            {context && hit ? (
              <>
                <p className="mt-2 font-semibold text-accent-text">
                  {active.index + 1} of {hits.length} · Line {context.line}
                </p>
                <p className="mt-1 [overflow-wrap:anywhere] text-base" dir="auto">
                  {context.before}
                  <mark className="rounded-sm bg-accent text-accent-fg">
                    {text.slice(hit.start, hit.end)}
                  </mark>
                  {context.after}
                </p>
              </>
            ) : active.query.trim() ? (
              <p className="mt-2 text-muted">No matches in this note.</p>
            ) : null}
          </div>
          {hit && (
            <Button
              type="button"
              variant="ghost"
              className="mt-1 min-h-11 px-2 text-sm text-accent-text"
              onClick={locate}
            >
              Select in note
            </Button>
          )}
        </div>
      )}
    </>
  );
}
