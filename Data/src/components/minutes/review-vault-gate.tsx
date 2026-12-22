import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { isNewLibrary, reviewVaultAccess } from "@/lib/review-persistence";
import { createTranscriptDocument } from "@/lib/caption-types";
import { useMinutes } from "@/store/review";
import { ExtensionIntro } from "./extension-intro";
import { FirstNote } from "./first-note";
import { AppearanceControl } from "./appearance-control";
import { useReviewDraft } from "./use-review-draft";

export function ReviewVaultGate({
  body,
  startWriting,
  onChange,
  onConfirm,
}: {
  body: string;
  startWriting: boolean;
  onChange: (body: string) => void;
  onConfirm: (writing: boolean) => Promise<void>;
}) {
  const state = useSyncExternalStore(
    reviewVaultAccess.subscribe,
    reviewVaultAccess.getSnapshot,
    reviewVaultAccess.getServerSnapshot,
  );
  const [credentials, setCredentials] = useState({ passphrase: "", recovery: "" });
  const [confirmation, setConfirmation] = useState("");
  const [method, setMethod] = useState<"passphrase" | "recovery">("passphrase");
  const [recovery, setRecovery] = useState("");
  const [savedRecovery, setSavedRecovery] = useState(false);
  const working = useRef(false);
  const credentialInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const setup = state.phase === "setup";
  const fresh = setup && isNewLibrary(state);
  // A new visitor can install the extension or try a fictional example
  // without setting up this separate website vault. Existing vaults and
  // interrupted upgrades always go straight to the protected gate.
  const [step, setStep] = useState<"welcome" | "review" | "note" | "protect">(
    startWriting ? "note" : "welcome",
  );
  const introduction = fresh && step === "welcome";
  const composing = fresh && step === "note";
  const writing = step === "protect" && isNewLibrary(state);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const returning = useRef<"note" | "review" | null>(null);
  useEffect(() => {
    if (state.phase === "loading" || composing) return;
    if (!introduction) heading.current?.focus();
    else if (returning.current) {
      (returning.current === "note" ? noteButton : reviewButton).current?.focus();
      returning.current = null;
    }
  }, [state.phase, introduction, composing]);
  const unlocking = state.phase === "locked";
  const showingKey = state.phase === "recovery-key";
  const activeMethod = setup ? "passphrase" : method;
  const credential = credentials[activeMethod];
  const setCredential = (value: string) =>
    setCredentials((previous) => ({ ...previous, [activeMethod]: value }));
  const hasEntries = Boolean(credentials.passphrase || credentials.recovery || confirmation);
  useReviewDraft(hasEntries, "Vault credential entry");
  const clearEntries = () => {
    setCredentials({ passphrase: "", recovery: "" });
    setConfirmation("");
  };
  const backFromSetup = () => {
    if (!fresh || working.current || state.busy) return;
    clearEntries();
    if (writing) setStep("note");
    else {
      returning.current = "review";
      setStep("welcome");
    }
  };
  const confirmSetup = async () => {
    if (working.current || state.busy || !savedRecovery || !recovery) return;
    working.current = true;
    try {
      await onConfirm(writing);
    } finally {
      working.current = false;
    }
  };
  return (
    <main
      className={
        introduction
          ? "mx-auto min-h-dvh w-full max-w-[1120px] px-4 py-5 text-fg sm:px-8 sm:py-8"
          : "mx-auto min-h-dvh w-full max-w-xl px-4 py-6 text-fg sm:px-6 sm:py-10"
      }
    >
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-display text-lg font-semibold">
          <img src="/favicon.svg" width={32} height={32} alt="" />
          Minutes
        </div>
        <AppearanceControl />
      </div>
      {introduction ? (
        <ExtensionIntro
          reviewButton={reviewButton}
          noteButton={noteButton}
          onReview={() => setStep("review")}
          onNote={() => setStep("note")}
        />
      ) : composing ? (
        <FirstNote
          body={body}
          onChange={onChange}
          onSetup={() => setStep("protect")}
          onBack={() => {
            onChange("");
            returning.current = "note";
            setStep("welcome");
          }}
        />
      ) : (
        <section
          aria-labelledby="review-here"
          className="flex min-w-0 flex-col gap-4"
          onKeyDown={(event) => {
            if (
              fresh &&
              writing &&
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              !event.repeat
            ) {
              event.preventDefault();
              backFromSetup();
            }
          }}
        >
          {fresh ? (
            <button
              type="button"
              className="inline-flex min-h-9 items-center gap-2 self-start text-sm font-semibold text-accent-text underline-offset-4 hover:underline disabled:text-fg-disabled"
              disabled={state.busy}
              onClick={backFromSetup}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              {writing
                ? hasEntries
                  ? "Clear entries and return to note"
                  : "Back to note"
                : hasEntries
                  ? "Clear entries and go back"
                  : "Back to examples"}
            </button>
          ) : null}
          <div className="flex items-center gap-2 text-accent-text">
            <LockKeyhole className="size-4" aria-hidden="true" />
            <p className="text-sm font-semibold">
              {writing ? "Website vault" : "Website review vault"}
            </p>
          </div>
          <h1
            id="review-here"
            ref={heading}
            tabIndex={-1}
            className="scroll-mt-4 font-display text-2xl leading-8 focus-visible:outline-offset-4"
          >
            {setup
              ? writing
                ? "Protect your new note"
                : "Protect your saved reviews"
              : showingKey
                ? "Save your recovery key"
                : unlocking
                  ? "Unlock your reviews"
                  : state.phase === "error"
                    ? "Your saved reviews need attention"
                    : "Checking your review vault"}
          </h1>
          <p className="text-sm text-muted">
            {setup
              ? writing
                ? "Your note is still unsaved. Choose a passphrase and keep your recovery key. Then select Save note."
                : "Open Minutes JSON or Markdown here. Create a passphrase to encrypt your reviews in this browser. This vault is separate from the extension. No account needed."
              : showingKey
                ? writing
                  ? "Keep this key somewhere private so you can unlock your vault if you forget the passphrase. Your note is still unsaved. After you confirm, choose Save note."
                  : "This key can unlock your reviews if you forget the passphrase. Save it somewhere private, separate from your backups, before continuing."
                : unlocking
                  ? "Unlocking applies only to this tab. Reloading or closing it removes this tab’s unlock. Your reviews are not sent to a server."
                  : "Checking saved data before allowing changes. Do not clear site data or delete this browser profile."}
          </p>
          {state.existing && setup ? (
            <p className="rounded-sm border border-warning p-4 text-sm text-warning">
              Your existing reviews will be copied into the vault. Original unencrypted copies are
              retained for recovery and are not deleted automatically.
            </p>
          ) : null}
          {unlocking && state.formatUpgradePending ? (
            <p className="rounded-sm border border-border p-4 text-sm text-muted">
              These reviews use the previous Minutes data format. Unlocking makes a verified copy in
              the current format. Nothing is changed or removed, and the previous copy stays until
              you remove it.
            </p>
          ) : null}
          {state.error ? (
            <p role="alert" className="rounded-sm border border-warning p-4 text-sm text-warning">
              {state.error}
            </p>
          ) : null}
          {setup || unlocking ? (
            <form
              className="space-y-4"
              onSubmit={async (event) => {
                event.preventDefault();
                if (working.current || state.busy) return;
                working.current = true;
                try {
                  if (setup) {
                    if (credential !== confirmation) return;
                    const empty = JSON.stringify({
                      state: {
                        document: createTranscriptDocument({
                          id: "meeting-empty",
                          title: "Minutes · transcript review",
                          now: 0,
                        }),
                        archives: [],
                        importWarnings: [],
                      },
                      version: 3,
                    });
                    const key = await reviewVaultAccess.prepare(credential, empty);
                    const next = reviewVaultAccess.getSnapshot();
                    if (key) setRecovery(key);
                    if (key || next.phase !== "setup" || (fresh && !isNewLibrary(next)))
                      clearEntries();
                  } else if (await reviewVaultAccess.unlock(credential, method)) {
                    clearEntries();
                    await useMinutes.persist.rehydrate();
                  }
                } finally {
                  working.current = false;
                }
              }}
            >
              {unlocking ? (
                <label className="block space-y-2 text-sm font-semibold">
                  <span>Unlock with</span>
                  <Select
                    aria-label="Unlock with"
                    disabled={state.busy}
                    value={method}
                    onChange={(event) => {
                      setMethod(event.target.value as typeof method);
                    }}
                    className="min-h-8 w-full rounded-sm border border-border-strong bg-bg px-3 text-fg"
                  >
                    <option value="passphrase">Passphrase</option>
                    <option value="recovery">Recovery key</option>
                  </Select>
                </label>
              ) : null}
              <label className="block space-y-2 text-sm font-semibold">
                <span>{method === "recovery" && unlocking ? "Recovery key" : "Passphrase"}</span>
                <Input
                  ref={credentialInput}
                  type="password"
                  autoComplete={
                    setup ? "new-password" : method === "passphrase" ? "current-password" : "off"
                  }
                  value={credential}
                  onChange={(event) => setCredential(event.target.value)}
                  disabled={state.busy}
                  required
                  minLength={setup ? 12 : undefined}
                  aria-label={method === "recovery" && unlocking ? "Recovery key" : "Passphrase"}
                />
              </label>
              {setup ? (
                <>
                  <p className="text-sm text-muted">
                    Use at least 12 characters. Spaces are preserved exactly.
                  </p>
                  <label className="block space-y-2 text-sm font-semibold">
                    <span>Confirm passphrase</span>
                    <Input
                      type="password"
                      autoComplete="new-password"
                      aria-label="Confirm passphrase"
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      disabled={state.busy}
                      required
                    />
                  </label>
                  {confirmation && credential !== confirmation ? (
                    <p className="text-sm text-warning">Passphrases do not match.</p>
                  ) : null}
                </>
              ) : null}
              <div className="flex flex-wrap gap-3">
                <Button
                  type="submit"
                  disabled={state.busy || !credential || (setup && credential !== confirmation)}
                >
                  {state.busy ? "Verifying…" : setup ? "Create local vault" : "Unlock reviews"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={state.busy || !hasEntries}
                  onClick={() => {
                    clearEntries();
                    credentialInput.current?.focus();
                  }}
                >
                  Clear entries
                </Button>
              </div>
              <p className="text-sm text-muted">
                {setup
                  ? "Next, save your recovery key. If you lose both your key and passphrase, no one can unlock your reviews."
                  : "Entries stay in this tab while you switch methods. Clear them or finish unlocking. Closing or reloading the tab discards them."}
              </p>
            </form>
          ) : null}
          {showingKey ? (
            <section className="space-y-4" aria-label="Recovery key confirmation">
              <label className="block space-y-2 text-sm font-semibold">
                <span>Save this recovery key</span>
                <Textarea
                  aria-label="Save this recovery key"
                  readOnly
                  value={recovery}
                  rows={3}
                  className="break-all font-mono"
                />
              </label>
              <label className="flex min-h-8 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={savedRecovery}
                  onChange={(event) => setSavedRecovery(event.target.checked)}
                  disabled={state.busy}
                />
                I saved my recovery key somewhere private
              </label>
              <div className="flex flex-wrap gap-3">
                <Button disabled={!savedRecovery || !recovery || state.busy} onClick={confirmSetup}>
                  {state.busy
                    ? "Saving vault…"
                    : writing
                      ? "Confirm & write note"
                      : "Confirm & open reviews"}
                </Button>
                <Button
                  variant="outline"
                  disabled={state.busy}
                  onClick={async () => {
                    if (await reviewVaultAccess.cancelSetup()) {
                      setRecovery("");
                      setSavedRecovery(false);
                      const next = reviewVaultAccess.getSnapshot();
                      if (writing && next.phase === "setup" && isNewLibrary(next)) setStep("note");
                      else setStep("review");
                    }
                  }}
                >
                  Cancel setup
                </Button>
              </div>
            </section>
          ) : null}
          {state.phase === "error" ? (
            <Button onClick={() => void reviewVaultAccess.initialize()} disabled={state.busy}>
              Retry reading
            </Button>
          ) : null}
          <details className="border-t border-border-subtle pt-2 text-sm text-muted">
            <summary className="min-h-8 cursor-pointer py-1.5 font-semibold">
              What stays private?
            </summary>
            <p>
              Locking protects saved reviews. Someone using an unlocked browser can read them. Keep
              downloaded JSON, Markdown and copied text private. Private-browsing storage is
              temporary. Older paste drafts and migration recovery copies can remain unencrypted
              until you remove them.
            </p>
          </details>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a
              href="/support"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-8 content-center text-sm underline underline-offset-4"
            >
              Recovery help (new tab)
            </a>
            <a
              href="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-8 content-center text-sm underline underline-offset-4"
            >
              Privacy<span className="sr-only"> (new tab)</span>
            </a>
            <a
              href="https://github.com/benbenlabs/minutes"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-8 content-center text-sm underline underline-offset-4"
            >
              GitHub<span className="sr-only"> (new tab)</span>
            </a>
            <a
              href="https://benbenlabs.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-8 content-center text-sm underline underline-offset-4"
            >
              Benben Labs<span className="sr-only"> (new tab)</span>
            </a>
          </div>
        </section>
      )}
    </main>
  );
}
