/**
 * How a message the person sends to a session gets there. Pure, so it is tested without the
 * store; `sessionSend.ts` carries the plan out.
 *
 * A session whose process exists is typed into. One whose process does not exist (stopped,
 * parked at launch, or simply not started this run) is started first, and then there are
 * two ways in, because text typed at a program that is still starting is unreliable (tmux
 * drops the paste markers until the program asks for them, so a multi-line message would be
 * sent line by line):
 *
 *  - tmux kept the agent running from the last run (`keptAlive`): the start only attaches,
 *    the agent is ready at once, and the message is typed.
 *  - the agent's program starts afresh: the message rides the start itself as the agent's
 *    first prompt, the way a fleet worker's brief does. Two agents take no prompt on their
 *    command line; for those the session is started and the message STAYS with the person,
 *    with the reason.
 */

/** Agents whose `build_invocation` (src-tauri/src/agent.rs) ignores `prompt_arg`. */
export const NO_PROMPT_AT_START: readonly string[] = ["gemini", "conduitcode"];

export type SendInput = {
  /** The session is in the store. */
  exists: boolean;
  /** This window started (or is starting) its process: `runtimeOf(id).spawned`. */
  spawnedHere: boolean;
  /** Rust has a PTY for it: `pty_is_running`. */
  running: boolean;
  /** tmux still holds its agent from an earlier run: `pty_kept_alive`. */
  keptAlive: boolean;
  /** The session's agent id. */
  agent: string;
};

export type SendPlan =
  /** Nothing to send to. */
  | { kind: "gone" }
  /** The process exists: type the message. */
  | { kind: "type" }
  /** A start is in flight in this window: wait for the process, then type. */
  | { kind: "wait-then-type" }
  /** Start it (an attach to the kept agent), wait for the process, then type. */
  | { kind: "start-then-type" }
  /** Start it with the message as its first prompt. */
  | { kind: "start-with-prompt" }
  /** Start it; the message cannot ride the start, so it stays in the draft. */
  | { kind: "start-only" };

export function planSend(i: SendInput): SendPlan {
  if (!i.exists) return { kind: "gone" };
  if (i.running) return { kind: "type" };
  if (i.spawnedHere) return { kind: "wait-then-type" };
  if (i.keptAlive) return { kind: "start-then-type" };
  if (NO_PROMPT_AT_START.includes(i.agent)) return { kind: "start-only" };
  return { kind: "start-with-prompt" };
}

/** The same plan for a caller that may not type (`phoneDeliver.ts`). */
export function withoutTyping(plan: SendPlan): SendPlan {
  const types = plan.kind === "type" || plan.kind === "wait-then-type" || plan.kind === "start-then-type";
  return types ? { kind: "start-only" } : plan;
}

export type SendFailure = "empty" | "gone" | "starting" | "start-failed" | "write-failed";

export type SendResult =
  /** `typed`: written to the running agent. `started`: the session was started with the
   *  message as its first prompt. Either way the draft can be cleared. */
  | { ok: true; how: "typed" | "started" }
  /** The message did NOT reach the agent; keep it and show `message`. */
  | { ok: false; reason: SendFailure; message: string };

/** The sentence shown beside a message that was not sent. Plain words, no jargon. */
export function failureMessage(reason: SendFailure, name: string, detail?: string): string {
  const d = detail ? ` (${detail})` : "";
  switch (reason) {
    case "empty":
      return "There is nothing to send.";
    case "gone":
      return "That session no longer exists. Your message was not sent.";
    case "starting":
      return `${name} is starting. Its agent takes no message while it starts, so yours is still here: send it again once the session is ready.`;
    case "start-failed":
      return `${name} could not be started${d}. Your message was not sent and is still here.`;
    case "write-failed":
      return `Your message did not reach ${name}${d}. It is still here.`;
  }
}

/** A first prompt that is already waiting (a worker's brief whose start failed) goes first. */
export function joinPrompts(prior: string | undefined, text: string): string {
  return prior && prior.trim() ? `${prior}\n\n${text}` : text;
}
