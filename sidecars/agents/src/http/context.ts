import type { InAppBrowser } from "../browser/browser";
import type { BrowserAvailability, Project } from "@rooms/shared";
import type { ChannelService } from "../chat/channelService";
import type { ConversationBus } from "../chat/conversationBus";
import type { DirectChatService } from "../chat/directChatService";
import type { Config } from "../config";
import type { Connectors } from "../connectors/connectors";
import type { Docs } from "../docs/docs";
import type { Ledger } from "../ledger/ledger";
import type { Briefs } from "../leads/briefs";
import type { Personas } from "../leads/personas";
import type { AgentMemory } from "../memory/agentMemory";
import type { LeadLinks } from "../leads/conduitLead";
import type { LeadRuntime } from "../leads/runtime";
import type { Scheduler } from "../schedules/scheduler";
import type { HostedSessions } from "../sessions/hosted";
import type { LiveTerminals } from "../sessions/liveTerminal";
import type { Sessions } from "../sessions/sessions";
import type { SettingsStore } from "../settings/settings";
import type { Db } from "../store/db";
import { getDirectChat, type StoredDirectChat } from "../store/directChats";
import { getProject } from "../store/projects";
import type { Work } from "../work/work";
import { notFound } from "./errors";
import type { TerminalStreams } from "./terminalStreams";

/** Everything a route can reach. Built once in main.ts and passed to every route file. */
export interface AppContext {
  config: Config;
  db: Db;
  ledger: Ledger;
  runtime: LeadRuntime;
  bus: ConversationBus;
  directChats: DirectChatService;
  channels: ChannelService;
  personas: Personas;
  /** Writing and rewriting a lead's brief (leads/briefs.ts). */
  briefs: Briefs;
  connectors: Connectors;
  /** What the pass-through's keys are derived from (connectors/passThrough.ts). */
  passThroughSecret: string;
  /** What the keys of agents' pages are derived from (http/routes/artifactPages.ts). */
  pageSecret: string;
  work: Work;
  docs: Docs;
  scheduler: Scheduler;
  /** What hired agents remember. */
  memory: AgentMemory;
  /** The browser inside the app (browser/browser.ts). */
  browser: InAppBrowser;
  /** Whether that browser can be used here, asked fresh each time (browser/availability.ts). */
  browserAvailability: () => BrowserAvailability;
  settings: SettingsStore;
  /** Every session, in Rooms and in Conduit. */
  sessions: Sessions;
  /** The sessions Rooms hosts itself, and their terminals as they happen. */
  hosted: HostedSessions;
  live: LiveTerminals;
  terminalStreams: TerminalStreams;
  /** Inside Conduit: the addresses Conduit handed over for each project's Lead. Memory only. */
  leadLinks: LeadLinks;
  /** Inside Conduit: starts asking Conduit for news of the sessions a project's Lead is driving. */
  watchLeadNews: (projectId: string) => void;
  /** The secret the desktop app must send with every request. */
  token: string;
  /** The secret a hosted session's tools send. It opens the session-tools route and nothing else. */
  toolsToken: string;
}

export function requireDirectChat(ctx: AppContext, conversationId: string): StoredDirectChat {
  const chat = getDirectChat(ctx.db, conversationId);
  if (!chat) throw notFound("That project room");
  return chat;
}

export function requireProject(ctx: AppContext, projectId: string): Project {
  const project = getProject(ctx.db, projectId);
  if (!project) throw notFound("That project");
  return project;
}
