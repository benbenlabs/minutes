import { create } from "zustand";
import { nativeTranscriptCore } from "../lib/native-vault.generated.mjs";
import { createJSONStorage, persist } from "zustand/middleware";
import { assertReviewDocumentChangeAllowed } from "../lib/review-drafts.ts";
import {
  combineArchivedDocuments,
  createTranscriptDocument,
  ensureSpeaker,
  removeGlossaryEntry as removeGlossaryEntryFromDocument,
  removeTranscriptAnnotation,
  setTurnCorrection as setDocumentTurnCorrection,
  setCaptureStatus,
  updateMeetingBrief as updateDocumentMeetingBrief,
  upsertGlossaryEntry as upsertDocumentGlossaryEntry,
  upsertSourceTurn,
  upsertTranscriptAnnotation,
  type AnnotationKind,
  type Attendee,
  type CaptionTurn,
  type CaptureStatus,
  type SessionSource,
  type SpeakerKind,
  type TranscriptDocumentV2,
} from "../lib/caption-types.ts";
import { mergeTranscriptDocuments } from "../lib/export-transcript.ts";
import { captionDeliveryWarning } from "../lib/transcript-contract.generated.ts";
import type { TranscriptMergeResult } from "../lib/merge-transcript.ts";
import type { ParseWarning } from "../lib/export-transcript.ts";
import {
  indexedDbStateStorage,
  reviewSaveHealth,
  reviewVaultBackups,
} from "../lib/review-persistence.ts";
import { prepareReviewRestore, type ReviewBackupPreview } from "../lib/review-backup.ts";
import { restoreReviewCopies, type ReviewRestoreResult } from "../lib/review-restore-action.ts";
import type { NativeMeetingSelection } from "../lib/review-native-restore.ts";
import type { NativeReviewSelection } from "../lib/review-native-copy-plan.ts";
import {
  createReviewEntry,
  retainReviewVersion,
  sameReviewValue,
  reviewLibrarySnapshot,
  type ReviewArchiveEntry,
  type ReviewLibrarySnapshot,
} from "../lib/review-library.ts";

type MinutesState = {
  /** Private working-copy identity. Public meeting IDs can identify many saved
   * versions; revisions also change during ordinary edits. Never persist this. */
  reviewEpoch: number;
  document: TranscriptDocumentV2;
  archives: ReviewArchiveEntry[];
  reviewEvidence?: ReviewLibrarySnapshot["reviewEvidence"];
  source: SessionSource;
  attendees: Attendee[];
  filterSpeaker: string | null;
  query: string;
  stickToLive: boolean;
  selectedTurnIds: string[];
  importWarnings: ParseWarning[];
  hydrated: boolean;
  setHydrated: (value: boolean) => void;
  setQuery: (query: string) => void;
  setFilterSpeaker: (speakerId: string | null) => void;
  setStickToLive: (value: boolean) => void;
  toggleTurnSelection: (turnId: string) => void;
  setTurnSelection: (turnIds: string[], selected: boolean) => void;
  clearSelection: () => void;
  setImportWarnings: (warnings: ParseWarning[]) => void;
  startSession: (options: { title: string; source: SessionSource; attendees?: Attendee[] }) => void;
  upsertCaption: (
    caption: Omit<CaptionTurn, "id" | "updatedAt"> & Partial<Pick<CaptionTurn, "id" | "updatedAt">>,
  ) => void;
  setStatus: (status: CaptureStatus) => void;
  replaceDocument: (document: TranscriptDocumentV2, warnings?: ParseWarning[]) => void;
  mergeDocument: (
    document: TranscriptDocumentV2,
    warnings?: ParseWarning[],
  ) => TranscriptMergeResult;
  restoreLibrary: (
    preview: ReviewBackupPreview,
    expected: ReviewLibrarySnapshot,
  ) => Promise<ReviewRestoreResult>;
  restoreNativeMeetings: (
    selection: NativeMeetingSelection,
    expected: ReviewLibrarySnapshot,
    options?: { signal?: AbortSignal; onCommit?: () => void },
  ) => Promise<ReviewRestoreResult>;
  restoreNativeReviews: (
    selection: NativeReviewSelection,
    expected: ReviewLibrarySnapshot,
    options?: { signal?: AbortSignal; onCommit?: () => void },
  ) => Promise<ReviewRestoreResult>;
  combineArchives: (
    sessionIds: string[],
    options?: { title?: string },
  ) =>
    { ok: true; document: TranscriptDocumentV2; warnings: string[] } | { ok: false; error: string };
  deleteCombinedSources: (combinedSessionId: string) => {
    deleted: number;
    requested: number;
  };
  openArchive: (sessionId: string) => void;
  deleteArchive: (sessionId: string) => void;
  updateSpeakerIdentity: (options: {
    speakerId: string;
    displayName: string;
    kind: SpeakerKind;
    rawLabels?: string[];
  }) => void;
  assignTurns: (turnIds: string[], options: { speakerId?: string; displayName?: string }) => void;
  setTurnCorrection: (turnId: string, text: string) => boolean;
  upsertGlossaryEntry: (options: { id?: string; term: string; replacement: string }) => boolean;
  removeGlossaryEntry: (glossaryId: string) => boolean;
  updateMeetingBrief: (overview: string) => boolean;
  upsertAnnotation: (options: {
    id?: string;
    kind: AnnotationKind;
    text?: string;
    turnIds?: string[];
    done?: boolean;
  }) => boolean;
  removeAnnotation: (annotationId: string) => boolean;
  reset: () => void;
};

