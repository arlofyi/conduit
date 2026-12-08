import { invoke, type Channel } from "@tauri-apps/api/core";
import { useStore, workingDirOf, effectiveDirOf, baseName } from "./store";
import { markEnded, markSpawned, runtimeOf } from "./sessionRuntime";

const SHELL_SUFFIX = "::term";

export type SpawnOpts = {
  cols: number;
  rows: number;
  /** Present when a terminal is attaching; absent for a headless start. */
  channel?: Channel<string>;
  /** Mounted-terminal id, only meaningful with `channel`. */
  attachment?: string;
};

/**
 * The ONLY caller of `pty_spawn`. Builds the arguments for an agent session id or a
 * `<id>::term` companion shell id. Without a channel it is a no-op for a session already
 * spawned (Rust would treat it as a re-attach with nothing to attach).
 */
export async function ensureSpawned(sessionId: string, opts: SpawnOpts): Promise<void> {
  const already = runtimeOf(sessionId).spawned;
  if (already && !opts.channel) return;

  const st = useStore.getState();
  const shellOnly = sessionId.endsWith(SHELL_SUFFIX);
  const ownerId = shellOnly ? sessionId.slice(0, -SHELL_SUFFIX.length) : sessionId;
  let found: { project: (typeof st.projects)[number]; session: (typeof st.projects)[number]["sessions"][number] } | null = null;
  for (const project of st.projects) {
    const session = project.sessions.find((s) => s.id === ownerId);
    if (session) {
      found = { project, session };
      break;
    }
  }
  if (!found) throw new Error(`no such session: ${sessionId}`);
  const { project, session } = found;

  let workingDirectory: string;
  let worktreeName: string | null = null;
  let role: string = "worker";
  let mcpAllowlist: typeof st.mcpServers | null = null;
  if (shellOnly) {
    if (session.worktreePath && st.sessionDirs[session.id] === undefined) {
      throw new Error(`directory for ${sessionId} is not ready`);
    }
    workingDirectory = effectiveDirOf(project, session, st.sessionDirs);
  } else {
    // Intent, not reality: a spawn creates the worktree it is about to run in.
    workingDirectory = session.useWorktree ? project.path : workingDirOf(project, session);
    worktreeName =
      session.useWorktree && session.worktreePath ? baseName(session.worktreePath) : null;
    role = session.role ?? "worker";
    const allowed = session.mcpServers;
    mcpAllowlist = allowed == null ? null : st.mcpServers.filter((s) => allowed.includes(s.name));
  }

  // Consume the worker's brief only on a real spawn, after the guard above.
  const initialPrompt = shellOnly || already ? null : st.takePendingPrompt(sessionId) ?? null;

  if (!already) markSpawned(sessionId, workingDirectory);
  try {
    await invoke("pty_spawn", {
      sessionId,
      workingDirectory,
      cols: opts.cols,
      rows: opts.rows,
      shellOnly,
      worktreeName,
      role,
      initialPrompt,
      mcpAllowlist,
      announceIde: st.announceAsIde,
      onEvent: opts.channel ?? null,
      attachment: opts.attachment ?? null,
    });
  } catch (e) {
    if (!already) {
      markEnded(sessionId, null);
      // The retry must carry the brief the failed attempt consumed.
      if (initialPrompt) useStore.getState().restorePendingPrompt(sessionId, initialPrompt);
    }
    throw e;
  }
}
