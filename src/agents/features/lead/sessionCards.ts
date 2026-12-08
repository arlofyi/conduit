import type { ReplyStep } from "@rooms/shared";

/**
 * Which sessions a Lead's reply started or sent more work to, for the cards under it.
 * Pure, so the rules are tested without a screen.
 */

/** One of the project's sessions, as Conduit knows it right now. */
export interface LeadSession {
  id: string;
  name: string;
  /** What it is doing, in a word or two for the card: "Working", "Needs you", "Stopped". */
  state: string;
  /** Draws the eye: it is waiting on the person. */
  needsYou: boolean;
}

export interface TouchedSession {
  sessionId: string;
  /** The name the step carried, shown when the session itself is gone. */
  label: string;
  /** The reply started it. False when it only sent more work to one that existed. */
  started: boolean;
}

/**
 * One entry per session, in the order the reply first touched each. Only a step that
 * carries Conduit's own id counts: a name need not be unique, and a card that opened the
 * wrong terminal would be worse than no card. A step has no id while Conduit has not yet
 * answered the call, when the call was refused, and in replies from before ids were kept.
 */
export function touchedSessions(steps: readonly ReplyStep[]): TouchedSession[] {
  const bySession = new Map<string, TouchedSession>();

  for (const step of steps) {
    if (step.kind !== "start_session" && step.kind !== "message_session") continue;
    if (!step.sessionId) continue;

    const seen = bySession.get(step.sessionId);
    const started = step.kind === "start_session";
    if (!seen) {
      bySession.set(step.sessionId, { sessionId: step.sessionId, label: step.label ?? "Session", started });
    } else if (started) {
      // Started and then sent more: it is still the session this reply started, under the name it was given.
      bySession.set(step.sessionId, { ...seen, label: step.label ?? seen.label, started: true });
    }
  }
  return [...bySession.values()];
}

/** The line under a card's name. */
export function cardLine(touched: TouchedSession, session: LeadSession | undefined): string {
  if (!session) return "No longer in this project";
  return `${touched.started ? "Started here" : "Sent more work"} · ${session.state}`;
}
