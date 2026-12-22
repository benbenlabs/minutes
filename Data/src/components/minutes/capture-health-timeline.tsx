import { useState, useEffect } from "react";
import {
  type TranscriptDocumentV2,
  type CaptureHealthState,
  formatClock,
} from "@/lib/caption-types";

type HealthProps = { document: TranscriptDocumentV2 };
const warning = "border-warning bg-elevated";
const neutral = "border-border-strong bg-elevated";
const indicators = {
  waiting: { text: "Waiting for captions", color: neutral },
  "captions-active": { text: "Captions observed", color: "border-ok bg-ok" },
  "captions-off": { text: "Captions off", color: warning },
  "selector-warning": { text: "Captions not found", color: warning },
  "meeting-unavailable": { text: "Meeting unavailable", color: warning },
  paused: { text: "Capture paused", color: warning },
  ended: { text: "Capture ended", color: neutral },
  "storage-error": { text: "Save failed", color: warning },
} satisfies Record<CaptureHealthState, { text: string; color: string }>;

function interval(start: number, stop: number) {
  const length = Math.max(0, stop - start);
  return `${formatClock(start)}–${formatClock(start + length)} · ${formatClock(length)}`;
}

// Only the unfinished interval needs a running clock.
function LiveInterval({ origin, start }: { origin: number; start: number }) {
  const [time, tick] = useState(Date.now);
  useEffect(() => {
    const handle = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, []);
  return <>{interval(start, time - origin)}</>;
}

export function CaptureHealthTimeline({ document: meeting }: HealthProps) {
  const [expanded, expand] = useState(false);
  const history = meeting.captureHealth.timeline;
  const total = history.length;
  if (!total) return null;

  const origin = meeting.startedAt;
  const lastUpdate =
    meeting.captureStatus === "ended" ? (meeting.endedAt ?? meeting.updatedAt) : meeting.updatedAt;
  const offsets = history.map(({ at }) => Math.max(0, (Number(at) || 0) - origin));

  return (
    <details
      className="mx-4 mt-3 rounded-sm border border-border bg-elevated px-3 text-xs sm:mx-8"
      onToggle={({ currentTarget }) => expand(currentTarget.open)}
    >
      <summary className="flex min-h-8 cursor-pointer items-center justify-between gap-3 font-semibold">
        <span>Capture timeline</span>
        <span className="text-subtle">
          {total} {total === 1 ? "change" : "changes"}
        </span>
      </summary>
      <p className="pb-2 text-subtle">
        This timeline shows caption availability and saving. It contains no meeting speech.
      </p>
      <ol aria-label="Capture health events" className="pb-3">
        {history.map(({ id, state }, index) => {
          const { text, color } = indicators[state];
          const last = index + 1 === total;
          const start = offsets[index];
          const live = last && expanded && meeting.captureStatus === "capturing";
          const stop = offsets[index + 1] ?? lastUpdate - origin;
          return (
            <li
              key={id}
              aria-current={last || undefined}
              className="relative flex min-h-8 gap-2.5 py-1.5"
            >
              <span
                aria-hidden="true"
                className={`relative z-10 mt-1 size-3 shrink-0 rounded-full border-2 ${color}`}
              />
              {!last && (
                <span
                  aria-hidden="true"
                  className="absolute top-5 -bottom-2 left-[5px] w-0.5 bg-border-strong"
                />
              )}
              <div>
                <strong className="font-semibold text-fg">{text}</strong>
                <div className="font-mono text-subtle tabular-nums">
                  {state === "ended" ? (
                    `At ${formatClock(start)}`
                  ) : live ? (
                    <LiveInterval start={start} origin={origin} />
                  ) : (
                    interval(start, stop)
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
