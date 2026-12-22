import type { Attendee } from "./caption-types.ts";

export type DemoBeat = {
  delay: number;
  name: string;
  text: string;
  update?: boolean;
};

export const DEMO_TITLE = "Sample standup · fictional transcript";

export const DEMO_ATTENDEES: Attendee[] = [
  { name: "Bea Flores", role: "Shipping clerk" },
  { name: "Owen Bell", role: "Operations lead" },
  { name: "Nia Ward", role: "Packing lead" },
  { name: "Dara Park", role: "Dispatch coordinator" },
];

const [bea, owen, nia, dara] = DEMO_ATTENDEES.map(({ name }) => name);

export const DEMO_BEATS: DemoBeat[] = [
  { delay: 500, name: owen, text: "Any orders still waiting?" },
  { delay: 1600, name: bea, text: "Twelve" },
  { delay: 1400, name: bea, text: "Twelve need boxes.", update: true },
  { delay: 1500, name: nia, text: "We’re out of small ones." },
  { delay: 1700, name: dara, text: "Can we use medium boxes?" },
  { delay: 1500, name: owen, text: "What about postage?" },
  { delay: 1800, name: bea, text: "Same rate under five pounds." },
  { delay: 1600, name: nia, text: "Our heaviest weighs three." },
  { delay: 1200, name: dara, text: "Pickup’s at four." },
  { delay: 1700, name: owen, text: "Agreed. We’ll use medium boxes." },
  { delay: 1400, name: bea, text: "I’ll print the labels now." },
  { delay: 1500, name: dara, text: "I’ll confirm pickup by noon." },
  { delay: 900, name: owen, text: "Thanks, everyone." },
];
