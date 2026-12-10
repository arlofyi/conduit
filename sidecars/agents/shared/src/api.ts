/**
 * The contract between the desktop app and the sidecar. Both sides import
 * this file, so a route, a payload and its type can never drift apart.
 *
 * Every route lives under /api. Requests and responses are JSON, except the
 * events route, which is a server-sent event stream of WorkspaceEvent.
 */

import type { BrowserNotice } from "./browser";
import type {
  AgentInfo,
  Artifact,
  ArtifactRef,
  Brief,
  BriefNotes,
  CatalogEntry,
  Connector,
  DirectChat,
  Draft,
  HiredAgent,
  JoinProgress,
  Persona,
  ProjectActivity,
  Room,
  FileDiff,
  SessionChanges,
  SessionInsight,
  SessionTerminal,
  TerminalFrame,
  SessionTranscript,
  LeadFailure,
  LeadStatus,
  Message,
  Project,
  UiState,
} from "./entities";
import type { ScheduleDraft } from "./schedules";
import type { SessionHost } from "./settings";
import type { ReplyStep } from "./steps";

export const API_PREFIX = "/api";

/** Path builders. The sidecar registers these same strings as its routes. */
export const routes = {
  health: () => `${API_PREFIX}/health`,
  projects: () => `${API_PREFIX}/projects`,
  project: (projectId: string) => `${API_PREFIX}/projects/${projectId}`,
  /** Stops the project's sessions that are done or idle and have nothing left running. */
  projectStopIdle: (projectId: string) => `${API_PREFIX}/projects/${projectId}/stop-idle`,
  /** The folders inside a folder on this Mac, for choosing a project's. Left out, the home folder. */
  folders: (path?: string) => `${API_PREFIX}/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`,
  activity: () => `${API_PREFIX}/activity`,
  directChat: (conversationId: string) => `${API_PREFIX}/direct-chats/${conversationId}`,
  brief: (projectId: string) => `${API_PREFIX}/projects/${projectId}/brief`,
  briefNotes: (projectId: string) => `${API_PREFIX}/projects/${projectId}/brief-notes`,
  briefRefresh: (projectId: string) => `${API_PREFIX}/projects/${projectId}/brief/refresh`,
  persona: (projectId: string) => `${API_PREFIX}/projects/${projectId}/persona`,
  agents: () => `${API_PREFIX}/agents`,
  agentDraft: () => `${API_PREFIX}/agents/draft`,
  agent: (agentId: string) => `${API_PREFIX}/agents/${agentId}`,
  connectors: () => `${API_PREFIX}/connectors`,
  connectorCatalog: () => `${API_PREFIX}/connectors/catalog`,
  /** Opens the page where a service's token is made, in your browser. */
  connectorTokenPage: (catalogId: string) => `${API_PREFIX}/connectors/catalog/${catalogId}/token-page`,
  connector: (connectorId: string) => `${API_PREFIX}/connectors/${connectorId}`,
  connectorSignIn: (connectorId: string) => `${API_PREFIX}/connectors/${connectorId}/sign-in`,
  connectorCheck: (connectorId: string) => `${API_PREFIX}/connectors/${connectorId}/check`,
  /** Where a service sends your browser back to once you have signed in. Opened by the browser, not the app. */
  connectorSignedIn: () => `${API_PREFIX}/connectors/signed-in`,
  artifacts: (conversationId: string) => `${API_PREFIX}/conversations/${conversationId}/artifacts`,
  artifact: (artifactId: string) => `${API_PREFIX}/artifacts/${artifactId}`,
  products: () => `${API_PREFIX}/products`,
  product: (productId: string) => `${API_PREFIX}/products/${productId}`,
  directChats: () => `${API_PREFIX}/direct-chats`,
  sessions: () => `${API_PREFIX}/sessions`,
  /** The agents a session can run, and which are installed. */
  sessionAgents: () => `${API_PREFIX}/sessions/agents`,
  session: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}`,
  sessionStop: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/stop`,
  sessionResume: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/resume`,
  /** Asks for a hosted session's terminal on this window's event stream, or stops it. */
  sessionTerminalWatch: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/terminal/watch`,
  sessionTerminalSize: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/terminal/size`,
  sessionChanges: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/changes`,
  sessionDiff: (sessionId: string, path: string) =>
    `${API_PREFIX}/sessions/${sessionId}/diff?path=${encodeURIComponent(path)}`,
  sessionInsight: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/insight`,
  /** Stops the turn a session's agent is on, as pressing Escape in its terminal does. */
  sessionInterrupt: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/interrupt`,
  /** Where a hosted session's agent reaches the tools Rooms gives it. Called by the agent, never by the app. */
  sessionTools: (sessionId: string) => `${API_PREFIX}/session-tools/${sessionId}`,
  sessionTranscript: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/transcript`,
  sessionTerminal: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/terminal`,
  sessionMessage: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/message`,
  sessionInput: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/input`,
  rooms: () => `${API_PREFIX}/rooms`,
  room: (roomId: string) => `${API_PREFIX}/rooms/${roomId}`,
  messages: (conversationId: string) =>
    `${API_PREFIX}/conversations/${conversationId}/messages`,
  /** The page of messages that ends just before one already held. */
  earlierMessages: (conversationId: string, beforeMessageId: string) =>
    `${API_PREFIX}/conversations/${conversationId}/messages?before=${beforeMessageId}`,
  events: () => `${API_PREFIX}/events`,
  /** Opens a web address in your browser. The app's own window never leaves the app. */
  openLink: () => `${API_PREFIX}/open-link`,
  stop: (conversationId: string) =>
    `${API_PREFIX}/conversations/${conversationId}/stop`,
  rerun: (conversationId: string, messageId: string) =>
    `${API_PREFIX}/conversations/${conversationId}/messages/${messageId}/rerun`,
  draft: (conversationId: string) =>
    `${API_PREFIX}/conversations/${conversationId}/draft`,
  uiState: () => `${API_PREFIX}/ui-state`,
} as const;

