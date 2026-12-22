import { attachRetainedReviewReader } from "./review-retained-worker-runtime.ts";
attachRetainedReviewReader(self as unknown as Parameters<typeof attachRetainedReviewReader>[0]);
