import { attachNativeReviewReader } from "./review-native-worker-runtime.ts";

// Dedicated module worker. The cast avoids mixing DOM and WebWorker lib globals
// in the app's TS project; the runtime exposes only these two standard methods.
attachNativeReviewReader(self as unknown as Parameters<typeof attachNativeReviewReader>[0]);
