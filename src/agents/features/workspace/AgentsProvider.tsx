import type { DirectChat, Project } from "@rooms/shared";
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { SWRConfig, useSWRConfig } from "swr";
import { setEngineEnabled } from "@agents/api/client";
import { useDirectChats, useProjects } from "@agents/api/queries";
import { conversationOpened } from "@agents/api/unread";
import { useWorkspaceEvents } from "@agents/api/workspaceEvents";
import { HireDialog } from "@agents/features/agent/HireDialog";
import { useProseClicks } from "@agents/lib/useProseClicks";
import { WorkspaceContext, type Contact, type Workspace } from "./useWorkspace";
import type { View } from "./view";

/**
 * Conduit's stand-in for Rooms' WorkspaceProvider (features/workspace/WorkspaceProvider.tsx
 * there). Rooms' provider owns the whole app: every project, the last view, settings. Here
 * the app is Conduit's, so this one answers only what the agent screens ask of
 * `useWorkspace()`:
 *
 *   contacts   the agents you hired and the services you connected, read from the engine
 *              as Rooms reads them. Each sidebar section takes its own kind.
 *   view       the agent Conduit says is open, as the "room" view Rooms' rows compare with
 *   open       a row asking to be opened: handed to Conduit. Any other view is not Conduit's
 *              to show (rooms, work, docs), and asking for one does nothing.
 *
 * It never blocks what is under it. With no engine (not built in, not this system) the
 * children still render, and `useAgentsStatus()` says why there is nothing to list.
 */

interface AgentsStatus {
  /** The first read has not come back yet. */
  loading: boolean;
  /** Why there are no agents to show, in words meant to be read. Null when all is well. */
  error: string | null;
  retry: () => void;
  /** Opens the Hire dialog. */
  hire: () => void;
}

const StatusContext = createContext<AgentsStatus | null>(null);

export function useAgentsStatus(): AgentsStatus {
  const status = use(StatusContext);
  if (!status) throw new Error("useAgentsStatus must be used inside <AgentsProvider>.");
  return status;
}

/**
 * Whether the agents engine answered here: built in, this system, switched on, and its
 * first read came back. A project's Lead runs on it, so this is also "a Lead can be
 * opened". False while that first read is still out, so a click made in that moment does
 * what it did before there were Leads. It does not notice an engine that dies later; the
 * Lead's own screen says so when it is opened.
 */
export function useLeadsAvailable(): boolean {
  const status = use(StatusContext);
  return status !== null && !status.loading && status.error === null;
}

/**
 * The hired agents as the host's first-steps list needs them: how many there are and the
 * function that opens the Hire dialog. Null while there is no engine to ask (not built in,
 * not this system, switched off, the first read still out, or failed), so the host can
 * leave the step out instead of offering a button that cannot work. Never throws: it may
 * be called where no provider is mounted.
 */
export function useHiredAgents(): { count: number; hire: () => void } | null {
  const status = use(StatusContext);
  const workspace = use(WorkspaceContext);
  const count = useMemo(
    () => workspace?.contacts.filter((contact) => contact.project.kind === "hired").length ?? 0,
    [workspace],
  );
  const hire = status?.hire;
  return useMemo(() => {
    if (!status || !workspace || !hire || status.loading || status.error !== null) return null;
    return { count, hire };
  }, [status, workspace, hire, count]);
}

/**
 * Why nothing can be hired or connected right now, in the engine's own words ("This build
 * of Conduit does not include the agents engine."), or null when the engine answered or
 * has not been asked yet. For the host's "+" buttons: a dialog opened without an engine
 * takes a name and a brief and only then says it cannot work. Never throws.
 */
export function useAgentsProblem(): string | null {
  return use(StatusContext)?.error ?? null;
}

/** A function that opens the Hire dialog, for a "+" drawn by the host. */
export function useHireAgent(): () => void {
  return useAgentsStatus().hire;
}

