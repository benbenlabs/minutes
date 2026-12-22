import { Slot } from "@radix-ui/react-slot";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const variants = {
  default:
    "bg-accent text-accent-fg hover:bg-accent-hover active:bg-accent-pressed disabled:bg-bg-disabled",
  outline:
    "border border-border bg-surface text-fg hover:border-border-hover hover:bg-surface-hover active:bg-surface-pressed disabled:border-border-disabled disabled:bg-bg-disabled",
  ghost: "text-muted hover:bg-subtle-hover active:bg-subtle-pressed",
  subtle: "bg-elevated text-fg hover:bg-surface-hover active:bg-surface-pressed",
};

const sizes = {
  default: "h-10 min-w-24 px-4 text-base",
  sm: "h-8 min-w-24 px-3 text-sm",
  icon: "size-8 shrink-0",
};

type ButtonProps = ComponentProps<"button"> & {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
  asChild?: boolean;
};

export function Button({
  variant = "default",
  size = "default",
  asChild,
  className,
  ...props
}: ButtonProps) {
  const classes = cn(
    "inline-flex items-center justify-center gap-2 rounded-sm font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:text-fg-disabled",
    variants[variant],
    sizes[size],
    className,
  );
  return asChild ? (
    <Slot className={classes} {...props} />
  ) : (
    <button type="button" className={classes} {...props} />
  );
}
