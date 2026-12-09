import type { SessionStatus } from "@rooms/shared";
import { createContext, use } from "react";

/**
 * What the Work view asks of the app it runs in. Not copied from Rooms: there the view
 * reads Rooms' own workspace. Inside Conduit the projects, the sessions, the open task and
 * every "go there" belong to Conduit, and nothing under src/agents may read Conduit's
 * store, so a Conduit component (src/components/WorkPanel.tsx) provides all of it here.
 * One context, so there is one place to look for what crosses that line.
 */

/** One of Conduit's projects that this window shows, under Conduit's own name and colour. */
export interface HostProject {
  id: string;
  name: string;
  /** Null when Conduit draws the project with no colour (auto colours off, none chosen). */
  color: string | null;
}

/**
 * The session a task points at, as Conduit knows it right now.
 *
 *   known    a session this window may show: its name, its agent and what it is doing
 *   private  it exists, but it is private or its project is in another profile. No name,
 *            no state and no way to open it are given.
 *   gone     Conduit has no session with that id any more
 */
export type TaskSession =
  | { kind: "known"; id: string; name: string; agent: string; status: SessionStatus }
  | { kind: "private" }
  | { kind: "gone" };

export interface WorkHost {
  /** The projects this window's profile shows, in the sidebar's order. */
  projects: readonly HostProject[];
  /** Conduit projects this window's profile hides. A task about one is not listed here. */
  hiddenProjectIds: ReadonlySet<string>;

  sessionOf: (sessionId: string) => TaskSession;
  /** Shows a session's terminal. Conduit leaves this page as it does. */
  openSession: (sessionId: string) => void;
  /**
   * Starts a session in a project with Conduit's own action, named and briefed as given,
   * and answers with Conduit's id for it. Rejects with words fit for the screen.
   */
  startSession: (projectId: string, session: { name: string; brief: string }) => Promise<string>;
  /** The task the address names, or null. */
  openTaskId: string | null;
  /** Opens a task or closes the open one. `step` replaces the address instead of adding to history (J and K). */
  openTask: (taskId: string | null, how?: { step?: boolean }) => void;

  openAgentChat: (agentId: string) => void;
  openLeadChat: (projectId: string) => void;

  /** Conduit's own switch for agents (Settings, General). Off, the engine is not asked for anything. */
  agentsEnabled: boolean;
  /** Opens Conduit's Settings on General, where that switch is. */
  openSettings: () => void;

  /** True once: something outside the page (the command palette) asked for the quick-add box. */
  addAsked: boolean;
  clearAddAsked: () => void;
}

export const WorkHostContext = createContext<WorkHost | null>(null);

export function useWorkHost(): WorkHost {
  const host = use(WorkHostContext);
  if (!host) throw new Error("The Work view must be given a <WorkHostContext>.");
  return host;
}
