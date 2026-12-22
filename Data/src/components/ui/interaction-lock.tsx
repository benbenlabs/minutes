import { createContext, useCallback, useContext } from "react";

/** Register portaled surfaces with their owner's native interaction lock. */
export const InteractionLockContext = createContext<((element: HTMLElement) => () => void) | null>(
  null,
);

export function useInteractionLockSurface<T extends HTMLElement>() {
  const register = useContext(InteractionLockContext);
  return useCallback(
    (element: T | null) => {
      // Radix mounts its portal lazily. Register at actual DOM attachment, not
      // the outer component's first effect (when the dialog may be closed).
      if (element) return register?.(element);
    },
    [register],
  );
}
