// Which desktop the webview runs on, and the words that differ because of it. Pure: callers
// pass `navigator.userAgent`, so it runs under the node-env vitest. Pair with
// `isMacPlatform` (keyboardGuards.ts), which takes `navigator.platform` first.

export type DesktopOs = "mac" | "windows" | "linux" | "other";

/** WebKitGTK reports `X11; Linux x86_64` even under Wayland. Android is not a desktop. */
export function desktopOs(userAgent: string): DesktopOs {
  if (/\bAndroid\b/.test(userAgent)) return "other";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "mac";
  if (/Windows/.test(userAgent)) return "windows";
  if (/\bLinux\b/.test(userAgent)) return "linux";
  return "other";
}

/**
 * The file-manager action's label. Linux says "folder" because `xdg-open` cannot select a
 * file, so `reveal_path` opens the containing folder instead -- a label promising a reveal
 * would be a small lie every time.
 */
export function revealLabel(os: DesktopOs): string {
  switch (os) {
    case "mac":
      return "Reveal in Finder";
    case "windows":
      return "Reveal in File Explorer";
    default:
      return "Open containing folder";
  }
}

/** The theme picker's follow-the-OS option. */
export function autoThemeLabel(os: DesktopOs): string {
  return os === "mac" ? "Auto · match macOS" : "Auto · match system";
}

/**
 * A Cmd/Ctrl+Shift shortcut as this desktop writes it: `⇧⌘K` on a Mac, `Ctrl+Shift+K`
 * elsewhere. The app binds the primary modifier per platform; the labels must follow, or
 * Windows and Linux users are told to press a key they do not have.
 */
export function shiftShortcut(os: DesktopOs, key: string): string {
  return os === "mac" ? `⇧⌘${key}` : `Ctrl+Shift+${key}`;
}