// ---- Responses ----

export interface HealthResponse {
  ok: true;
  /**
   * How leads will authenticate. "claude_login" is assumed, not verified: the
   * sidecar cannot see whether this machine is signed in until a lead wakes.
   */
  leadAuth: "api_key" | "claude_login";
  /**
   * What decides who an untagged message is for: Jev, TypeSafe's classifier,
   * or a model served on this Mac by Ollama. `model` names the local one.
   */
  gate: { kind: "jev" | "local"; model: string | null };
}

export interface ProjectsResponse {
  projects: Project[];
}

/**
 * Inside Conduit: opens the chat with a project's Lead. Conduit's window sends the two
 * addresses Conduit made for that project (its `lead_endpoint` command). They carry a
 * key and are held in memory only.
 */
export interface OpenLeadRequest {
  projectId: string;
  fleetUrl: string;
  newsUrl: string;
}

export interface OpenLeadResponse {
  conversationId: string;
}

/** Adds a folder on this Mac as a project. The name is the folder's own when left out. */
export interface AddProjectRequest {
  path: string;
  name?: string;
}

export interface AddProjectResponse {
  project: Project;
  /** False for a folder git knows nothing about. It works, but a session there cannot have a branch of its own. */
  isRepo: boolean;
}

/** Send only what changes. `color` is one of PROJECT_COLORS. */
export interface UpdateProjectRequest {
  name?: string;
  color?: string;
}

export interface StopIdleSessionsResponse {
  /** How many sessions were stopped. */
  stopped: number;
}

export interface ProjectResponse {
  project: Project;
}

/** One folder as the folder browser lists it. */
export interface FolderEntry {
  name: string;
  path: string;
  isRepo: boolean;
}

export interface FoldersResponse {
  /** The folder that was read, with "~" resolved. */
  path: string;
  /** The folder above it. Null at the top of the disk. */
  parent: string | null;
  isRepo: boolean;
  /** Its sub-folders by name, hidden ones left out. */
  folders: FolderEntry[];
  /** True when there were more sub-folders than are listed. */
  truncated: boolean;
}

/** What every project's sessions are doing in Conduit, right now. Polled. */
export interface ActivityResponse {
  activity: ProjectActivity[];
}

export interface DirectChatsResponse {
  directChats: DirectChat[];
}

export interface DirectChatResponse {
  directChat: DirectChat;
}

/** Adds a project room to the sidebar, or takes it off. Its history is kept either way. */
export interface UpdateDirectChatRequest {
  added: boolean;
}

export interface SessionTranscriptResponse {
  transcript: SessionTranscript;
}

