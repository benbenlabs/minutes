/* Private native-library intake. Durable source positions, not caller-provided
 * replacement documents. No automatic restore, source deletion or broadcast. */
(function (root) {
  "use strict";
  const PREFIX = "archive:source:";
  const MAX_BYTES = 7 * 1024 * 1024;
  const fields = {
    begin: ["descriptor"],
    chunks: ["id", "payloadIndex", "chunks"],
    commit: ["id"],
    list: ["offset"],
    preview: ["id", "offset"],
    restore: ["id", "documentIndex", "operationId"],
  };
  const messages = {
    "invalid-message":
      "Choose a valid library-source operation. Nothing was intentionally replaced.",
    "untrusted-sender":
      "Library sources are available only through the private Minutes panel.",
    "library-intake-busy":
      "Another source operation is being verified. Keep the original file and retry this same operation after it finishes.",
    "library-job-client-lost":
      "The requesting panel is no longer available. Saved source pieces remain retained; reopen the original file to resume.",
  };
  const failure = (code) =>
    Object.assign(new Error(messages[code]), { code, retryable: true });
  const validId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  const pageOffset = (offset) =>
    Number.isSafeInteger(offset) && offset >= 0 && offset % 50 === 0;
  function validate(message) {
    if (
      !message ||
      typeof message !== "object" ||
      Array.isArray(message) ||
      message.version !== 2 ||
      typeof message.type !== "string" ||
      !message.type.startsWith(PREFIX)
    )
      throw failure("invalid-message");
    const verb = message.type.slice(PREFIX.length),
      expected = Object.hasOwn(fields, verb) ? fields[verb] : null;
    if (
      !expected ||
      Object.keys(message).length !== expected.length + 2 ||
      !expected.every((key) => Object.hasOwn(message, key)) ||
      new TextEncoder().encode(JSON.stringify(message)).length > MAX_BYTES ||
      (expected.includes("id") && !validId(message.id)) ||
      (expected.includes("offset") && !pageOffset(message.offset)) ||
      (verb === "restore" &&
        (!Number.isSafeInteger(message.documentIndex) ||
          message.documentIndex < 0 ||
          !root.MinutesStorage.validImportOperationId(message.operationId)))
    )
      throw failure("invalid-message");
    return verb;
  }
  function createService(options) {
    let verifying = false,
      inFlight = 0;
    // A panel restores one position at a time, each with its own durable
    // receipt. Reuse the authenticated immutable source for adjacent positions
    // only. The reader itself rechecks vault access and descriptor identity
    // before and after every document read, even for cached payloads.
    let continuation = null;
    let epoch = 0;
    function revoke() {
      epoch++;
      closeContinuation();
    }
    function closeContinuation() {
      if (continuation) {
        clearTimeout(continuation.timer);
        continuation.reader.close();
        continuation = null;
      }
    }
    async function authorize(sender) {
      await options.authorize(sender);
      if (!(await options.clientAlive(sender)))
        throw failure("library-job-client-lost");
    }
    return Object.freeze({
      revoke,
      async handle(message, sender) {
        const verb = validate(message);
        if (
          !options.trusted(sender) ||
          typeof sender.webClientId !== "string" ||
          !sender.webClientId.length
        )
          throw failure("untrusted-sender");
        const heavy = ["commit", "preview", "restore"].includes(verb);
        if (inFlight >= 8 || (heavy && verifying))
          throw failure("library-intake-busy");
        inFlight++;
        if (heavy) verifying = true;
        let reader;
        const began = epoch;
        const checkEpoch = () => {
          if (began !== epoch) throw failure("library-job-client-lost");
        };
        try {
          await authorize(sender);
          checkEpoch();
          const repo = options.repository;
          let result;
          if (verb === "begin") result = await repo.begin(message.descriptor);
          else if (verb === "chunks")
            result = await repo.appendMany(
              message.id,
              message.payloadIndex,
              message.chunks,
            );
          else if (verb === "commit")
            result = {
              ...(await repo.commit(message.id)),
              captionsRestored: false,
              unfinishedEditsApplied: false,
            };
          else if (verb === "list") {
            const items = await repo.list();
            if (
              message.offset >= items.length &&
              !(message.offset === 0 && items.length === 0)
            )
              throw failure("invalid-message");
            result = {
              offset: message.offset,
              total: items.length,
              sources: items
                .slice(message.offset, message.offset + 50)
                .map((item) => ({
                  id: item.descriptor.id,
                  state: item.state,
                  entryCount: item.descriptor.entries.length,
                  ...(item.summary ? { summary: item.summary } : {}),
                })),
            };
          } else {
            // Full source authentication precedes any preview or caption mutation.
            // This verification is outside capture's event queue and retains at
            // most one bounded payload, not the whole decoded backup file.
            if (
              verb === "restore" &&
              continuation &&
              continuation.id === message.id &&
              continuation.client === sender.webClientId &&
              continuation.next === message.documentIndex
            ) {
              clearTimeout(continuation.timer);
              reader = continuation.reader;
              continuation = null;
            } else {
              closeContinuation();
              reader = await repo.open(message.id);
            }
            checkEpoch();
            if (verb === "preview") {
              if (
                message.offset >= reader.documentCount &&
                !(message.offset === 0 && reader.documentCount === 0)
              )
                throw failure("invalid-message");
              const documents = [];
              for (
                let i = message.offset;
                i < Math.min(reader.documentCount, message.offset + 50);
                i++
              ) {
                const document = await reader.readDocument(i);
                documents.push({
                  documentIndex: i,
                  title: document.title.slice(0, 240),
                  titleTruncated: document.title.length > 240,
                  startedAt: document.startedAt,
                  turnCount: document.captions.length,
                  restorable: options.canStore(document),
                });
              }
              result = {
                id: message.id,
                offset: message.offset,
                documentCount: reader.documentCount,
                committedCount: reader.committedCount,
                stagedCount: reader.stagedCount,
                sourceCount: reader.sourceCount,
                committedSourceCount: reader.committedSourceCount,
                stagedSourceCount: reader.stagedSourceCount,
                documents,
              };
            } else {
              if (message.documentIndex >= reader.documentCount)
                throw failure("invalid-message");
              const document = await reader.readDocument(message.documentIndex);
              await authorize(sender);
              checkEpoch();
              result = await options.restore(
                document,
                message,
                sender,
                checkEpoch,
              );
            }
          }
          // A lost page/key after a write is an unconfirmed reply, not rollback.
          // Durable retries use the exact descriptor, positions or import ID.
          await authorize(sender);
          checkEpoch();
          if (
            verb === "restore" &&
            message.documentIndex + 1 < reader.documentCount
          ) {
            const timer = setTimeout(closeContinuation, 5_000);
            continuation = {
              reader,
              timer,
              id: message.id,
              client: sender.webClientId,
              next: message.documentIndex + 1,
            };
            reader = null;
          }
          return result;
        } finally {
          try {
            reader?.close();
          } finally {
            if (heavy) verifying = false;
            inFlight--;
          }
        }
      },
    });
  }
  root.MinutesLibraryIntake = Object.freeze({
    PREFIX,
    MAX_BYTES,
    createService,
  });
})(typeof self !== "undefined" ? self : globalThis);
