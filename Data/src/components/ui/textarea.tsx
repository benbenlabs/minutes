import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { fieldClassName } from "./field";

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(fieldClassName, "block min-h-8 resize-y px-2.5 py-1.5", className)}
      {...props}
    />
  );
}
