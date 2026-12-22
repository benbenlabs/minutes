/* Worker-owned encrypted export jobs. No transcript broadcast, download API,
 * durable-job claim, automatic retry, or key outside the vault controller. */
(function (root) {
  "use strict";
  const PREFIX = "archive:library:";
  const TYPES = new Set(
    ["start", "status", "download", "cancel"].map((verb) => PREFIX + verb),
  );
  const LEASE_MS = 120000;
  const MAX_JOB_MS = 15 * 60 * 1000;
  const CHECK_MS = 5000;
  const identifier = (value) =>
    typeof value === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(value);
  const messages = {
    "invalid-message":
      "The export request was invalid. Reload this page and try again.",
    "untrusted-sender": "This page cannot access library exports.",
    "library-job-unavailable":
      "This export is no longer available. Start a new backup; this request did not download a file.",
    "library-job-busy":
      "Another library export is active. Finish or cancel it before starting another.",
    "library-job-not-ready":
      "The encrypted file is not ready. Check export progress before requesting it.",
    "library-job-cancelled":
      "The export was cancelled. Nothing was downloaded by this job.",
    "library-job-client-lost":
      "The page that started this export is no longer available. Start a new backup.",
    "library-job-expired":
      "The export request expired. Start a new backup; no download was confirmed.",
    "library-empty":
      "There are no saved meetings or retained originals to back up.",
    "backup-unsaved":
      "Finish pending saves before making a backup. Nothing was exported.",
    "vault-locked": "Unlock Minutes and start a new backup.",
    "vault-lock-pending":
      "The export was stopped while the vault was preparing to lock. Start a new backup after unlocking or cancelling the lock.",
    "vault-storage-failed":
      "The saved library could not be read. Keep the vault and original backups, then retry.",
    "library-file-too-large":
      "The complete library exceeds this file format's capacity. Keep the vault and original backups; no complete file was returned.",
    "backup-launch-capacity":
      "The editable meetings exceed the 32 MiB launch backup limit. Nothing was downloaded. Keep this browser profile and previous complete backups. Individual meeting exports do not include every retained original; do not delete those copies.",
    "library-export-failed":
      "The complete library could not be exported safely. Keep the vault and original backups, then retry. No download was confirmed.",
  };
  const failure = (code) => Object.assign(new Error(messages[code]), { code });
  function publicError(cause) {
    const code =
      cause?.name === "AbortError"
        ? "library-job-cancelled"
        : Object.hasOwn(messages, cause?.code)
          ? cause.code
          : "library-export-failed";
    return {
      code,
      message: messages[code],
      retryable: code !== "backup-launch-capacity",
    };
  }
  function validate(message) {
    if (
      !message ||
      typeof message !== "object" ||
      Array.isArray(message) ||
      message.version !== 2 ||
      !TYPES.has(message.type)
    )
      throw failure("invalid-message");
    const field = message.type === PREFIX + "start" ? "operationId" : "jobId";
    if (
      Object.keys(message).length !== 3 ||
      !Object.hasOwn(message, field) ||
      !identifier(message[field])
    )
      throw failure("invalid-message");
  }
  function createManager(options) {
    const now = options.now || Date.now;
    const schedule = options.schedule || setTimeout;
    const clear = options.clear || clearTimeout;
    let active = null;
    const cancelled = new Map();
    const sameOwner = (left, right) =>
      left.webClientId === right.webClientId &&
      left.url === right.url &&
      left.id === right.id;
    function stop(job) {
      if (active !== job) return;
      active = null;
      clear(job.timer);
      job.file = null;
      job.abort.abort();
      job.view?.close();
      cancelled.set(job.id, { owner: job.owner, operationId: job.operationId });
      if (cancelled.size > 8) cancelled.delete(cancelled.keys().next().value);
    }
    async function authorize(owner) {
      await options.authorize(owner);
      if (!(await options.clientAlive(owner)))
        throw failure("library-job-client-lost");
    }
    function check(job) {
      job.abort.signal.throwIfAborted();
      if (active !== job) throw failure("library-job-unavailable");
      if (now() >= job.expiresAt || now() >= job.startedAt + MAX_JOB_MS) {
        stop(job);
        throw failure("library-job-expired");
      }
    }
    async function guard(job, full = false) {
      check(job);
      if (full) await authorize(job.owner);
      else if (!(await options.clientAlive(job.owner)))
        throw failure("library-job-client-lost");
      check(job);
    }
    function watch(job) {
      job.timer = schedule(async () => {
        try {
          await guard(job, true);
          if (active === job) watch(job);
        } catch {
          stop(job);
        }
      }, CHECK_MS);
    }
    function status(job) {
      return {
        jobId: job.id,
        operationId: job.operationId,
        state: job.state,
        startedAt: new Date(job.startedAt).toISOString(),
        ...(job.snapshotAt ? { snapshotAt: job.snapshotAt } : {}),
        progress: { ...job.progress },
        ...(job.error ? { error: { ...job.error } } : {}),
        ...(job.file
          ? { fileBytes: job.file.size, filename: job.filename }
          : {}),
      };
    }
    async function produce(job) {
      let view;
      try {
        const prepared = await options.prepare(job.owner, job.abort.signal);
        view = prepared.view;
        job.view = view;
        await guard(job, true);
        job.snapshotAt = prepared.snapshotAt;
        const B = root.MinutesStorage,
          E = root.MinutesReviewEvidence;
        const G = root.MinutesLibraryEvidence,
          S = root.MinutesSession;
        const records = B.createRepository(view.area, S);
        const evidence = E.createRepository(view.area, S);
        const sources = G.createRepository(view.area, S);
        const index = await records.loadIndex();
        if (
          !index.sessionIds.length &&
          !(await evidence.hasRetainedData()) &&
          !(await sources.list()).length
        )
          throw failure("library-empty");
        job.progress.totalDocuments = index.sessionIds.length;
        job.state = "encrypting";
        // Complete the read/validation activation before yielding. Otherwise
        // the generator's awaited read result retains the full input graph
        // while the consumer allocates its native encryption buffers.
        async function prepareDocument(id) {
          const { document } = await records.loadDocument(id, {
            required: true,
          });
          await guard(job);
          return root.MinutesVaultLibraryCatalog.prepareDocument(document, S);
        }
        async function* documents() {
          for (const id of index.sessionIds) {
            await guard(job);
            yield await prepareDocument(id);
            // Iteration resumes only after the writer accepts this document.
            job.progress.documentsPrepared++;
          }
        }
        const file = await view.sealLibrary(
          {
            documents: documents(),
            evidence: {
              exportUploads: async (visit, settings) => {
                const counts = await evidence.exportUploads(async (upload) => {
                  await guard(job);
                  await visit(upload);
                }, settings);
                job.progress.reviewOriginals = counts.committedCount;
                job.progress.unfinishedReviewUploads = counts.stagedCount;
              },
            },
            sources: {
              exportRecords: async (visit, settings) => {
                const counts = await sources.exportRecords(async (record) => {
                  await guard(job);
                  await visit(record);
                }, settings);
                job.progress.libraryOriginals = counts.committedCount;
                job.progress.unfinishedLibraryUploads = counts.stagedCount;
              },
            },
            exportedAt: job.snapshotAt,
            extensionVersion: prepared.extensionVersion,
          },
          S,
        );
        await guard(job, true);
        if (!(file instanceof Blob)) throw failure("library-export-failed");
        job.file = file;
        job.filename = `Minutes-backup-${job.snapshotAt.replace(/[:.]/g, "-")}.mnlibrary`;
        job.state = "ready";
      } catch (cause) {
        if (active === job && !job.abort.signal.aborted) {
          job.file = null;
          job.error = publicError(cause);
          job.state = "failed";
        }
      } finally {
        view?.close();
        job.view = null;
      }
    }
    return Object.freeze({
      async handle(message, sender) {
        validate(message);
        if (
          !options.trusted(sender) ||
          typeof sender?.webClientId !== "string" ||
          !sender.webClientId.length ||
          sender.webClientId.length > 256
        )
          throw failure("untrusted-sender");
        const owner = {
          id: sender.id,
          url: sender.url,
          webClientId: sender.webClientId,
          origin: sender.origin,
          frameId: sender.frameId,
          documentLifecycle: sender.documentLifecycle,
        };
        try {
          await authorize(owner);
        } catch (cause) {
          if (active && sameOwner(active.owner, owner)) stop(active);
          throw cause;
        }
        if (message.type === PREFIX + "start") {
          if (active) {
            check(active);
            if (
              sameOwner(active.owner, owner) &&
              active.operationId === message.operationId
            )
              return status(active);
            throw failure("library-job-busy");
          }
          for (const [id, previous] of cancelled)
            if (
              sameOwner(previous.owner, owner) &&
              previous.operationId === message.operationId
            )
              return {
                jobId: id,
                operationId: previous.operationId,
                state: "cancelled",
              };
          const startedAt = now();
          const job = {
            id: crypto.randomUUID(),
            operationId: message.operationId,
            owner,
            startedAt,
            expiresAt: startedAt + LEASE_MS,
            snapshotAt: null,
            state: "preparing",
            file: null,
            filename: null,
            error: null,
            view: null,
            abort: new AbortController(),
            timer: null,
            progress: {
              documentsPrepared: 0,
              totalDocuments: null,
              reviewOriginals: 0,
              unfinishedReviewUploads: 0,
              libraryOriginals: 0,
              unfinishedLibraryUploads: 0,
            },
          };
          active = job;
          watch(job);
          // Deliberately not an awaited long RPC. This operation is transient:
          // worker loss makes its ID unavailable, never implicitly successful.
          void produce(job).catch((cause) => {
            if (active === job) {
              job.file = null;
              job.error = publicError(cause);
              job.state = "failed";
            }
          });
          return status(job);
        }
        if (
          !active ||
          active.id !== message.jobId ||
          !sameOwner(active.owner, owner)
        ) {
          const previous = cancelled.get(message.jobId);
          if (
            message.type === PREFIX + "cancel" &&
            previous &&
            sameOwner(previous.owner, owner)
          )
            return { jobId: message.jobId, state: "cancelled" };
          throw failure("library-job-unavailable");
        }
        const job = active;
        check(job);
        if (message.type === PREFIX + "cancel") {
          stop(job);
          return { jobId: message.jobId, state: "cancelled" };
        }
        job.expiresAt = now() + LEASE_MS;
        if (message.type === PREFIX + "download") {
          if (job.state !== "ready" || !job.file)
            throw failure("library-job-not-ready");
          await guard(job, true);
          return { ...status(job), file: job.file };
        }
        return status(job);
      },
      revokeAll() {
        if (active) stop(active);
      },
    });
  }
  root.MinutesLibraryJobs = Object.freeze({
    PREFIX,
    LEASE_MS,
    CHECK_MS,
    MAX_JOB_MS,
    createManager,
  });
})(typeof self !== "undefined" ? self : globalThis);
