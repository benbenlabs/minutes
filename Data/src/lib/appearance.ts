import { useSyncExternalStore } from "react";
import { APPEARANCE_KEY, LEGACY_APPEARANCE_KEY, createAppearanceStore } from "./appearance-store";

const appearance = createAppearanceStore({
  read: () =>
    window.localStorage.getItem(APPEARANCE_KEY) ??
    window.localStorage.getItem(LEGACY_APPEARANCE_KEY),
  write: (value) => window.localStorage.setItem(APPEARANCE_KEY, value),
  apply: (value) => {
    document.documentElement.dataset.smTheme = value;
  },
  listen: (onChange) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== APPEARANCE_KEY && event.key !== null) return;
      try {
        if (event.storageArea !== window.localStorage) return;
      } catch {
        return;
      }
      onChange(event.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  },
});

export function useAppearance() {
  const snapshot = useSyncExternalStore(
    appearance.subscribe,
    appearance.getSnapshot,
    appearance.getServerSnapshot,
  );
  return { ...snapshot, setPreference: appearance.setPreference };
}

// Static, trusted boot code before body paint; localStorage is optional, not a dependency.
export const APPEARANCE_BOOTSTRAP = `try{var p=localStorage.getItem(${JSON.stringify(APPEARANCE_KEY)})??localStorage.getItem(${JSON.stringify(LEGACY_APPEARANCE_KEY)});document.documentElement.dataset.smTheme=p==="light"||p==="dark"?p:"system"}catch{}`;
