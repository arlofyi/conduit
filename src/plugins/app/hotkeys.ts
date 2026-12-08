export interface Hotkey { mod: boolean; shift: boolean; alt: boolean; key: string }

const NAMED = /^(enter|escape|tab|space|backspace|delete|home|end|pageup|pagedown|arrow(up|down|left|right)|f([1-9]|1[0-2]))$/i;

/** Parse a plugin's hotkey, or null when it is not one Conduit will bind. A hotkey needs
 *  `Mod` or `Alt`: the listener runs in the capture phase, ahead of every terminal and
 *  input, and swallows the key, so a bare `a` or `Enter` (or `Shift+A`) from a plugin's
 *  manifest would break typing everywhere and let the plugin see each press. */
export function parseHotkey(text: string): Hotkey | null {
  const parts = text.split("+").map((s) => s.trim());
  const h: Hotkey = { mod: false, shift: false, alt: false, key: "" };
  let key: string | null = null;
  for (const raw of parts) {
    const t = raw.toLowerCase();
    if (t === "mod") h.mod = true;
    else if (t === "shift") h.shift = true;
    else if (t === "alt") h.alt = true;
    else if (key === null && (raw.length === 1 || NAMED.test(raw))) key = t;
    else return null;
  }
  if (key === null) return null;
  if (!h.mod && !h.alt) return null;
  // `KeyboardEvent.key` for the space bar is " ", not "space".
  h.key = key === "space" ? " " : key;
  return h;
}

/** The hotkey text a palette entry may carry: the plugin's own text when it parses, else
 *  none, so the command is still listed, just without a shortcut. */
export function usableHotkey(text: string | undefined): string | undefined {
  return text !== undefined && parseHotkey(text) ? text : undefined;
}

export function matchesHotkey(
  h: Hotkey,
  e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  isMac: boolean,
): boolean {
  const modDown = isMac ? e.metaKey : e.ctrlKey;
  const otherDown = isMac ? e.ctrlKey : e.metaKey;
  return (
    e.key.toLowerCase() === h.key &&
    modDown === h.mod &&
    !otherDown &&
    e.shiftKey === h.shift &&
    e.altKey === h.alt
  );
}
