import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  openNativeReviewFile,
  type NativeReviewFileReader,
} from "@/lib/review-native-reader-client";
import type { NativeLibraryCounts } from "@/lib/review-native-library";
import { reviewSaveHealth, reviewVaultBackups } from "@/lib/review-persistence";
import { BackupUnlockForm } from "./backup-unlock-form";
import type { ReviewVaultCredential } from "@/lib/review-vault";
import { NativeSourceNavigator } from "./native-source-navigator";

/** File preview is read-only. Retaining the authenticated original is a separate
 * explicit operation and never claims to create editable meeting copies. */
export function NativeBackupPreview({
  file,
  onCommitState,
  onEnabled,
}: {
  file: File;
  onCommitState: (blocked: boolean) => void;
  onEnabled: () => void;
}) {
  const reader = useRef<NativeReviewFileReader | null>(null);
  const operation = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const errorMessage = useRef<HTMLParagraphElement | null>(null);
  const [counts, setCounts] = useState<NativeLibraryCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [retained, setRetained] = useState<NativeReviewFileReader | null>(null);
  const [pending, setPending] = useState(false);
  const [canCancel, setCanCancel] = useState(false);
  useLayoutEffect(() => {
    if (!error) return;
    errorMessage.current?.focus({ preventScroll: true });
    errorMessage.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [error]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      operation.current?.abort();
      reader.current?.close();
      reader.current = null;
    };
  }, []);

  const unlock = async (credential: string, method: ReviewVaultCredential) => {
    if (operation.current) return;
    const control = new AbortController();
    operation.current = control;
    setBusy(true);
    setCanCancel(true);
    setError("");
    setMessage("Opening encrypted backup…");
    try {
      const opened = await openNativeReviewFile(file, credential, method, {
        signal: control.signal,
        progress: (phase) => {
          if (alive.current && !control.signal.aborted)
            setMessage(phase === "decrypting" ? "Unlocking backup…" : "Verifying complete backup…");
        },
      });
      if (!alive.current || control.signal.aborted) {
        opened.close();
        return;
      }
      reader.current = opened;
      setCounts(opened.counts);
      setMessage("Verified file preview. Nothing has been saved or restored.");
    } catch {
      if (alive.current && !control.signal.aborted) {
        setMessage("");
        setError(
          "The backup could not be unlocked or verified. Check its passphrase or recovery key. Keep the original file; nothing was restored.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
        setCanCancel(false);
      }
    }
  };

  const retain = async () => {
    if (operation.current || !reader.current || (!confirmed && !pending)) return;
    const control = new AbortController();
    const held = reader.current;
    operation.current = control;
    setBusy(true);
    setCanCancel(false);
    onCommitState(true);
    setError("");
    setMessage("Confirming native backup compatibility. Please keep this dialog open…");
    try {
      // Retry reconciles an exact pending write; it cannot enable a fresh vault.
      await reviewVaultBackups.retryNativeSave();
      if (reviewSaveHealth.getSnapshot().state === "error") await reviewSaveHealth.retry();
      await reviewVaultBackups.enableNative();
      if (!alive.current || control.signal.aborted) return;
      onEnabled();
      setCanCancel(true);
      setMessage("Saving the original backup. No meeting copies are being added…");
      await reviewVaultBackups.retainNative(held, {
        signal: control.signal,
        progress: (progress) => {
          if (alive.current && !control.signal.aborted)
            setMessage(
              progress.phase === "verifying"
                ? "Verifying the saved original…"
                : `Original backup: ${progress.confirmedChunks} of ${progress.totalChunks} pieces confirmed.`,
            );
        },
      });
      if (!alive.current || control.signal.aborted) return;
      setRetained(held);
      setMessage(
        "Original backup confirmed saved in this encrypted vault. No meeting copies or unfinished edits were applied. Backup all includes this original.",
      );
    } catch {
      if (alive.current) {
        setMessage("");
        setError(
          control.signal.aborted
            ? "Stopped waiting. Already saved pieces remain in this vault. Keep the file and retry to verify the complete original; cancellation did not undo a save."
            : "The original backup save was not confirmed. Keep this dialog and file open. Retry the exact save; no meeting copies were added.",
        );
      }
    } finally {
      if (alive.current && operation.current === control) {
        operation.current = null;
        setBusy(false);
        setCanCancel(false);
        let unresolved = true;
        try {
          unresolved = reviewVaultBackups.nativeStatus().pending;
        } catch {
          /* Keep uncertainty visible. */
        }
        setPending(unresolved);
        onCommitState(unresolved);
      }
    }
  };

  return (
    <section aria-label="Native backup preview" className="space-y-4">
      <p className="break-words text-sm font-semibold">{file.name}</p>
      {!counts ? (
        <BackupUnlockForm busy={busy} onUnlock={unlock} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt>Meeting snapshots</dt>
            <dd className="tabular-nums">{counts.documentCount}</dd>
            <dt>Review records</dt>
            <dd className="tabular-nums">{counts.reviewItemCount}</dd>
            <dt>Complete originals</dt>
            <dd className="tabular-nums">{counts.committedCount + counts.committedSourceCount}</dd>
            <dt>Unfinished originals</dt>
            <dd className="tabular-nums">{counts.stagedCount + counts.stagedSourceCount}</dd>
          </dl>
          <p className="text-sm text-muted">
            Counts describe this file, not new copies. Repeated snapshots, unfinished fields and
            nested originals remain separate evidence.
          </p>
          {!retained && (
            <>
              <label className="flex min-h-8 items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-5 shrink-0"
                  checked={confirmed}
                  disabled={busy || pending}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                <span>
                  Keep the complete original in this vault. This enables native library backups;
                  older apps that cannot preserve them will refuse this vault. Backup all will use
                  encrypted .mnlibrary files.
                </span>
              </label>
              <Button disabled={busy || (!confirmed && !pending)} onClick={() => void retain()}>
                {pending ? "Retry original save" : "Save original in vault"}
              </Button>
            </>
          )}
        </>
      )}
      {busy && canCancel && (
        <Button
          variant="outline"
          onClick={() => {
            operation.current?.abort();
            if (!counts)
              setMessage(
                "Verification cancelled. Nothing was saved; your credential entries remain available to retry.",
              );
            else
              setMessage("Stopping after the current storage operation. Saved pieces will remain.");
          }}
        >
          Stop waiting
        </Button>
      )}
      {message && (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      )}
      {error && (
        <p ref={errorMessage} role="alert" tabIndex={-1} className="text-sm text-live">
          {error}
        </p>
      )}
      {pending && (
        <p className="text-sm text-warning">
          Save confirmation is unresolved. Retry before closing this dialog or locking the vault.
        </p>
      )}
      {retained ? <NativeSourceNavigator reader={retained} onCommitState={onCommitState} /> : null}
    </section>
  );
}
