import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import vm from "node:vm";
import { format } from "prettier";

const root = resolve(import.meta.dirname, "..");
const source = await readFile(resolve(root, "theme.js"), "utf8");
const context = {};
vm.runInNewContext(source, context);
const theme = context.MinutesTheme;
const hash = createHash("sha256").update(source).digest("hex");
const license = source.match(/^\/\*![\s\S]*?\*\//)?.[0];
if (!license) throw new Error("Theme attribution/license is missing");
const header = `${license}\n/* Generated from root theme.js; do not hand edit. Source SHA-256: ${hash} */\n`;
const css = await format(header + theme.css("root"), { parser: "css" });
const adapter = await format(
  `${header}
export type Appearance = "light" | "dark" | "system";
export const THEME_PALETTES = ${JSON.stringify({ light: theme.light, dark: theme.dark })} as const;
export const THEME_FONT = ${JSON.stringify(theme.font)};
export const THEME_SCALE = ${JSON.stringify(theme.scale)} as const;
export function normalizeAppearance(value: unknown): Appearance {
  return value === "light" || value === "dark" ? value : "system";
}
`,
  { parser: "typescript", printWidth: 96 },
);
for (const [path, value] of [
  ["theme.css", css],
  ["Data/src/theme.generated.css", css],
  ["Data/src/lib/theme.generated.ts", adapter],
]) {
  const target = resolve(root, path);
  if (process.argv.includes("--check")) {
    if ((await readFile(target, "utf8").catch(() => "")) !== value)
      throw new Error(
        `Stale theme artifact: ${path}. Run node scripts/generate-theme.mjs.`,
      );
  } else await writeFile(target, value);
}
