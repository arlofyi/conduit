import { useEffect, useEffectEvent } from "react";

/**
 * Runs `onPress` when Cmd (or Ctrl, off the Mac) and this key are pressed
 * together, anywhere in the window, with Shift as well when asked for. The browser's own use of the shortcut is
 * suppressed.
 */
const onMac = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Command on a Mac, Control everywhere else, and never the other one: on a
 * Mac, Control with a letter belongs to the terminal and to text editing.
 */
function commandHeld(event: KeyboardEvent): boolean {
  return onMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export function useHotkey(key: string, onPress: () => void, { shift = false } = {}): void {
  const press = useEffectEvent(onPress);

  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      // Shift is part of the shortcut: Cmd+B and Cmd+Shift+B are different keys.
      if (!commandHeld(event) || event.altKey || event.shiftKey !== shift || event.key.toLowerCase() !== key) return;
      event.preventDefault();
      press();
    };

    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [key, shift]);
}