function archiveInto(
  state: Pick<MinutesState, "archives" | "document" | "importWarnings" | "source">,
) {
  return retainReviewVersion(state.archives, state.document, state.importWarnings, state.source);
}

function freshDocument() {
  return createTranscriptDocument({
    id: "meeting-empty",
    title: "Minutes · transcript review",
    now: 0,
  });
}

function restoreSnapshot(state: MinutesState) {
  return {
    library: reviewLibrarySnapshot(state),
    ready: state.hydrated && reviewSaveHealth.getSnapshot().state === "saved",
    capturingSample: state.source === "demo" && state.document.captureStatus === "capturing",
  };
}

export const useMinutes = create<MinutesState>()(
  persist(
    (set, get) => ({
      reviewEpoch: 0,
      document: freshDocument(),
      archives: [],
      source: "idle",
      attendees: [],
      filterSpeaker: null,
      query: "",
      stickToLive: true,
      selectedTurnIds: [],
      importWarnings: [],
      hydrated: false,
      setHydrated: (hydrated) => set({ hydrated }),
      setQuery: (query) => set({ query }),
      setFilterSpeaker: (filterSpeaker) => set({ filterSpeaker }),
      setStickToLive: (stickToLive) => set({ stickToLive }),
      toggleTurnSelection: (turnId) =>
        set((state) => ({
          selectedTurnIds: state.selectedTurnIds.includes(turnId)
            ? state.selectedTurnIds.filter((id) => id !== turnId)
            : [...state.selectedTurnIds, turnId],
        })),
      setTurnSelection: (turnIds, selected) =>
        set((state) => {
          const next = new Set(state.selectedTurnIds);
          for (const turnId of turnIds) {
            if (selected) next.add(turnId);
            else next.delete(turnId);
          }
          return { selectedTurnIds: [...next] };
        }),
      clearSelection: () => set({ selectedTurnIds: [] }),
      setImportWarnings: (importWarnings) => set({ importWarnings }),
      startSession: ({ title, source, attendees = [] }) => {
        assertReviewDocumentChangeAllowed();
        const now = Date.now();
        const document = createTranscriptDocument({ title, now, captureStatus: "capturing" });
        attendees.forEach((attendee) => ensureSpeaker(document, attendee.name));
        set((state) => ({
          document,
          reviewEpoch: state.reviewEpoch + 1,
          archives: archiveInto(state),
          source,
          attendees,
          filterSpeaker: null,
          query: "",
          stickToLive: true,
          selectedTurnIds: [],
          importWarnings: [],
        }));
      },
      upsertCaption: (caption) =>
        set((state) => ({
          document: upsertSourceTurn(state.document, {
            sourceTurnId: caption.sourceTurnId,
            rawSpeakerLabel: caption.rawSpeakerLabel,
            text: caption.text,
            at: caption.at,
            updatedAt: caption.updatedAt,
          }),
        })),
      setStatus: (status) =>
        set((state) => ({ document: setCaptureStatus(state.document, status) })),
      replaceDocument: (document, warnings = []) => {
        assertReviewDocumentChangeAllowed();
        set((state) => ({
          document: structuredClone(document),
          reviewEpoch: state.reviewEpoch + 1,
          archives: archiveInto(state),
          source: "imported",
          attendees: [],
          filterSpeaker: null,
          query: "",
          stickToLive: false,
          selectedTurnIds: [],
          importWarnings: structuredClone(warnings),
        }));
      },
      mergeDocument: (incoming, warnings) => {
        assertReviewDocumentChangeAllowed();
        const state = get();
        const result = mergeTranscriptDocuments(state.document, incoming);
        if (!result.ok) return result;
        const importWarnings = warnings ?? state.importWarnings;
        if (!result.changed && sameReviewValue(importWarnings, state.importWarnings)) return result;
        set({
          archives: archiveInto(state),
          document: result.document,
          reviewEpoch: state.reviewEpoch + 1,
          importWarnings: structuredClone(importWarnings),
          source: "imported",
          selectedTurnIds: [],
        });
        return result;
      },
      restoreLibrary: (preview, expected) =>
        restoreReviewCopies({
          expected,
          snapshot: () => restoreSnapshot(get()),
          prepare: (current) => prepareReviewRestore(current, preview),
          apply: (library) =>
            set({ archives: library.archives, reviewEvidence: library.reviewEvidence }),
          confirm: reviewSaveHealth.confirmLibrary,
        }),
      restoreNativeReviews: (selection, expected, options) =>
        restoreReviewCopies({
          onCommit: options?.onCommit,
          expected,
          snapshot: () => restoreSnapshot(get()),
          prepare: (current) =>
            reviewVaultBackups.prepareNativeReviews(current, selection, options),
          apply: (library) =>
            set({ archives: library.archives, reviewEvidence: library.reviewEvidence }),
          confirm: reviewSaveHealth.confirmLibrary,
        }),
      restoreNativeMeetings: (selection, expected, options) =>
        restoreReviewCopies({
          onCommit: options?.onCommit,
          expected,
          snapshot: () => restoreSnapshot(get()),
          prepare: (current) =>
            reviewVaultBackups.prepareNativeMeetings(current, selection, options),
          apply: (library) =>
            set({ archives: library.archives, reviewEvidence: library.reviewEvidence }),
          confirm: reviewSaveHealth.confirmLibrary,
        }),
      combineArchives: (sessionIds, options = {}) => {
        const uniqueIds = [...new Set(sessionIds)];
        const state = get();
        const selectedEntries = uniqueIds
          .map((key) => state.archives.find((entry) => entry.key === key))
          .filter((entry): entry is ReviewArchiveEntry => Boolean(entry));
        const selected = selectedEntries.map((entry) => entry.document);
        if (selected.length !== uniqueIds.length) {
          return { ok: false, error: "One or more selected meetings are no longer available." };
        }
        if (new Set(selected.map((document) => document.id)).size !== selected.length)
          return {
            ok: false,
            error:
              "Choose only one saved version of each meeting to combine. Competing versions need separate review.",
          };
        // Imported snapshots are inactive review evidence even when their source
        // was capturing. End only the inputs to this derived copy, never archives.
        const inputs = selected.map((document) =>
          document.captureStatus === "ended"
            ? document
            : {
                ...document,
                captureStatus: "ended" as const,
                endedAt: document.endedAt ?? document.updatedAt,
              },
        );
        const result = combineArchivedDocuments(inputs, {
          title: options.title,
          now: Date.now(),
        });
        if (!result.changed) {
          return {
            ok: false,
            error:
              result.code === "duplicate-archive"
                ? "Choose each meeting only once."
                : result.code === "invalid-archive"
                  ? "A selected meeting could not be verified. Nothing was combined; your originals are unchanged."
                  : "Choose at least two ended meetings to combine.",
          };
        }
        set((current) => ({
          archives: [
            createReviewEntry(
              result.document,
              captionDeliveryWarning(result.document)
                ? [
                    {
                      code: "caption-delivery-unconfirmed",
                      message: captionDeliveryWarning(result.document),
                    },
                  ]
                : [],
              {
                sourceEntryKeys: selectedEntries.map((entry) => entry.key),
              },
            ),
            ...current.archives,
          ],
        }));
        return { ok: true, document: result.document, warnings: result.warnings };
      },
      deleteCombinedSources: (combinedSessionId) => {
        const state = get();
        const combined = state.archives.find((entry) => entry.key === combinedSessionId);
        const sourceIds = combined?.sourceEntryKeys || [];
        const sourceSet = new Set(sourceIds);
        const deleted = state.archives.filter(
          (entry) => sourceSet.has(entry.key) && entry.key !== combinedSessionId,
        ).length;
        if (deleted) {
          set({
            archives: state.archives.filter(
              (entry) => !sourceSet.has(entry.key) || entry.key === combinedSessionId,
            ),
          });
        }
        return { deleted, requested: sourceIds.length };
      },
      openArchive: (sessionId) => {
        const state = get();
        const archived = state.archives.find((item) => item.key === sessionId);
        if (!archived) return;
        assertReviewDocumentChangeAllowed();
        set({
          document: structuredClone(archived.document),
          reviewEpoch: state.reviewEpoch + 1,
          // Open a working copy. The immutable saved version and its local key
          // stay available, including exact source-version cleanup references.
          archives: archiveInto(state),
          source: "imported",
          filterSpeaker: null,
          query: "",
          selectedTurnIds: [],
          importWarnings: structuredClone(archived.importWarnings),
          stickToLive: false,
        });
      },
      deleteArchive: (sessionId) =>
        set((state) => ({
          archives: state.archives.filter((entry) => entry.key !== sessionId),
        })),
      updateSpeakerIdentity: ({ speakerId, displayName, kind, rawLabels = [] }) =>
        set((state) => {
          const document = structuredClone(state.document);
          const result = nativeTranscriptCore.mergeSpeakerLabels(document, {
            speakerId,
            displayName,
            kind,
            rawLabels,
          });
          return result.changed ? { document } : state;
        }),
      assignTurns: (turnIds, options) =>
        set((state) => {
          const document = structuredClone(state.document);
          const result = nativeTranscriptCore.assignSpeaker(document, { turnIds, ...options });
          if (result.changed) return { document, selectedTurnIds: [] };
          return result.code === "unchanged" ? { selectedTurnIds: [] } : state;
        }),
      setTurnCorrection: (turnId, text) => {
        const current = get().document;
        const document = setDocumentTurnCorrection(current, turnId, text);
        if (document === current) return false;
        set({ document });
        return true;
      },
      upsertGlossaryEntry: (options) => {
        const current = get().document;
        const document = upsertDocumentGlossaryEntry(current, options);
        if (document === current) return false;
        set({ document });
        return true;
      },
      removeGlossaryEntry: (glossaryId) => {
        const current = get().document;
        const document = removeGlossaryEntryFromDocument(current, glossaryId);
        if (document === current) return false;
        set({ document });
        return true;
      },
      updateMeetingBrief: (overview) => {
        const current = get().document;
        const document = updateDocumentMeetingBrief(current, overview);
        if (document === current) return false;
        set({ document });
        return true;
      },
      upsertAnnotation: (options) => {
        const current = get().document;
        const document = upsertTranscriptAnnotation(current, options);
        if (document === current) return false;
        set({ document });
        return true;
      },
      removeAnnotation: (annotationId) => {
        const current = get().document;
        const document = removeTranscriptAnnotation(current, annotationId);
        if (document === current) return false;
        set({ document });
        return true;
      },
      reset: () => {
        assertReviewDocumentChangeAllowed();
        set((state) => ({
          document: freshDocument(),
          reviewEpoch: state.reviewEpoch + 1,
          archives: archiveInto(state),
          source: "idle",
          attendees: [],
          filterSpeaker: null,
          query: "",
          stickToLive: true,
          selectedTurnIds: [],
          importWarnings: [],
        }));
      },
    }),
    {
      // Format v2 library record (docs/FORMAT_V2.md); the vault repository
      // upgrades the v1 record on first unlock and keeps it until cleanup.
      name: "minutes-review-state-v3",
      version: 3,
      // Only hydrate after explicit vault setup/unlock, never during SSR or
      // before the user has authenticated this tab's local library.
      skipHydration: true,
      storage: createJSONStorage(() => indexedDbStateStorage),
      partialize: (state: MinutesState) => reviewLibrarySnapshot(state),
      merge: (persisted, current) => {
        const saved = persisted as ReviewLibrarySnapshot | undefined;
        return saved
          ? {
              ...current,
              document: saved.document,
              reviewEpoch: current.reviewEpoch + 1,
              archives: saved.archives,
              importWarnings: saved.importWarnings,
              reviewEvidence: saved.reviewEvidence,
            }
          : current;
      },
      // Unknown persisted versions fail read validation; never overwrite them by
      // blindly casting an incompatible library to the current document contract.
    },
  ),
);

/** Call only after a successful, explicitly guarded vault lock. Persistence is
 * already closed, so clearing visible memory cannot overwrite saved ciphertext. */
export function clearUnlockedReview() {
  useMinutes.setState({
    reviewEpoch: useMinutes.getState().reviewEpoch + 1,
    document: freshDocument(),
    archives: [],
    reviewEvidence: undefined,
    importWarnings: [],
    hydrated: false,
    source: "idle",
    attendees: [],
    filterSpeaker: null,
    query: "",
    selectedTurnIds: [],
    stickToLive: true,
  });
}
