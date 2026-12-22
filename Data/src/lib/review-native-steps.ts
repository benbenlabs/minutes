import {
  nativeTranscriptCore as S,
  nativeVaultBackup as B,
  nativeVaultBackupSet as C,
  nativeVaultLibraryCatalog as L,
  nativeVaultLibraryFile as F,
} from "./native-vault.generated.mjs";
import {
  collectSerializedReviewRecords,
  matchingNativeView,
  reversedNativeView,
} from "./review-native-collection.ts";
import { nativeExportInput } from "./review-library.ts";
import { inspectReviewStorageRecord, REVIEW_STATE_FORMAT } from "./review-storage-record.ts";
import { verifyReviewEvidence } from "./review-evidence.ts";
import type { ReviewFieldDraft } from "./review-field-drafts.ts";
import type { ReviewVaultHeader } from "./review-vault.ts";

export const REVIEW_STATE_FORMATS = [REVIEW_STATE_FORMAT, "sureminutes-review-state"];
type Access = { header: ReviewVaultHeader; key: CryptoKey };
export type NativeSnapshot = {
  memory: string;
  saved: string;
  fields: ReviewFieldDraft[];
  exportedAt: string;
  extensionVersion: string;
};
export type NativeStep =
  | { kind: "open"; name: string; ciphertext: string; complete: boolean }
  | { kind: "seal"; snapshot: NativeSnapshot }
  | { kind: "verify"; file: Blob };
export type NativeStepResult =
  | { kind: "open"; value: string; nativeSources: boolean }
  | { kind: "seal"; file: Blob }
  | { kind: "verify" };
type WireStep =
  | Exclude<NativeStep, { kind: "seal" }>
  | {
      kind: "seal";
      snapshot: Omit<NativeSnapshot, "memory" | "saved"> & {
        bytes: Uint8Array<ArrayBuffer>;
        reversed: boolean;
      };
    };
export type NativeStepRequest =
  | { version: 1; id: string; action: "begin"; access: Access; step: WireStep }
  | { version: 1; id: string; action: "cancel" };
export type NativeStepReply =
  | { version: 1; action: "ready" }
  | { version: 1; id: string; action: "done"; result: NativeStepResult }
  | { version: 1; id: string; action: "failed" };

const invalid = () => new Error("Invalid native backup operation.");

// Transfer just one private UTF-8 allocation. The two allowed envelope
// spellings are compared over their entire contents before dispatch.
export function packNativeStep(step: NativeStep): WireStep {
  if (step.kind !== "seal") return step;
  const { memory, saved, fields, exportedAt, extensionVersion } = step.snapshot;
  if (!matchingNativeView(memory, saved)) throw invalid();
  const bytes = new TextEncoder().encode(memory);
  if (!B.matchesUtf8(memory, bytes)) {
    B.releaseScratch(bytes);
    throw invalid();
  }
  return {
    kind: "seal",
    snapshot: { bytes, reversed: memory !== saved, fields, exportedAt, extensionVersion },
  };
}

export function unpackNativeStep(step: WireStep): NativeStep {
  if (step.kind !== "seal") return step;
  const { bytes, reversed, fields, exportedAt, extensionVersion } = step.snapshot;
  if (!(bytes instanceof Uint8Array) || typeof reversed !== "boolean") throw invalid();
  try {
    const memory = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const saved = reversed ? reversedNativeView(memory) : memory;
    return { kind: "seal", snapshot: { memory, saved, fields, exportedAt, extensionVersion } };
  } finally {
    B.releaseScratch(bytes);
  }
}

// Identical wrapper and library checks in the tab and the dedicated reader.
export async function validateNativeFrame(text: string, name: string) {
  const record: unknown = JSON.parse(text);
  if (!record || typeof record !== "object" || Array.isArray(record)) throw invalid();
  const fields = record as Record<string, unknown>;
  const nativeSources = fields.version === 2;
  if (
    Object.keys(fields).length !== (nativeSources ? 5 : 4) ||
    !REVIEW_STATE_FORMATS.includes(String(fields.format)) ||
    (!nativeSources && fields.version !== 1) ||
    fields.name !== name ||
    typeof fields.value !== "string" ||
    (nativeSources &&
      (!Array.isArray(fields.requiredFeatures) ||
        fields.requiredFeatures.length !== 1 ||
        fields.requiredFeatures[0] !== "native-sources-v1"))
  )
    throw invalid();
  const checked = inspectReviewStorageRecord(fields.value);
  if (checked.sourceVersion === 4) await verifyReviewEvidence(checked.record.state.reviewEvidence);
  return { value: fields.value, nativeSources };
}

export async function verifyNativeFile(file: Blob, access: Access, signal: AbortSignal) {
  const transport = await F.openWithKey(file, access.header, access.key, { signal });
  try {
    const reader = await L.openNative(transport, S, { signal });
    try {
      signal.throwIfAborted();
    } finally {
      reader.close();
    }
  } finally {
    transport.close();
  }
}

// Worker-owned work only. The repository must prove absence of sources and
// auxiliary records and fence its exact transaction before and after this path.
export async function executeNativeStep(
  step: NativeStep,
  access: Access,
  signal: AbortSignal,
): Promise<NativeStepResult> {
  signal.throwIfAborted();
  const { header, key } = access;
  if (key.type !== "secret" || key.extractable !== false || key.algorithm.name !== "AES-GCM")
    throw invalid();
  if (step.kind === "open") {
    const text = step.complete
      ? await C.openFileWithKey(step.ciphertext, header, key, { signal })
      : await B.openTextWithKey(step.ciphertext, header, key, { signal });
    signal.throwIfAborted();
    return { kind: "open", ...(await validateNativeFrame(text, step.name)) };
  }
  if (step.kind === "verify") {
    await verifyNativeFile(step.file, access, signal);
    return { kind: "verify" };
  }
  if (step.kind !== "seal") throw invalid();
  const { memory, saved, fields, extensionVersion, exportedAt } = step.snapshot;
  if (!matchingNativeView(memory, saved)) throw invalid();
  const collection = collectSerializedReviewRecords(
    memory,
    fields,
    { library: saved, drafts: [] },
    [],
  );
  const absent = async () => signal.throwIfAborted();
  const file = await L.writeNative(
    {
      extensionVersion,
      exportedAt,
      documents: (async function* () {
        for (const view of collection.views(signal)) {
          if (view.reviewEvidence !== undefined) throw invalid();
          yield L.prepareDocument(nativeExportInput(view.document), S);
          for (const entry of view.archives) {
            signal.throwIfAborted();
            yield L.prepareDocument(nativeExportInput(entry.document), S);
          }
        }
      })(),
      evidence: { exportUploads: absent },
      sources: { exportRecords: absent },
      reviewRecords: collection,
    },
    header,
    key,
    S,
    { signal },
  );
  signal.throwIfAborted();
  return { kind: "seal", file };
}
