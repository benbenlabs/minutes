import * as React from "react";
import { cn } from "@/lib/utils";
import { fieldClassName } from "./field";

export function Select({ className, ...props }: React.ComponentProps<"select">) {
  return <select className={cn(fieldClassName, "min-h-8 px-2", className)} {...props} />;
}
