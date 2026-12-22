import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { reviewLoadHealth } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";
import { AppearanceControl } from "./appearance-control";

export function ReviewRecovery() {
  const health = useSyncExternalStore(
    reviewLoadHealth.subscribe,
    reviewLoadHealth.getSnapshot,
    reviewLoadHealth.getServerSnapshot,
  );
  const failed = health.state === "error";
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-6 px-6 py-12 text-fg">
      <AppearanceControl />
      <p className="text-sm font-semibold text-muted">Minutes · local review</p>
      <h1 className="font-display text-2xl">
        {failed ? "Your saved reviews need attention" : "Opening your saved reviews"}
      </h1>
      <p role="status" aria-live="polite" aria-atomic="true" className="text-base text-muted">
        {health.error || "Checking local storage before allowing changes to your library."}
      </p>
      {failed ? (
        <>
          <p className="text-base text-muted">
            No empty library has been saved. Do not clear site data or delete this browser profile.
            If another Minutes tab is open, save or export its unsaved edits before closing it and
            retrying.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              onClick={() => {
                void useMinutes.persist.rehydrate();
              }}
            >
              Retry reading
            </Button>
            <Button variant="outline" asChild>
              <a href="/support">Recovery help</a>
            </Button>
          </div>
          <p className="text-sm text-muted">
            Still unavailable? Keep this profile unchanged. You can open a known-good JSON backup in
            a separate browser profile while the original library is recovered.
          </p>
        </>
      ) : null}
    </main>
  );
}
