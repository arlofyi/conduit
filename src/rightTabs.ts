/**
 * The right column's tab model: pure, so it is testable without the store (which cannot be
 * imported under the node-env vitest). `store.ts` re-exports the tab types.
 */

export type TopTab = "files" | "changes" | "history" | "search";
export type BottomTab = "terminals" | "session" | "activity";

/** A plugin tab in the store: `plugin:` plus the registry id (`<pluginId>:<localId>`). */
export type PluginTabId = `plugin:${string}`;

export type ActivitySegment = "jobs" | "decisions" | "messages";

/** The Activity tab's segments, in order. Empty means the tab does not exist. */
export function activitySegments(jobCount: number, feedAvailable: boolean): ActivitySegment[] {
  const out: ActivitySegment[] = [];
  if (jobCount > 0) out.push("jobs");
  if (feedAvailable) out.push("decisions", "messages");
  return out;
}

/** Keep the current segment while it exists; otherwise the first available (or none). */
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
