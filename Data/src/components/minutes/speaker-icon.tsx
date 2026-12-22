import { createElement } from "react";
import type { SpeakerKind } from "@/lib/caption-types";
import { SPEAKER_ICONS } from "@/lib/speaker-icons.generated";

/** Decorative: the adjacent name/source text carries the accessible meaning. */
export function SpeakerIcon({ kind }: { kind?: SpeakerKind }) {
  const icon =
    kind && Object.hasOwn(SPEAKER_ICONS, kind) ? SPEAKER_ICONS[kind] : SPEAKER_ICONS.unknown;
  return (
    <svg
      data-speaker-icon={icon.name}
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {icon.nodes.map(([tag, attributes], index) =>
        createElement(tag, { ...attributes, key: index }),
      )}
    </svg>
  );
}
