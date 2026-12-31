/**
 * The window's half of delivering a phone's message (`phone_delivery.rs`): starting a
 * session, which only a window can do (`ensureSpawned` is the one caller of `pty_spawn`).
 *
 * It never types. Whether an agent is ready, asking something or gone is known to Rust, so
 * whenever the message cannot ride the start itself the answer is `onlyStarted`, and Rust
 * types it once the agent is ready. Nothing here moves the person at this computer: no
 * page, tab or focus changes.
 *
 * Pure, so it is tested without the store; `phoneDeliverDeps.ts` supplies the real parts.
 */
import { failureMessage, NO_PROMPT_AT_START, type SendPlan, type SendResult } from "./sessionSendRule";
import type { Session } from "./store";

export type DeliverRequest = {
  /** Names the message in the answer. */
  key: string;
  projectId: string;
  sessionId: string;
  text: string;
  /** Its agent left: stop the shell it left behind first. */
  restart: boolean;
  /** The record of a session made for this message; null when it was there before. */
  session: Session | null;
};

export type DeliverAnswer = {
  ok: boolean;
  /** Running now, but the message did not go with the start. */
  onlyStarted: boolean;
  /** Why not, in words for the phone. */
  message: string;
};

export type DeliverDeps = {
  /** Put a new session in the store, with its first message, before anything starts it. */
  add: (projectId: string, session: Session, prompt: string | undefined) => void;
  /** End what is left of the session, without moving the pane off it. */
  stop: (projectId: string, sessionId: string) => Promise<void>;
  /** How a message would get into this session now. */
  plan: (sessionId: string) => Promise<SendPlan>;
  /** Start it (or attach to the agent tmux kept) and wait for the process. */
  start: (sessionId: string) => Promise<SendResult>;
  send: (sessionId: string, text: string) => Promise<SendResult>;
  /** A first message is still waiting for a start to take it; it is taken back out. */
  promptLeft: (sessionId: string) => boolean;
};

const DELIVERED: DeliverAnswer = { ok: true, onlyStarted: false, message: "" };
const ONLY_STARTED: DeliverAnswer = { ok: false, onlyStarted: true, message: "" };
const failed = (message: string): DeliverAnswer => ({ ok: false, onlyStarted: false, message });

async function deliverNew(req: DeliverRequest, session: Session, deps: DeliverDeps): Promise<DeliverAnswer> {
  const silent = !req.text.trim();
  const rides = !silent && !NO_PROMPT_AT_START.includes(session.agent);
  deps.add(req.projectId, session, rides ? req.text : undefined);
  let started: SendResult | null = null;
  try {
    started = await deps.start(req.sessionId);
  } finally {
    // The session starter tries again by itself, and would deliver what was "not sent".
    if (!started?.ok) deps.promptLeft(req.sessionId);
  }
  if (!started.ok) return failed(started.message);
  if (silent) return DELIVERED;
  return rides && !deps.promptLeft(req.sessionId) ? DELIVERED : ONLY_STARTED;
}

async function deliverTo(req: DeliverRequest, deps: DeliverDeps): Promise<DeliverAnswer> {
  if (req.restart) await deps.stop(req.projectId, req.sessionId);
  const plan = await deps.plan(req.sessionId);
  switch (plan.kind) {
    case "gone":
      return failed(failureMessage("gone", ""));
    case "type":
      return ONLY_STARTED;
    case "start-with-prompt": {
      const r = await deps.send(req.sessionId, req.text);
      if (r.ok) return DELIVERED;
      return r.reason === "starting" ? ONLY_STARTED : failed(r.message);
    }
    default: {
      const r = await deps.start(req.sessionId);
      return r.ok ? ONLY_STARTED : failed(r.message);
    }
  }
}

/** Do what Rust asked. Always answers: a silence would leave the message in doubt. */
export async function deliver(req: DeliverRequest, deps: DeliverDeps): Promise<DeliverAnswer> {
  try {
    return await (req.session ? deliverNew(req, req.session, deps) : deliverTo(req, deps));
  } catch {
    return failed("The session could not be started. Open it on your computer to see why.");
  }
}
