export interface Hotkey { mod: boolean; shift: boolean; alt: boolean; key: string }

const NAMED = /^(enter|escape|tab|space|backspace|delete|home|end|pageup|pagedown|arrow(up|down|left|right)|f([1-9]|1[0-2]))$/i;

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
  h.key = key;
  return h;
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
