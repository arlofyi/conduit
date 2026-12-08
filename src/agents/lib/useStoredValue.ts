import { useCallback, useState } from "react";

/**
 * A small value remembered in localStorage as JSON: the filters you left on.
 * `read` checks what was stored, because an older version of the app may
 * have stored a different shape. Per-device convenience only.
 */
export function useStoredValue<T>(key: string, fallback: T, read: (stored: unknown) => T | null): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return (stored === null ? null : read(JSON.parse(stored))) ?? fallback;
    } catch {
      return fallback;
    }
  });

  const store = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage is unavailable. The value still holds for this session.
      }
    },
    [key],
  );

  return [value, store];
}
