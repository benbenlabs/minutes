import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { ThemedToaster } from "@/components/minutes/themed-toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { APPEARANCE_BOOTSTRAP } from "@/lib/appearance";
import cssURL from "../styles.css?url";

const product = "Minutes";
const publisher = "Benben Labs";
const summary = "Write notes and review saved transcripts in this browser. The Minutes web companion keeps its own local vault.";

function documentHead() {
  return {
    links: [
      { rel: "stylesheet", href: cssURL },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/app/manifest.webmanifest" },
    ],
    meta: [
      { charSet: "utf-8" as const },
      { title: product },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "description", content: summary },
      { name: "author", content: publisher },
      { name: "theme-color", content: "#000000" },
      { name: "referrer", content: "no-referrer" },
      { name: "apple-mobile-web-app-title", content: product },
      { name: "apple-mobile-web-app-status-bar-style", content: "black" },
      { name: "twitter:card", content: "summary_large_image" },
      { property: "og:title", content: "Minutes by Benben Labs" },
      { property: "og:site_name", content: product },
      { property: "og:url", content: "https://minutes.benbenlabs.com/" },
      { property: "og:description", content: summary },
    ],
  };
}

function CompanionDocument() {
  return (
    <html lang="en" suppressHydrationWarning className="antialiased">
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOTSTRAP }} />
      </head>
      <body>
        <noscript>
          Enable JavaScript to open Minutes. To install a shortcut on iPhone or iPad,
          open this page in Safari, tap Share, choose Add to Home Screen and confirm with Add.
        </noscript>
        <TooltipProvider>
          <Outlet />
          <ThemedToaster />
        </TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}

export const Route = createRootRoute({
  component: CompanionDocument,
  head: documentHead,
});
