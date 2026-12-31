/** Per-phone preferences, one small JSON blob in SecureStore key `prefs`. Pure parse/merge;
 * the backend is injected (see secureBackend.ts) so this runs under jest. */

import { DEFAULT_THEME, PALETTES, type ThemeId } from "../theme/palettes";
import type { KeyValueBackend } from "./macStore";

export interface Prefs {
  /** banner when a session asks a question */
  notifyQuestion: boolean;
  /** banner when a session needs a permission */
  notifyPermission: boolean;
  /** banner when a session finishes */
  notifyFinished: boolean;
  /** a session's turn ended on an error (rate limit, sign-in, API error) */
  notifyFailed: boolean;
  /** a session that was running is stopped (desktop, phone, idle auto-stop) */
  notifyStopped: boolean;
  /** Android, screen off: the computer has been unreachable for 10 minutes while Tailscale is on */
  notifyUnreachable: boolean;
  /** mirror the computer's local web apps onto this phone's localhost (Android; Apps tab) */
  mirrorPorts: boolean;
  /** Android: the notification permission was asked for once already (never nag) */
  notifyAsked: boolean;
  /** Android: the "your phone may stop Conduit in the background" hint was dismissed */
  batteryHintDismissed: boolean;
  /** keep the last sessions list and opened chats on this phone, to read offline */
  keepChats: boolean;
  /** wide screens (tablets, landscape, a wide split-screen window): the session list stays
   * beside the open chat */
  splitView: boolean;
  /** the list pane's width in the split view, dp (dragged by its divider) */
  splitListWidth: number;
  /** Android: look for a newer phone app on GitHub Releases when the app starts */
  updateCheck: boolean;
  /** file viewer: code text size, as a multiple of the default (A-/A+ and pinch) */
  codeTextScale: number;
  /** file viewer: formatted Markdown text size, as a multiple of the default */
  docTextScale: number;
  theme: ThemeId;
  /** which alert defaults these were saved under (parsePrefs moves an older one on, once) */
  alertsVersion: number;
}

/** Text size multipliers the file viewer accepts. */
export const TEXT_SCALE_MIN = 0.6;
export const TEXT_SCALE_MAX = 2.5;

export function clampTextScale(v: number): number {
  return Math.round(Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, v)) * 100) / 100;
}

export const PREFS_KEY = "prefs";

/** Which set of alert defaults these settings were saved under; see `notifyFinished` in parsePrefs. */
const ALERTS_VERSION = 2;

export const DEFAULT_PREFS: Prefs = {
  notifyQuestion: true,
  notifyPermission: true,
  notifyFinished: true,
  // a failure is something to act on and rare; a stop or a lost connection is often deliberate
  // (idle auto-stop, Tailscale switched off to save battery), so those are opt-in
  notifyFailed: true,
  notifyStopped: false,
  notifyUnreachable: false,
  mirrorPorts: false,
  notifyAsked: false,
  batteryHintDismissed: false,
  keepChats: true,
  splitView: true,
  splitListWidth: 360,
  updateCheck: true,
  codeTextScale: 1,
  docTextScale: 1,
  theme: DEFAULT_THEME,
  alertsVersion: ALERTS_VERSION,
};

type BoolKey =
  | "notifyQuestion"
  | "notifyPermission"
  | "notifyFinished"
  | "notifyFailed"
  | "notifyStopped"
  | "notifyUnreachable"
  | "mirrorPorts"
  | "notifyAsked"
  | "batteryHintDismissed"
  | "keepChats"
  | "splitView"
  | "updateCheck";

/** Unknown or wrong-typed fields fall back to their defaults one at a time; a corrupt blob
 * is the defaults. */
export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return DEFAULT_PREFS;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return DEFAULT_PREFS;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return DEFAULT_PREFS;
  const r = o as Record<string, unknown>;
  const bool = (k: BoolKey): boolean => (typeof r[k] === "boolean" ? (r[k] as boolean) : DEFAULT_PREFS[k]);
  const scale = (k: "codeTextScale" | "docTextScale"): number =>
    typeof r[k] === "number" && Number.isFinite(r[k]) ? clampTextScale(r[k] as number) : DEFAULT_PREFS[k];
  const theme =
    typeof r.theme === "string" && Object.prototype.hasOwnProperty.call(PALETTES, r.theme)
      ? (r.theme as ThemeId)
      : DEFAULT_PREFS.theme;
  return {
    notifyQuestion: bool("notifyQuestion"),
    notifyPermission: bool("notifyPermission"),
    // Off by default until 0.64, and saved as "off" with everything else on every phone set
    // up before then, so the new default alone would reach none of them. On once.
    notifyFinished: r.alertsVersion === ALERTS_VERSION ? bool("notifyFinished") : true,
    notifyFailed: bool("notifyFailed"),
    notifyStopped: bool("notifyStopped"),
    notifyUnreachable: bool("notifyUnreachable"),
    mirrorPorts: bool("mirrorPorts"),
    notifyAsked: bool("notifyAsked"),
    batteryHintDismissed: bool("batteryHintDismissed"),
    keepChats: bool("keepChats"),
    splitView: bool("splitView"),
    splitListWidth:
      typeof r.splitListWidth === "number" && Number.isFinite(r.splitListWidth) && r.splitListWidth > 0
        ? Math.round(r.splitListWidth)
        : DEFAULT_PREFS.splitListWidth,
    updateCheck: bool("updateCheck"),
    codeTextScale: scale("codeTextScale"),
    docTextScale: scale("docTextScale"),
    theme,
    alertsVersion: ALERTS_VERSION,
  };
}

export function createPrefsStore(be: KeyValueBackend) {
  return {
    load: async (): Promise<Prefs> => {
      try {
        return parsePrefs(await be.get(PREFS_KEY));
      } catch {
        return DEFAULT_PREFS;
      }
    },
    save: (p: Prefs): Promise<void> => be.set(PREFS_KEY, JSON.stringify(p)),
  };
}

export type PrefsStore = ReturnType<typeof createPrefsStore>;
