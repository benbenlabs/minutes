import { parsePastedTranscript, type ParseResult } from "./export-transcript.ts";
import { useMinutes } from "../store/review.ts";
import { reviewSaveHealth, reviewVaultAccess } from "./review-persistence.ts";
import { assertReviewDocumentChangeAllowed, ReviewDocumentChangeError } from "./review-drafts.ts";
import {
  readUtf8File,
  Utf8FileError,
  isProjectBackup,
  PROJECT_FILE_MESSAGE,
  PROJECT_FILE_ACTION,
} from "./read-utf8-file.ts";

export type ImportMode = "replace" | "merge";
export type ImportOptions = { mode?: ImportMode; signal?: AbortSignal };
export type ImportResult =
  | ParseResult
  | {
      ok: false;
      cancelled: true;
      error: { code: "unsupported"; message: string; action: string };
    };

// One import intent per review tab, shared by file/drop and paste entry points.
// No private content, keys or intent tokens are persisted.
let activeImport: AbortController | null = null;
export function cancelPendingTranscriptImport() {
  activeImport?.abort();
}
function beginImport(options: ImportOptions) {
  activeImport?.abort();
  const controller = new AbortController();
  activeImport = controller;
  const state = useMinutes.getState();
  const callerSignal = options.signal;
  const cancel = () => controller.abort();
  if (callerSignal?.aborted) cancel();
  else callerSignal?.addEventListener("abort", cancel, { once: true });
  return {
    controller,
    mode: options.mode,
    document: state.document,
    epoch: state.reviewEpoch,
    finish() {
      callerSignal?.removeEventListener("abort", cancel);
      if (activeImport === controller) activeImport = null;
    },
  };
}
type ImportAttempt = ReturnType<typeof beginImport>;
const cancelled = (): ImportResult => ({
  ok: false,
  cancelled: true,
  error: {
    code: "unsupported",
    message: "This import was cancelled or replaced by a newer import.",
    action:
      "Nothing from this import was applied. Keep the source file or pasted text if you need it later.",
  },
});

export async function importTranscriptText(
  raw: string,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const attempt = beginImport(options);
  try {
    return commitTranscriptText(raw, attempt);
  } finally {
    attempt.finish();
  }
}

function projectBackupRefusal(): ImportResult {
  return {
    ok: false,
    error: { code: "unsupported", message: PROJECT_FILE_MESSAGE, action: PROJECT_FILE_ACTION },
  };
}

function commitTranscriptText(raw: string, attempt: ImportAttempt): ImportResult {
  if (attempt.controller.signal.aborted) return cancelled();
  const state = useMinutes.getState();
  const access = reviewVaultAccess.getSnapshot();
  if (!state.hydrated || access.phase !== "ready" || access.busy) {
    return {
      ok: false,
      error: {
        code: "unsupported",
        message: "The review is not ready for this import.",
        action:
          "Keep your source. Unlock the vault and wait for the saved review to load, then try again.",
      },
    };
  }
  if (reviewSaveHealth.getSnapshot().state === "conflict") {
    return {
      ok: false,
      error: {
        code: "unsupported",
        message: "Import is paused because another tab saved changes.",
        action: "Export this tab's reviews before reloading or importing anything else.",
      },
    };
  }
  if (state.reviewEpoch !== attempt.epoch || state.document !== attempt.document) {
    return {
      ok: false,
      error: {
        code: "unsupported",
        message:
          "The current review changed while this file was being read. Nothing from this import was applied.",
        action:
          "Keep the source file. Finish or pause the current work, then choose the file again when you are ready to replace or merge it.",
      },
    };
  }
  if (/^MNPRJ[0-9]{3}/.test(raw) && raw.charCodeAt(8) === 0) return projectBackupRefusal();
  const text = raw.trim();
  if (!text) {
    return {
      ok: false,
      error: {
        code: "empty",
        message: "There is no transcript to import.",
        action: "Paste transcript text or choose a Minutes JSON/Markdown file.",
      },
    };
  }
  const result = parsePastedTranscript(text);
  if (!result.ok) return result;

  // Check at commitment, after file reads/parsing: an edit may have started
  // while the incoming file was being read. Preserve both inputs on refusal.
  try {
    assertReviewDocumentChangeAllowed();
  } catch (error) {
    if (!(error instanceof ReviewDocumentChangeError)) throw error;
    return {
      ok: false,
      error: {
        code: "unsupported",
        message: error.message,
        action:
          "Keep the incoming file or pasted text. Finish the listed edits, then retry the import.",
      },
    };
  }

  if (attempt.mode === "merge") {
    const warnings = [...useMinutes.getState().importWarnings, ...result.warnings];
    result.warnings = warnings.filter(
      (warning, index) =>
        warnings.findIndex((item) => JSON.stringify(item) === JSON.stringify(warning)) === index,
    );
    const merged = useMinutes.getState().mergeDocument(result.document, result.warnings);
    if (!merged.ok) {
      return {
        ok: false,
        error: {
          code: "invalid-document",
          message: merged.error,
          action:
            "Keep the incoming file or paste. Export the current review as JSON before importing without merge; conflicting versions need separate review.",
        },
      };
    }
    result.document = merged.document;
  } else {
    useMinutes.getState().replaceDocument(result.document, result.warnings);
  }
  return result;
}

export async function importTranscriptFile(
  file: File,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const attempt = beginImport(options);
  try {
    const signal = attempt.controller.signal;
    if (typeof file.slice === "function" && (await isProjectBackup(file, signal))) {
      return signal.aborted ? cancelled() : projectBackupRefusal();
    }
    const text = await readUtf8File(file, signal);
    return commitTranscriptText(text, attempt);
  } catch (error) {
    if (attempt.controller.signal.aborted) return cancelled();
    return {
      ok: false as const,
      error: {
        code: "unsupported" as const,
        message:
          error instanceof Utf8FileError ? error.message : "The selected file could not be read.",
        action: "Keep the original and choose a local UTF-8 .json, .md, or .txt transcript file.",
      },
    };
  } finally {
    attempt.finish();
  }
}
