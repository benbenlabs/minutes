import {
  inspectReviewDraftRecovery,
  invalidReviewDraft,
  parseReviewDraftRecord,
  reviewDraftRecordName,
  REVIEW_DRAFT_FORMAT,
  type ReviewDraftAnchor,
  type ReviewDraftSnapshot,
  type ReviewDraftClosed,
  type ReviewDraftEdit,
} from "./review-draft-record.ts";
import {
  nativeVaultCore,
  nativeVaultBackupSet,
  nativeVaultLibraryFile,
} from "./native-vault.generated.mjs";
import type { createReviewVaultSession } from "./review-vault.ts";

/** Format v2 draft-journal scope (docs/FORMAT_V2.md). */
export const reviewDraftJournalPrefix = (vaultId: string) => `minutes-review-drafts:v2:${vaultId}:`;
import type { ReviewVaultRecordStore } from "./review-vault-record-store.ts";

type Session = ReturnType<typeof createReviewVaultSession>;
type Serial = <T>(operation: () => Promise<T>) => Promise<T>;
type Pending = {
  draftId: string;
  operation: "start" | "update" | "close";
  revision: number;
  expected: Map<string, string | undefined>;
  changes: Map<string, string | undefined>;
  libraryBaseline?: string;
};
export class ReviewDraftConflict extends Error {
  constructor() {
    super(
      "This unfinished-work copy changed or was closed in another tab. Nothing was replaced. Keep this editor open and recover it as a separate copy.",
    );
    this.name = "ReviewDraftConflict";
  }
}

/** Owned by the review repository: shares its serialized queue, unlocked session
 * and lock barrier. Never writes the committed library. All crypto finishes before
 * entering an IDB CAS; failed/unknown writes retain exact ciphertext for retry.
 * There is no automatic application, collection, retry, deletion or pruning. */
