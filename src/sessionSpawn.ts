import { invoke, type Channel } from "@tauri-apps/api/core";
import { useStore, workingDirOf, baseName } from "./store";
import { markEnded, markSpawned, runtimeOf } from "./sessionRuntime";
import { runAfterInflight } from "./spawnSequence";
import { shellSpawnDir, spawnTarget } from "./spawnArgs";

/** The tail of each session's queue of `pty_spawn` calls (see `runAfterInflight`). */
const inflight = new Map<string, Promise<void>>();

export type SpawnOpts = {
  cols: number;
  rows: number;
  /** Present when a terminal is attaching; absent for a headless start. */
  channel?: Channel<string>;
  /** Mounted-terminal id, only meaningful with `channel`. */
  attachment?: string;
  /** Called synchronously just before `pty_spawn` is actually issued -- after any wait in
   *  the per-session queue and after the spawn/attach decision -- with the runtime gen at
   *  that moment. A channel is judged against THIS gen, never the one at call time. Not
   *  called when the call is skipped. */
  onIssue?: (gen: number) => void;
  /** A companion shell's directory as its mounted row chose it (`TerminalsTab`). Ignored
   *  for an agent, whose directory is always built here from the store. */
  workingDirectory?: string;
};

/** What `ensureSpawned` did: started the process, re-attached a channel to the running
 *  one, or nothing (already running for a headless call, or the agent was stopped while
 *  the call waited in the queue). */
export type SpawnOutcome = "spawned" | "attached" | "skipped";

/**
 * The ONLY caller of `pty_spawn`. Builds the arguments for an agent session id or a
 * companion shell id (`<id>::term` or `<id>::term-<k>`, parsed by `shells.ts`). Without a channel it is a no-op for a session already
 * spawned (Rust would treat it as a re-attach with nothing to attach) -- including one whose
 * spawn is still in flight, since a real spawn marks the runtime before it awaits.
 *
 * Calls for one id never overlap in Rust: each waits for the previous one to settle
 * (`runAfterInflight`), and only THEN reads whether the session is spawned. So an attach
 * that arrives while the headless start is in flight re-attaches after it (no prompt); if
 * that start failed (un-marked, prompt restored), the attach becomes the real spawn and
 * carries the prompt itself. Rust's `SPAWN_GATE` gives no FIFO order, so this cannot be
 * left to it.
 */
export function ensureSpawned(sessionId: string, opts: SpawnOpts): Promise<SpawnOutcome> {
  if (runtimeOf(sessionId).spawned && !opts.channel) return Promise.resolve("skipped");
  return runAfterInflight(inflight, sessionId, () => spawnNow(sessionId, opts));
}

async function spawnNow(sessionId: string, opts: SpawnOpts): Promise<SpawnOutcome> {
  // Re-read AFTER any earlier call settled: that re-read is the whole ordering fix.
  const already = runtimeOf(sessionId).spawned;
  if (already && !opts.channel) return "skipped";

  const st = useStore.getState();
  const { ownerId, shellOnly } = spawnTarget(sessionId);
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
  // A call that waited behind an in-flight one can find the agent stopped meanwhile (the
  // stop ended the runtime). It must not become a cold spawn that undoes the stop; nobody
  // asks to START a stopped agent, since a resume clears the flag first.
  if (!already && !shellOnly && session.stopped) return "skipped";

  let workingDirectory: string;
  let worktreeName: string | null = null;
  let role: string = "worker";
  let mcpAllowlist: typeof st.mcpServers | null = null;
  if (shellOnly) {
    // Shells bind to the calmer shell base, never to the agent's drift (see "Where the
    // unified session directory lives"); the row's own choice wins.
    const dir = shellSpawnDir({
      given: opts.workingDirectory,
      baseDir: st.shellBaseDirs[session.id],
      projectPath: project.path,
      hasWorktree: !!session.worktreePath,
    });
    if (dir === null) throw new Error(`directory for ${sessionId} is not ready`);
    workingDirectory = dir;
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
  opts.onIssue?.(runtimeOf(sessionId).gen);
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
      // Which MCP rows are connected services: a private session may not call them
      // (Rust decides whether this session is private).
      mcpServices: st.mcpServers.filter((s) => s.serviceId).map((s) => s.name),
      // IDE announce pref (Settings → General): read at spawn time, never respawns.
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
  return already ? "attached" : "spawned";
}
