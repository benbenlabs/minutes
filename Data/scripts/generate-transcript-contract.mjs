import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Script, createContext } from "node:vm";

const repository = new URL("../../", import.meta.url);
const library = new URL("../src/lib/", import.meta.url);
const pretty = (data) => JSON.stringify(data, null, 2);

async function readText(path) {
  return (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
}

async function extension(file, name) {
  const text = await readText(new URL(file, repository));
  const env = createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
  });
  new Script(text, { filename: file }).runInContext(env, { timeout: 1000 });
  if (!env[name]) throw new Error(`${file} did not publish ${name}`);
  const hash = createHash("sha256").update(text).digest("hex");
  return { text, api: env[name], stamp: `/* canonical-sha256: ${hash} */` };
}

// Split delimiters only at the current nesting level. A timeline is an
// array of records within another record, with commas at both levels.
function splitFields(record) {
  const fields = new Map();
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= record.length; i++) {
    const ch = record[i];
    if (ch === "{" || ch === "<") depth++;
    if (ch === "}" || ch === ">") depth--;
    if (depth || (ch !== "," && i < record.length)) continue;
    const field = record.slice(start, i).trim();
    const split = field.indexOf(":");
    if (split < 1) throw new Error("Malformed inline record: " + field);
    fields.set(field.slice(0, split), field.slice(split + 1));
    start = i + 1;
  }
  if (depth) throw new Error("Unbalanced inline record: " + record);
  return fields;
}

function sessionSchema(source) {
  const aliases = new Map();
  const entities = new Map();
  for (const [comment] of source.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    const type = /@typedef\s+\{([^}\n]+)\}\s+(\w+)/.exec(comment);
    if (!type) continue;
    const [, definition, name] = type;
    if (definition !== "object") {
      aliases.set(name, definition.split("|").join(" | "));
      continue;
    }
    const fields = new Map();
    for (const line of comment.split("\n")) {
      const property = /@property\s+\{(.*)\}\s+(\w+)/.exec(line);
      if (property) fields.set(property[2], property[1]);
    }
    entities.set(name, fields);
  }
  function required(table, name) {
    if (!table.has(name)) throw new Error("Missing session declaration for " + name);
    return table.get(name);
  }
  return {
    alias: (name) => required(aliases, name),
    record: (name) => required(entities, name),
  };
}

function inline(type) {
  const spaces = { "|": " | ", ":": ": ", ",": "; ", "{": "{ ", "}": " }" };
  return type.replace(/[|:,{}]/g, (symbol) => spaces[symbol]);
}

function renderRecord(fields, indent = "") {
  const rows = ["{"];
  for (const [key, raw] of fields) {
    const optional = raw.endsWith("=");
    const type = optional ? raw.slice(0, -1) : raw;
    const expand = key === "recoverySnapshots" || key === "provenance";
    const value = expand
      ? type.replace(/\{(.+)\}/, (_, inner) => renderRecord(splitFields(inner), indent + "  "))
      : inline(type);
    rows.push(`${indent}  ${key}${optional ? "?" : ""}: ${value};`);
  }
  return rows.concat(indent + "}").join("\n");
}

function documentDeclarations(schema) {
  const definitions = [];
  function declare(name, fields) {
    definitions.push(`export type ${name} = ${renderRecord(fields)};`);
  }
  declare("Speaker", schema.record("Speaker"));
  declare("CaptionTurn", schema.record("CaptionTurn"));
  const document = new Map(schema.record("TranscriptDocumentV2"));
  for (const [key, name] of [
    ["captureHealth", "CaptureHealth"],
    ["annotations", "TranscriptAnnotation"],
    ["corrections", "TranscriptCorrection"],
    ["glossary", "GlossaryEntry"],
  ]) {
    const body = /^(Array<)?\{(.+)\}>?$/.exec(document.get(key));
    if (!body) throw new Error(`Expected an inline record for ${key}`);
    declare(name, splitFields(body[2]));
    document.set(key, name + (body[1] ? "[]" : ""));
  }
  // Preserve the established public declaration order of extension fields.
  for (const key of [
    "captionDelivery",
    "recoverySnapshots",
    "provenance",
    "speakers",
    "captions",
  ]) {
    const value = document.get(key);
    document.delete(key);
    document.set(key, value);
  }
  declare("TranscriptDocumentV2", document);
  return definitions.join("\n\n");
}

