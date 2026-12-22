// Preserve the palette assignments used in saved transcripts. Keep the full
// utility names visible to Tailwind even when the theme is built offline.
const palette = [
  ["spk-0", "text-spk-0", "bg-spk-0"],
  ["spk-1", "text-spk-1", "bg-spk-1"],
  ["spk-2", "text-spk-2", "bg-spk-2"],
  ["spk-3", "text-spk-3", "bg-spk-3"],
  ["spk-4", "text-spk-4", "bg-spk-4"],
  ["spk-5", "text-spk-5", "bg-spk-5"],
] as const;

function swatch(label: string) {
  let key = 0;
  let offset = 0;
  while (offset < label.length) {
    key = (Math.imul(31, key) + label.charCodeAt(offset++)) | 0;
  }
  return palette[Math.abs(key) % palette.length]!;
}

export const speakerToken = (label: string) => swatch(label)[0];
export const speakerTextClass = (label: string) => swatch(label)[1];
export const speakerDotClass = (label: string) => swatch(label)[2];

export function initials(label: string) {
  const words = label.match(/\S+/gu);
  if (!words) return "?";
  const start = words[0]!;
  const end = words[words.length - 1]!;
  return (words.length > 1 ? start.charAt(0) + end.charAt(0) : start.substring(0, 2)).toUpperCase();
}
