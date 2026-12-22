import { Toaster } from "sonner";
import { useState, type CSSProperties } from "react";
import { useAppearance } from "@/lib/appearance";
import { useNotificationLayout } from "./use-notification-layout";

export function ThemedToaster() {
  const { preference } = useAppearance();
  const [keyboardReview, setKeyboardReview] = useState(false);
  const { root, layout } = useNotificationLayout();
  return (
    <div
      ref={root}
      onFocusCapture={() => setKeyboardReview(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardReview(false);
      }}
    >
      <Toaster
        theme={preference}
        position="bottom-center"
        offset={{ bottom: `${layout.bottom}px` }}
        mobileOffset={{ bottom: `${layout.bottom}px` }}
        visibleToasts={layout.visibleToasts}
        style={{ "--sm-notification-max-height": `${layout.maxHeight}px` } as CSSProperties}
        expand={keyboardReview}
        closeButton
        toastOptions={{
          className: "sm-notification bg-elevated text-fg border-border",
          closeButtonAriaLabel: "Dismiss notification",
        }}
      />
    </div>
  );
}
