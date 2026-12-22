import {
  type DragEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { LockKeyholeOpen } from "lucide-react";
import { toast } from "sonner";
import { SidePanel, type PanelView } from "@/components/minutes/side-panel";
import { TeamsDialog } from "@/components/minutes/teams-dialog";
import { TopBar } from "@/components/minutes/top-bar";
import { TranscriptPane } from "@/components/minutes/transcript-pane";
import { useDemoPlayer } from "@/components/minutes/use-demo-player";
import { cancelPendingTranscriptImport, importTranscriptFile } from "@/lib/import-file";
import { isManualNote } from "@/lib/caption-types";
import { isReviewPlaceholder } from "@/lib/review-document";
import { useWriteShortcut } from "@/lib/write-shortcut";
import { clearUnlockedReview, useMinutes } from "@/store/review";
import {
  isNewLibrary,
  reviewLoadHealth,
  reviewSaveHealth,
  reviewVaultAccess,
} from "@/lib/review-persistence";
import { ReviewRecovery } from "@/components/minutes/review-recovery";
import { ReviewConflict } from "@/components/minutes/review-conflict";
import { collectReviewFieldDrafts } from "@/lib/review-field-drafts";
import { ReviewVaultGate } from "./review-vault-gate";
import {
  assertReviewDocumentChangeAllowed,
  reviewDrafts,
  ReviewDocumentChangeError,
} from "@/lib/review-drafts";
import { Button } from "@/components/ui/button";
import { useReviewDraft } from "./use-review-draft";
import { ReviewNavigationGuard } from "./review-navigation-guard";
import { ReviewNavigationBoundary } from "./review-navigation-boundary";
import { CorrectionRecoveryButton } from "./correction-recovery";
import type { CorrectionRecovery } from "@/lib/correction-draft-controller";
import { PortableEditorDialog, type PortableEditorRequest } from "./portable-editor-dialog";
import { QuickNoteDialog } from "./quick-note-dialog";
import { FirstNote } from "./first-note";

export function CaptionApp() {
  return (
    <ReviewNavigationBoundary>
      <ReviewContent />
    </ReviewNavigationBoundary>
  );
}

function ReviewContent() {
  const router = useRouter();
  const writeShortcut = useWriteShortcut();
  const writeAfterUnlock = useRef(writeShortcut);
  const newNoteRef = useRef<HTMLButtonElement>(null);
  const { startDemo, pause, resume, stop, playback } = useDemoPlayer();
  const [teamsOpen, setTeamsOpen] = useState(false);
  // Keep first-run text above the gate. Confirming a vault unmounts the
  // gate before hydration finishes, and a peer can win setup in the meantime.
  const [note, setNote] = useState<{
    initialBody: string;
    vault: ReturnType<typeof reviewVaultAccess.getSnapshot> | null;
  } | null>(null);
  const [openingFirstNote, setOpeningFirstNote] = useState(false);
  const navigationEpoch = useRef(0);
  const [lockMessage, setLockMessage] = useState("");
  const [correctionRecovery, setCorrectionRecovery] = useState<CorrectionRecovery | null>(null);
  const [portableRecovery, setPortableRecovery] = useState<PortableEditorRequest | null>(null);
  const access = useSyncExternalStore(
    reviewVaultAccess.subscribe,
    reviewVaultAccess.getSnapshot,
    reviewVaultAccess.getServerSnapshot,
  );
  const noteOpen = note?.vault === access;
  const firstBody = note?.initialBody ?? "";
  useReviewDraft(Boolean(firstBody) && !noteOpen, "Unsaved note");
  const file = useReviewFile(noteOpen);
  const importing = file.busy;
  const searchRef = useRef<HTMLInputElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  const [toolsView, setToolsView] = useState<PanelView>("people");
  const focusSection = (target: HTMLElement | null) => {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start", behavior: "instant" });
  };
  const openTools = (view: PanelView) => {
    setToolsView(view);
    focusSection(toolsRef.current);
  };
  const focusNote = () => {
    transcriptRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  useEffect(() => {
    // Navigation intent precedes route loading/unmount. Waiting for unmount
    // alone leaves a window in which a delayed read can still change the review.
    const invalidateNote = () => {
      navigationEpoch.current++;
    };
    const leave = () => {
      writeAfterUnlock.current = false;
      invalidateNote();
      cancelPendingTranscriptImport();
    };
    const unsubscribe = router.subscribe("onBeforeNavigate", ({ toLocation }) => {
      if (toLocation.pathname !== "/") leave();
    });
    window.addEventListener("pagehide", leave);
    return () => {
      invalidateNote();
      unsubscribe();
      window.removeEventListener("pagehide", leave);
    };
  }, [router]);
  const reviewRef = useRef<HTMLDivElement>(null);
  const hasDocument = useMinutes((state) => !isReviewPlaceholder(state.document));
  const writtenNote = useMinutes((state) => isManualNote(state.document));
  const hydrated = useMinutes((state) => state.hydrated);
  const loadHealth = useSyncExternalStore(
    reviewLoadHealth.subscribe,
    reviewLoadHealth.getSnapshot,
    reviewLoadHealth.getServerSnapshot,
  );
  const saveHealth = useSyncExternalStore(
    reviewSaveHealth.subscribe,
    reviewSaveHealth.getSnapshot,
    reviewSaveHealth.getServerSnapshot,
  );

  useEffect(() => {
    void reviewVaultAccess.initialize();
    const finishHydration = () => {
      const state = useMinutes.getState();
      state.setHydrated(true);
    };
    // A route remount may already be hydrated, but a later lock/unlock starts
    // another hydration. Keep listening for every completion until unmount.
    const unsubscribe = useMinutes.persist.onFinishHydration(finishHydration);
    if (useMinutes.persist.hasHydrated()) finishHydration();
    return unsubscribe;
  }, []);

  const startSample = () => {
    try {
      startDemo();
    } catch (error) {
      if (!(error instanceof ReviewDocumentChangeError)) throw error;
      toast.error(error.message);
    }
  };

  const startNote = (initialBody = "") => {
    if (noteOpen) return;
    const vault = reviewVaultAccess.getSnapshot();
    const state = useMinutes.getState();
    if (!state.hydrated || vault.phase !== "ready" || vault.busy) return;
    if (teamsOpen || file.pending()) {
      toast.message("Finish or cancel the import before starting a note.");
      return;
    }
    if (
      playback !== "idle" ||
      (state.source === "demo" && state.document.captureStatus !== "ended")
    ) {
      toast.message("End the sample before starting a note.");
      return;
    }
    try {
      assertReviewDocumentChangeAllowed();
    } catch (error) {
      if (!(error instanceof ReviewDocumentChangeError)) throw error;
      toast.error(error.message);
      return;
    }
    if (reviewSaveHealth.getSnapshot().state !== "saved") {
      toast.message("Wait for this review to save or retry its save before starting a note.");
      return;
    }
    if (reviewDrafts.getSnapshot().includes("Library backup or restore")) {
      toast.message("Finish the library backup or restore before starting a note.");
      return;
    }
    setNote({ initialBody, vault });
  };

  const openShortcut = useEffectEvent(() => {
    if (
      note ||
      correctionRecovery ||
      portableRecovery ||
      reviewDrafts.getSnapshot().length ||
      reviewVaultAccess.getSnapshot() !== access ||
      window.location.href !== `${window.location.origin}/`
    )
      return;
    // Give the dialog its usual opener so Cancel returns keyboard focus.
    newNoteRef.current?.focus({ preventScroll: true });
    startNote();
  });
  useEffect(() => {
    if (!writeAfterUnlock.current || access.phase === "loading" || access.phase === "locked")
      return;
    // Fresh setup has its own editor. Don't carry a request through setup,
    // recovery, a failed load or a second unlock.
    if (access.phase === "ready" && !hydrated) return;
    if (
      access.phase !== "ready" ||
      access.busy ||
      loadHealth.state !== "ready" ||
      saveHealth.state !== "saved"
    ) {
      writeAfterUnlock.current = false;
      return;
    }
    // The new-note button and the unlocked document must have mounted before
    // handing focus to the dialog. A navigation or unmount cancels this launch.
    const frame = requestAnimationFrame(() => {
      if (!writeAfterUnlock.current) return;
      writeAfterUnlock.current = false;
      if (
        reviewVaultAccess.getSnapshot() === access &&
        reviewLoadHealth.getSnapshot().state === "ready" &&
        newNoteRef.current?.isConnected &&
        !document.querySelector("dialog[open], [role='dialog']")
      )
        openShortcut();
    });
    return () => cancelAnimationFrame(frame);
  }, [access, hydrated, loadHealth.state, saveHealth.state]);

  const confirmSetup = async (writing: boolean) => {
    const epoch = navigationEpoch.current;
    if (writing) setOpeningFirstNote(true);
    try {
      if (!(await reviewVaultAccess.confirmSetup())) return;
      const confirmed = reviewVaultAccess.getSnapshot();
      await useMinutes.persist.rehydrate();
      const state = useMinutes.getState();
      if (
        writing &&
        epoch === navigationEpoch.current &&
        confirmed.phase === "ready" &&
        isNewLibrary(confirmed) &&
        reviewVaultAccess.getSnapshot() === confirmed &&
        state.hydrated &&
        isReviewPlaceholder(state.document) &&
        !state.archives.length
      )
        startNote(firstBody);
    } finally {
      if (writing) setOpeningFirstNote(false);
    }
  };
  // A failed handoff or a different vault must not receive this draft.
  // Keep a guarded, selectable copy in this tab until explicit discard.
  if (
    firstBody &&
    !noteOpen &&
    !openingFirstNote &&
    access.phase !== "loading" &&
    (note?.vault ||
      !isNewLibrary(access) ||
      (access.phase !== "setup" && access.phase !== "recovery-key"))
  )
    return (
      <>
        <ReviewNavigationGuard />
        <main className="mx-auto min-h-dvh w-full max-w-xl px-4 py-6 text-fg sm:px-6 sm:py-10">
          <FirstNote body={firstBody} recovery onBack={() => setNote(null)} />
        </main>
      </>
    );
  if (access.phase !== "ready")
    return (
      <>
        <ReviewNavigationGuard />
        <ReviewVaultGate
          body={firstBody}
          startWriting={writeShortcut && access.phase === "loading"}
          onChange={(initialBody) => setNote(initialBody ? { initialBody, vault: null } : null)}
          onConfirm={confirmSetup}
        />
      </>
    );
  if (openingFirstNote || !hydrated || loadHealth.state !== "ready")
    return (
      <>
        <ReviewNavigationGuard />
        <ReviewRecovery />
      </>
    );
  const conflict = saveHealth.state === "conflict";

  return (
    <>
      <ReviewNavigationGuard />
      {conflict ? (
        <ReviewConflict readFieldDrafts={() => collectReviewFieldDrafts(reviewRef.current)} />
      ) : null}
      <div
        ref={reviewRef}
        inert={access.busy || undefined}
        className={conflict ? "hidden" : "flex min-h-dvh min-w-0 flex-col bg-bg text-fg"}
        onDragOver={file.over}
        onDrop={file.drop}
      >
        <input
          type="file"
          aria-label="Open transcript file"
          className="sr-only"
          ref={file.picker}
          accept=".md,.txt,.json,text/markdown,text/plain"
          onChange={({ currentTarget }) => {
            const first = currentTarget.files?.[0];
            currentTarget.value = "";
            if (first) void file.read(first);
          }}
        />
        <TopBar
          searchRef={searchRef}
          newNoteRef={newNoteRef}
          hasDocument={hasDocument}
          playback={playback}
          onStartDemo={startSample}
          onPause={pause}
          onResume={resume}
          onEndSample={stop}
          onOpenTeams={() => setTeamsOpen(true)}
          onOpenFile={file.open}
          onNewNote={() => startNote()}
          onFocusNote={
            conflict || access.busy || importing || playback !== "idle" ? undefined : focusNote
          }
        />

        {hasDocument && (
          <ReviewSections
            written={writtenNote}
            open={openTools}
            read={() => focusSection(readingRef.current ?? transcriptRef.current)}
          />
        )}
        <FileStatus busy={importing} message={file.message} cancel={file.cancel} />
        <section
          aria-label="Review vault"
          className={
            writtenNote
              ? "flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs sm:px-6 sm:text-sm"
              : "flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 text-sm sm:px-6"
          }
        >
          <p className={writtenNote ? "mr-auto text-muted" : "text-muted"}>
            {writtenNote ? (
              <>
                <LockKeyholeOpen
                  className="mr-1.5 inline-block size-3.5 align-text-bottom"
                  aria-hidden="true"
                />
                Vault unlocked · New saves encrypted
              </>
            ) : (
              "Vault unlocked in this tab · new review saves are encrypted."
            )}
            {access.retainedPlaintext ? " Older unencrypted recovery copies are retained." : ""}
            {access.previousFormatRetained
              ? " A copy in the previous Minutes data format is kept for older versions."
              : ""}
          </p>
          {access.previousFormatRetained ? (
            <Button
              size="sm"
              variant="outline"
              disabled={access.busy}
              onClick={() => {
                if (
                  window.confirm(
                    "Remove the previous-format copy? Your current reviews are verified first and stay unchanged. Older Minutes versions will no longer open this browser's reviews.",
                  )
                )
                  void reviewVaultAccess.removePreviousFormat();
              }}
            >
              Remove previous-format copy
            </Button>
          ) : null}
          <CorrectionRecoveryButton onResume={setCorrectionRecovery} />
          <Button
            size="sm"
            variant="outline"
            disabled={access.busy}
            onClick={async () => {
              const unfinished = reviewDrafts.getSnapshot();
              if (
                unfinished.length ||
                teamsOpen ||
                noteOpen ||
                playback !== "idle" ||
                reviewSaveHealth.getSnapshot().state !== "saved"
              ) {
                setLockMessage(
                  unfinished.length
                    ? `Save or clear unfinished work before locking: ${unfinished.join(", ")}.`
                    : "Finish the sample, close dialogs and confirm pending saves before locking.",
                );
                return;
              }
              try {
                await reviewVaultAccess.lock();
                // Notifications from the unlocked review should not remain over
                // the lock screen or reappear on the next unlock.
                toast.dismiss();
                setLockMessage("");
                clearUnlockedReview();
              } catch {
                setLockMessage(
                  "The vault could not lock safely. Keep this tab open and finish any pending save.",
                );
              }
            }}
          >
            Lock review vault
          </Button>
          {lockMessage ? (
            <p role="status" className="w-full text-warning">
              {lockMessage}
            </p>
          ) : null}
        </section>
        <main
          className={
            writtenNote
              ? "mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-4 px-3 py-3 sm:px-6 sm:py-4 lg:flex-row lg:gap-6"
              : "flex min-h-0 flex-1 flex-col gap-6 px-4 py-4 sm:px-6 lg:flex-row lg:gap-8"
          }
        >
          <div
            ref={transcriptRef}
            tabIndex={-1}
            role="region"
            aria-label={writtenNote ? "Note workspace" : "Transcript workspace"}
            className="flex min-h-[55vh] min-w-0 flex-1 scroll-mt-16 flex-col overflow-hidden rounded-sm border border-border bg-surface lg:min-h-0"
          >
            <TranscriptPane
              readingRef={readingRef}
              recovery={correctionRecovery}
              onRecoveryClose={() => setCorrectionRecovery(null)}
              hasDocument={hasDocument}
              samplePlaying={playback !== "idle"}
              onOpenFile={file.open}
              onStartDemo={startSample}
            />
          </div>
          <SidePanel
            toolsRef={toolsRef}
            view={toolsView}
            setView={setToolsView}
            onShowTurns={() => searchRef.current?.focus()}
            hasDocument={hasDocument}
            readFieldDrafts={() => collectReviewFieldDrafts(reviewRef.current)}
            onRecoverPortable={setPortableRecovery}
          />
        </main>
        <footer className="flex min-h-10 flex-wrap items-center justify-center gap-x-5 gap-y-1 border-t border-border px-4 py-1 text-sm text-muted">
          <a href="/overview/">About Minutes</a>
          {" · "}
          <a href="/guide/">Guide</a>{" "}
          <Link
            to="/privacy"
            className="min-h-8 content-center underline-offset-4 hover:text-fg hover:underline"
          >
            Extension privacy
          </Link>
          <Link
            to="/support"
            className="min-h-8 content-center underline-offset-4 hover:text-fg hover:underline"
          >
            Support
          </Link>
          <Link
            to="/changelog"
            className="min-h-8 content-center underline-offset-4 hover:text-fg hover:underline"
          >
            Changelog
          </Link>
          <a
            href="https://github.com/benbenlabs/minutes"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-8 content-center underline-offset-4 hover:text-fg hover:underline"
          >
            GitHub<span className="sr-only"> (new tab)</span>
          </a>
          <a
            href="https://benbenlabs.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-8 content-center underline-offset-4 hover:text-fg hover:underline"
          >
            Minutes by Benben Labs<span className="sr-only"> (new tab)</span>
          </a>
        </footer>
        <TeamsDialog open={teamsOpen && !conflict} onOpenChange={setTeamsOpen} />
        {note && noteOpen && !conflict ? (
          <QuickNoteDialog
            initialBody={note.initialBody}
            onClose={() => setNote(null)}
            onApplied={() => {
              file.clear();
              setLockMessage("");
            }}
            onFocusNote={focusNote}
          />
        ) : null}
        {portableRecovery && !conflict ? (
          <PortableEditorDialog
            request={portableRecovery}
            onClose={() => setPortableRecovery(null)}
            onResume={(copy) => {
              setCorrectionRecovery(copy);
              setPortableRecovery(null);
            }}
          />
        ) : null}
      </div>
    </>
  );
}

type FileState = { busy: boolean; message: string };

// Both the hidden input and dropped files enter here. An earlier read must
// never clear the newer request's status or report a stale success.
function useReviewFile(noteOpen: boolean) {
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [state, report] = useState<FileState>({ busy: false, message: "" });
  useReviewDraft(state.busy, "Transcript import");
  const clear = () => report({ busy: false, message: "" });

  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );

  function cancel() {
    const current = request.current;
    if (!current) return;
    request.current = null;
    current.abort();
    report({
      busy: false,
      message:
        "Import cancelled. Nothing from this import was applied. Keep the source file if you need it later.",
    });
  }

  async function read(input: File) {
    if (noteOpen || !useMinutes.getState().hydrated) {
      toast.message(
        noteOpen
          ? "Finish the new note before opening a file."
          : "Your saved review is still loading. Please open the file again when it is ready.",
      );
      return;
    }
    request.current?.abort();
    const token = new AbortController();
    request.current = token;
    report({ busy: true, message: "" });
    try {
      const outcome = await importTranscriptFile(input, { signal: token.signal });
      if (request.current !== token || token.signal.aborted) return;
      if (outcome.ok) {
        const description = outcome.warnings[0]?.message;
        const title = isManualNote(outcome.document)
          ? "Imported written note"
          : `Imported ${outcome.document.captions.length} turns`;
        toast.success(title, { description });
        clear();
      } else if ("cancelled" in outcome) {
        clear();
      } else {
        const { message, action } = outcome.error;
        report({ busy: false, message: [message, action].join(" ") });
        toast.error(message, { description: action });
      }
    } catch {
      if (request.current === token) {
        const message =
          "Import could not be confirmed. Keep your source file and export the current review before retrying.";
        report({ busy: false, message });
        toast.error(message);
      }
    } finally {
      if (request.current === token) request.current = null;
    }
  }

  function over(event: DragEvent<HTMLDivElement>) {
    const incoming = event.dataTransfer;
    if (
      incoming.types.includes("Files") ||
      Array.from(incoming.items).some((item) => item.kind === "file")
    ) {
      event.preventDefault();
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    const [input] = event.dataTransfer.files;
    if (input) {
      event.preventDefault();
      void read(input);
    }
  }

  return {
    ...state,
    read,
    over,
    drop,
    clear,
    cancel,
    picker,
    pending: () => request.current !== null,
    open: () => picker.current?.click(),
  };
}

function FileStatus({ busy, message, cancel }: FileState & { cancel(): void }) {
  const visible = busy || !!message;
  return (
    <section
      hidden={!visible}
      aria-label="Transcript import status"
      className={
        visible
          ? "flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 text-sm sm:px-6"
          : "hidden"
      }
    >
      <p className="text-muted" role="status">
        {busy ? "Reading transcript… Choosing another file replaces this import." : message}
      </p>
      {busy && (
        <Button onClick={cancel} variant="outline" size="sm">
          Cancel import
        </Button>
      )}
    </section>
  );
}

type SectionProps = { written: boolean; read(): void; open(view: PanelView): void };

function ReviewSections({ written, read, open }: SectionProps) {
  const sections = [
    { name: written ? "Note" : "Transcript", visit: read },
    ...(written ? [] : [{ name: "People", visit: () => open("people") }]),
    { name: "Meetings", visit: () => open("meetings") },
  ];
  const columns = written ? "grid-cols-2" : "grid-cols-3";
  return (
    <nav
      aria-label="Jump to review section"
      className={`sticky top-0 z-20 grid ${columns} gap-1 border-b border-border bg-bg px-4 py-1 sm:px-6`}
    >
      {sections.map(({ name, visit }) => (
        <Button key={name} onClick={visit} variant="ghost" className="bg-bg" size="sm">
          {name}
        </Button>
      ))}
    </nav>
  );
}
