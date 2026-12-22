import type { NativeReviewFileReader } from "./review-native-reader-client.ts";
import type { createReviewVaultRepository } from "./review-vault-repository.ts";

type SourceSink = Pick<
  ReturnType<typeof createReviewVaultRepository>["nativeSources"],
  "begin" | "appendMany" | "commit"
>;
export type NativeIntakeProgress = Readonly<{
  phase: "retaining" | "verifying" | "retained";
  confirmedChunks: number;
  totalChunks: number;
}>;

/** Retain the complete authenticated original before any editable recovery.
 * Ownership must already be explicitly enabled by the caller. This operation
 * never enables ownership, applies meetings/drafts, deletes staging or retries
 * an uncertain write. Reopening the same original resumes via exact positional
 * idempotence; a pending write first needs the repository's explicit retry.
 * The caller owns the reader and a generation-bound vault access capability.
 */
export async function retainNativeReviewSource(
  reader: Pick<NativeReviewFileReader, "source" | "readChunks">,
  sink: SourceSink,
  options: {
    assertAvailable: () => void;
    signal?: AbortSignal;
    progress?: (value: NativeIntakeProgress) => void;
  },
) {
  const { assertAvailable, signal, progress } = options;
  const check = () => {
    signal?.throwIfAborted();
    assertAvailable();
  };
  check();
  const source = structuredClone(reader.source);
  // Canonical begin authenticates the descriptor and source identity before
  // any loop bounds are trusted. All source payloads, including the catalog,
  // nested originals and unfinished evidence, are retained in their own order.
  await sink.begin(source);
  check();
  const totalChunks = source.entries.reduce((sum, entry) => sum + entry.chunkCount, 0);
  let confirmedChunks = 0;
  const report = (phase: NativeIntakeProgress["phase"]) => {
    check();
    progress?.(Object.freeze({ phase, confirmedChunks, totalChunks }));
    check();
  };
  report("retaining");
  for (let position = 0; position < source.entries.length; position++) {
    const count = source.entries[position]!.chunkCount;
    for (let start = 0; start < count;) {
      check();
      const chunks = await reader.readChunks(position, start);
      check();
      // Never advance on an empty, repeated, skipped or oversized worker reply.
      // The canonical sink verifies exact chunk lengths/content before saving.
      if (
        !Array.isArray(chunks) ||
        !chunks.length ||
        chunks.length > 8 ||
        start + chunks.length > count ||
        chunks.some((chunk, offset) => !chunk || chunk.index !== start + offset)
      )
        throw new Error(
          "Backup reading returned an incomplete batch. Keep the original file and reopen it to resume; saved pieces remain retained.",
        );
      await sink.appendMany(source.id, position, chunks);
      check();
      start += chunks.length;
      confirmedChunks += chunks.length;
      report("retaining");
    }
  }
  report("verifying");
  // Commit reopens/verifies the stored graph, including on an idempotent resume.
  // Abort after a durable commit is not rollback and must not report success.
  await sink.commit(source.id, { signal });
  check();
  report("retained");
  return Object.freeze({
    sourceId: source.id,
    status: "retained" as const,
    meetingsRestored: false as const,
    unfinishedEditsApplied: false as const,
  });
}