function delivery(fn, many = false) {
  const pick = 'Pick<TranscriptDocumentV2, "captionDelivery">';
  const type = many ? `Array<${pick}>` : pick;
  const source = Function.prototype.toString.call(fn);
  const signature = /^function (\w+)\((\w+)\)/.exec(source);
  if (!signature || signature[1] !== fn.name) throw new Error("Unknown delivery helper signature");
  const body = source
    .slice(signature[0].length)
    .replace(
      ".filter(Boolean)",
      '.filter((entry): entry is NonNullable<TranscriptDocumentV2["captionDelivery"]> => Boolean(entry))',
    );
  return `export const ${fn.name} = function ${fn.name}(${signature[2]}: ${type})${body};`;
}

function contract(session, version, header) {
  const schema = sessionSchema(session.text);
  const api = session.api;
  const constants = {
    TRANSCRIPT_SCHEMA_VERSION: api.SCHEMA_VERSION,
    MINUTES_EXTENSION_VERSION: version,
    MINUTES_PROTOCOL_VERSION: api.PROTOCOL_VERSION,
    CAPTION_CHUNK_SIZE: api.CAPTION_CHUNK_SIZE,
  };
  const lines = [header, ""];
  for (const [key, value] of Object.entries(constants))
    lines.push(`export const ${key} = ${pretty(value)} as const;`);
  lines.push("");
  for (const name of ["CaptureStatus", "SaveStatus"])
    lines.push(`export type ${name} = ${schema.alias(name)};`);
  lines.push(
    `export const SPEAKER_KIND_LABELS = ${pretty(api.SPEAKER_KIND_LABELS)} as const;`,
    "export type SpeakerKind = keyof typeof SPEAKER_KIND_LABELS;",
    "export const SPEAKER_KINDS = Object.keys(SPEAKER_KIND_LABELS) as SpeakerKind[];",
  );
  for (const [key, values] of [
    ["CaptureHealthState", api.HEALTH_STATES],
    ["AnnotationKind", api.ANNOTATION_KINDS],
  ]) {
    lines.push(`export type ${key} =`);
    lines.push(values.map((item) => "  | " + pretty(item)).join("\n") + ";");
  }
  lines.push("", documentDeclarations(schema), "");
  const checks = [
    "candidate.schemaVersion === TRANSCRIPT_SCHEMA_VERSION",
    'typeof candidate.id === "string"',
    'typeof candidate.title === "string"',
    "Array.isArray(candidate.speakers)",
    "Array.isArray(candidate.captions)",
  ];
  lines.push(
    "export function isTranscriptDocumentV2(value: unknown): value is TranscriptDocumentV2 {",
    '  if (!value || typeof value !== "object") return false;',
    "  const candidate = value as Partial<TranscriptDocumentV2>;",
    "  return (",
    "    " + checks.join(" &&\n    "),
    "  );",
    "}",
    "",
    delivery(api.captionDeliveryWarning),
    delivery(api.combinedCaptionDelivery, true),
    "",
  );
  return lines.join("\n");
}

function iconModule(icons) {
  const license = /^\/\*![\s\S]*?\*\//.exec(icons.text)?.[0];
  if (!license) throw new Error("Missing speaker-icons.js license");
  return [
    license,
    "/* Generated from the root speaker-icons.js. Do not edit by hand. */",
    icons.stamp,
    'import type { SpeakerKind } from "./transcript-contract.generated";',
    "",
    "type SpeakerIcon = {",
    "  readonly name: string;",
    '  readonly nodes: readonly (readonly ["path" | "circle", Readonly<Record<string, string>>])[];',
    "};",
    "export const SPEAKER_ICONS: Readonly<Record<SpeakerKind, SpeakerIcon>> = " +
      pretty(icons.api.definitions) +
      ";",
    "",
  ].join("\n");
}

async function artifacts() {
  const session = await extension("session.js", "MinutesSession");
  const icons = await extension("speaker-icons.js", "MinutesSpeakerIcons");
  const { version } = JSON.parse(await readText(new URL("manifest.json", repository)));
  const header =
    "/* This file is generated from ../../session.js. Do not edit by hand. */\n" + session.stamp;
  return new Map([
    ["transcript-contract", contract(session, version, header)],
    [
      "console-capture",
      header +
        "\n\nexport const CANONICAL_SESSION_SOURCE = " +
        JSON.stringify(session.text) +
        ";\n",
    ],
    ["speaker-icons", iconModule(icons)],
  ]);
}

const check = process.argv.includes("--check");
for (const [moduleName, contents] of await artifacts()) {
  const name = moduleName + ".generated.ts";
  const path = new URL(name, library);
  const current = await readText(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (current === contents) continue;
  if (!check) await writeFile(path, contents, "utf8");
  else {
    process.exitCode = 1;
    console.error("Missing or outdated " + name);
  }
}
