import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { AppErrorComponent } from "@/lib/error-component";
import { captureWriteShortcut } from "@/lib/write-shortcut";

// Consume the installed app's one-shot intent before initializing browser history.
export function getRouter() {
  if (typeof window !== "undefined") captureWriteShortcut();
  return createRouter({
    routeTree,
    defaultErrorComponent: AppErrorComponent,
  });
}
