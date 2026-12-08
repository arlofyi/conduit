// Pure decisions behind the Terminals accordion (TerminalsTab.tsx). No React, store or
// Tauri imports, so the node-env vitest runs it. The list model itself is shells.ts.

import { norm, sameDir } from "./sessionDirRule";
import { parseShells, shellsOf, type ShellMap } from "./shells";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const SHELL_TOKEN_LEN = 6;

/** A shell id token (`<session>::term-<token>`) from random bytes: 6 chars of [a-z0-9]. */
export function shellToken(bytes: Uint8Array): string {
  if (bytes.length < SHELL_TOKEN_LEN) throw new Error("not enough random bytes");
  let out = "";
  for (let i = 0; i < SHELL_TOKEN_LEN; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** The last path segment, for a row header. "/" stays "/"; "" stays "". */
export function lastSegment(dir: string): string {
  if (dir === "") return "";
  const n = norm(dir);
  if (n === "") return "/";
  const i = n.lastIndexOf("/");
  return i < 0 ? n : n.slice(i + 1);
}

/**
 * Where the agent moved to, when a row should say so; null otherwise.
 *
 * `sessionDir` is the panels' directory (follows the agent), `baseDir` the session's shell
 * base (does not), `shellDir` where THIS shell runs. A hint exists only while the agent has
 * actually drifted off the base, and only for a shell that is not already there. A session
 * whose own directory is still pending (`baseDir` absent) has no hint.
 */
export function driftTarget(
  sessionDir: string | undefined,
  baseDir: string | undefined,
  shellDir: string,
): string | null {
  if (sessionDir === undefined || baseDir === undefined) return null;
  if (sameDir(sessionDir, baseDir)) return null;
  if (sameDir(sessionDir, shellDir)) return null;
  return sessionDir;
}

/** Is this row expanded? An explicit choice wins; otherwise only the session's first row. */
export function isExpanded(
  expanded: Record<string, boolean>,
  shellId: string,
  isFirstInList: boolean,
): boolean {
  const v = expanded[shellId];
  return v === undefined ? isFirstInList : v;
}

/** React key for a shell row: the shell id itself until it is closed once, then
 *  `<id>#<generation>`, so a re-created `::term` mounts a fresh terminal. */
export function shellRowKey(shellId: string, generation: number | undefined): string {
  return generation ? `${shellId}#${generation}` : shellId;
}

/**
 * Which shell rows to remount because their session was just started again.
 *
 * Stopping a session retires every one of its shells, and Terminal.tsx never respawns a
 * shell pane by itself, so a row left mounted after a restart would show a dead terminal.
 * Only a session whose `stopped` flag went from true to false counts: one seen for the first
 * time (absent from `prev`), one never stopped, and one being stopped are left alone, because
 * remounting a live shell throws away its terminal and scrollback (the keep-alive rule).
 */
export function shellsToRemount(
  prev: Record<string, boolean>,
  next: Record<string, boolean>,
  map: ShellMap,
): string[] {
  const ids: string[] = [];
  for (const [sessionId, stopped] of Object.entries(next)) {
    if (prev[sessionId] === true && stopped === false) {
      for (const s of shellsOf(map, sessionId)) ids.push(s.id);
    }
  }
  return ids;
}

/**
 * Does closing this shell need the person's confirmation?
 *
 * Only a shell created during THIS run of the app (added with +, "New shell there", or the
 * fresh first shell left after closing the last one) that has no live PTY closes silently.
 * Anything else may be alive in tmux from a previous run without being re-attached yet,
 * where `pty_is_running` cannot see it — a session's first shell included.
 */
export function closeNeedsConfirm(createdThisRun: boolean, running: boolean): boolean {
  return running || !createdThisRun;
}

/**
 * Read-modify-write for the stored shell list. Several windows share `conduit.shells`, so an
 * op is applied to what storage holds NOW, not to this window's copy. A stored value that
 * will not parse falls back to `fallback` (this window's map) and reports `corrupt`, so the
 * caller can take its one-time backup before writing over it.
 */
export function applyToStored(
  raw: string | null,
  fallback: ShellMap,
  op: (map: ShellMap) => ShellMap,
): { map: ShellMap; corrupt: boolean } {
  const parsed = parseShells(raw);
  return parsed.corrupt
    ? { map: op(fallback), corrupt: true }
    : { map: op(parsed.map), corrupt: false };
}
