import type { ErrorComponentProps } from "@tanstack/react-router";

// Do not render exception text that could include a file name or review data.
export function AppErrorComponent({ reset }: ErrorComponentProps) {
  return (
    <main className="mx-auto max-w-xl px-5 py-16 text-fg">
      <h1 className="text-2xl font-semibold">Minutes could not open this view</h1>
      <p className="my-4 text-base text-muted">
        Keep this tab open if you have unsaved work. You can retry here or read the recovery
        instructions in another tab. Keep your browser data and any original files.
      </p>
      <button
        type="button"
        className="mr-5 rounded-sm bg-accent px-4 py-2 font-semibold text-accent-fg hover:bg-accent-hover"
        onClick={reset}
      >
        Retry
      </button>
      <a className="text-accent-text underline" href="/support" target="_blank" rel="noopener noreferrer">
        Recovery help
      </a>
    </main>
  );
}
