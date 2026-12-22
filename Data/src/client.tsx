import { StrictMode, startTransition } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { StartClient } from "@tanstack/react-start/client";
import { installationReturn } from "./lib/installation";

function ShortcutInstructions({ href }: { href: string }) {
  return (
    <main className="shortcut-instructions">
      <img src="/favicon.svg" width="56" height="56" alt="" />
      <h1>Add Minutes to your Home Screen</h1>
      <p>On an iPhone or iPad, use Safari to add a shortcut to the web companion.</p>
      <ol>
        <li>Tap <strong>Share</strong> in Safari.</li>
        <li>Scroll to <strong>Add to Home Screen</strong>.</li>
        <li>Check the name and tap <strong>Add</strong>.</li>
      </ol>
      <p>
        Your notes stay in this browser. The shortcut does not transfer your data or create a
        backup. Capturing Teams captions requires the Chrome extension on a computer.
      </p>
      <a href={href}>Open Minutes</a>
    </main>
  );
}

// The initial address is authoritative. Do not mount the router or open the
// review vault while showing instructions. Keep the original URL in history.
const returnTo = installationReturn(new URL(location.href));
if (returnTo !== null) {
  document.title = "Add Minutes to your Home Screen";
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "/app/install.css";
  document.head.append(style);
  const tutorial = document.createElement("div");
  document.body.replaceChildren(tutorial);
  createRoot(tutorial).render(<ShortcutInstructions href={returnTo} />);
} else {
  startTransition(() => {
    hydrateRoot(document, <StrictMode><StartClient /></StrictMode>);
  });
}
