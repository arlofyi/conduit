// src/modelApply.ts — how a change the agent only reads at start (model where it cannot be
// switched live, reasoning, account) gets applied. NO Tauri / Zustand / React imports.

/**
 * - `next-start`: the session has no process (stopped, or parked since launch). There is
 *   nothing to restart, and the change is read when the person next starts it. The panel
 *   used to "restart" such a session, which started one the person had stopped on purpose.
 * - `wait`: the agent is mid-turn or waiting on the person. Restarting now throws that away.
 * - `restart`: idle with a process. Restart it.
 */
export type ApplyPlan = "next-start" | "wait" | "restart";

export function applyPlan(s: {
  /** Hibernated by the person or by the idle rule. */
  stopped: boolean;
  /** Not started since launch (`parkedSessions`). */
  parked: boolean;
  /** Running a turn, or waiting on a question or permission. */
  busyAgent: boolean;
}): ApplyPlan {
  if (s.stopped || s.parked) return "next-start";
  return s.busyAgent ? "wait" : "restart";
}

/** What the panel says for a change that will be read at the next start. */
export const NEXT_START_NOTE = "Saved. It applies when this session next starts.";
