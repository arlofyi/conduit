// src/shareInProject.ts -- wording for the session menu's "Share in project" switch. Pure.
//
// The switch joins a session to its project's mailbox (fleet_note / fleet_inbox). Rust
// reads it once, inside `pty_spawn`, so a session that is already running keeps what it
// started with until it starts again. The menu used to say neither that nor, on the row,
// which sessions were sharing.

/** The menu item. */
export function shareMenuLabel(shared: boolean): string {
  return shared ? "Stop sharing in project (applies on next start)" : "Share in project (applies on next start)";
}

export type ShareTiming =
  /** Not running: the next start picks it up, nothing to say beyond the change itself. */
  | "next-start"
  /** Running and between turns: offer the restart. */
  | "offer-restart"
  /** Mid-turn or waiting on the person: say it waits; a restart would throw work away. */
  | "after-turn";

/** `status` is the live status, undefined when the session has not reported this run. */
export function shareTiming(input: { stopped: boolean; hasProcess: boolean; status?: string }): ShareTiming {
  if (input.stopped || !input.hasProcess) return "next-start";
  return input.status === "running" || input.status === "needsInput" ? "after-turn" : "offer-restart";
}

/** What is said after the switch is flipped. */
export function shareNotice(name: string, shared: boolean, timing: ShareTiming): string {
  const what = shared
    ? `${name} will share notes with this project's other sharing sessions`
    : `${name} will stop sharing notes in this project`;
  if (timing === "next-start") return `${what} the next time it starts.`;
  if (timing === "offer-restart") return `${what} once it is restarted. It keeps its conversation.`;
  return `${what} once it is restarted. It is working now, so restart it when its turn ends.`;
}
