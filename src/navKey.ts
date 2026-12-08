// Which key presses mean "go back" / "go forward". Pure: no DOM, store or Tauri imports.

export type NavKeyEvent = {
  key: string;
  code: string;
  metaKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  /** A held key's auto-repeat: never a stream of traversals. */
  repeat?: boolean;
};

export type NavKeyContext = {
  mac: boolean;
  /** Focus is inside a live terminal (xterm's own textarea counts as this, not as a field). */
  inTerminal: boolean;
  /** Focus is inside a Monaco editor. */
  inEditor: boolean;
  /** Focus is in an input, textarea or contenteditable that is not a terminal. */
  inTextField: boolean;
};

/**
 * macOS: Cmd+[ / Cmd+], which work in a terminal (Cmd chords never reach the PTY) but not
 * in an editor (outdent / indent) or a text field.
 * Windows and Linux: Alt+Left / Alt+Right, which do NOT work in a terminal (readline moves
 * by word with them), an editor or a text field.
 * Any extra modifier means it is some other shortcut.
 */
export function navKey(e: NavKeyEvent, ctx: NavKeyContext): "back" | "forward" | null {
  if (ctx.inEditor || e.repeat) return null;
  if (ctx.mac) {
    if (!e.metaKey || e.ctrlKey || e.shiftKey) return null;
    if (ctx.inTextField && !ctx.inTerminal) return null;
    // The physical bracket key (US-style layouts), without Option; or the character itself,
    // which German, French and Nordic layouts type WITH Option. On a US layout Option+[ types
    // a different character, so Cmd+Option+[ stays rejected.
    if ((e.code === "BracketLeft" && !e.altKey) || e.key === "[") return "back";
    if ((e.code === "BracketRight" && !e.altKey) || e.key === "]") return "forward";
    return null;
  }
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  if (ctx.inTerminal || ctx.inTextField) return null;
  if (e.key === "ArrowLeft") return "back";
  if (e.key === "ArrowRight") return "forward";
  return null;
}
