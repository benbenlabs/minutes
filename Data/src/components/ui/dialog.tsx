import * as Modal from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useCallback, useRef, type ComponentProps, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { useInteractionLockSurface } from "./interaction-lock";

export const Dialog = Modal.Root;
export const DialogTrigger = Modal.Trigger;
export const DialogClose = Modal.Close;

export function DialogTitle({ className, ...props }: ComponentProps<typeof Modal.Title>) {
  return <Modal.Title className={cn("pr-10 text-lg font-semibold", className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof Modal.Description>) {
  return <Modal.Description className={cn("mt-2 text-sm text-muted", className)} {...props} />;
}

type ContentProps = ComponentPropsWithoutRef<typeof Modal.Content> & {
  closeDisabled?: boolean;
};

export function DialogContent({
  children,
  className,
  closeDisabled,
  onCloseAutoFocus,
  ...props
}: ContentProps) {
  const register = useInteractionLockSurface<HTMLDivElement>();
  const opener = useRef<HTMLElement | null>(null);
  // The overlay attaches before a form field in the next sibling can autofocus.
  const rememberOpener = useCallback((overlay: HTMLDivElement | null) => {
    if (!overlay) return;
    const { activeElement, body } = overlay.ownerDocument;
    opener.current =
      activeElement instanceof HTMLElement && activeElement !== body ? activeElement : null;
  }, []);

  return (
    <Modal.Portal>
      <Modal.Overlay ref={rememberOpener} className="fixed inset-0 z-[200] bg-backdrop" />
      <Modal.Content
        {...props}
        ref={register}
        className={cn(
          "fixed top-1/2 left-1/2 z-[201] max-h-[calc(100dvh-24px)] w-[min(600px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border-subtle bg-surface p-6 text-fg shadow-16",
          className,
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented || !opener.current?.isConnected) return;
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }}
      >
        {children}
        <DialogClose asChild>
          <Button
            size="icon"
            variant="ghost"
            className="absolute top-3 right-3"
            disabled={closeDisabled}
            aria-label="Close"
          >
            <X className="size-5" aria-hidden="true" />
          </Button>
        </DialogClose>
      </Modal.Content>
    </Modal.Portal>
  );
}