export interface SessionTerminalResponse {
  terminal: SessionTerminal;
}

export interface SessionChangesResponse {
  changes: SessionChanges;
}

export interface FileDiffResponse {
  file: FileDiff;
}

export interface SessionInsightResponse {
  /** Null for an agent whose records Rooms cannot read, and for a conversation with nothing written yet. */
  insight: SessionInsight | null;
}

export interface AgentsResponse {
  agents: AgentInfo[];
}

/** Starts a session on a project. Everything left out takes what Settings says. */
export interface StartSessionRequest {
  projectId: string;
  name: string;
  /** The first message for the agent. Left out, it starts and waits for you. */
  brief?: string;
  agent?: string;
  ownBranch?: boolean;
  model?: string | null;
  effort?: string | null;
  accountId?: string | null;
}

export interface StartSessionResponse {
  host: SessionHost;
  /** Null when it was started in Conduit, which gives back no id. */
  sessionId: string | null;
}

/** Send only what changes. */
export interface UpdateSessionRequest {
  name?: string;
  keepRunning?: boolean;
}

export interface TerminalSizeRequest {
  cols: number;
  rows: number;
}

/** Which event stream to send a terminal down, and the size it will be drawn at. */
export interface WatchTerminalRequest extends TerminalSizeRequest {
  streamId: string;
}

/** A whole message for the session's agent, sent as if pasted and submitted. Text, pictures, or both. */
export interface SendSessionMessageRequest {
  text: string;
  images?: SessionImage[];
}

/** The kinds of picture a session can be sent, and the file ending each is saved with. */
export const SESSION_IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
} as const;

export type SessionImageType = keyof typeof SESSION_IMAGE_TYPES;

export interface SessionImage {
  mediaType: SessionImageType;
  /** The file's bytes, base64 encoded. */
  data: string;
}

export const SESSION_IMAGES_MAX = 6;
/** Claude takes pictures up to about this size. */
export const SESSION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Raw keystrokes for the session's terminal, exactly as a terminal would send them. */
export interface SendSessionInputRequest {
  data: string;
}

export interface RoomsResponse {
  /** Oldest first. */
  rooms: Room[];
}

export interface RoomResponse {
  room: Room;
}

export interface CreateRoomRequest {
  name: string;
  /** Project ids, in the order they should be listed. */
  memberIds: string[];
}

/** Send only what changes. `memberIds` replaces the whole member list. */
export type UpdateRoomRequest = Partial<CreateRoomRequest>;

/**
 * A conversation is read a page at a time, newest page first, so opening a
 * long one costs the same as opening a short one.
 */
export const MESSAGE_PAGE_SIZE = 80;

export interface MessagesResponse {
  /** Oldest first. A reply in progress carries the text written so far. */
  messages: Message[];
  /** True when the conversation holds messages older than the first one here. */
  hasEarlier: boolean;
}

export interface BriefResponse {
  /** Null when the project has never been messaged, so no brief exists yet. */
  brief: Brief | null;
  /** What the person told the lead, kept beside the brief. Null when never written. */
  notes?: BriefNotes | null;
  /** True while the lead is writing or rewriting its brief. */
  refreshing?: boolean;
  /** Why the last write of the brief failed, until one succeeds. */
  refreshFailed?: string | null;
}

/** Your version of a lead's brief, or of what you told it. */
export interface SaveBriefBody {
  body: string;
}

// ---- Hired agents ----

/** Step one of hiring: a name and what you want the agent for. */
export interface DraftAgentRequest {
  name: string;
  briefing: string;
}

/** What comes back for you to edit before hiring. */
export interface DraftAgentResponse {
  instructions: string;
  persona: string;
  /** Set when what you asked for is work done on a clock: "every day", "keep the board current". */
  schedule: ScheduleDraft | null;
}

export interface HireAgentRequest {
  name: string;
  instructions: string;
  persona: string;
  /** Work it starts doing on its own from the moment it is hired. */
  schedule?: ScheduleDraft | null;
}

export interface AgentResponse {
  agent: Project;
  hired: HiredAgent;
}

/** Send only what changes. */
export interface UpdateAgentRequest {
  instructions?: string;
  notes?: string;
}

// ---- Connectors ----

export interface CatalogResponse {
  entries: CatalogEntry[];
}

export interface ConnectorsResponse {
  connectors: Connector[];
}

