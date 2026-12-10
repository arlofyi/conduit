import {
  docRoutes,
  type DocResponse,
  type DocSearchResponse,
  type DocsResponse,
  type DocVersionResponse,
  type DocVersionsResponse,
  timelineRoutes,
  type TimelineResponse,
} from "@rooms/shared";
import {
  routes,
  settingsRoutes,
  type AgentsResponse,
  type DataFolderResponse,
  type HealthResponse,
  type SettingsResponse,
  type ActivityResponse,
  type FileDiffResponse,
  type SessionChangesResponse,
  type SessionInsightResponse,
  type AgentResponse,
  type ArtifactResponse,
  type ArtifactsResponse,
  type BriefResponse,
  type CatalogResponse,
  type ConnectorsResponse,
  type DirectChatsResponse,
  type DraftResponse,
  type FoldersResponse,
  type MessagesResponse,
  type PersonaResponse,
  type ProjectsResponse,
  type RoomsResponse,
  type SessionTerminalResponse,
  type SessionTranscriptResponse,
  type TaskDetailResponse,
  type TasksResponse,
  type UiStateResponse,
  workRoutes,
} from "@rooms/shared";
import { browserRoutes, nowRoutes, type BrowserAvailability, type BrowserResponse, type NowResponse } from "@rooms/shared";
import {
  memoryRoutes,
  scheduleRoutes,
  sessionLiveRoutes,
  type AgentMemoryResponse,
  type SchedulesResponse,
  type SessionCommandsResponse,
  type SessionLiveResponse,
} from "@rooms/shared";
import useSWR, { type SWRConfiguration } from "swr";
import { getJson } from "./client";

/**
 * Everything the app reads from the sidecar. Each hook's cache key is the
 * route it reads, so "which request fills this?" is answered by the key.
 *
 * Conversations are kept fresh by live events (workspaceEvents.ts), so these
 * hooks do not refetch on focus. The project list does: it changes in
 * Conduit, which sends us no events.
 */

const LIVE: SWRConfiguration = { revalidateOnFocus: false, revalidateIfStale: false };


export function useProjects() {
  return useSWR<ProjectsResponse, Error>(routes.projects(), getJson);
}

/** How often to ask what Conduit's sessions are doing. Conduit polls its own panels at this rate. */
const ACTIVITY_POLL_MS = 4_000;

/**
 * What every project's sessions are doing. A session Rooms hosts says so the
 * moment it changes (workspaceEvents.ts). One in Conduit does not: the truth
 * is in Conduit's state file, and Conduit sends no events. So this also polls.
 */
export function useActivity() {
  return useSWR<ActivityResponse, Error>(routes.activity(), getJson, {
    refreshInterval: ACTIVITY_POLL_MS,
    // Keep showing the last known status through a failed poll.
    keepPreviousData: true,
  });
}

export function useDirectChats() {
  return useSWR<DirectChatsResponse, Error>(routes.directChats(), getJson);
}

/** Your common rooms and who is in each. Lead statuses are kept current by live events. */
export function useRooms() {
  return useSWR<RoomsResponse, Error>(routes.rooms(), getJson, LIVE);
}

export function useMessages(conversationId: string) {
  return useSWR<MessagesResponse, Error>(routes.messages(conversationId), getJson, LIVE);
}

/** How often to look again while a lead is writing its brief. */
const BRIEF_WRITING_POLL_MS = 2_500;

/** Pass null to skip the request, for a sheet that is closed. Polls while the lead is writing it. */
export function useBrief(projectId: string | null) {
  return useSWR<BriefResponse, Error>(projectId && routes.brief(projectId), getJson, {
    refreshInterval: (latest) => (latest?.refreshing ? BRIEF_WRITING_POLL_MS : 0),
  });
}

/** A hired agent's instructions. Pass null to skip the request. */
export function useAgent(agentId: string | null) {
  return useSWR<AgentResponse, Error>(agentId && routes.agent(agentId), getJson, { revalidateOnFocus: false });
}

