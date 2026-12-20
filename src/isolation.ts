/**
 * The isolated switch (memory addendum 1): an isolated session reads nothing but its own
 * work and what is addressed to it. Privacy is the other switch: who may read IT. Pure: no
 * store, no Tauri.
 */

/** Rust's refusals (`store.rs`; a test compares them). */
export const ISOLATED_CONDUCTOR = "A Conductor cannot be isolated: it must read its workers.";
export const ISOLATED_NEEDS_WORKTREE =
  "An isolated session needs its own worktree, and this one runs in the project folder.";
export const KEEPS_PRIVATE =
  "This Conductor started private workers, and its conversation now holds what they produced, so it stays private.";

/** Isolation is what Conduit withholds and what Claude's file tools refuse, not a sandbox. */
export const ISOLATION_CAVEAT = "Kept out of the tools, not out of the files.";
export const ISOLATION_NEXT_START = "Takes effect at its next start.";

/** Whether the menu offers the switch for this session, and why it is held back. */
export function isolationOffer(s: {
  role?: string;
  useWorktree?: boolean;
  isolated?: boolean;
}): { show: boolean; disabled?: string } {
  if (s.role === "conductor") return { show: false };
  if (!s.isolated && !s.useWorktree) return { show: true, disabled: ISOLATED_NEEDS_WORKTREE };
  return { show: true };
}

/** The toast after the switch is changed. */
export function isolationNotice(name: string, on: boolean): string {
  return on
    ? `“${name}” is isolated: it reads only its own work. ${ISOLATION_CAVEAT} ${ISOLATION_NEXT_START}`
    : `“${name}” is no longer isolated. ${ISOLATION_NEXT_START}`;
}
