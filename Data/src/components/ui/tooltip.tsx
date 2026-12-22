import * as Hint from "@radix-ui/react-tooltip";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const Tooltip = Hint.Root;
export const TooltipTrigger = Hint.Trigger;

export function TooltipProvider(props: ComponentProps<typeof Hint.Provider>) {
  return <Hint.Provider delayDuration={200} {...props} />;
}

export function TooltipContent({ className, ...props }: ComponentProps<typeof Hint.Content>) {
  return (
    <Hint.Portal>
      <Hint.Content
        sideOffset={6}
        className={cn(
          "z-[210] max-w-64 rounded-sm border border-border-subtle bg-surface px-3 py-1.5 text-xs text-fg shadow-8",
          className,
        )}
        {...props}
      />
    </Hint.Portal>
  );
}
