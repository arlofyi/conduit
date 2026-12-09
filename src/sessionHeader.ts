// What the two-row pane header shows: which tabs are on the tab row, where focus goes when
// the active session is turned off, and the words on the session row. Pure, so it runs
// under the node-env vitest; it must not import the store (types only).
import type { WsTab } from "./store";
import { needsLabel, type NeedsKind } from "./statusRules";

/** Whether a tab's session has been turned off (hibernated). A file tab never is. */
export type IsOff = (tab: WsTab) => boolean;

/**
 * The tab row shows sessions that are on. A tab whose session is off is left out, EXCEPT
 * the group's active tab: that one is what the pane is showing, and opening a stopped
 * session makes it active a moment before its `stopped` flag clears (`startSession` awaits
 * Rust first). Hiding it in between would leave the pane with no tab at all.
 *
 * The tab stays in the layout either way. Nothing here removes one, so it is back the
 * moment its session is turned on again.
 */
export function tabShown(tab: WsTab, activeRef: string | null | undefined, isOff: IsOff): boolean {
  return tab.ref === activeRef || !isOff(tab);
}

/** `IsOff` from "is this session stopped": the one spelling the tab row, the tab keys and
 *  the store's refocus all use. */
export function offTabs(isStopped: (sessionId: string) => boolean): IsOff {
  return (t) => t.kind === "session" && isStopped(t.ref);
}

/** The tabs the row draws, in row order. */
export function shownTabs(tabs: WsTab[], activeRef: string | null | undefined, isOff: IsOff): WsTab[] {
  return tabs.filter((t) => tabShown(t, activeRef, isOff));
}

/**
 * The tab Ctrl+Tab / Ctrl+Shift+Tab goes to: `delta` steps from the active tab along the
 * tabs the row DRAWS, wrapping. A tab the row hides (a stopped session) is never a stop:
 * the key used to land on it, which showed a stopped pane nobody had asked for. Null when
 * fewer than two tabs are drawn.
 */
export function cycleShownRef(
  tabs: WsTab[],
  activeRef: string | null | undefined,
  delta: number,
  isOff: IsOff,
): string | null {
  const shown = shownTabs(tabs, activeRef, isOff);
  const n = shown.length;
  if (n < 2) return null;
  const at = Math.max(0, shown.findIndex((t) => t.ref === activeRef));
  return shown[(((at + delta) % n) + n) % n].ref;
}

/**
 * The tab a digit key goes to: 1 to 8 are the first to eighth tab ON THE ROW, 9 is the
 * last one. Null when the row has no such tab.
 */
export function shownTabAt(
  tabs: WsTab[],
  activeRef: string | null | undefined,
  digit: number,
  isOff: IsOff,
): string | null {
  const shown = shownTabs(tabs, activeRef, isOff);
  if (!Number.isInteger(digit) || digit < 1 || shown.length === 0) return null;
  const tab = digit >= 9 ? shown[shown.length - 1] : shown[digit - 1];
  return tab?.ref ?? null;
}

/**
 * Where a group's focus goes when its active tab's session is turned off: the nearest tab
 * that is still on, the right-hand neighbour winning a tie (as closing a tab does in a
 * browser). Null when the active tab is not off, is not in `tabs`, or nothing else is on:
 * the caller then leaves the group alone.
 */
export function nearestOnRef(
  tabs: WsTab[],
  activeRef: string | null | undefined,
  isOff: IsOff,
): string | null {
  const at = tabs.findIndex((t) => t.ref === activeRef);
  if (at < 0 || !isOff(tabs[at])) return null;
  for (let d = 1; d < tabs.length; d++) {
    const right = tabs[at + d];
    if (right && !isOff(right)) return right.ref;
    const left = tabs[at - d];
    if (left && !isOff(left)) return left.ref;
  }
  return null;
}

/**
 * A model id as a person says it: `claude-fable-5-2` is "Fable 5.2". Anything that is not
 * a Claude id (another agent's model, an OpenRouter slug) is returned as it is: a guess at
 * someone else's naming scheme would be wrong more often than the raw id is unclear.
 */
export function modelLabel(id: string | null | undefined): string | null {
  const raw = (id ?? "").trim();
  if (!raw) return null;
  // Claude Code appends the window in brackets: `claude-opus-4-8[1m]`.
  const bare = raw.replace(/\[[^\]]*\]$/, "");
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  // claude-<family>-<major>[-<minor>][-<yyyymmdd>]
  let m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(bare);
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  // The older order: claude-<major>[-<minor>]-<family>[-<yyyymmdd>]
  m = /^claude-(\d{1,2})(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/.exec(bare);
  if (m) return `${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ""}`;
  // The aliases a session can be started with.
  if (/^(opus|sonnet|haiku|fable|mythos)$/.test(bare)) return cap(bare);
  return bare;
}

/** The status word beside a session's name. `off` wins: a stopped session has no agent,
 *  whatever a stale status says. */
export function statusWord(
  status: "idle" | "running" | "needsInput" | "done" | undefined,
  stopped: boolean,
  kind?: NeedsKind,
): { text: string; tone: "off" | "idle" | "working" | "needs" | "done"; title?: string } {
  if (stopped) return { text: "off", tone: "off", title: "Turned off. Open it to turn it on." };
  switch (status) {
    case "running":
      return { text: "working", tone: "working" };
    case "needsInput": {
      const l = needsLabel(kind);
      return { text: l.text, tone: "needs", title: l.title };
    }
    case "done":
      return { text: "done", tone: "done", title: "Finished; you have not looked yet" };
    default:
      return { text: "idle", tone: "idle" };
  }
}
