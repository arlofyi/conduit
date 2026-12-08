/**
 * Decides what the sidebar's project list shows and in what order. Every project appears
 * once: what needs the user first, then what finished, then what is working, and a project
 * with nothing running is folded away as quiet, so the list stays short however many
 * projects there are.
 *
 * This is a VIEW. It never changes the stored project order (`reorderProject`, the
 * `project_reorder` tool): that order is the user's, and here it only breaks ties.
 *
 * Standalone on purpose: `store.ts` touches `localStorage` and the Tauri bridge at module
 * scope and cannot be imported under the node-env vitest, so the shapes below are the
 * minimum this needs rather than the store's own types.
 */

export type ProjectStatus = "needs_you" | "done" | "working" | "idle";

/** Lower comes first. `done` outranks `working`: it is waiting on the user, work is not. */
export const STATUS_RANK: Record<ProjectStatus, number> = {
  needs_you: 0,
  done: 1,
  working: 2,
  idle: 3,
};

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  needs_you: "needs you",
  done: "done",
  working: "working",
  idle: "",
};

export interface ArrangeSession {
  id: string;
  stopped?: boolean;
}

export interface ArrangeProject {
  id: string;
  sessions: ArrangeSession[];
}

export type LiveStatuses = Record<string, { status: string } | undefined>;

/** A session's own status in the project's terms. A stopped session has no agent, so a
 *  `live` entry left over from before the stop says nothing about it. */
function sessionStatus(session: ArrangeSession, live: LiveStatuses): ProjectStatus {
  if (session.stopped) return "idle";
  switch (live[session.id]?.status) {
    case "needsInput":
      return "needs_you";
    case "done":
      return "done";
    case "running":
      return "working";
    default:
      return "idle";
  }
}

/** The most pressing status among a project's sessions. */
export function projectStatus(project: ArrangeProject, live: LiveStatuses): ProjectStatus {
  let worst: ProjectStatus = "idle";
  for (const session of project.sessions) {
    const status = sessionStatus(session, live);
    if (STATUS_RANK[status] < STATUS_RANK[worst]) worst = status;
  }
  return worst;
}

/** `kind` is a union of one today; a product (a group of projects) becomes the second. */
export interface SidebarEntry<P> {
  kind: "project";
  project: P;
  status: ProjectStatus;
}

export interface SidebarArrangement<P> {
  /** Projects with something going on, most pressing first. */
  entries: SidebarEntry<P>[];
  /** Projects with nothing running, in the user's order. */
  quiet: P[];
}

/** A session whose agent has started this run and has not been stopped. */
function hasStartedSession(project: ArrangeProject, live: LiveStatuses): boolean {
  return project.sessions.some((s) => !s.stopped && live[s.id] !== undefined);
}

export function arrangeSidebar<P extends ArrangeProject>(
  projects: readonly P[],
  live: LiveStatuses,
  selectedProjectId: string | null,
): SidebarArrangement<P> {
  const entries: SidebarEntry<P>[] = [];
  const quiet: P[] = [];
  for (const project of projects) {
    const status = projectStatus(project, live);
    // The project the user is in must never vanish into the fold under them.
    const kept =
      status !== "idle" || project.id === selectedProjectId || hasStartedSession(project, live);
    if (kept) entries.push({ kind: "project", project, status });
    else quiet.push(project);
  }
  // Array.prototype.sort is stable, so equal ranks keep the user's own order.
  entries.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  return { entries, quiet };
}

export const QUIET_OPEN_KEY = "conduit.sidebar.quietOpen";

/** Closed unless the stored value is exactly the flag this module writes. */
export function parseQuietOpen(raw: string | null): boolean {
  return raw === "1";
}
