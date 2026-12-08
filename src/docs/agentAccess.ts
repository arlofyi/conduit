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
