// Open a file an agent mentioned. Shared by the terminal's Ctrl/Cmd-click, the rich chat
// view and the markdown preview, so all three find the same file for the same token.

import { invoke } from "@tauri-apps/api/core";
import { effectiveDirOf, findSession, useStore } from "./store";

interface Resolved {
  absPath: string;
  line: number | null;
  col: number | null;
}

/** The folders a session's relative paths are relative to, most specific first: the
 *  session's confirmed directory (its worktree once it exists), then the project root. */
export function sessionBases(sessionId: string): { projectId: string; bases: string[] } | null {
  const s = useStore.getState();
  const found = findSession(s.projects, sessionId);
  if (!found) return null;
  const dir = effectiveDirOf(found.project, found.session, s.sessionDirs);
  const bases = dir === found.project.path ? [dir] : [dir, found.project.path];
  return { projectId: found.project.id, bases };
}

/** Resolve `token` against each base in turn (Rust also tries the file the agent most
 *  likely meant: `store.ts` -> `src/store.ts`). */
export async function resolveFileToken(token: string, bases: string[]): Promise<Resolved | null> {
  for (const base of bases) {
    const r = await invoke<Resolved | null>("resolve_terminal_path", { base, token }).catch(
      () => null,
    );
    if (r) return r;
  }
  return null;
}

/** Resolve and open as an editor tab, at the line when one was given. `quiet` skips the
 *  "not found" toast (the terminal, where a dead underline is its own answer). `beside`
 *  names the tab the click came from, so the file opens in a column to its right. */
export async function openFileToken(
  projectId: string,
  token: string,
  bases: string[],
  opts: { quiet?: boolean; beside?: string } = {},
): Promise<boolean> {
  const r = await resolveFileToken(token, bases);
  const st = useStore.getState();
  if (!r) {
    if (!opts.quiet) st.pushToast(`Couldn't find ${token} in this session's folder.`, "error");
    return false;
  }
  st.openFile(projectId, r.absPath, {
    ...(r.line != null ? { reveal: { line: r.line, col: r.col ?? 1 } } : {}),
    ...(opts.beside ? { beside: opts.beside } : {}),
  });
  return true;
}

/** Open a token mentioned by a session's agent. */
export function openSessionFileToken(sessionId: string, token: string): Promise<boolean> {
  const where = sessionBases(sessionId);
  if (!where) return Promise.resolve(false);
  return openFileToken(where.projectId, token, where.bases);
}
