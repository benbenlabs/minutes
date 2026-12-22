import {
  nativeLibraryEvidence as G,
  nativeReviewEvidence as E,
  nativeVaultLibraryFile as F,
  nativeVaultLibraryCatalog as L,
  nativeVaultBackup as B,
} from "./native-vault.generated.mjs";

export const NATIVE_SOURCE_REVISION = "revision";
const id = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const invalidNativeSourceRecord = () =>
  Object.assign(
    new Error(
      "Encrypted backup evidence could not be verified. Keep this browser profile and the original file; nothing was replaced.",
    ),
    { code: "library-source-corrupt" },
  );
const integer = (value: unknown, limit: number) =>
  Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < limit;
function fields(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== names.length ||
    !names.every((name) => Object.hasOwn(value, name))
  )
    throw invalidNativeSourceRecord();
}

/** Domain/key validation is separate from committed review and editor records.
 * Cross-record length/hash/catalog completeness remains canonical G validation;
 * a shaped chunk or staging manifest never authorizes restoration by itself. */
export function nativeSourceRecordKind(name: string) {
  if (name === NATIVE_SOURCE_REVISION) return { kind: "revision" as const };
  if (name === G.INDEX_KEY) return { kind: "index" as const };
  if (typeof name !== "string" || !name.startsWith(G.PREFIX)) throw invalidNativeSourceRecord();
  const parts = name.slice(G.PREFIX.length).split(":");
  if (!id.test(parts[0]!)) throw invalidNativeSourceRecord();
  if (parts.length === 2 && parts[1] === "manifest")
    return { kind: "manifest" as const, id: parts[0]! };
  if (
    parts.length === 5 &&
    parts[1] === "payload" &&
    parts[3] === "chunk" &&
    /^(0|[1-9]\d*)$/.test(parts[2]!) &&
    /^(0|[1-9]\d*)$/.test(parts[4]!) &&
    integer(Number(parts[2]), F.MAX_ENTRIES) &&
    integer(Number(parts[4]), E.MAX_BYTES)
  )
    return {
      kind: "chunk" as const,
      id: parts[0]!,
      payload: Number(parts[2]),
      index: Number(parts[4]),
    };
  throw invalidNativeSourceRecord();
}

export async function parseNativeSourceRecord(
  name: string,
  raw: string,
): Promise<Record<string, unknown>> {
  try {
    const key = nativeSourceRecordKind(name);
    // The envelope has its own canonical maximum; no whole-library record is
    // ever squeezed into this limit. Failure preserves all previously saved data.
    if (
      typeof raw !== "string" ||
      raw.length > B.MAX_PLAINTEXT_BYTES ||
      new TextEncoder().encode(raw).length > B.MAX_PLAINTEXT_BYTES
    )
      throw invalidNativeSourceRecord();
    const value: unknown = JSON.parse(raw);
    if (key.kind === "revision") {
      fields(value, ["version", "token"]);
      if (value.version !== 1 || typeof value.token !== "string" || !uuid.test(value.token))
        throw invalidNativeSourceRecord();
    } else if (key.kind === "index") {
      fields(value, ["format", "version", "ids"]);
      if (
        !["minutes-library-evidence-index", "sureminutes-library-evidence-index"].includes(
          String(value.format),
        ) ||
        value.version !== 1 ||
        !Array.isArray(value.ids) ||
        value.ids.some((item) => typeof item !== "string" || !id.test(item)) ||
        new Set(value.ids).size !== value.ids.length
      )
        throw invalidNativeSourceRecord();
    } else if (key.kind === "manifest") {
      if (!value || typeof value !== "object" || !("state" in value))
        throw invalidNativeSourceRecord();
      const record = value as Record<string, unknown>;
      fields(
        record,
        record.state === "committed"
          ? ["version", "descriptor", "state", "summary"]
          : ["version", "descriptor", "state"],
      );
      if (record.version !== 1 || !["staged", "committed"].includes(String(record.state)))
        throw invalidNativeSourceRecord();
      const descriptor = await G.validateDescriptor(record.descriptor);
      if (descriptor.id !== key.id) throw invalidNativeSourceRecord();
      if (record.state === "committed") {
        fields(record.summary, ["documentCount", "committedCount", "stagedCount"]);
        if (Object.values(record.summary).some((count) => !integer(count, L.MAX_CATALOG_BYTES)))
          throw invalidNativeSourceRecord();
      }
    } else {
      fields(value, ["version", "sourceId", "payloadIndex", "index", "text"]);
      if (
        value.version !== 1 ||
        value.sourceId !== key.id ||
        value.payloadIndex !== key.payload ||
        value.index !== key.index ||
        typeof value.text !== "string" ||
        value.text.length > E.CHUNK_CHARS
      )
        throw invalidNativeSourceRecord();
      // A canonical UTF-16 chunk may end between a surrogate pair. JSON retains
      // that exact piece; whole-payload verification checks final UTF-8 fidelity.
    }
    return value as Record<string, unknown>;
  } catch {
    throw invalidNativeSourceRecord();
  }
}
