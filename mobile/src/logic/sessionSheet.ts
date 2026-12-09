/**
 * The session sheet's rules (screens/Sheets.tsx `QuickActionsScreen`). Pure.
 *
 * Every row that sends something to the session is gated here, so a row can never close the
 * sheet as if it had been sent while the phone has no connection. And the sheet's Start /
 * Restart are sequenced here from messages the computer already understands: `sessionaction`
 * stop, and `attach`, which starts a session that has no process (the computer opens it).
 */

export const NOT_CONNECTED_DETAIL = "Not connected to your computer";
/** A frame that could not leave the phone although the screen looked connected. */
export const NOT_SENT = "Not connected to your computer. Nothing was sent.";
export const PRIVATE_CONTROL = "Private: control it on your computer";

/** A row that sends to the session: off for a private session (the computer refuses it) and
 * while not connected (nothing would be sent), with the reason in place of its usual line. */
export function controlRow(a: { silo: boolean; ready: boolean; detail: string }): { disabled: boolean; detail: string } {
  if (a.silo) return { disabled: true, detail: PRIVATE_CONTROL };
  if (!a.ready) return { disabled: true, detail: NOT_CONNECTED_DETAIL };
  return { disabled: false, detail: a.detail };
}

/** Where a Start or Restart asked for from the sheet stands. */
export type Lifecycle =
  | { phase: "idle" }
  /** Restart: the stop went out; waiting for the computer's list to show the session stopped */
  | { phase: "stopping"; at: number }
  /** the start (an `attach`) went out; waiting for the list to show the session running */
  | { phase: "starting"; at: number };

export const IDLE: Lifecycle = { phase: "idle" };
/** Longer than the computer's own wait for the process (5 s) plus a list push. */
export const LIFECYCLE_TIMEOUT_MS = 20_000;

export interface LifecycleStep {
  next: Lifecycle;
  /** send the start now */
  wake?: true;
  /** the sequence ended: say this */
  note?: { text: string; ok: boolean };
}

export const STARTED = "Started on your computer.";
export const START_TIMED_OUT = "Your computer hasn't started the session yet. Open it there if it stays stopped.";
export const STOP_TIMED_OUT = "Your computer hasn't stopped the session, so it was not restarted.";

/**
 * Advance on a fact from the computer's list (`stopped`: null while the list does not have the
 * session) or on the clock. Same object back when nothing moved.
 */
export function lifecycleStep(l: Lifecycle, facts: { stopped: boolean | null; now: number }): LifecycleStep {
  if (l.phase === "idle") return { next: l };
  const late = facts.now - l.at >= LIFECYCLE_TIMEOUT_MS;
  if (l.phase === "stopping") {
    if (facts.stopped === true) return { next: { phase: "starting", at: facts.now }, wake: true };
    if (late) return { next: IDLE, note: { text: STOP_TIMED_OUT, ok: false } };
    return { next: l };
  }
  // The second `attach` makes sure this phone is streaming the new process: the first one may
  // have given up (the computer waits 5 s for the process) before it was up.
  if (facts.stopped === false) return { next: IDLE, wake: true, note: { text: STARTED, ok: true } };
  if (late) return { next: IDLE, note: { text: START_TIMED_OUT, ok: false } };
  return { next: l };
}

/** What a model / effort / account change still needs, from the computer's own answer. */
export function needsRestart(note: string | null): boolean {
  return !!note && /next start/i.test(note);
}
