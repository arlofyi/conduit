/**
 * What the Now view lists: every session that needs the user, has finished unseen, or is
 * working, across the projects it is given.
 *
 * The caller passes the projects the sidebar shows (the profile filter is applied there,
 * once), so a hidden project's sessions are neither listed nor counted.
 *
 * Standalone for the same reason as `sidebarArrange.ts`: it must not import `store.ts`.
 */

export interface NowSession {
  id: string;
  name: string;
  agent: string;
  stopped?: boolean;
}

export interface NowProject {
  id: string;
  name: string;
  color?: string | null;
  sessions: NowSession[];
}

export type NowLive = Record<
  string,
  { status: string; activity?: string; needsKind?: string } | undefined
>;

export interface NowRow {
  projectId: string;
  projectName: string;
  /** The colour the user CHOSE, or null. The view resolves the accent actually drawn. */
  projectColor: string | null;
  sessionId: string;
  sessionName: string;
  agent: string;
  activity?: string;
  needsKind?: string;
}

export interface NowGroups {
  needsYou: NowRow[];
  done: NowRow[];
  working: NowRow[];
}

export function nowGroups(projects: readonly NowProject[], live: NowLive): NowGroups {
  const groups: NowGroups = { needsYou: [], done: [], working: [] };
  for (const project of projects) {
    for (const session of project.sessions) {
      // A stopped session has no agent; a leftover entry says nothing about it.
      if (session.stopped) continue;
      const state = live[session.id];
      if (!state) continue;
      const group =
        state.status === "needsInput"
          ? groups.needsYou
          : state.status === "done"
            ? groups.done
            : state.status === "running"
              ? groups.working
              : null;
      if (!group) continue;
      group.push({
        projectId: project.id,
        projectName: project.name,
        projectColor: project.color ?? null,
        sessionId: session.id,
        sessionName: session.name,
        agent: session.agent,
        activity: state.activity,
        needsKind: state.needsKind,
      });
    }
  }
  return groups;
}

/** How many sessions are waiting on the user: the number beside "Now". */
export function needsYouCount(projects: readonly NowProject[], live: NowLive): number {
  return nowGroups(projects, live).needsYou.length;
}
