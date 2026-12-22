import { useState, useSyncExternalStore, type RefObject } from "react";
import {
  ArrowRight,
  LockKeyhole,
  BookOpen,
  BriefcaseBusiness,
  SquarePen,
  Heart,
  Quote,
} from "lucide-react";
import { Button } from "@/components/ui/button";

// Public, fictional examples only. This panel has no access to either vault.
const examples = [
  {
    label: "Work",
    icon: BriefcaseBusiness,
    title: "Design review",
    speaker: "Sam",
    section: "Decision",
    line: "Use the new wordmark on the home page.",
    task: "Sam · Send two color options by Friday.",
    quote:
      "We agreed on the new wordmark for the home page. I'll send two color options by Friday.",
  },
  {
    label: "Study",
    icon: BookOpen,
    title: "Photography class",
    speaker: "Alex",
    section: "Key idea",
    line: "A slower shutter speed lets in more light.",
    task: "Try a long exposure with a tripod.",
    quote:
      "A slow shutter lets in more light. For practice, bring a tripod and try a long exposure.",
  },
  {
    label: "Personal",
    icon: Heart,
    title: "Neighborhood garden",
    speaker: "Mina",
    section: "Our plan",
    line: "Start with herbs by the kitchen window.",
    task: "Mina · Bring basil seeds on Saturday.",
    quote:
      "We agreed to start with herbs by the kitchen window. I'll bring basil seeds on Saturday.",
  },
];

