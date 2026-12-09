/**
 * What the Work view (src/agents/features/work) is told about Conduit's sessions, and when
 * the agents engine is told that a session working on a task finished its turn.
 *
 * Pure, and free of `store.ts` on purpose (it touches `localStorage` and the Tauri bridge
 * at module scope, so nothing that imports it runs under the node-env vitest). The shapes
 * below are the least this needs, not the store's own types.
 */

export interface WorkSession {
  id: string;
  name: string;
  agent: string;
  stopped?: boolean;
  silo?: boolean;
  localOnly?: boolean;
}

export interface WorkProject {
  id: string;
  sessions: readonly WorkSession[];
}

type Live = Record<string, { status: string } | undefined>;

/** A session's state in the words the sidebar uses for one (sidebarArrange.ts), plus "stopped". */
export type WorkSessionStatus = "needs_you" | "working" | "done" | "idle" | "stopped";

/** The shape `TaskSession` has in src/agents/features/work/host.ts. */
export type WorkSessionView =
  | { kind: "known"; id: string; name: string; agent: string; status: WorkSessionStatus }
  | { kind: "private" }
  | { kind: "gone" };

/** A stopped session has no agent, so a `live` entry left from before the stop says nothing. */
export function workSessionStatus(session: Pick<WorkSession, "id" | "stopped">, live: Live): WorkSessionStatus {
  if (session.stopped) return "stopped";
  switch (live[session.id]?.status) {
    case "needsInput":
      return "needs_you";
    case "running":
      return "working";
    case "done":
      return "done";
    default:
      return "idle";
  }
}

export const isPrivateSession = (session: Pick<WorkSession, "silo" | "localOnly">) =>
  session.silo === true || session.localOnly === true;

/**
 * The session a task points at, as this window may show it. A private session, or one in
 * a project the window's profile hides, is only "private": no name, no state, nothing to
 * open. An id Conduit no longer has is "gone", which is an ordinary answer: sessions are
 * removed, and the task that pointed at one must still draw.
 */
export function workSessionOf(
  sessionId: string,
  projects: readonly WorkProject[],
  visibleProjectIds: ReadonlySet<string>,
  live: Live,
): WorkSessionView {
  for (const project of projects) {
    const session = project.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) continue;
    if (isPrivateSession(session) || !visibleProjectIds.has(project.id)) return { kind: "private" };
    return { kind: "known", id: session.id, name: session.name, agent: session.agent, status: workSessionStatus(session, live) };
  }
  return { kind: "gone" };
}

/** Which project a session is in, or null. */
export function projectOfSession(sessionId: string, projects: readonly WorkProject[]): string | null {
  return projects.find((project) => project.sessions.some((session) => session.id === sessionId))?.id ?? null;
}

/** The session `addSession` just made: the one in the project that was not there before. */
export function newSessionId(before: ReadonlySet<string>, after: readonly Pick<WorkSession, "id">[]): string | null {
  const fresh = after.filter((session) => !before.has(session.id));
  // The newest is last. Another window adding one at the same moment is the only way to see two.
  return fresh.at(-1)?.id ?? null;
}

/** Each session's status as the hooks last reported it: the only thing a finish is read from. */
export type StatusSnapshot = Readonly<Record<string, string>>;

export function statusSnapshot(live: Live): StatusSnapshot {
  const out: Record<string, string> = {};
  for (const [id, entry] of Object.entries(live)) if (entry) out[id] = entry.status;
  return out;
}

/** The same as one string, so a store selector can return it and stay equal while no status changed. */
export function statusKey(live: Live): string {
  return Object.entries(statusSnapshot(live))
    .map(([id, status]) => `${id}=${status}`)
    .sort()
    .join(" ");
}

/**
 * The sessions whose turn just ended and that the engine should hear about: status went
 * from `running` to `done` between two snapshots, the session is tied to an open task,
 * and it is not private. Nothing while agents are off.
 *
 * It answers for a TRANSITION, so the same snapshot twice (a re-render) reports nothing,
 * and a session already `done` when the app started is not reported. A turn that flips
 * done, running, done again is reported twice; the engine acts only on a task still in
 * progress, so the second is a no-op there (sidecars/agents/src/work/work.ts sessionFinished).
 */
export function finishedToReport(input: {
  before: StatusSnapshot;
  after: StatusSnapshot;
  /** Sessions an open task points at. */
  tied: ReadonlySet<string>;
  isPrivate: (sessionId: string) => boolean;
  agentsEnabled: boolean;
}): string[] {
  if (!input.agentsEnabled || input.tied.size === 0) return [];

  return [...input.tied].filter(
    (id) => input.before[id] === "running" && input.after[id] === "done" && !input.isPrivate(id),
  );
}

/** The projects a window's profile does not show: every project that is not among the visible ones. */
export function hiddenIds(all: readonly { id: string }[], visible: readonly { id: string }[]): Set<string> {
  const shown = new Set(visible.map((project) => project.id));
  return new Set(all.filter((project) => !shown.has(project.id)).map((project) => project.id));
}

/** The tooltip of the number beside Work in the sidebar. */
export const workCountTitle = (count: number) => `${count} open ${count === 1 ? "task is" : "tasks are"} with you`;
