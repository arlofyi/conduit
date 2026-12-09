/**
 * The right column's tab model: pure, so it is testable without the store (which cannot be
 * imported under the node-env vitest). `store.ts` re-exports the tab types.
 */

/**
 * The built-in tabs of each panel, in strip order. This is the ONE list: the types, the tab
 * strip, and the check that sends an unknown stored tab back to the first one all read it.
 * (They were three hand-written lists once; a merge added "search" to two of them and the
 * third sent every click on Search back to Files.)
 */
export const TOP_TABS = [
  { id: "files", label: "Files" },
  { id: "changes", label: "Changes" },
  { id: "history", label: "History" },
  { id: "search", label: "Search" },
] as const;
export const BOTTOM_TABS = [
  { id: "terminals", label: "Terminals" },
  { id: "session", label: "Session" },
  { id: "activity", label: "Activity" },
] as const;

export type TopTab = (typeof TOP_TABS)[number]["id"];
export type BottomTab = (typeof BOTTOM_TABS)[number]["id"];

export const TOP_TAB_IDS: readonly TopTab[] = TOP_TABS.map((t) => t.id);

/** The bottom tabs that exist right now: Activity only while it has a segment. */
export function bottomTabIds(hasActivity: boolean): BottomTab[] {
  return BOTTOM_TABS.map((t) => t.id).filter((id) => id !== "activity" || hasActivity);
}

/** A plugin tab in the store: `plugin:` plus the registry id (`<pluginId>:<localId>`). */
export type PluginTabId = `plugin:${string}`;

export type ActivitySegment = "jobs" | "fleet" | "decisions" | "messages";

/** The Activity tab's segments, in order. Empty means the tab does not exist. */
export function activitySegments(
  jobCount: number,
  feedAvailable: boolean,
  fleetCount = 0,
): ActivitySegment[] {
  const out: ActivitySegment[] = [];
  if (jobCount > 0) out.push("jobs");
  // What sessions reported to each other (`fleetBoard.ts`): only once one has.
  if (fleetCount > 0) out.push("fleet");
  if (feedAvailable) out.push("decisions", "messages");
  return out;
}

/**
 * Keep the current segment while it exists; otherwise the first available (or none).
 *
 * `current` must be the segment ON SCREEN, not only the last one clicked: the Activity tab
 * used to pass null until a click, so the first job starting while Decisions was being read
 * made Jobs the first available and switched the view by itself.
 */
export function pickSegment(
  current: ActivitySegment | null,
  available: ActivitySegment[],
): ActivitySegment | null {
  if (current && available.includes(current)) return current;
  return available[0] ?? null;
}

/**
 * Whether the bottom panel's companion shell takes focus on this render: only when the
 * Terminals tab has just become active (`prev` was another tab) AND a person clicked it.
 * Reaching Terminals as a FALLBACK -- a plugin tab whose plugin unloaded (developer mode does
 * that on every edit), or the Activity tab vanishing -- must not move focus, because the
 * person may be typing somewhere else.
 */
export function shouldFocusShell(prev: string, next: string, byClick: boolean): boolean {
  return byClick && next === "terminals" && prev !== "terminals";
}

export type SessionSection = "model" | "subagents" | "profile";

export const SECTION_CAPTIONS: Record<SessionSection, { title: string; caption: string }> = {
  model: { title: "Model", caption: "What this session runs on." },
  subagents: { title: "Subagents", caption: "Helpers this session started." },
  profile: { title: "Agent profile", caption: "What this agent knows and can reach." },
};

export const SESSION_SECTIONS_KEY = "conduit.sessionSections";

/** The collapsed sections from storage; anything unreadable or unknown is dropped. */
export function readCollapsed(raw: string | null): SessionSection[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is SessionSection => typeof x === "string" && x in SECTION_CAPTIONS);
  } catch {
    return [];
  }
}
