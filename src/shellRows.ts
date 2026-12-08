// Pure decisions behind the Terminals accordion (TerminalsTab.tsx). No React, store or
// Tauri imports, so the node-env vitest runs it. The list model itself is shells.ts.

import { norm, sameDir } from "./sessionDirRule";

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
