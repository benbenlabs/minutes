import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  exportReviewBackup,
  exportReviewBackupFile,
  exportRetainedReviewOriginal,
  ReviewBackupCapacityError,
} from "@/lib/export-transcript";
import { readRetainedReviewOriginal } from "@/lib/review-evidence";
import { ReviewStorageCapacityError } from "@/lib/review-storage-record";
import {
  parseReviewBackup,
  parseCompleteReviewBackup,
  prepareReviewRestore,
  type ReviewBackupPreview,
} from "@/lib/review-backup";
import { reviewSaveHealth, reviewVaultBackups, reviewVaultDrafts } from "@/lib/review-persistence";
import { inspectReviewBackupFile, originalReviewBackup } from "@/lib/review-backup-file";
import {
  readUtf8File,
  Utf8FileError,
  isProjectBackup,
  PROJECT_FILE_MESSAGE,
  PROJECT_FILE_ACTION,
} from "@/lib/read-utf8-file";
import { readPortableReview } from "@/lib/review-portable-reader";
import { REVIEW_VAULT_MAX_FILE_BYTES, type ReviewVaultCredential } from "@/lib/review-vault";
import { BackupUnlockForm } from "./backup-unlock-form";
import { NativeBackupPreview } from "./native-backup-preview";
import { NativeRetainedBrowser } from "./native-retained-browser";
import { downloadNativeReviewBackup } from "@/lib/review-native-download";
import { MINUTES_EXTENSION_VERSION } from "@/lib/transcript-contract.generated";
import { reviewLibrarySnapshot, type ReviewLibrarySnapshot } from "@/lib/review-library";
import type { ReviewFieldDraft } from "@/lib/review-field-drafts";
import { useMinutes } from "@/store/review";
import { useReviewDraft } from "./use-review-draft";

type Selection = {
  name: string;
  preview: ReviewBackupPreview;
  expected: ReviewLibrarySnapshot;
  added: number;
  alreadyPresent: number;
  evidenceChanged: boolean;
  originalBackup?: string;
};

