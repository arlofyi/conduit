/**
 * True inside the desktop app's window, false in a browser. Everything that
 * needs the shell (the menu bar, the folder picker, system notifications)
 * asks this first and imports the shell's API only when it is there, so the
 * same build runs in both.
 */
export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
