/* Dedicated-worker native file preview. No storage or runtime messaging. Keep
 * one immutable input Blob and at most one decoded payload cache, not a library. */
(function (root) {
  "use strict";
  const invalid = () =>
    new Error(
      "The native backup could not be verified. Keep the original file; nothing was imported.",
    );
  function create(file, existingIds, progress) {
    const S = root.MinutesSession,
      E = root.MinutesReviewEvidence;
    const F = root.MinutesVaultLibraryFile,
      L = root.MinutesVaultLibraryCatalog;
    const G = root.MinutesLibraryEvidence,
      P = root.MinutesPanelState;
    const abort = new AbortController();
    let reader = null,
      descriptor = null,
      cached = null,
      busy = false;
    function close() {
      abort.abort();
      reader?.close();
      reader = null;
      descriptor = null;
      cached = null;
      file = null;
    }
    async function exclusive(work) {
      abort.signal.throwIfAborted();
      if (busy) throw invalid();
      busy = true;
      try {
        const result = await work();
        abort.signal.throwIfAborted();
        return result;
      } finally {
        busy = false;
      }
    }
    return Object.freeze({
      unlock: (credential, method) =>
        exclusive(async () => {
          if (reader) throw invalid();
          let prepared;
          try {
            progress("decrypting");
            const transport = await F.open(file, credential, method, {
              signal: abort.signal,
            });
            prepared = transport;
            progress("validating");
            prepared = await L.openNative(transport, S, {
              signal: abort.signal,
            });
            const identity = await G.describe(prepared, {
              signal: abort.signal,
            });
            const identities = [];
            let olderDocuments = 0,
              snapshots = 0;
            for (let i = 0; i < prepared.documentCount; i++) {
              const document = await prepared.readDocument(i);
              const checked = S.inspectV2Document(document, document.captions);
              if (!checked.ok) throw invalid();
              if (checked.addedFields.length) olderDocuments++;
              if (document.captureStatus !== "ended") snapshots++;
              identities.push({ id: document.id });
            }
            abort.signal.throwIfAborted();
            descriptor = identity;
            reader = prepared;
            prepared = null;
            progress("ready");
            abort.signal.throwIfAborted();
            return {
              encrypted: false,
              native: true,
              documentCount: reader.documentCount,
              sourceId: descriptor.id,
              identities: P.importIdentitySummary(identities, existingIds),
              evidenceCounts: {
                committedCount: 1,
                stagedCount: reader.stagedCount + reader.stagedSourceCount,
              },
              nativeCounts: {
                originals: reader.committedCount + reader.committedSourceCount,
                unfinished: reader.stagedCount + reader.stagedSourceCount,
              },
              olderDocuments,
              snapshots,
              hasReviewData: false,
              uploads: [
                {
                  kind: "native",
                  descriptor: structuredClone(descriptor),
                  state: "committed",
                  chunkCount: descriptor.entries.reduce(
                    (sum, item) => sum + item.chunkCount,
                    0,
                  ),
                },
              ],
            };
          } finally {
            prepared?.close();
          }
        }),
      chunks: (payloadIndex, start) =>
        exclusive(async () => {
          if (
            !reader ||
            !descriptor ||
            !Number.isSafeInteger(payloadIndex) ||
            payloadIndex < 0 ||
            payloadIndex >= descriptor.entries.length ||
            !Number.isSafeInteger(start) ||
            start < 0 ||
            start >= descriptor.entries[payloadIndex].chunkCount
          )
            throw invalid();
          if (cached?.payloadIndex !== payloadIndex) {
            cached = null;
            const text =
              payloadIndex === reader.entryCount - 1
                ? await reader.readCatalog()
                : await reader.readPayload(payloadIndex);
            abort.signal.throwIfAborted();
            cached = { payloadIndex, text };
          }
          const result = [],
            end = Math.min(
              start + E.MAX_BATCH_CHUNKS,
              descriptor.entries[payloadIndex].chunkCount,
            );
          for (let index = start; index < end; index++)
            result.push({
              index,
              text: cached.text.slice(
                index * E.CHUNK_CHARS,
                (index + 1) * E.CHUNK_CHARS,
              ),
            });
          return result;
        }),
      close,
    });
  }
  root.MinutesNativeReader = Object.freeze({ create });
})(typeof self !== "undefined" ? self : globalThis);