export function createReviewDraftJournal(
  session: Session,
  store: ReviewVaultRecordStore,
  serialize: Serial,
  requireReady: () => void,
  libraryKey: string,
  confirmReviewBaseline: (value: string) => Promise<string>,
) {
  let pending: Pending | null = null;
  // One bounded in-memory base, reused only while exact stored ciphertext still
  // matches. Never a fallback for missing/corrupt disk evidence; clear on lock.
  let cachedAnchor: {
    draftId: string;
    ciphertext: string;
    anchor: ReviewDraftAnchor;
    turns: Set<string>;
  } | null = null;
  const rememberAnchor = (anchor: ReviewDraftAnchor, ciphertext: string) => {
    const document = JSON.parse(anchor.document) as { captions: { id: string }[] };
    cachedAnchor = {
      draftId: anchor.draftId,
      ciphertext,
      anchor,
      turns: new Set(document.captions.map((turn) => turn.id)),
    };
    return cachedAnchor;
  };
  const checkTargets = (base: NonNullable<typeof cachedAnchor>, snapshot: ReviewDraftSnapshot) => {
    if (
      base.anchor.documentSha256 !== snapshot.documentSha256 ||
      base.draftId !== snapshot.draftId ||
      snapshot.edits.some((edit) => edit.kind === "correction" && !base.turns.has(edit.turnId))
    )
      throw invalidReviewDraft();
  };
  const prefix = () => reviewDraftJournalPrefix(session.getHeader().vaultId);
  const keys = (draftId: string) => {
    reviewDraftRecordName(draftId, "anchor");
    const scope = `${prefix()}${draftId}:`;
    return { anchor: `${scope}anchor`, snapshot: `${scope}snapshot`, closed: `${scope}closed` };
  };
  const guarded = <T>(operation: () => Promise<T>) =>
    serialize(async () => {
      requireReady();
      return operation();
    });
  const idle = () => {
    if (pending)
      throw new Error(
        "Retry or recover the exact unconfirmed draft operation before changing another draft. Keep this editor open.",
      );
  };
  const seal = async (draftId: string, kind: "anchor" | "snapshot" | "closed", value: string) => {
    const name = reviewDraftRecordName(draftId, kind);
    const encrypted = await session.sealDraftRecord(name, value);
    if ((await session.openDraftRecord(name, encrypted)) !== value) throw invalidReviewDraft();
    return encrypted;
  };
  const open = async (
    draftId: string,
    kind: "anchor" | "snapshot" | "closed",
    value: string | undefined,
  ) => {
    if (value === undefined) throw invalidReviewDraft();
    const name = reviewDraftRecordName(draftId, kind);
    return parseReviewDraftRecord(name, await session.openDraftRecord(name, value));
  };
  const verifyVaultScope = async (library: string | undefined) => {
    try {
      if (library === undefined) throw Error();
      const prepared = session.prepareRecordRead(library);
      if (
        (await nativeVaultCore.fingerprint(prepared.header)) !==
        (await nativeVaultCore.fingerprint(session.getHeader()))
      )
        throw Error();
      return prepared;
    } catch {
      throw new Error(
        "The saved vault changed or is unavailable. Keep this editor and its original recovery key; no draft save was confirmed.",
      );
    }
  };
  const decode = async (draftId: string, expected: Map<string, string | undefined>) => {
    const K = keys(draftId);
    if (expected.get(K.closed) !== undefined) {
      if (expected.get(K.anchor) !== undefined || expected.get(K.snapshot) !== undefined)
        throw invalidReviewDraft();
      const closed = await open(draftId, "closed", expected.get(K.closed));
      if (closed.kind !== "closed") throw invalidReviewDraft();
      if (cachedAnchor?.draftId === draftId) cachedAnchor = null;
      return { state: "closed" as const, closed, expected, K };
    }
    const anchorCiphertext = expected.get(K.anchor);
    if (anchorCiphertext === undefined) throw invalidReviewDraft();
    let base = cachedAnchor;
    if (!base || base.draftId !== draftId || base.ciphertext !== anchorCiphertext) {
      const anchor = await open(draftId, "anchor", anchorCiphertext);
      if (anchor.kind !== "anchor") throw invalidReviewDraft();
      base = rememberAnchor(anchor, anchorCiphertext);
    }
    const snapshot = await open(draftId, "snapshot", expected.get(K.snapshot));
    if (snapshot.kind !== "snapshot") throw invalidReviewDraft();
    checkTargets(base, snapshot);
    return { state: "open" as const, anchor: base.anchor, base, snapshot, expected, K };
  };
  const read = async (draftId: string, confirmVault = false) => {
    const K = keys(draftId);
    // Confirmation reads scope and draft in one readonly transaction. Ordinary
    // recovery reads may still inspect held old-vault evidence for explicit copy.
    const expected = await store.read(
      confirmVault ? [...Object.values(K), libraryKey] : Object.values(K),
    );
    if (confirmVault) {
      await verifyVaultScope(expected.get(libraryKey));
      expected.delete(libraryKey);
    }
    return decode(draftId, expected);
  };
  const attempt = async () => {
    if (!pending) throw new Error("No unconfirmed draft operation is waiting for retry.");
    const held = pending;
    const actual = await store.read([libraryKey, ...held.expected.keys()]);
    const library = actual.get(libraryKey);
    // A stale review tab may preserve its separate draft alongside newer peer
    // reviews, but must never write into a replaced/different vault. The current
    // library bytes are a read-only transaction guard, not a new write baseline.
    await verifyVaultScope(library);
    const committed = [...held.expected].every(
      ([key, previous]) =>
        actual.get(key) === (held.changes.has(key) ? held.changes.get(key) : previous),
    );
    if (!committed) {
      if (held.libraryBaseline !== undefined && library !== held.libraryBaseline)
        throw new ReviewDraftConflict();
      if ([...held.expected].some(([key, previous]) => actual.get(key) !== previous))
        throw new ReviewDraftConflict();
      await store.commit(new Map([...held.expected, [libraryKey, library]]), held.changes);
    }
    pending = null;
    if (held.operation === "close" && cachedAnchor?.draftId === held.draftId) cachedAnchor = null;
    return { revision: held.revision };
  };
  const close = (
    draftId: string,
    expectedRevision: number,
    updatedAt: number,
    confirmedReview?: string,
  ) =>
    guarded(async () => {
      idle();
      const saved = await read(draftId);
      if (saved.state !== "open" || saved.snapshot.revision !== expectedRevision)
        throw new ReviewDraftConflict();
      if (updatedAt < saved.snapshot.updatedAt) throw invalidReviewDraft();
      const libraryBaseline =
        confirmedReview === undefined ? undefined : await confirmReviewBaseline(confirmedReview);
      const closed: ReviewDraftClosed = {
        format: REVIEW_DRAFT_FORMAT,
        version: 1,
        kind: "closed",
        draftId,
        documentSha256: saved.anchor.documentSha256,
        revision: expectedRevision + 1,
        updatedAt,
      };
      const encrypted = await seal(draftId, "closed", JSON.stringify(closed));
      pending = {
        draftId,
        operation: "close",
        revision: closed.revision,
        expected: saved.expected,
        libraryBaseline,
        changes: new Map([
          [saved.K.anchor, undefined],
          [saved.K.snapshot, undefined],
          [saved.K.closed, encrypted],
        ]),
      };
      return attempt();
    });
  return {
    hasPending: () => pending !== null,
    getPending: () =>
      pending && {
        draftId: pending.draftId,
        operation: pending.operation,
        revision: pending.revision,
      },
    // Called only when the owning repository safely clears its memory-only key.
    reset() {
      pending = null;
      cachedAnchor = null;
    },
    start(anchor: ReviewDraftAnchor, snapshot: ReviewDraftSnapshot) {
      const anchorRaw = JSON.stringify(anchor);
      const snapshotRaw = JSON.stringify(snapshot);
      return guarded(async () => {
        idle();
        const checked = await inspectReviewDraftRecovery(
          JSON.parse(anchorRaw),
          JSON.parse(snapshotRaw),
          null,
        );
        if (checked.snapshot.revision !== 1) throw invalidReviewDraft();
        const draftId = checked.anchor.draftId;
        const K = keys(draftId);
        const expected = await store.read(Object.values(K));
        if ([...expected.values()].some((value) => value !== undefined))
          throw new ReviewDraftConflict();
        const encryptedAnchor = await seal(draftId, "anchor", anchorRaw);
        const encryptedSnapshot = await seal(draftId, "snapshot", snapshotRaw);
        rememberAnchor(checked.anchor, encryptedAnchor);
        pending = {
          draftId,
          operation: "start",
          revision: 1,
          expected,
          changes: new Map([
            [K.anchor, encryptedAnchor],
            [K.snapshot, encryptedSnapshot],
          ]),
        };
        return attempt();
      });
    },
    update(draftId: string, expectedRevision: number, edits: ReviewDraftEdit[], updatedAt: number) {
      const rawEdits = JSON.stringify(edits);
      return guarded(async () => {
        idle();
        const saved = await read(draftId);
        if (saved.state !== "open" || saved.snapshot.revision !== expectedRevision)
          throw new ReviewDraftConflict();
        const snapshot: ReviewDraftSnapshot = {
          ...saved.snapshot,
          revision: expectedRevision + 1,
          updatedAt,
          edits: JSON.parse(rawEdits),
        };
        if (updatedAt < saved.snapshot.updatedAt) throw invalidReviewDraft();
        const raw = JSON.stringify(snapshot);
        const checked = await parseReviewDraftRecord(
          reviewDraftRecordName(draftId, "snapshot"),
          raw,
        );
        if (checked.kind !== "snapshot") throw invalidReviewDraft();
        checkTargets(saved.base, checked);
        const encrypted = await seal(draftId, "snapshot", raw);
        pending = {
          draftId,
          operation: "update",
          revision: snapshot.revision,
          expected: saved.expected,
          changes: new Map([[saved.K.snapshot, encrypted]]),
        };
        return attempt();
      });
    },
    /** Explicit discard; Save cleanup must use closeAfterSave's exact guard. */
    close(draftId: string, expectedRevision: number, updatedAt: number) {
      return close(draftId, expectedRevision, updatedAt);
    },
    closeAfterSave(
      draftId: string,
      expectedRevision: number,
      updatedAt: number,
      confirmedReview: string,
    ) {
      return close(draftId, expectedRevision, updatedAt, confirmedReview);
    },
    retry: () => guarded(attempt),
    /** In-memory recovery preview, including a failed start not yet discoverable
     * on disk. Does not acknowledge a save or discard the exact pending write. */
    readPending: () =>
      guarded(async () => {
        if (!pending) throw new Error("No unconfirmed draft operation is waiting for recovery.");
        const K = keys(pending.draftId);
        const anchor = await open(
          pending.draftId,
          "anchor",
          pending.changes.get(K.anchor) ?? pending.expected.get(K.anchor),
        );
        const snapshot = await open(
          pending.draftId,
          "snapshot",
          pending.changes.get(K.snapshot) ?? pending.expected.get(K.snapshot),
        );
        if (anchor.kind !== "anchor" || snapshot.kind !== "snapshot") throw invalidReviewDraft();
        await inspectReviewDraftRecovery(anchor, snapshot, null);
        return { operation: pending.operation, revision: pending.revision, anchor, snapshot };
      }),
    /** Explicit decision AFTER the caller has recovered/exported or chosen to
     * discard its in-memory edits. Never delete a durable copy or claim an
     * ambiguous earlier commit was cancelled. A failed read leaves the barrier. */
    releasePending(expected: {
      draftId: string;
      operation: Pending["operation"];
      revision: number;
    }) {
      const intent = { ...expected };
      return guarded(async () => {
        if (
          !pending ||
          pending.draftId !== intent.draftId ||
          pending.operation !== intent.operation ||
          pending.revision !== intent.revision
        )
          throw new ReviewDraftConflict();
        const actual = await store.read([...pending.expected.keys()]);
        const confirmed = [...pending.expected].every(
          ([key, previous]) =>
            actual.get(key) === (pending!.changes.has(key) ? pending!.changes.get(key) : previous),
        );
        pending = null;
        cachedAnchor = null;
        return {
          state: confirmed ? ("confirmed" as const) : ("released-unconfirmed" as const),
          durableCopiesUntouched: true as const,
        };
      });
    },
    read: (draftId: string, confirmVault = false) =>
      guarded(async () => {
        const result = await read(draftId, confirmVault);
        return result.state === "closed"
          ? { state: "closed" as const, closed: result.closed }
          : {
              state: "open" as const,
              anchor: structuredClone(result.anchor),
              snapshot: result.snapshot,
            };
      }),
    /** Point-in-time SAVED records, not a promise that every open editor is
     * saved. Pending operations must be resolved explicitly before collection.
     * No disk writes, closure markers exported, or partially verified result. */
    readBackupSnapshot: () =>
      guarded(async () => {
        const { details, drafts } = await readBackupRecordsInsideQueue();
        return { library: details.value, drafts };
      }),
    // Private to the owning repository. Authenticate the exact library
    // from the transaction before returning any draft or saved content.
    readBackupRecordsInsideQueue,
    list: () =>
      guarded(async () => {
        if (!store.listKeys)
          throw new Error(
            "This storage adapter cannot discover unfinished-work copies. No empty result was confirmed.",
          );
        const scope = prefix();
        const found = await store.listKeys(scope);
        const candidates = new Map<string, Set<string>>();
        for (const key of found) {
          if (!key.startsWith(scope)) throw invalidReviewDraft();
          const [draftId, kind, extra] = key.slice(scope.length).split(":");
          if (!draftId || extra !== undefined || !["anchor", "snapshot", "closed"].includes(kind!))
            throw invalidReviewDraft();
          reviewDraftRecordName(draftId, "anchor");
          const kinds = candidates.get(draftId) ?? new Set<string>();
          kinds.add(kind!);
          candidates.set(draftId, kinds);
        }
        // Discovery is keys-only, not a claim that ciphertext has been verified.
        // The caller must read/authenticate each candidate before showing its data.
        return [...candidates].map(([draftId, kinds]) => ({
          draftId,
          state:
            kinds.size === 1 && kinds.has("closed")
              ? ("closed-candidate" as const)
              : kinds.size === 2 && kinds.has("anchor") && kinds.has("snapshot")
                ? ("candidate" as const)
                : ("incomplete" as const),
        }));
      }),
  };

  async function readBackupRecordsInsideQueue(
    extraKeys: readonly string[] = [],
    native = false,
    signal?: AbortSignal,
    knownCiphertext?: string,
  ) {
    requireReady();
    signal?.throwIfAborted();
    idle();
    if (!store.readScope)
      throw new Error(
        "This storage adapter cannot read a consistent recovery snapshot. No backup was produced.",
      );
    const scope = prefix();
    const guards = [...new Set([libraryKey, ...extraKeys])];
    // Pin the adapter’s immutable string values and missing keys before any
    // asynchronous check. A live map must not change the later comparison fence.
    const records = new Map(
      await store.readScope(scope, guards, {
        maxGuardBytes: native
          ? nativeVaultLibraryFile.MAX_FILE_BYTES
          : nativeVaultBackupSet.MAX_FILE_BYTES,
        ...(native ? { maxBytes: nativeVaultLibraryFile.MAX_FILE_BYTES } : {}),
      }),
    );
    // Share a previous immutable value only on byte-for-byte equality.
    // Authenticate the transaction in full even on the equal path.
    if (native && knownCiphertext !== undefined && records.get(libraryKey) === knownCiphertext)
      records.set(libraryKey, knownCiphertext);
    const libraryCiphertext = records.get(libraryKey);
    signal?.throwIfAborted();
    const prepared = await verifyVaultScope(libraryCiphertext);
    signal?.throwIfAborted();
    const candidates = new Set<string>();
    for (const [key, value] of records) {
      if (guards.includes(key)) continue;
      if (!key.startsWith(scope) || value === undefined) throw invalidReviewDraft();
      const [draftId, kind, extra] = key.slice(scope.length).split(":");
      if (!draftId || extra !== undefined || !["anchor", "snapshot", "closed"].includes(kind!))
        throw invalidReviewDraft();
      reviewDraftRecordName(draftId, "anchor");
      candidates.add(draftId);
    }
    const drafts: { anchor: ReviewDraftAnchor; snapshot: ReviewDraftSnapshot }[] = [];
    for (const draftId of [...candidates].sort()) {
      signal?.throwIfAborted();
      const K = keys(draftId);
      const saved = await decode(
        draftId,
        new Map(Object.values(K).map((key) => [key, records.get(key)])),
      );
      // Authenticate closed markers too: an unverified marker must never be
      // treated as permission to omit a potentially recoverable draft.
      if (saved.state === "open")
        drafts.push({ anchor: structuredClone(saved.anchor), snapshot: saved.snapshot });
    }
    signal?.throwIfAborted();
    // The encrypted draft rows can be released once they have all been
    // authenticated. Only the exact transaction guards enter native export.
    if (native) {
      for (const key of records.keys()) if (!guards.includes(key)) records.delete(key);
    }
    const details = await prepared.open(libraryKey, signal);
    signal?.throwIfAborted();
    return { drafts, records, details };
  }
}