interface AgentsProviderProps {
  /** The agent whose chat Conduit is showing, or null. */
  selectedAgentId: string | null;
  /** A row was clicked, or an agent was just hired. */
  onOpenAgent: (agentId: string) => void;
  /**
   * Conduit's switch for all of this (Settings, General). Off, nothing asks for the engine,
   * so nothing starts it. The provider itself STAYS mounted either way: it sits above the
   * terminal workspace, and taking it out would remount every terminal under it.
   */
  enabled: boolean;
  /** A link in an agent's text could not be opened in the browser. The host says so. */
  onLinkFailed?: (url: string) => void;
  children: ReactNode;
}

/** Mount once, near the root. One cache and one live connection for everything agents. */
export function AgentsProvider(props: AgentsProviderProps) {
  // During render, before any hook below reads: the first fetch must already know.
  setEngineEnabled(props.enabled);
  return (
    // As Rooms sets it: a failed read is shown, not retried in a loop behind the user's back.
    <SWRConfig value={{ shouldRetryOnError: false }}>
      <Loaded {...props} />
    </SWRConfig>
  );
}

function Loaded({ selectedAgentId, onOpenAgent, enabled, onLinkFailed, children }: AgentsProviderProps) {
  const projects = useProjects();
  const directChats = useDirectChats();
  const connection = useWorkspaceEvents(enabled);
  // Links and "Copy" buttons inside text an agent wrote. Once, for the whole window.
  useProseClicks(onLinkFailed);

  // Switched on (or off) while running: everything read so far is for the other state.
  const { mutate: refetch } = useSWRConfig();
  const [was, setWas] = useState(enabled);
  useEffect(() => {
    if (was === enabled) return;
    setWas(enabled);
    void refetch(() => true);
  }, [enabled, was, refetch]);
  const [hiring, setHiring] = useState(false);

  const contacts = useMemo(
    () => joinPeople(projects.data?.projects, directChats.data?.directChats),
    [projects.data, directChats.data],
  );

  const openChat = contacts.find((contact) => contact.project.id === selectedAgentId)?.chat.id ?? null;
  const view = useMemo<View | null>(
    () => (openChat ? { kind: "room", conversationId: openChat } : null),
    [openChat],
  );

  const open = useCallback(
    (next: View) => {
      if (next.kind !== "room") return;
      const agent = contacts.find((contact) => contact.chat.id === next.conversationId);
      if (agent) onOpenAgent(agent.project.id);
    },
    [contacts, onOpenAgent],
  );

  // The conversation on screen is read, and stays read while replies land in it (api/unread.ts).
  useEffect(() => {
    conversationOpened(openChat);
    return () => conversationOpened(null);
  }, [openChat]);

  const workspace = useMemo<Workspace>(() => ({ contacts, view, open, connection }), [contacts, view, open, connection]);

  const failure = projects.error ?? directChats.error ?? null;
  const loaded = projects.data !== undefined && directChats.data !== undefined;
  const { mutate: reloadProjects } = projects;
  const { mutate: reloadChats } = directChats;
  const status = useMemo<AgentsStatus>(
    () => ({
      loading: !loaded && !failure,
      error: !loaded && failure ? failure.message : null,
      retry: () => {
        void reloadProjects();
        void reloadChats();
      },
      hire: () => setHiring(true),
    }),
    [loaded, failure, reloadProjects, reloadChats],
  );

  return (
    <WorkspaceContext value={workspace}>
      <StatusContext value={status}>
        {children}
        <HireDialog
          open={hiring}
          onClose={() => setHiring(false)}
          onHired={(agent) => {
            setHiring(false);
            onOpenAgent(agent.id);
          }}
        />
      </StatusContext>
    </WorkspaceContext>
  );
}

/**
 * The agents you hired and the services you connected, each with its chat. The engine also
 * mirrors Conduit's projects and has products of its own; neither is listed from here,
 * because Conduit's sidebar draws its own.
 */
function joinPeople(projects: Project[] = [], chats: DirectChat[] = []): Contact[] {
  const chatByProject = new Map(chats.map((chat) => [chat.projectId, chat]));

  return projects.flatMap((project) => {
    const chat = chatByProject.get(project.id);
    const listed = project.kind === "hired" || project.kind === "connector";
    return listed && chat ? [{ project, chat }] : [];
  });
}
