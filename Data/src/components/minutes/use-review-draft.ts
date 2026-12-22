import { useLayoutEffect, useState } from "react";
import { reviewDrafts } from "@/lib/review-drafts";

export function useReviewDraft(
  dirty: boolean,
  label: string,
  blocksDocumentChange: boolean | string = false,
) {
  const [id] = useState(() => Symbol("review-draft"));
  useLayoutEffect(() => {
    reviewDrafts.set(id, dirty ? label : null, blocksDocumentChange);
    return () => reviewDrafts.set(id, null);
  }, [id, dirty, label, blocksDocumentChange]);
}
