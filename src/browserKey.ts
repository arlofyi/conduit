/**
 * The key that opens the in-app browser beside a chat: Option+Command+B on macOS,
 * Ctrl+Alt+B elsewhere. Rooms uses Shift+Command+B, which here is the task board.
 *
 * `code` is read as well as `key`: with Option held, macOS reports the character the
 * key types, not the letter on it.
 */
export function browserKey(
  e: {
    key: string;
    code?: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    getModifierState?: (name: string) => boolean;
  },
  mac: boolean,
): boolean {
  // Windows reports AltGr as Ctrl+Alt, and AltGr+B types a character on some layouts.
  if (e.getModifierState?.("AltGraph")) return false;
  if (!e.altKey || e.shiftKey) return false;
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return false;
  return e.code === "KeyB" || e.key.toLowerCase() === "b";
}