/** The collection of services you can connect. It only changes with the app, so it is read once. */
export function useCatalog() {
  return useSWR<CatalogResponse, Error>(routes.connectorCatalog(), getJson, LIVE);
}

/** How often to look again while a sign-in is under way in your browser, which sends the app no events. */
const SIGNING_IN_POLL_MS = 1_500;

/** The services you connected, and whether each is reachable. Polls only while one is waiting on a sign-in. */
export function useConnectors() {
  return useSWR<ConnectorsResponse, Error>(routes.connectors(), getJson, {
    revalidateOnFocus: true,
    refreshInterval: (latest) =>
      latest?.connectors.some((connector) => connector.status === "needs_sign_in") ? SIGNING_IN_POLL_MS : 0,
  });
}

/** How often to look again while a lead is still writing its persona. */
const PERSONA_WRITING_POLL_MS = 2_000;

/**
 * A project agent's persona. Asking for one that does not exist starts the
 * lead writing it, so this polls until it arrives and then stops.
 * Pass null to skip the request, for a sheet that is closed.
 */
export function usePersona(projectId: string | null) {
  return useSWR<PersonaResponse, Error>(projectId && routes.persona(projectId), getJson, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => (latest?.writing ? PERSONA_WRITING_POLL_MS : 0),
  });
}

/** The pages written in a conversation, without their contents. New ones arrive as live events. */
export function useArtifacts(conversationId: string) {
  return useSWR<ArtifactsResponse, Error>(routes.artifacts(conversationId), getJson, LIVE);
}

/** One page, with its contents. A page never changes once written. Pass null to skip the request. */
export function useArtifact(artifactId: string | null) {
  return useSWR<ArtifactResponse, Error>(artifactId && routes.artifact(artifactId), getJson, LIVE);
}

/** Every task. Kept current by the sidecar's "tasks.changed" signal, so it is never polled. */
export function useTasks() {
  return useSWR<TasksResponse, Error>(workRoutes.tasks(), getJson, LIVE);
}

/** One task with its subtasks and its history. Pass null to skip the request, for a panel that is closed. */
export function useTask(taskId: string | null) {
  return useSWR<TaskDetailResponse, Error>(taskId && workRoutes.task(taskId), getJson, LIVE);
}

export function useStoredDraft(conversationId: string) {
  return useSWR<DraftResponse, Error>(routes.draft(conversationId), getJson, LIVE);
}

export function useUiState() {
  return useSWR<UiStateResponse, Error>(routes.uiState(), getJson, LIVE);
}

/**
 * Looking inside a Conduit session. Like activity, these are polled: the
 * transcript is a file Claude appends to and the terminal is a screen that
 * changes, and neither tells Rooms when it does. Polling stops when the view closes.
 */
const TRANSCRIPT_POLL_MS = 3_000;
const TERMINAL_POLL_MS = 1_500;
/** While you are typing into a terminal, the screen is read this often so it keeps up with you. */
const TERMINAL_TYPING_POLL_MS = 250;

export function useSessionTranscript(sessionId: string) {
  return useSWR<SessionTranscriptResponse, Error>(routes.sessionTranscript(sessionId), getJson, {
    refreshInterval: TRANSCRIPT_POLL_MS,
    keepPreviousData: false,
  });
}

export function useSessionTerminal(sessionId: string, typing: boolean) {
  return useSWR<SessionTerminalResponse, Error>(routes.sessionTerminal(sessionId), getJson, {
    refreshInterval: typing ? TERMINAL_TYPING_POLL_MS : TERMINAL_POLL_MS,
    // Two captures in a row are separate reads of a changing screen. Never reuse one for the other.
    dedupingInterval: 0,
  });
}

// ---- Settings ----

/** What you chose in Settings. Kept fresh by the `settings.changed` signal, so another window's change shows here. */
export function useStoredSettings() {
  return useSWR<SettingsResponse, Error>(settingsRoutes.settings(), getJson, LIVE);
}