// Keep keyboard and reading order aligned with the primary action on both
// layouts, even in a narrow desktop window. Both paths are always available.
const compactWidth = "(max-width: 639px)";
function watchWidth(notify: () => void) {
  const query = window.matchMedia(compactWidth);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
const smallScreen = () => window.matchMedia(compactWidth).matches;

export function ExtensionIntro({
  reviewButton,
  noteButton,
  onReview,
  onNote,
}: {
  reviewButton: RefObject<HTMLButtonElement | null>;
  noteButton: RefObject<HTMLButtonElement | null>;
  onReview: () => void;
  onNote: () => void;
}) {
  const [selection, setSelection] = useState(0);
  const example = examples[selection];
  const compact = useSyncExternalStore(watchWidth, smallScreen, () => false);
  const link =
    "inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-accent-text underline-offset-4 hover:underline sm:text-base";
  const installation = (
    <div
      key="desktop"
      className="mt-5 max-w-md max-sm:border-t max-sm:border-border-subtle max-sm:pt-3"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button
          asChild
          variant={compact ? "ghost" : "default"}
          className={
            compact
              ? "justify-start px-0 text-sm text-accent-text hover:underline underline-offset-4"
              : undefined
          }
        >
          <a href="/download/">
            Chrome setup
            <ArrowRight className="size-4" aria-hidden="true" />
          </a>
        </Button>
        <a
          href="/guide/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-10 items-center text-sm font-semibold text-accent-text underline-offset-4 hover:underline"
        >
          Illustrated guide<span className="sr-only"> (new tab)</span>
        </a>
      </div>
      <p className="mt-1 flex items-start gap-2 text-sm text-muted sm:mt-2">
        <LockKeyhole className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        Try the extension in a separate Chrome profile with fictional examples.
      </p>
    </div>
  );
  const web = (
    <div key="web" className="mt-5 max-w-md sm:border-t sm:border-border-subtle sm:pt-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button
          ref={noteButton}
          type="button"
          onClick={onNote}
          variant={compact ? "default" : "ghost"}
          className={compact ? "px-3 text-sm" : link + " px-0"}
        >
          <SquarePen className="size-4" aria-hidden="true" />
          Write a note
        </Button>
        <button ref={reviewButton} type="button" onClick={onReview} className={link}>
          Review a file here
          <ArrowRight className="size-4" aria-hidden="true" />
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">
        Start typing right away or open Minutes JSON or Markdown. This browser’s vault is separate
        from the extension.
      </p>
    </div>
  );
  return (
    <section
      aria-labelledby="extension-heading"
      className="mx-auto grid max-w-xl gap-6 lg:max-w-none lg:grid-cols-[1fr_0.97fr] lg:items-center lg:gap-x-16 lg:gap-y-12 lg:pt-[clamp(1rem,5vh,4rem)]"
    >
      <div className="min-w-0">
        <h1
          id="extension-heading"
          className="text-[32px] font-semibold leading-[1.12] tracking-tight sm:text-[42px] lg:text-[52px]"
        >
          Notes that fit <span className="block text-accent-text">your day.</span>
        </h1>
        <p className="mt-3 max-w-md text-base leading-6 text-muted lg:mt-5 lg:text-lg lg:leading-7">
          Write in your own format. Turn a conversation into next steps you can trace back to the
          original words.
        </p>
        {compact ? [web, installation] : [installation, web]}
      </div>
      <div className="min-w-0 rounded-lg border border-border-subtle bg-surface shadow-8">
        <div
          role="group"
          aria-label="Example notes"
          className="flex gap-1 border-b border-border-subtle p-2"
        >
          {examples.map(({ label, icon: Icon }, index) => (
            <button
              key={label}
              type="button"
              aria-pressed={index === selection}
              aria-controls="note-example"
              className="inline-flex min-h-9 flex-1 items-center justify-center gap-2 rounded-sm px-1 text-sm font-semibold text-muted hover:bg-subtle-hover aria-pressed:bg-accent-soft aria-pressed:text-accent-text"
              onClick={() => setSelection(index)}
            >
              <Icon className="hidden size-4 min-[400px]:block" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <div id="note-example" className="p-4 sm:p-6 lg:p-7">
          <div aria-live="polite" aria-atomic="true">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <h2 dir="auto" className="text-xl font-semibold">
                {example.title}
              </h2>
              <span className="text-xs text-muted">Example</span>
            </div>
            <p className="mt-5 font-semibold text-accent-text">{example.section}</p>
            <p className="mt-1 text-muted">{example.line}</p>
          </div>
          <label
            key={"task-" + selection}
            className="mt-3 flex min-h-10 cursor-pointer items-start gap-2 py-2"
          >
            <input
              type="checkbox"
              value=""
              className="peer mt-0.5 size-4 shrink-0 cursor-pointer accent-accent-text"
            />
            <span className="peer-checked:text-muted peer-checked:line-through">
              <span className="sr-only">Example task. </span>
              {example.task}
            </span>
          </label>
          <details key={selection} className="mt-3 border-t border-border-subtle pt-2">
            <summary className="min-h-8 cursor-pointer py-1.5 font-semibold text-accent-text">
              Show original words
            </summary>
            <blockquote className="mt-1 flex gap-2 rounded-sm bg-elevated p-3 text-sm text-muted">
              <Quote className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>
                <strong className="mb-1 block text-fg">{example.speaker}</strong>
                {example.quote}
              </span>
            </blockquote>
          </details>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border-subtle pt-3 text-sm text-muted lg:col-span-2">
        <details className="min-w-0 flex-1 basis-36">
          <summary className="min-h-9 cursor-pointer py-2 font-semibold">
            What stays private?
          </summary>
          <p className="max-w-xl pb-2">
            Notes and local review are free without an account or subscription. Ticks reset when you
            switch examples. This website and the extension encrypt saved notes separately. They
            don’t sync. Optional AI in the extension sends approved content to your provider and may
            cost money. Keep exported files and recovery keys private.
          </p>
        </details>
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-9 content-center underline underline-offset-4"
        >
          Privacy<span className="sr-only"> (new tab)</span>
        </a>
        <a
          href="/support"
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-9 content-center underline underline-offset-4"
        >
          Help<span className="sr-only"> (new tab)</span>
        </a>
        <a href="/overview/" className="min-h-9 content-center underline underline-offset-4">
          About Minutes
        </a>
        <a href="/licenses/" className="min-h-9 content-center underline underline-offset-4">
          Licenses
        </a>
        <a
          href="https://github.com/benbenlabs/minutes"
          className="min-h-9 content-center underline underline-offset-4"
        >
          GitHub
        </a>
        <a
          href="https://benbenlabs.com/"
          className="min-h-9 content-center underline underline-offset-4"
        >
          Benben Labs
        </a>
      </div>
    </section>
  );
}
