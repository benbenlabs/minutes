import { normalizeAppearance, type Appearance } from "./theme.generated.ts";

// Format v2 key; the v1 key is read until the preference is saved again.
export const APPEARANCE_KEY = "minutes:appearance:v2";
export const LEGACY_APPEARANCE_KEY = "sureminutes:appearance:v1";
type Snapshot = Readonly<{ preference: Appearance; persistence: "stored" | "session" }>;
type Environment = {
  read: () => string | null;
  write: (value: Appearance) => void;
  apply: (value: Appearance) => void;
  listen: (onChange: (value: string | null) => void) => () => void;
};
const serverSnapshot: Snapshot = { preference: "system", persistence: "stored" };

// UI-only preference. Never reads or writes the transcript library or capture consent.
export function createAppearanceStore(environment: Environment) {
  let snapshot = serverSnapshot;
  let cleanup: (() => void) | undefined;
  const listeners = new Set<() => void>();
  function update(preference: Appearance, persistence: Snapshot["persistence"]) {
    environment.apply(preference);
    if (snapshot.preference === preference && snapshot.persistence === persistence) return;
    snapshot = { preference, persistence };
    listeners.forEach((listener) => listener());
  }
  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => serverSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!cleanup) {
        cleanup = environment.listen((value) => update(normalizeAppearance(value), "stored"));
        try {
          update(normalizeAppearance(environment.read()), "stored");
        } catch {
          update(snapshot.preference, "session");
        }
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          cleanup?.();
          cleanup = undefined;
        }
      };
    },
    setPreference(value: unknown) {
      const preference = normalizeAppearance(value);
      try {
        environment.write(preference);
        if (environment.read() !== preference) throw new Error("Appearance readback mismatch");
        update(preference, "stored");
      } catch {
        update(preference, "session");
      }
    },
  };
}
