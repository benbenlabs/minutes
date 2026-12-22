import {
  executeNativeStep,
  unpackNativeStep,
  type NativeStepRequest,
  type NativeStepReply,
} from "./review-native-steps.ts";

// One dedicated module worker per phase. No shared ports, destination storage,
// global page handlers or return channel for input credentials, keys or errors.
const scope = self as unknown as {
  postMessage(value: NativeStepReply): void;
  onmessage: ((event: MessageEvent<NativeStepRequest>) => void) | null;
};
if (typeof document !== "undefined" || typeof self.close !== "function")
  throw new Error("A private backup worker is required.");
const abort = new AbortController();
let active: string | undefined;
scope.onmessage = ({ data }) => {
  if (!data || data.version !== 1 || typeof data.id !== "string" || !data.id) return;
  const { id } = data;
  if (active !== undefined) {
    if (active === id && data.action === "cancel") abort.abort();
    return;
  }
  if (data.action !== "begin") return;
  active = id;
  void (async () => {
    try {
      const result = await executeNativeStep(
        unpackNativeStep(data.step),
        data.access,
        abort.signal,
      );
      abort.signal.throwIfAborted();
      scope.postMessage({ version: 1, id, action: "done", result });
    } catch {
      scope.postMessage({ version: 1, id, action: "failed" });
    } finally {
      scope.onmessage = null;
      self.close();
    }
  })();
};
scope.postMessage({ version: 1, action: "ready" });
