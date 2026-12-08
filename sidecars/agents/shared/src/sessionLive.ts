/**
 * What a session is showing in its terminal right now that the conversation
 * does not record: a question it has stopped on, and the mode it is in.
 *
 * An agent that needs you draws a prompt in its terminal: "Do you want to
 * proceed?", a question with choices, a plan to approve. None of that is in
 * its transcript, so it is read off the terminal's screen. That works for
 * any prompt the agent can draw, whether or not Rooms knows its kind, and
 * for a session in Conduit as much as one hosted here.
 */

import { API_PREFIX } from "./api";

/** Something the session has stopped on and is waiting for you to answer. */
export interface SessionPrompt {
  /** For a prompt with several parts, such as three questions and a review: each part and whether it is answered. */
  steps: PromptStep[];
  /** What kind of thing is asked, as the agent headed it: "Bash command", "Ready to code?". */
  title: string | null;
  /** What it says about it, a line each. */
  detail: string[];
  /** The command to run, or the plan, exactly as shown. */
  code: string | null;
  /** The question itself: "Do you want to proceed?". */
  question: string | null;
  options: PromptOption[];
  /** The keys the terminal says it takes: "Esc to cancel · Tab to amend". */
  hint: string | null;
}

export interface PromptStep {
  label: string;
  done: boolean;
}

export interface PromptOption {
  /** Its place among the options, from 0. This is what an answer names. */
  index: number;
  /** The number the terminal shows beside it, if it shows one. */
  key: string | null;
  label: string;
  description: string | null;
  /** The one the terminal's cursor is on. */
  selected: boolean;
  /** For a choose-several question: whether it is ticked. Null for an ordinary choice. */
  checked: boolean | null;
  /** It takes words of your own, typed in its place: "Type something", "Tell Claude what to change". */
  takesText: boolean;
}

/** How much the agent may do without asking. The ids are Claude Code's own. */
export type SessionModeId = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions" | "dontAsk";

export const SESSION_MODES: Record<SessionModeId, { label: string; means: string }> = {
  default: { label: "Manual", means: "Asks before it edits a file or runs a command." },
  acceptEdits: { label: "Accept edits", means: "Edits files without asking. Still asks before other commands." },
  plan: { label: "Plan", means: "Reads and plans. Changes nothing until you approve the plan." },
  auto: { label: "Auto", means: "Decides for itself what is safe to do, and asks about the rest." },
  bypassPermissions: { label: "Bypass permissions", means: "Asks about nothing. Only offered when the session was started with it." },
  dontAsk: { label: "Don't ask", means: "Refuses what it has no standing permission for, without asking." },
};

/** The modes Shift+Tab moves between in the terminal, so the ones that can be switched to from here. */
export const SWITCHABLE_MODES: readonly SessionModeId[] = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];

export interface SessionLive {
  /** False when the session has no terminal to read. */
  running: boolean;
  prompt: SessionPrompt | null;
  /** Null when the terminal does not say, as for an agent other than Claude. */
  mode: SessionModeId | null;
}

/** A command the session's agent takes when a message starts with "/". */
export interface SessionCommand {
  /** Without the slash: "compact", "superpowers:brainstorming". */
  name: string;
  description: string;
  /** What it takes after its name: "[instructions]". */
  argumentHint: string | null;
  source: "built-in" | "project" | "user" | "plugin";
  /** It opens a picker or a settings view in the terminal, which shows here as a prompt to answer. */
  opensDialog: boolean;
}

export const sessionLiveRoutes = {
  sessionLive: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/live`,
  sessionAnswer: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/prompt/answer`,
  sessionMode: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/mode`,
  sessionCommands: (sessionId: string) => `${API_PREFIX}/sessions/${sessionId}/commands`,
} as const;

export interface SessionLiveResponse {
  live: SessionLive;
}

export interface AnswerPromptRequest {
  /** Which option, by its `index`. */
  option: number;
  /** The option's label as you saw it. If the prompt has changed since, the answer is refused, not sent to the wrong thing. */
  label: string;
  /** Your own words, for an option that takes them. */
  text?: string;
}

export interface SetSessionModeRequest {
  mode: SessionModeId;
}

export interface SessionCommandsResponse {
  commands: SessionCommand[];
}
