import { createElement, type ComponentPropsWithoutRef, type Ref } from "react";
import { cn } from "@/lib/utils";

type LabelProps = ComponentPropsWithoutRef<"span"> & { ref?: Ref<HTMLSpanElement> };

export function Badge(props: LabelProps) {
  const appearance = cn(
    "inline-flex min-h-5 items-center gap-1 px-2",
    "rounded-full bg-accent-soft text-xs font-semibold text-accent-text",
    props.className,
  );
  return createElement("span", { ...props, className: appearance });
}
