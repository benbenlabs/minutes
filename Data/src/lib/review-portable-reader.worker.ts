import type { PortableRead } from "./review-portable-reader.ts";
import { unlockPortableReviewBackup } from "./review-vault.ts";

// A private, one-request module worker. The caller terminates it before
// using the preview. Errors are mapped to fixed text by the same reader
// used on browsers without module workers.
self.addEventListener(
  "message",
  async ({ data }: MessageEvent<PortableRead>) => {
    const result = await unlockPortableReviewBackup(data.ciphertext, data.credential, data.method);
    self.postMessage(result);
  },
  { once: true },
);
