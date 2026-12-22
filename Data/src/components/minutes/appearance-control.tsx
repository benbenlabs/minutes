import { useId, useState } from "react";
import { useAppearance } from "@/lib/appearance";
import { Select } from "@/components/ui/select";

export function AppearanceControl() {
  const id = useId();
  const { preference, persistence, setPreference } = useAppearance();
  const [changed, setChanged] = useState(false);
  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-0.5 text-sm text-muted sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2">
      <label htmlFor={id} className="text-xs sm:text-sm">
        Appearance
      </label>
      <Select
        id={id}
        value={preference}
        aria-describedby={`${id}-help ${id}-status`}
        className="w-auto max-w-full px-1.5 sm:px-2"
        onChange={(event) => {
          setPreference(event.target.value);
          setChanged(true);
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </Select>
      <span id={`${id}-help`} className="sr-only">
        System follows your device. Choose Light or Dark to match your Teams preference. Website
        appearance is saved separately from the extension.
      </span>
      <span
        id={`${id}-status`}
        role="status"
        aria-live="polite"
        className={persistence === "session" ? "w-full text-warning" : "sr-only"}
      >
        {persistence === "session"
          ? "Appearance is for this tab only; browser storage is unavailable. Select again to retry."
          : changed
            ? "Appearance saved on this browser. Your transcript is unchanged."
            : ""}
      </span>
    </div>
  );
}