export function LibraryBackupControls({
  readFieldDrafts,
}: {
  readFieldDrafts: () => ReviewFieldDraft[];
}) {
  const [open, setOpen] = useState(false);
  const recoveryUploads = useMinutes((state) => state.reviewEvidence?.uploads);
  const [exporting, setExporting] = useState(false);
  const [backupIncomplete, setBackupIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [pendingSave, setPendingSave] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const working = useRef(false);
  const restoring = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const exportingRun = useRef<AbortController | null>(null);
  const previewId = useRef(0);
  const [encryptedFile, setEncryptedFile] = useState<{
    name: string;
    ciphertext: string;
    id: number;
  } | null>(null);
  const [backupFormat, setBackupFormat] = useState("encrypted");
  const [nativeFile, setNativeFile] = useState<{ file: File; id: number } | null>(null);
  const [plaintextConfirmed, setPlaintextConfirmed] = useState(false);
  const [restoreSource, setRestoreSource] = useState<
    "file" | "migration" | "legacy" | "retained" | "native-retained"
  >("file");
  const [retainedId, setRetainedId] = useState("");
  const completeOriginals = recoveryUploads?.filter((upload) => upload.state === "committed") ?? [];
  const selectedOriginal = completeOriginals.find((upload) => upload.descriptor.id === retainedId);
  useEffect(
    () => () => {
      reading.current?.abort();
      exportingRun.current?.abort();
    },
    [],
  );
  useReviewDraft(open || exporting || busy || pendingSave, "Library backup or restore");

  const downloadBackup = async (includeSaved: boolean) => {
    if (exportingRun.current || (backupFormat === "plaintext" && !plaintextConfirmed)) return;
    const control = new AbortController();
    exportingRun.current = control;
    setExporting(true);
    setMessage("");
    try {
      const native =
        includeSaved && (backupFormat === "native" || reviewVaultBackups.nativeStatus().enabled);
      if (native) {
        if (backupFormat === "plaintext") {
          setBackupIncomplete(false);
          setMessage(
            "This vault has native originals that plain JSON cannot preserve. Choose Native encrypted library for Backup all. Individual meeting JSON exports remain available.",
          );
          return;
        }
        await downloadNativeReviewBackup(
          reviewLibrarySnapshot(useMinutes.getState()),
          readFieldDrafts(),
          {
            prepare: reviewVaultBackups.prepareNative,
            extensionVersion: MINUTES_EXTENSION_VERSION,
            signal: control.signal,
          },
        );
        if (!control.signal.aborted) {
          setBackupIncomplete(false);
          setMessage(
            "Native encrypted library download requested. Check that the .mnlibrary file finished downloading. It includes the click-time review, verified saved drafts and retained originals; later edits are not included. Keep the export-time passphrase or recovery key separately.",
          );
        }
        return;
      }
      await exportReviewBackup(reviewLibrarySnapshot(useMinutes.getState()), readFieldDrafts(), {
        ...(backupFormat !== "plaintext" ? { encrypt: reviewVaultBackups.seal } : {}),
        ...(includeSaved ? { readSavedSnapshot: reviewVaultDrafts.readBackupSnapshot } : {}),
        signal: control.signal,
      });
      if (!control.signal.aborted) {
        setBackupIncomplete(!includeSaved);
        setMessage(
          `${backupFormat !== "plaintext" ? "Encrypted" : "Unencrypted"} ${includeSaved ? "backup" : "tab-only backup"} download requested. Check that it finished downloading.${includeSaved ? " Includes this tab at click time and verified saved draft copies; later edits are not included." : " Saved draft-journal copies and newer changes from other tabs are not included. Keep this tab open."}`,
        );
      }
    } catch (error) {
      if (!control.signal.aborted) {
        const capacityFailure = error instanceof ReviewBackupCapacityError;
        setBackupIncomplete(!capacityFailure);
        setMessage(
          capacityFailure
            ? error.message
            : includeSaved
              ? "The full backup could not be verified. Nothing was downloaded. Keep this tab open, resolve any draft-save error and retry Backup all. You can also download only this tab's available work below; that copy excludes the saved draft journal and other tabs' newer work."
              : "The tab-only backup could not be prepared. Keep this tab open and use individual JSON exports.",
        );
      }
    } finally {
      if (exportingRun.current === control) {
        exportingRun.current = null;
        setExporting(false);
      }
    }
  };
  const changeOpen = (next: boolean) => {
    if (restoring.current) return;
    if (!next) exportingRun.current?.abort();
    reading.current?.abort();
    reading.current = null;
    working.current = false;
    setBusy(false);
    setEncryptedFile(null);
    setNativeFile(null);
    setOpen(next);
    if (!pendingSave) {
      setSelection(null);
      setError("");
    }
    if (next) setMessage("");
  };
  const prepareSelection = async (
    name: string,
    parsed: Awaited<ReturnType<typeof parseReviewBackup>>,
    originalBackup?: string,
    signal?: AbortSignal,
  ) => {
    if (!parsed.ok) {
      setError(`${parsed.message} ${parsed.action}`);
      return;
    }
    const expected = reviewLibrarySnapshot(useMinutes.getState());
    const prepared = await prepareReviewRestore(expected, parsed.preview);
    if (signal?.aborted) return;
    setSelection({
      name,
      preview: parsed.preview,
      expected,
      added: prepared.added,
      alreadyPresent: prepared.alreadyPresent,
      evidenceChanged: prepared.evidenceChanged,
      originalBackup,
    });
  };
  const runPreview = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (working.current || pendingSave || exportingRun.current) return;
    working.current = true;
    const control = new AbortController();
    reading.current = control;
    setBusy(true);
    setSelection(null);
    setError("");
    try {
      await operation(control.signal);
    } catch (error) {
      if (!control.signal.aborted)
        setError(
          error instanceof ReviewStorageCapacityError || error instanceof Utf8FileError
            ? error.message
            : "The copy could not be read or verified safely. Keep the original; nothing was restored.",
        );
    } finally {
      if (reading.current === control) {
        reading.current = null;
        working.current = false;
        setBusy(false);
      }
    }
  };
  const choose = async (file: File | undefined) => {
    if (!file) return;
    await runPreview(async (signal) => {
      setEncryptedFile(null);
      setNativeFile(null);
      const projectFile = await isProjectBackup(file, signal);
      if (signal.aborted) return;
      if (projectFile) {
        setError(PROJECT_FILE_MESSAGE + " " + PROJECT_FILE_ACTION);
        return;
      }
      // .mnlibrary is format v2; .smlibrary files from earlier builds stay readable.
      if (/\.(mn|sm)library$/i.test(file.name)) {
        setNativeFile({ file, id: ++previewId.current });
        return;
      }
      if (file.size > REVIEW_VAULT_MAX_FILE_BYTES) {
        setError(
          "That backup exceeds the 400 MiB encrypted-file limit. Keep the original file and browser profile; nothing was restored.",
        );
        return;
      }
      const contents = await readUtf8File(file, signal);
      if (signal.aborted) return;
      const inspected = await inspectReviewBackupFile(contents);
      if (signal.aborted) return;
      if (inspected.encrypted)
        setEncryptedFile({
          name: file.name,
          ciphertext: inspected.ciphertext,
          id: ++previewId.current,
        });
      else await prepareSelection(file.name, inspected.result, undefined, signal);
    });
  };
  const unlockFile = async (credential: string, method: ReviewVaultCredential) => {
    const file = encryptedFile;
    if (!file) return;
    await runPreview(async (signal) => {
      const parsed = await readPortableReview(
        { ciphertext: file.ciphertext, credential, method },
        signal,
      );
      if (signal.aborted) return;
      await prepareSelection(file.name, parsed, undefined, signal);
      if (parsed.ok && !signal.aborted) setEncryptedFile(null);
    });
  };
  const previewOriginal = async () => {
    if (restoreSource === "file" || restoreSource === "native-retained") return;
    const source = restoreSource;
    await runPreview(async (signal) => {
      if (source === "retained") {
        const raw = await readRetainedReviewOriginal(
          useMinutes.getState().reviewEvidence,
          retainedId,
          signal,
        );
        const parsed = await parseCompleteReviewBackup(raw);
        if (!signal.aborted)
          await prepareSelection(
            `Retained original ${retainedId.slice(0, 10)}`,
            parsed,
            undefined,
            signal,
          );
        return;
      }
      const raw = await reviewVaultBackups.readOriginal(source);
      if (signal.aborted) return;
      if (raw === null) {
        setError("No retained original exists for this selection. Nothing was changed.");
        return;
      }
      const backup = await originalReviewBackup(raw);
      const parsed = await parseReviewBackup(backup);
      if (!signal.aborted)
        await prepareSelection(
          source === "migration" ? "Pre-vault original" : "Older version-history original",
          parsed,
          backup,
          signal,
        );
    });
  };
  const downloadRetained = async () => {
    if (exportingRun.current || working.current || pendingSave || !selectedOriginal) return;
    const control = new AbortController();
    exportingRun.current = control;
    setExporting(true);
    setError("");
    setMessage("");
    try {
      await exportRetainedReviewOriginal(useMinutes.getState().reviewEvidence, retainedId, {
        encrypt: reviewVaultBackups.sealOriginal,
        signal: control.signal,
      });
      if (!control.signal.aborted)
        setMessage(
          "Encrypted original download requested. Verify the saved file; keep this vault's passphrase or recovery key separately.",
        );
    } catch {
      if (!control.signal.aborted)
        setError(
          "The original download could not be verified. Keep this vault and your backup files, then try again.",
        );
    } finally {
      if (exportingRun.current === control) {
        exportingRun.current = null;
        setExporting(false);
      }
    }
  };
  const restore = async () => {
    if (!selection || working.current || exportingRun.current) return;
    working.current = true;
    restoring.current = true;
    setCommitting(true);
    setBusy(true);
    setError("");
    try {
      if (pendingSave) {
        if (!(await reviewSaveHealth.retry())) {
          setError(
            "Restore is still not saved. Keep this tab and the backup file open. Retry when local storage is available.",
          );
          return;
        }
      } else {
        const result = await useMinutes
          .getState()
          .restoreLibrary(selection.preview, selection.expected);
        if (!result.ok) {
          setError(result.message);
          setPendingSave(result.pending);
          return;
        }
      }
      setMessage(
        selection.evidenceChanged
          ? `${selection.added} saved reviews restored to Meetings. Recovery originals and unfinished upload pieces are saved in this encrypted library and included in Backup all. Your current review was kept.`
          : selection.added
            ? `${selection.added} saved reviews restored to Meetings. Your current review and existing versions were kept.`
            : "This backup is already in Meetings. No duplicate copies were added.",
      );
      setPendingSave(false);
      setSelection(null);
      setEncryptedFile(null);
      setOpen(false);
    } finally {
      // Either the initial save or a retry may discover another tab's newer library.
      if (reviewSaveHealth.getSnapshot().state === "conflict") setOpen(false);
      working.current = false;
      restoring.current = false;
      setCommitting(false);
      setBusy(false);
    }
  };
  return (
    <section className="mt-3 space-y-2" aria-label="Library backup and restore">
      {recoveryUploads !== undefined ? (
        <p className="text-sm text-muted" aria-label="Retained recovery data">
          {recoveryUploads.filter((upload) => upload.state === "committed").length} original backups
          · {recoveryUploads.filter((upload) => upload.state === "staged").length} unfinished
          uploads retained in this library. Backup all includes them; deleting a meeting does not
          delete these originals.
        </p>
      ) : null}
      <label className="block space-y-2 text-sm font-semibold">
        <span>Backup format</span>
        <Select
          aria-label="Backup format"
          value={backupFormat}
          disabled={exporting}
          onChange={(event) => {
            setBackupFormat(event.target.value);
            setPlaintextConfirmed(false);
          }}
          className="min-h-8 w-full rounded-sm border border-border-strong bg-bg px-3 text-fg"
        >
          <option value="encrypted">Encrypted (recommended)</option>
          <option value="native">Native encrypted library (.mnlibrary)</option>
          <option value="plaintext">Plain JSON (unencrypted)</option>
        </Select>
      </label>
      {backupFormat === "plaintext" ? (
        <label className="flex min-h-8 items-center gap-3 text-sm text-warning">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={plaintextConfirmed}
            onChange={(event) => setPlaintextConfirmed(event.target.checked)}
          />
          I understand this file will be unencrypted
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={exporting || (backupFormat === "plaintext" && !plaintextConfirmed)}
          onClick={() => void downloadBackup(true)}
        >
          <Download className="size-4" aria-hidden="true" />
          {exporting ? "Preparing…" : "Backup all"}
        </Button>
        <Button size="sm" variant="outline" disabled={exporting} onClick={() => changeOpen(true)}>
          <Upload className="size-4" aria-hidden="true" />
          Restore backup
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={exporting}
          onClick={() => {
            if (!pendingSave) {
              setRestoreSource(
                reviewVaultBackups.nativeStatus().enabled ? "native-retained" : "retained",
              );
              setRetainedId(
                selectedOriginal?.descriptor.id ?? completeOriginals[0]?.descriptor.id ?? "",
              );
              setSelection(null);
              setError("");
            }
            changeOpen(true);
          }}
        >
          Retained originals
        </Button>
      </div>
      {exporting ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            exportingRun.current?.abort();
            setMessage(
              "Cancelling backup preparation. A download already requested cannot be recalled.",
            );
          }}
        >
          Cancel backup preparation
        </Button>
      ) : null}
      {backupIncomplete ? (
        <Button
          size="sm"
          variant="outline"
          disabled={exporting || (backupFormat === "plaintext" && !plaintextConfirmed)}
          onClick={() => void downloadBackup(false)}
        >
          Download this tab only
        </Button>
      ) : null}
      <p className="text-xs text-muted">
        Backup all includes this tab's current review, versions and available form values at click
        time, plus verified saved editor drafts. If the saved library differs, it is kept as
        separate versions too. Later edits are not included. Unfinished editor copies can be
        inspected in this review app after restore, not applied automatically; backups containing
        them need a compatible version. The extension retains originals and imports meeting copies;
        use the review app to recover unfinished edits. Files encrypted with this vault need its
        passphrase or recovery key from export time. Keep the key separate from the backup.
        Single-meeting JSON, Markdown and copied text are still unencrypted.
      </p>
      {message && !open ? (
        <p role="status" aria-live="polite" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          data-restore-dialog
          closeDisabled={committing}
          onCloseAutoFocus={(event) => {
            if (reviewSaveHealth.getSnapshot().state === "conflict") {
              event.preventDefault();
              // The modal's focus trap may have blocked the recovery screen's mount focus.
              document.getElementById("review-conflict-heading")?.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (restoring.current) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (restoring.current) event.preventDefault();
          }}
        >
          <DialogTitle>Restore library backup</DialogTitle>
          <DialogDescription>
            Add saved reviews to Meetings. Your current review stays open, and no existing meeting
            is replaced or deleted.
          </DialogDescription>
          <div className="mt-5 space-y-4">
            <label className="block space-y-2 text-sm font-semibold">
              <span>Restore source</span>
              <Select
                aria-label="Restore source"
                value={restoreSource}
                disabled={busy || committing || pendingSave || exporting}
                onChange={(event) => {
                  setRestoreSource(event.target.value as typeof restoreSource);
                  setSelection(null);
                  setEncryptedFile(null);
                  setNativeFile(null);
                  setError("");
                  setMessage("");
                  setRetainedId(
                    selectedOriginal?.descriptor.id ?? completeOriginals[0]?.descriptor.id ?? "",
                  );
                }}
                className="min-h-8 w-full rounded-sm border border-border-strong bg-bg px-3 text-fg"
              >
                <option value="file">Backup file</option>
                <option value="native-retained">Saved native originals</option>
                <option value="migration">Pre-vault original</option>
                <option value="legacy">Older version-history original</option>
                <option value="retained">Older-format backup originals</option>
              </Select>
            </label>
            {restoreSource === "file" ? (
              <>
                <label className="block space-y-2 text-sm font-semibold">
                  <span>Choose a Minutes backup (.json, .mnlibrary or .smlibrary)</span>
                  <input
                    type="file"
                    accept=".json,.mnlibrary,.smlibrary,application/json"
                    aria-label="Choose library backup"
                    disabled={busy || committing || pendingSave}
                    className="block min-h-8 w-full min-w-0 rounded-sm border border-border-strong bg-bg px-2 py-2 text-sm text-fg"
                    onChange={(event) => {
                      void choose(event.target.files?.[0]);
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
                {encryptedFile ? (
                  <>
                    <p className="break-words text-sm font-semibold">
                      Selected file: {encryptedFile.name}
                    </p>
                    <BackupUnlockForm key={encryptedFile.id} busy={busy} onUnlock={unlockFile} />
                  </>
                ) : null}
              </>
            ) : restoreSource === "native-retained" ? (
              <NativeRetainedBrowser
                onCommitState={(blocked) => {
                  restoring.current = blocked;
                  setCommitting(blocked);
                }}
              />
            ) : restoreSource === "retained" ? (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Older-format originals</h3>
                <p className="text-sm text-muted">
                  Preview changes nothing. Restoring adds saved reviews and keeps unfinished editor
                  copies for inspection, never automatically applying them. Originals remain
                  encrypted and unchanged; unfinished uploads stay in Backup all.
                </p>
                {completeOriginals.length ? (
                  <>
                    <label className="block space-y-2 text-sm font-semibold">
                      <span>Original backup</span>
                      <Select
                        aria-label="Original backup"
                        value={retainedId}
                        disabled={busy || committing || pendingSave || exporting}
                        className="min-w-0"
                        onChange={(event) => {
                          setRetainedId(event.target.value);
                          setSelection(null);
                          setError("");
                          setMessage("");
                        }}
                      >
                        {completeOriginals.map((upload, index) => (
                          <option key={upload.descriptor.id} value={upload.descriptor.id}>
                            {index + 1}. {(upload.descriptor.byteLength / 1024 / 1024).toFixed(2)}{" "}
                            MB · {upload.descriptor.id.slice(0, 10)}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-auto min-h-8 whitespace-normal"
                        disabled={
                          busy || committing || pendingSave || exporting || !selectedOriginal
                        }
                        onClick={() => void previewOriginal()}
                      >
                        Preview retained original
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-auto min-h-8 whitespace-normal"
                        disabled={
                          busy || committing || pendingSave || exporting || !selectedOriginal
                        }
                        onClick={() => void downloadRetained()}
                      >
                        {exporting ? "Preparing original…" : "Download encrypted original"}
                      </Button>
                    </div>
                    <p className="text-xs text-muted">
                      Download preserves the exact original, even if this app cannot restore an
                      older editor format. It uses this vault's current passphrase or recovery key.
                    </p>
                  </>
                ) : (
                  <p role="status" className="text-sm text-muted">
                    No complete older-format originals are available. Import a backup that contains
                    retained originals. Backup all still preserves any unfinished upload pieces.
                  </p>
                )}
              </div>
            ) : (
              <>
                <p className="text-sm text-muted">
                  Preview the independent encrypted original retained during migration. Later edits
                  may be absent. Restoring adds separate versions, not an overwrite, and does not
                  delete original recovery copies.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || pendingSave}
                  onClick={() => void previewOriginal()}
                >
                  Preview original copy
                </Button>
              </>
            )}
            {busy ? (
              <p role="status" className="text-sm text-muted">
                {selection ? "Saving restored reviews…" : "Verifying backup…"}
              </p>
            ) : null}
            {nativeFile ? (
              <NativeBackupPreview
                key={nativeFile.id}
                file={nativeFile.file}
                onCommitState={(blocked) => {
                  restoring.current = blocked;
                  setCommitting(blocked);
                }}
                onEnabled={() => setBackupFormat("native")}
              />
            ) : null}
            {error ? (
              <p role="alert" className="rounded-sm border border-live p-3 text-sm text-live">
                {error}
              </p>
            ) : null}
            {message ? (
              <p role="status" className="text-sm text-muted">
                {message}
              </p>
            ) : null}
            {selection ? (
              <section
                aria-label="Backup preview"
                className="space-y-3 rounded-sm border border-border p-3"
              >
                <p className="break-words text-sm font-semibold">{selection.name}</p>
                {selection.preview.reviewEvidence !== undefined ? (
                  <p className="text-sm text-muted">
                    {
                      selection.preview.reviewEvidence.uploads.filter(
                        (upload) => upload.state === "committed",
                      ).length
                    }{" "}
                    original backups and{" "}
                    {
                      selection.preview.reviewEvidence.uploads.filter(
                        (upload) => upload.state === "staged",
                      ).length
                    }{" "}
                    unfinished uploads included.{" "}
                    {selection.evidenceChanged
                      ? "New recovery data will be saved with this library."
                      : "These recovery copies are already retained."}{" "}
                    No unfinished edits are applied.
                  </p>
                ) : null}
                <p className="text-sm text-muted">
                  {selection.added} saved reviews to add · {selection.alreadyPresent} already
                  present
                </p>
                <p className="text-xs text-muted">
                  {selection.preview.exportedAt === null
                    ? `Transcript last updated ${new Date(selection.preview.entries[0]!.document.updatedAt).toLocaleString()}; no export time was supplied.`
                    : `Exported ${new Date(selection.preview.exportedAt).toLocaleString()}.`}{" "}
                  Repeated speech and separate versions are preserved.
                </p>
                <ul
                  className="max-h-48 space-y-2 overflow-y-auto text-sm"
                  aria-label="Reviews in backup"
                >
                  {selection.preview.entries.slice(0, 20).map((entry, index) => (
                    <li key={index} className="break-words">
                      {entry.document.title}{" "}
                      <span className="text-muted">
                        · {entry.document.captions.length} turns · revision{" "}
                        {entry.document.revision}
                      </span>
                    </li>
                  ))}
                </ul>
                {selection.preview.entries.length > 20 ? (
                  <p className="text-xs text-muted">
                    Plus {selection.preview.entries.length - 20} more saved reviews.
                  </p>
                ) : null}
                {selection.preview.editorDraftCount ? (
                  <p className="text-sm text-muted">
                    {selection.preview.editorDraftCount} unfinished editor{" "}
                    {selection.preview.editorDraftCount === 1 ? "copy is" : "copies are"} included
                    in these saved reviews. Inspect their fields in Meetings after restore; nothing
                    is applied automatically.
                  </p>
                ) : null}
                {selection.preview.fieldDraftCount ? (
                  <p className="text-sm text-muted">
                    {selection.preview.fieldDraftCount} unfinished form value
                    {selection.preview.fieldDraftCount === 1 ? "" : "s"} will be retained as
                    recovery notes with their saved review. They are not applied to transcript text.
                  </p>
                ) : null}
                {selection.preview.warnings.map((warning) => (
                  <p key={warning} className="text-sm text-warning">
                    {warning}
                  </p>
                ))}
                {selection.originalBackup ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-auto min-h-8 whitespace-normal"
                    disabled={exporting}
                    onClick={async () => {
                      if (exportingRun.current) return;
                      const control = new AbortController();
                      exportingRun.current = control;
                      setExporting(true);
                      try {
                        await exportReviewBackupFile(selection.originalBackup!, {
                          encrypt: reviewVaultBackups.seal,
                          signal: control.signal,
                        });
                        setMessage(
                          "Encrypted original backup download requested. Verify the file before relying on it.",
                        );
                      } catch {
                        if (!control.signal.aborted)
                          setError(
                            "The original backup could not be exported. Keep this tab and browser data.",
                          );
                      } finally {
                        exportingRun.current = null;
                        setExporting(false);
                      }
                    }}
                  >
                    Download encrypted original
                  </Button>
                ) : null}
              </section>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {!nativeFile && restoreSource !== "native-retained" && (
                <Button disabled={busy || exporting || !selection} onClick={() => void restore()}>
                  {pendingSave ? "Retry restore save" : "Restore to Meetings"}
                </Button>
              )}
              <Button variant="outline" disabled={committing} onClick={() => changeOpen(false)}>
                {pendingSave ? "Keep tab open" : "Cancel"}
              </Button>
            </div>
            <p className="text-xs text-muted">
              File encryption and checksums do not prove who created a backup. Review its contents
              before relying on it.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
