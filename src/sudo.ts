/**
 * "sudo for sessions" (Linux): the requests waiting for a card. Pure, so it is tested
 * without the Tauri bridge. Rust is the truth (`sudo_relay.rs`); this only keeps a window's
 * list in step with the `sudo-request` / `sudo-resolved` events and the `sudo_pending`
 * catch-up. Design: docs/superpowers/specs/2026-12-01-linux-sudo-relay-design.md.
 */

export interface SudoRequest {
  id: string;
  sessionId: string;
  projectId: string;
  projectName: string;
  /** the command's name only, never its arguments */
  command: string;
  /** nothing unlocked yet: ask for the password. Else Allow/Deny for a new project */
  needsPassword: boolean;
  private: boolean;
  createdMs: number;
}

export interface SudoStatus {
  supported: boolean;
  unlocked: boolean;
  projectIds: string[];
}

/** Add one request, once, keeping arrival order. */
export function addRequest(list: SudoRequest[], r: SudoRequest): SudoRequest[] {
  if (list.some((x) => x.id === r.id)) return list;
  return [...list, r].sort((a, b) => a.createdMs - b.createdMs);
}

export function removeRequest(list: SudoRequest[], id: string): SudoRequest[] {
  return list.some((x) => x.id === id) ? list.filter((x) => x.id !== id) : list;
}

/** Merge a catch-up snapshot: it is the whole truth, but an event that raced it is kept. */
export function mergeSnapshot(list: SudoRequest[], snapshot: SudoRequest[], resolved: Set<string>): SudoRequest[] {
  let out = snapshot.filter((r) => !resolved.has(r.id));
  for (const r of list) if (!resolved.has(r.id)) out = addRequest(out, r);
  return out;
}

/**
 * Whether the password field may take the keyboard when its card appears. The card arrives
 * by itself, often while the person is typing to an agent: a field that took focus then
 * swallowed that typing, and their next Enter sent it to sudo as a password attempt (which
 * a lockout policy counts). So it takes focus only when nothing that accepts typing has it.
 * `active` describes `document.activeElement`.
 */
export function passwordMayTakeFocus(active: { tag: string; editable: boolean } | null): boolean {
  if (!active) return true;
  if (active.editable) return false;
  // xterm's keyboard target is a textarea, so a focused terminal is covered here.
  return !["INPUT", "TEXTAREA", "SELECT"].includes(active.tag.toUpperCase());
}

/** The card's question, in words. */
export function cardTitle(r: SudoRequest): string {
  return r.needsPassword ? `${r.projectName} needs sudo` : `Allow sudo for ${r.projectName}?`;
}

export function cardHint(r: SudoRequest): string {
  return r.needsPassword
    ? "Your password unlocks sudo for this project until Conduit quits. It is checked by sudo and not kept."
    : "sudo is already unlocked for another project. This lets this project use it too, until Conduit quits.";
}
