import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { InteractionLockContext } from "@/components/ui/interaction-lock";

/** Consent is checked by ReviewNavigationGuard. This closes the later window
 * between approved departure and route unmount, including portaled editors.
 * Native inert is applied synchronously at intent, before a React transition.
 * No drafts are cleared, saved, or copied by this boundary.
 */
export function ReviewNavigationBoundary({ children }: { children: ReactNode }) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const surfaces = useRef(
    new Map<HTMLElement, { originalInert: boolean; lastFocused: HTMLElement | null }>(),
  );
  const locked = useRef(false);
  const originalLocation = useRef(router.state.location.href);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [returnError, setReturnError] = useState(false);
  const register = useCallback((element: HTMLElement) => {
    const originalInert = element.inert;
    const surface = { originalInert, lastFocused: null as HTMLElement | null };
    const rememberFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) surface.lastFocused = event.target;
    };
    element.addEventListener("focusin", rememberFocus);
    surfaces.current.set(element, surface);
    if (locked.current) element.inert = true;
    return () => {
      element.inert = originalInert;
      element.removeEventListener("focusin", rememberFocus);
      surfaces.current.delete(element);
    };
  }, []);

  useLayoutEffect(() => {
    const unregisterRoot = root.current ? register(root.current) : undefined;
    const unlock = () => {
      locked.current = false;
      for (const [element, surface] of surfaces.current) element.inert = surface.originalInert;
      setLeaving(false);
      setReturnError(false);
    };
    const before = router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
      if (toLocation.pathname === "/") return;
      if (!locked.current) {
        if (fromLocation?.pathname === "/") originalLocation.current = fromLocation.href;
        previousFocus.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        locked.current = true;
        for (const element of surfaces.current.keys()) element.inert = true;
        setLeaving(true);
      }
    });
    const resolved = router.subscribe("onResolved", ({ toLocation }) => {
      if (toLocation.pathname === "/") unlock();
    });
    return () => {
      before();
      resolved();
      unregisterRoot?.();
    };
  }, [register, router]);

  const returnToReview = () => {
    setReturnError(false);
    // This replaces only the pending destination. It does not undo a save or
    // discard existing drafts. The cached review stays mounted until resolved.
    void router
      .navigate({ to: originalLocation.current, replace: true, ignoreBlocker: true })
      .catch(() => setReturnError(true));
  };

  return (
    <>
      <InteractionLockContext.Provider value={register}>
        <div ref={root} className="contents" tabIndex={-1}>
          {children}
        </div>
      </InteractionLockContext.Provider>
      <Dialog
        open={leaving}
        onOpenChange={(open) => {
          if (!open) returnToReview();
        }}
      >
        <DialogContent
          data-navigation-dialog
          className="data-[state=open]:animate-none data-[state=closed]:animate-none"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // The consent dialog's Leave button may already be unmounted.
            // Resume the surviving editor, not that dead opener or the body.
            const editor = [...surfaces.current]
              .reverse()
              .find(
                ([element]) =>
                  element !== root.current &&
                  element.isConnected &&
                  !element.inert &&
                  element.getAttribute("data-state") === "open",
              );
            if (editor) {
              const [element, surface] = editor;
              const target = surface.lastFocused?.isConnected ? surface.lastFocused : element;
              target.focus();
              return;
            }
            if (previousFocus.current?.isConnected) previousFocus.current.focus();
            else if (root.current) surfaces.current.get(root.current)?.lastFocused?.focus();
          }}
        >
          <DialogTitle>Opening page</DialogTitle>
          <DialogDescription>
            Editing is temporarily unavailable while the next page loads. Stay in review to keep
            working; unfinished drafts are still here until you leave.
          </DialogDescription>
          <p role="status" className="mt-4 text-sm text-muted">
            {returnError
              ? "The review could not be reopened yet. Try Stay in review again. Keep this tab open to preserve unfinished work."
              : "Waiting for the next page."}
          </p>
          <Button className="mt-6" type="button" onClick={returnToReview}>
            Stay in review
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
