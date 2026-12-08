/**
 * Now: the one page that answers "what needs me, what is running, and what
 * comes next" across every project.
 *
 * It is one read. Each session's last words, what it is doing this moment
 * and the question it has stopped on are gathered by the sidecar, so the
 * page asks once however many sessions there are, not once per session.
 */

import { API_PREFIX } from "./api";
import type { ContextFill, ProjectSession } from "./entities";
import type { RunOutcome } from "./schedules";
import type { SessionPrompt } from "./sessionLive";

/** A session as Now shows it: what the sidebar knows of it, and a look inside. */
export interface NowSession extends ProjectSession {
  projectId: string;
  /**
   * When it last did anything: when its status last changed where that is known, and otherwise
   * when its agent last wrote to its conversation. Null when neither is known.
   */
  lastActiveAt: string | null;
  /** The last thing its agent wrote, cut short. Null when it has written nothing, or is not Claude. */
  said: string | null;
  /** The tool call it is waiting on, in a few words. Null when it is between tools. */
  doing: { tool: string; text: string } | null;
  /** How many tools it has used since you last wrote to it. */
  toolsThisTurn: number;
  context: ContextFill | null;
  /** How far through its own to-do list it is. Null when it keeps none. */
  todos: { done: number; total: number } | null;
  /** What it has stopped on and wants answered, read off its terminal. Only looked for when it needs you. */
  prompt: SessionPrompt | null;
}

/** A schedule that will run, soonest first. */
export interface UpcomingRun {
  scheduleId: string;
  agentId: string;
  title: string;
  nextRunAt: string;
  /** How its last run ended. Null when it has never run. */
  lastOutcome: RunOutcome | null;
}

export interface NowResponse {
  /** Every session that has a terminal, in no particular order. Stopped ones are left out. */
  sessions: NowSession[];
  upcoming: UpcomingRun[];
}

/** How much of a session's last words Now carries. Enough to know what it wants, not the whole reply. */
export const NOW_SAID_MAX_LENGTH = 400;

export const nowRoutes = {
  now: () => `${API_PREFIX}/now`,
} as const;