/** How leads sign in and what the gate is. It only changes when the sidecar restarts. */
export function useHealth(enabled: boolean) {
  return useSWR<HealthResponse, Error>(enabled && routes.health(), getJson, LIVE);
}

/** The agent programs Rooms knows, and which are installed. Read again on focus, since installing one happens elsewhere. */
export function useAgentClis(enabled: boolean) {
  return useSWR<AgentsResponse, Error>(enabled && routes.sessionAgents(), getJson, { revalidateOnFocus: true });
}

/** Where Rooms keeps its data, and what is in it. */
export function useDataFolder(enabled: boolean) {
  return useSWR<DataFolderResponse, Error>(enabled && settingsRoutes.dataFolder(), getJson, { revalidateOnFocus: false });
}

/** The agents a session can run, and which are installed here. Looked up in your shell, so it is asked for once. */
export function useAgents() {
  return useSWR<AgentsResponse, Error>(routes.sessionAgents(), getJson, LIVE);
}

/**
 * The folders inside a folder on this Mac, for choosing a project's. Pass
 * undefined for your home folder, and null to skip the request. The last
 * listing stays on screen while the next one loads, so the browser never blinks.
 */
export function useFolders(path: string | null | undefined) {
  return useSWR<FoldersResponse, Error>(path === null ? null : routes.folders(path), getJson, {
    ...LIVE,
    keepPreviousData: true,
  });
}

/**
 * What a session has changed, and one file of it. Both are git's answer at
 * the moment of asking. They are read again when a session reports that its
 * state changed, and on a slow timer while it is working, because an agent
 * edits files without telling anyone.
 */
const CHANGES_POLL_MS = 5_000;

export function useSessionChanges(sessionId: string, working: boolean) {
  return useSWR<SessionChangesResponse, Error>(routes.sessionChanges(sessionId), getJson, {
    refreshInterval: working ? CHANGES_POLL_MS : 0,
    keepPreviousData: true,
  });
}

/** Pass a null path to skip the request, for when no file is chosen. */
export function useFileDiff(sessionId: string, path: string | null, working: boolean) {
  return useSWR<FileDiffResponse, Error>(path && routes.sessionDiff(sessionId, path), getJson, {
    refreshInterval: working ? CHANGES_POLL_MS : 0,
  });
}

/** How often the timeline is read again. A session Rooms hosts also says when it changes, so this is for the ones in Conduit. */
const TIMELINE_POLL_MS = 15_000;

/** When every session was working over the last few hours, for the lanes on Now. */
// NOT for Conduit: the engine answers 404 for this route when embedded (it reads every
// session, private ones included). Kept so the file stays a readable diff from Rooms.
export function useTimeline(hours: number) {
  return useSWR<TimelineResponse, Error>(timelineRoutes.timeline(hours), getJson, {
    refreshInterval: TIMELINE_POLL_MS,
    keepPreviousData: true,
  });
}

/** How often to look at what a working session's agent is doing. Once is enough for one that is not working. */
const INSIGHT_POLL_MS = 3_000;

export function useSessionInsight(sessionId: string, working: boolean) {
  return useSWR<SessionInsightResponse, Error>(routes.sessionInsight(sessionId), getJson, {
    refreshInterval: working ? INSIGHT_POLL_MS : 0,
    keepPreviousData: true,
  });
}

/** How often Now is read again. A session in Conduit changes without saying so, as with activity. */
const NOW_POLL_MS = 4_000;

/**
 * Everything Now draws, in one read: each running session with its last
 * words, what it is doing and what it has stopped on, and the schedules
 * coming up. Sessions Rooms hosts also say when they change (workspaceEvents.ts).
 */
// NOT for Conduit: the engine answers 404 for this route when embedded (it reads every
// session, private ones included). Kept so the file stays a readable diff from Rooms.
export function useNowBoard() {
  return useSWR<NowResponse, Error>(nowRoutes.now(), getJson, { refreshInterval: NOW_POLL_MS, keepPreviousData: true });
}

