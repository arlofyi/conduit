import { encodeView, type View } from "./view";

/**
 * The places you opened last, newest first, kept across restarts. The jump
 * palette lists them before anything is typed, because where you are going
 * is most often somewhere you have just been.
 */
const KEY = "rooms.recentViews";
const KEPT = 8;

export function recentViews(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function rememberView(view: View): void {
  const encoded = encodeView(view);

  try {
    localStorage.setItem(KEY, JSON.stringify([encoded, ...recentViews().filter((other) => other !== encoded)].slice(0, KEPT)));
  } catch {
    // Storage is unavailable. The palette lists everything in its usual order.
  }
}
