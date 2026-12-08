import {
  projectStatus,
  sessionStatus,
  slugifyHandle,
  type Project,
  type ProjectActivity,
  type ProjectSession,
  type SessionHost,
  type Settings,
} from "@rooms/shared";
import { readConduitProjects } from "../conduit/readProjects";
import type { StartSession as StartInConduit } from "../conduit/startSession";
import type { HostedSession } from "../store/sessions";
import type { HostedSessions, StartRequest } from "./hosted";
import type { Terminals } from "./terminal";

/**
 * Every session there is, whoever hosts it.
 *
 * A session runs in one of two places: in Rooms' own terminals, or in the
 * Conduit app. Everything else in the sidecar (the sidebar, a lead's tools,
 * the watcher that reports back) asks here and never needs to know which.
 * Where a new one starts is your choice in Settings.
 */
export interface Sessions {
  /** What every project's sessions are doing, right now. */
  activity(): Promise<ProjectActivity[]>;
  /** Every session, each with what is needed to reach it. */
  all(): Promise<KnownSession[]>;
  find(sessionId: string): Promise<KnownSession | null>;
  /** Starts a session where Settings says new ones go. */
  start(request: StartRequest): Promise<Started>;
  /** The terminals of the host a session is on. */
  terminals(host: SessionHost): Terminals;
}

/** What is needed to reach a session: its transcript, its terminal, its host. */
export interface KnownSession extends ProjectSession {
  projectId: string;
  /** The agent's id for the conversation the session is on now. Its transcript is found by this. */
  conversationId: string;
}

export interface Started {
  host: SessionHost;
  /** Null for a session started in Conduit, which gives back no id. It is found again by its name. */
  id: string | null;
}

interface Deps {
  hosted: HostedSessions;
  conduitDataDir: string;
  startInConduit: StartInConduit;
  terminals: Record<SessionHost, Terminals>;
  settings: () => Settings;
}

export function createSessions({ hosted, conduitDataDir, startInConduit, terminals, settings }: Deps): Sessions {
  async function everySession(): Promise<KnownSession[]> {
    const [own, conduit] = await Promise.all([hosted.list(), readConduitProjects(conduitDataDir).catch(() => [])]);

    const inConduit = conduit.flatMap((project) =>
      project.activity.sessions.map((session): KnownSession => ({
        ...session,
        projectId: project.id,
        conversationId: project.sessions.find((entry) => entry.id === session.id)?.conversationId ?? session.id,
      })),
    );

    return [...inConduit, ...own.map(known)];
  }

  return {
    all: everySession,

    async activity() {
      const byProject = new Map<string, ProjectSession[]>();

      for (const { projectId, conversationId: _unused, ...session } of await everySession()) {
        byProject.set(projectId, [...(byProject.get(projectId) ?? []), session]);
      }

      return [...byProject].map(([projectId, sessions]) => ({ projectId, status: projectStatus(sessions), sessions }));
    },

    async find(sessionId) {
      const own = hosted.get(sessionId);
      if (own) return known(own);

      return (await everySession()).find((session) => session.id === sessionId) ?? null;
    },

    async start(request) {
      if (settings().sessions.host === "rooms") {
        const session = await hosted.start(request);
        return { host: "rooms", id: session.id };
      }

      await startInConduit({
        repoPath: repoOf(request.project),
        name: request.name,
        brief: request.brief ?? "",
        worktree: request.ownBranch ? slugifyHandle(request.name) : undefined,
      });
      return { host: "conduit", id: null };
    },

    terminals: (host) => terminals[host],
  };
}

function known(session: HostedSession): KnownSession {
  return {
    id: session.id,
    host: "rooms",
    name: session.name,
    agent: session.agent,
    role: "worker",
    status: sessionStatus(session.agentState, session.stopped),
    branch: session.branch,
    keepRunning: session.keepRunning,
    since: session.stateChangedAt,
    projectId: session.projectId,
    conversationId: session.conversationId,
  };
}

function repoOf(project: Project): string {
  if (!project.repoPath) throw new Error(`${project.displayName} has no repo to start a session in.`);
  return project.repoPath;
}
