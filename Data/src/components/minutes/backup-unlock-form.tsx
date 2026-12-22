import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import type { ReviewVaultCredential } from "@/lib/review-vault";

export function BackupUnlockForm({
  busy,
  onUnlock,
}: {
  busy: boolean;
  onUnlock: (credential: string, method: ReviewVaultCredential) => Promise<void>;
}) {
  const [credentials, setCredentials] = useState({ passphrase: "", recovery: "" });
  const [method, setMethod] = useState<ReviewVaultCredential>("passphrase");
  const credential = credentials[method];
  const credentialInput = useRef<HTMLInputElement>(null);
  return (
    <form
      className="space-y-3 rounded-sm border border-border p-3"
      aria-label="Unlock backup file"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !credential) return;
        await onUnlock(credential, method);
        // The parent owns handled failures and removes this keyed form only
        // after a successful preview, cancellation or a different file choice.
      }}
    >
      <p className="text-sm text-muted">
        Use the passphrase or recovery key from when this file was created. It can differ from this
        browser’s vault. Unlocking only previews the file; nothing is restored yet.
      </p>
      <label className="block space-y-2 text-sm font-semibold">
        <span>Unlock backup with</span>
        <Select
          aria-label="Unlock backup with"
          value={method}
          disabled={busy}
          onChange={(event) => {
            setMethod(event.target.value as ReviewVaultCredential);
          }}
          className="min-h-8 w-full rounded-sm border border-border-strong bg-bg px-3 text-fg"
        >
          <option value="passphrase">Passphrase</option>
          <option value="recovery">Recovery key</option>
        </Select>
      </label>
      <label className="block space-y-2 text-sm font-semibold">
        <span>{method === "passphrase" ? "Backup passphrase" : "Backup recovery key"}</span>
        <Input
          ref={credentialInput}
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
          disabled={busy}
          value={credential}
          onChange={(event) => {
            const value = event.target.value;
            setCredentials((previous) => ({ ...previous, [method]: value }));
          }}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={busy || !credential}>
          {busy ? "Verifying…" : "Unlock & preview"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !(credentials.passphrase || credentials.recovery)}
          onClick={() => {
            setCredentials({ passphrase: "", recovery: "" });
            credentialInput.current?.focus();
          }}
        >
          Clear backup entries
        </Button>
      </div>
      <p className="text-sm text-muted">
        Entries stay in this tab's memory when you switch methods or retry. Clearing entries,
        closing this dialog, choosing a different file or opening a verified preview removes them.
      </p>
    </form>
  );
}