/**
 * The in-app browser's tabs and who is driving it. Kept current by the event stream, so it is read once.
 * Pass false while the browser cannot be used here: its routes are closed then, and asking would only fail.
 */
export function useBrowser(ready = true) {
  return useSWR<BrowserResponse, Error>(ready ? browserRoutes.browser() : null, getJson, LIVE);
}

/**
 * Whether the browser can be used on this computer: Chrome, and the driver Conduit installs.
 * Asked again whenever the window is returned to, since either may be installed outside it.
 */
export function useBrowserAvailability() {
  return useSWR<BrowserAvailability, Error>(browserRoutes.availability(), getJson, { revalidateOnFocus: true, keepPreviousData: true });
}

/** Every doc, without its words. Kept current by the sidecar's "docs.changed" signal, so it is never polled. */
export function useDocs() {
  return useSWR<DocsResponse, Error>(docRoutes.docs(), getJson, LIVE);
}

/** One doc with its words. Pass null to skip the request. */
export function useDoc(docId: string | null) {
  return useSWR<DocResponse, Error>(docId && docRoutes.doc(docId), getJson, LIVE);
}

/** A doc's kept saves, newest first, without their words. Pass null while the history is closed. */
export function useDocVersions(docId: string | null) {
  return useSWR<DocVersionsResponse, Error>(docId && docRoutes.docVersions(docId), getJson, LIVE);
}

/** One kept save, with its words. A version never changes once kept. */
export function useDocVersion(docId: string, version: number | null) {
  return useSWR<DocVersionResponse, Error>(version === null ? null : docRoutes.docVersion(docId, version), getJson, LIVE);
}

/** Docs whose title or words hold what was typed. Pass an empty string to skip the request. */
export function useDocSearch(query: string) {
  return useSWR<DocSearchResponse, Error>(query ? docRoutes.docSearch(query) : null, getJson, {
    ...LIVE,
    keepPreviousData: true,
  });
}

/**
 * Every schedule of every agent. Kept current by the sidecar's "schedules.changed" signal,
 * so it is read once. Pass false to skip the request (and so never start the engine).
 */
export function useAllSchedules(enabled: boolean) {
  return useSWR<SchedulesResponse, Error>(enabled ? scheduleRoutes.allSchedules() : null, getJson, LIVE);
}

/** One agent's schedules. Pass null to skip the request, for a dialog that is closed. */
export function useSchedules(agentId: string | null) {
  return useSWR<SchedulesResponse, Error>(agentId && scheduleRoutes.schedules(agentId), getJson, LIVE);
}

/** What a hired agent holds true. Kept current by the sidecar's "memory.changed" signal. */
export function useAgentMemory(agentId: string) {
  return useSWR<AgentMemoryResponse, Error>(memoryRoutes.agentMemory(agentId), getJson, LIVE);
}

/** A prompt can come up at any moment, and nothing announces it, so the screen is looked at this often. */
const LIVE_POLL_MS = 1_500;

/**
 * What a session's terminal shows that its conversation does not: a prompt it
 * has stopped on, and its mode. Polled while the session runs, since a prompt
 * appears with no event to say so. Pass null to skip, for a stopped session.
 */
export function useSessionLive(sessionId: string | null) {
  return useSWR<SessionLiveResponse, Error>(sessionId && sessionLiveRoutes.sessionLive(sessionId), getJson, {
    refreshInterval: LIVE_POLL_MS,
    revalidateOnFocus: true,
    dedupingInterval: 500,
  });
}

/** The commands a message starting with "/" can be in this session. They change rarely, so they are read once per opening. */
export function useSessionCommands(sessionId: string | null) {
  return useSWR<SessionCommandsResponse, Error>(sessionId && sessionLiveRoutes.sessionCommands(sessionId), getJson, {
    revalidateOnFocus: false,
  });
}
