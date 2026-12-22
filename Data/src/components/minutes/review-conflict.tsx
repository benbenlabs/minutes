import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { exportTranscript } from "@/lib/export-transcript";
import { downloadNativeReviewBackup } from "@/lib/review-native-download";
import { MINUTES_EXTENSION_VERSION } from "@/lib/transcript-contract.generated";
import { useMinutes } from "@/store/review";
import type { ReviewFieldDraft } from "@/lib/review-field-drafts";
import { AppearanceControl } from "./appearance-control";
import { reviewVaultBackups } from "@/lib/review-persistence";
import { reviewLibrarySnapshot } from "@/lib/review-library";

export function ReviewConflict({ readFieldDrafts }: { readFieldDrafts: () => ReviewFieldDraft[] }) {
  const document = useMinutes((state) => state.document);
  const archives = useMinutes((state) => state.archives);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const exportingRun = useRef<AbortController | null>(null);
  useEffect(() => {
    heading.current?.focus();
    return () => exportingRun.current?.abort();
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-6 px-6 py-12 text-fg">
      <AppearanceControl />
      <p className="text-sm font-semibold text-muted">Minutes · local review</p>
      <h1
        id="review-conflict-heading"
        ref={heading}
        tabIndex={-1}
        className="font-display text-2xl"
      >
        Another tab saved changes
      </h1>
      <p role="status" aria-live="polite" aria-atomic="true" className="text-base text-muted">
        {message ||
          "This tab's changes are not saved. The other tab's saved library has not been overwritten."}
      </p>
      <p className="text-base text-muted">
        Editing is paused to protect both versions. Download a recovery backup before reloading or
        closing this tab. It includes this tab's current review and all {archives.length} archives,
        plus verified saved versions, unfinished drafts and retained originals. Different versions
        remain separate; the backup does not merge them or save this tab's changes.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={exporting}
          onClick={async () => {
            if (exportingRun.current) return;
            const control = new AbortController();
            exportingRun.current = control;
            setExporting(true);
            setMessage("");
            try {
              // A pre-upgrade tab must also preserve newly retained originals.
              await downloadNativeReviewBackup(
                reviewLibrarySnapshot(useMinutes.getState()),
                readFieldDrafts(),
                {
                  prepare: reviewVaultBackups.prepareNative,
                  extensionVersion: MINUTES_EXTENSION_VERSION,
                  signal: control.signal,
                },
              );
              if (!control.signal.aborted)
                setMessage(
                  "Native encrypted recovery backup download requested. Check that the .mnlibrary file finished downloading before reloading this tab. Keep the export-time passphrase or recovery key separately. This is not confirmation that this tab's changes were saved locally.",
                );
            } catch {
              if (!control.signal.aborted)
                setMessage(
                  "The recovery backup could not be verified. Keep this tab and browser profile open and retry. Individual JSON exports preserve meeting text only; they do not include unfinished work or retained originals.",
                );
            } finally {
              if (exportingRun.current === control) {
                exportingRun.current = null;
                if (!control.signal.aborted) setExporting(false);
              }
            }
          }}
        >
          {exporting ? "Preparing backup…" : "Download this tab's backup"}
        </Button>
        <Button variant="outline" asChild>
          <a href="/support" target="_blank" rel="noopener noreferrer">
            Recovery help (new tab)
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted">
        Restore the full backup from Meetings → Restore backup in a compatible review app. Use a
        separate browser profile while recovering this conflicted tab. Website restore keeps saved
        versions, warnings and recovery notes; existing reviews are not replaced or deleted.
      </p>
      <p className="text-sm text-muted">
        The native backup includes available unfinished form fields and verified saved editor drafts
        as separate recovery records. They are not applied to a meeting automatically during
        restore. Saved-version keys, import warnings and retained originals are preserved. Use a
        compatible Minutes version to reopen the .mnlibrary file; older versions refuse it.
      </p>
      <h2 className="font-display text-xl">Individual JSON exports</h2>
      <p className="text-sm text-warning">
        These individual files are unencrypted. Anyone with the file can read its meeting text. They
        do not replace the recovery backup: unfinished fields, editor drafts and retained originals
        are not included.
      </p>
      <ul className="divide-y divide-border" aria-label="Reviews in this tab">
        {[{ key: "current-review", document }, ...archives].map((entry, index) => (
          <li
            key={index === 0 ? "current-review" : `archive:${entry.key}`}
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 flex-1 break-words">
              <p className="font-semibold">{entry.document.title}</p>
              <p className="text-sm text-muted">
                {index === 0 ? "Current review" : `Saved version ${index}`} ·{" "}
                {entry.document.captions.length} turns
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportTranscript("json", entry.document)}
              aria-label={`Export ${index === 0 ? "current review" : `archive ${index}`} as JSON`}
            >
              Export JSON
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
}
