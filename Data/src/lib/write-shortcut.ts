import { useEffect, useState } from "react";

let pending: boolean | undefined;

// Check once, before the browser router reads the initial history entry.
// No fragment parsing, URL payloads or listeners for later navigation.
export function captureWriteShortcut() {
  if (typeof window === "undefined" || pending !== undefined) return;
  pending = false;
  if (window.location.href !== `${window.location.origin}/#write`) return;
  try {
    window.history.replaceState(window.history.state, "", "/");
    pending = true;
  } catch {
    // If the entry cannot be consumed safely, use the normal home screen.
  }
}

export function useWriteShortcut() {
  // Clear only after mounting so a repeated render cannot consume the request.
  const [requested] = useState(() => pending === true);
  useEffect(() => {
    pending = false;
  }, []);
  return requested;
}
