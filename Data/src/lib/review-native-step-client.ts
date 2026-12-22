import type {
  NativeStep,
  NativeStepReply,
  NativeStepRequest,
  NativeStepResult,
} from "./review-native-steps.ts";
import type { ReviewVaultHeader } from "./review-vault.ts";
import { packNativeStep } from "./review-native-steps.ts";
import { nativeVaultBackup as B } from "./native-vault.generated.mjs";

// Never include parser output, worker details, private inputs or credentials.
const failed = () => new Error("The private backup operation stopped. Keep the original vault.");
const cancelled = () => new DOMException("Backup preparation stopped.", "AbortError");
export function canIsolateNativeStep(length: number) {
  return (
    length >= 4 * 1024 * 1024 &&
    length <= 128 * 1024 * 1024 &&
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof Worker === "function" &&
    new URL(import.meta.url).origin === window.location.origin
  );
}

/** Private same-origin dedicated worker only. A null result means the module
 * could not start. No key has crossed the channel, so the caller can still
 * use the original tab path. Once dispatched, a failure always stops export. */
export function runNativeStep(
  step: NativeStep,
  header: ReviewVaultHeader,
  key: CryptoKey,
  signal: AbortSignal,
): Promise<NativeStepResult | null> {
  signal.throwIfAborted();
  if (key.extractable !== false || key.type !== "secret" || key.algorithm.name !== "AES-GCM")
    throw failed();
  const id = crypto.randomUUID();
  let worker: Worker;
  try {
    worker = new Worker(new URL("./review-native-step.worker.ts", import.meta.url), {
      type: "module",
      credentials: "omit",
    });
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    let sent = false,
      closed = false;
    const finish = (result?: NativeStepResult | null) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.removeEventListener("message", receive);
      worker.removeEventListener("error", error);
      worker.removeEventListener("messageerror", error);
      worker.terminate();
      if (signal.aborted) reject(cancelled());
      else if (result === undefined) reject(failed());
      else resolve(result);
    };
    function error(event: Event) {
      event.preventDefault();
      finish(sent ? undefined : null);
    }
    function stop() {
      if (closed) return;
      if (!sent) return finish();
      // Keep the queue occupied until the worker acknowledges the abort after
      // the last awaited crypto or Blob operation. A timeout forces teardown.
      try {
        worker.postMessage({ version: 1, id, action: "cancel" } satisfies NativeStepRequest);
      } catch {
        finish();
      }
    }
    function receive(event: MessageEvent<NativeStepReply>) {
      if (closed) return;
      const reply = event.data;
      if (!reply || reply.version !== 1) return finish();
      if (reply.action === "ready") {
        if (sent || signal.aborted || Object.keys(reply).length !== 2) return finish();
        sent = true;
        try {
          const wire = packNativeStep(step);
          const owned = wire.kind === "seal" ? wire.snapshot.bytes : undefined;
          try {
            worker.postMessage(
              {
                version: 1,
                id,
                action: "begin",
                step: wire,
                access: { header, key },
              } satisfies NativeStepRequest,
              owned ? [owned.buffer] : [],
            );
          } finally {
            if (owned?.byteLength) B.releaseScratch(owned);
          }
        } catch {
          finish();
        }
        return;
      }
      if (
        !sent ||
        reply.id !== id ||
        reply.action !== "done" ||
        signal.aborted ||
        Object.keys(reply).length !== 4
      )
        return finish();
      const result = reply.result;
      if (!result || result.kind !== step.kind) return finish();
      if (
        result.kind === "open" &&
        (typeof result.value !== "string" ||
          typeof result.nativeSources !== "boolean" ||
          Object.keys(result).length !== 3)
      )
        return finish();
      if (
        result.kind === "seal" &&
        (!(result.file instanceof Blob) || !result.file.size || Object.keys(result).length !== 2)
      )
        return finish();
      if (result.kind === "verify" && Object.keys(result).length !== 1) return finish();
      finish(result);
    }
    const timer = setTimeout(() => finish(), 300_000);
    worker.addEventListener("message", receive);
    worker.addEventListener("error", error);
    worker.addEventListener("messageerror", error);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}