/** Connect a service from the collection, or one of your own by its address. */
export type ConnectRequest =
  | { catalogId: string; token?: string }
  | { name: string; url: string; token?: string };

export interface ConnectorResponse {
  agent: Project;
  connector: Connector;
}

// ---- Artifacts ----

export interface ArtifactsResponse {
  /** Every artifact written in a conversation, oldest first, without their pages. */
  artifacts: ArtifactRef[];
}

export interface ArtifactResponse {
  artifact: Artifact;
  /** Where the page is served for a frame: a loopback address carrying the page's own key. Never shown. */
  pageUrl: string;
}

// ---- Products ----

export interface CreateProductRequest {
  name: string;
  /** What you will type after "@". Left out, it is made from the name. */
  handle?: string;
  /** The repos under this product. A repo that was under another product moves to this one. */
  repoIds: string[];
}

/** Send only what changes. `repoIds` replaces the whole list. The handle is fixed once chosen. `color` is one of PROJECT_COLORS. */
export type UpdateProductRequest = Partial<Pick<CreateProductRequest, "name" | "repoIds">> & { color?: string };

export interface ProductResponse {
  product: Project;
}

export interface PersonaResponse {
  /** Null until one has been written. `writing` is true while the lead is drafting it. */
  persona: Persona | null;
  writing: boolean;
}

export interface SavePersonaRequest {
  body: string;
}

export interface DraftResponse {
  draft: Draft | null;
}

export interface UiStateResponse {
  uiState: UiState;
}

// ---- Requests ----

export const MESSAGE_MAX_LENGTH = 16_000;

export interface SendMessageRequest {
  body: string;
}

export interface SendMessageResponse {
  message: Message;
}

export interface SaveDraftRequest {
  body: string;
}

export type SaveUiStateRequest = Partial<UiState>;

// ---- Errors ----

export type ApiErrorCode =
  | "not_found"
  | "invalid_request"
  | "unauthorized"
  | "conflict"
  /** The browser inside the app has no Chrome or no driver library here. The window offers to set it up. */
  | "browser_unavailable"
  | "internal";

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
  };
}

// ---- Live events ----

/**
 * Everything that can change in a conversation while the app is open.
 * The frontend folds these into its cache. It never polls a conversation.
 */
export type ConversationEvent =
  | { type: "message.created"; message: Message }
  | {
      type: "message.delta";
      messageId: string;
      /** Where this text starts in the message body, so a late listener can tell what it missed. */
      offset: number;
      text: string;
    }
  | { type: "message.settled"; message: Message }
  | { type: "message.removed"; messageId: string }
  /** An agent finished writing a page for you to open. */
  | { type: "artifact.created"; artifact: ArtifactRef }
  /** A lead took one more step on the way to a reply that is still being written. */
  | { type: "message.step"; messageId: string; step: ReplyStep }
  /** A step already shown learned something from its result. `index` is its place among the reply's steps. */
  | { type: "message.step_changed"; messageId: string; index: number; step: ReplyStep }
  /** How far a lead has got with writing its first brief. Each one replaces the last. Not kept. */
  | { type: "lead.joining"; projectId: string; progress: JoinProgress }
  | {
      type: "lead.status";
      projectId: string;
      status: LeadStatus;
      failure?: LeadFailure;
    };

/** One stream carries every conversation, so the sidebar can show activity in chats that are not open. */
export type WorkspaceEvent = ConversationEvent & { conversationId: string };

/**
 * Something outside any conversation changed. A signal carries no data: it
 * names what is stale, and the app reads that again.
 */
export type WorkspaceSignal =
  | { type: "tasks.changed" }
  | { type: "docs.changed" }
  | { type: "sessions.changed" }
  | { type: "settings.changed" }
  | { type: "schedules.changed" }
  | { type: "memory.changed" };

/**
 * About the stream itself. `stream.opened` is the first thing a stream says:
 * the name the window uses to ask for terminals on it. A `terminal.frame` is
 * one frame of a terminal that window asked to watch.
 */
export type StreamNotice =
  | { type: "stream.opened"; streamId: string }
  | { type: "terminal.frame"; sessionId: string; frame: TerminalFrame };

/** Everything the events route sends. */
export type StreamEvent = WorkspaceEvent | WorkspaceSignal | StreamNotice | BrowserNotice;
