// Private dedicated-worker transport. Record pieces are bounded; a selected
// recovery result contains a bounded prefix of requested entries. A single large
// entry retains the editable-vault capacity; it is never silently truncated.
// No vault
// keys, credentials, DOM messages or broadcast channels cross this boundary.
export const RETAINED_CHARS = 64 * 1024;
export const RETAINED_BATCH = 8;
export const RETAINED_MAX_RECORD = 256 * 1024 * 1024;
export const RETAINED_MAX_COUNT = 2 * 1024 * 1024;
export const RETAINED_RECOVERY_TARGET_BYTES = 1024 * 1024;
export const validRecoveryPositions = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= RETAINED_BATCH &&
  Array.from(value).every((position) => Number.isSafeInteger(position) && position >= 0) &&
  new Set(value).size === value.length;
export type RetainedCommand =
  | { action: "open"; count: number; format?: "older-backup" }
  | { action: "items"; start: number }
  | { action: "chunks" | "preview" | "entry"; position: number; start: number }
  | { action: "entries"; position: number; entryPositions: number[] };
export type RetainedRequest = RetainedCommand & { version: 1; kind: "command"; id: number };
export type RetainedPiece = {
  name: string;
  textLength: number;
  chunks: { index: number; text: string }[];
};
export type RetainedReply =
  | { version: 1; kind: "pull"; id: number; position: number; start: number }
  | { version: 1; kind: "result"; id: number; ok: boolean; data?: unknown };
export type RetainedInput =
  | RetainedRequest
  | {
      version: 1;
      kind: "piece";
      id: number;
      data: RetainedPiece;
    };
