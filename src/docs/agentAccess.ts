// Which agents may use the vault: the shape Rust keeps in `docs.json` (`docs_access.rs`)
// and the rules the Settings page uses to change it. Pure.

export type AccessLevel = "off" | "read" | "write";

export interface AgentAccess {
  /** Coding sessions of every project, including ones added later. */
  allProjects: boolean;
  /** Read only while `allProjects` is off. */
  projectIds: string[];
  rootChat: AccessLevel;
  hiredAgents: AccessLevel;
}

export const NO_ACCESS: AgentAccess = { allProjects: false, projectIds: [], rootChat: "off", hiredAgents: "off" };

const level = (v: unknown): AccessLevel => (v === "read" || v === "write" ? v : "off");

/** What Rust sent, checked: anything unexpected reads as off. */
export function readAccess(raw: unknown): AgentAccess {
  if (!raw || typeof raw !== "object") return { ...NO_ACCESS };
  const r = raw as Record<string, unknown>;
  return {
    allProjects: r.allProjects === true,
    projectIds: Array.isArray(r.projectIds) ? r.projectIds.filter((p): p is string => typeof p === "string") : [],
    rootChat: level(r.rootChat),
    hiredAgents: level(r.hiredAgents),
  };
}

export function projectAllowed(access: AgentAccess, projectId: string): boolean {
  return access.allProjects || access.projectIds.includes(projectId);
}

/** Switch one project on or off. Leaves "every project" as it is. */
export function withProject(access: AgentAccess, projectId: string, on: boolean): AgentAccess {
  const rest = access.projectIds.filter((p) => p !== projectId);
  return { ...access, projectIds: on ? [...rest, projectId] : rest };
}

/**
 * Turn "every project" on or off. Turning it off keeps the projects that exist switched
 * on, so nothing a person relied on stops working until they switch it off themselves.
 */
export function withAllProjects(access: AgentAccess, on: boolean, existing: string[]): AgentAccess {
  if (on) return { ...access, allProjects: true };
  return { ...access, allProjects: false, projectIds: access.allProjects ? existing : access.projectIds };
}

/** Ids of projects that no longer exist are dropped when the list is next saved. */
export function pruned(access: AgentAccess, existing: string[]): AgentAccess {
  const known = new Set(existing);
  return { ...access, projectIds: access.projectIds.filter((p) => known.has(p)) };
}

/** One line under the page's heading: who can reach the vault right now. */
export function accessSummary(access: AgentAccess, projectCount: number): string {
  const parts: string[] = [];
  const sessions = access.allProjects ? projectCount : access.projectIds.length;
  if (access.allProjects) parts.push("sessions in every project");
  else if (sessions > 0) parts.push(`sessions in ${sessions} ${sessions === 1 ? "project" : "projects"}`);
  if (access.rootChat !== "off") parts.push(access.rootChat === "write" ? "root chats (read and write)" : "root chats (read)");
  if (access.hiredAgents !== "off") parts.push(access.hiredAgents === "write" ? "hired agents (read and write)" : "hired agents (read)");
  return parts.length === 0 ? "No agent can use your notes." : `Can use your notes: ${parts.join(", ")}.`;
}

/** One agent write, as Rust's journal lists it (`docs_journal.rs`). */
export interface AgentWrite {
  id: string;
  atMs: number;
  who: string;
  tool: string;
  path: string;
  hasCopy: boolean;
}

const VERBS: Record<string, string> = {
  vault_create: "created",
  vault_write: "rewrote",
  vault_append: "added to",
  vault_edit: "edited",
  restore: "restored",
};

/** "Planner rewrote Roadmap": the line a toast and the list show. */
export function writeLine(w: { who: string; tool: string; path: string }): string {
  const who = w.who.replace(/^(agent|chat): /, "") || "An agent";
  const file = w.path.slice(w.path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return `${who === "you" ? "You" : who} ${VERBS[w.tool] ?? "changed"} ${file}`;
}

/** "2 min ago", "3 h ago", or the date for anything older than a day. */
export function ago(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(atMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
