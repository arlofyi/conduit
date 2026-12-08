import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { decideDirs, joinDir, observedConfirmed, relativeSub, sameDir } from "../sessionDirRule";

const FAST_POLL_MS = 1000;
/** Confirmed worktrees are re-checked only every Nth tick (the deletion sweep). */
const SWEEP_EVERY_TICKS = 5;

/** worktree_root answers, keyed projectPath + "\n" + cwd. */
const rootCache = new Map<string, string | null>();
/** The observed-cwd cache key each session last used, so a changed cwd drops its stale entry. */
const keyBySession = new Map<string, string>();
/** project path -> its path relative to its repo root, for the branch bar's label. */
const subByProject = new Map<string, string>();

/** The subfolder a project sits in within its repo ("" if none or not yet known). */
export function projectSubOf(projectPath: string): string {
  return subByProject.get(projectPath) ?? "";
}

/** Resolve git's root for `cwd`. A failure is cached as null only when `cacheFailure`. */
async function resolveRoot(
  projectPath: string,
  cwd: string,
  cacheFailure: boolean,
): Promise<string | null> {
  const key = projectPath + "\n" + cwd;
  if (rootCache.has(key)) return rootCache.get(key) ?? null;
  let failed = false;
  const root = await invoke<string | null>("worktree_root", { projectPath, cwd }).catch(() => {
    failed = true;
    return null;
  });
  if (!failed || cacheFailure) rootCache.set(key, root);
  return root;
}

async function resolveObservedRoot(
  sessionId: string,
  projectPath: string,
  cwd: string | undefined,
): Promise<string | null> {
  const old = keyBySession.get(sessionId);
  if (!cwd) {
    if (old) {
      rootCache.delete(old);
      keyBySession.delete(sessionId);
    }
    return null;
  }
  const key = projectPath + "\n" + cwd;
  if (old && old !== key) rootCache.delete(old);
  keyBySession.set(sessionId, key);
  return resolveRoot(projectPath, cwd, true);
}

/**
 * The ONE resolver that fills `sessionDirs` (what the panels show) and
 * `shellBaseDirs` (what the companion shells use). Terminal.tsx kills and respawns a
 * shell when its directory changes, so shells must never see the drift-aware map.
 *
 * `shellBaseDirs` follows today's rules (see `decideDirs`):
 *  - no worktreePath           -> project.path, written once, never polled
 *  - worktreePath, no entry    -> PENDING: poll dir_exists each tick; no entry is written
 *                                 while pending, which keeps the shell's dirReady false.
 *  - entry === worktreePath    -> confirmed: sweep every 5th tick; gone -> project.path
 *                                 (entry stays so the shell respawns there, not blank).
 * `sessionDirs` is the same, except that when the agent's hook cwd resolves (via
 * `worktree_root`) to a different checkout of this repository that exists on disk, the
 * panels follow it. A root equal to the base directory is no drift.
 * IPC failure never demotes a confirmed dir. Entries for dead sessions are pruned.
 */
export function useSessionDirs(): void {
  useEffect(() => {
    let tickCount = 0;
    let running = false;
    let cancelled = false;

    const tick = async () => {
      if (running) return; // a slow tick must not overlap the next interval fire
      running = true;
      tickCount++;
      const sweep = tickCount % SWEEP_EVERY_TICKS === 0;
      try {
        const { projects, setSessionDir, clearSessionDir, setShellBaseDir, pruneSessionDirs } =
          useStore.getState();
        const liveIds = new Set<string>();
        for (const project of projects) {
          for (const session of project.sessions) {
            liveIds.add(session.id);
            // Re-read inside the loop: earlier iterations may have written entries.
            const st = useStore.getState();
            const prevBase = st.shellBaseDirs[session.id];
            const prevPanel = st.sessionDirs[session.id];
            const wt = session.worktreePath ?? null;

            let worktreeExists: boolean | null = null;
            if (wt) {
              const confirmed = prevBase === wt;
              if (!confirmed || sweep) {
                // IPC failure must not demote a confirmed worktree; only a real "gone" does.
                const r = await invoke<boolean>("dir_exists", { path: wt }).catch(() =>
                  confirmed ? null : false,
                );
                if (cancelled) return;
                worktreeExists = r;
              }
            }

            const observedRoot = await resolveObservedRoot(
              session.id,
              project.path,
              useStore.getState().observedCwd[session.id],
            );
            if (cancelled) return;

            let observedExists = false;
            let baseRoot: string | null = null;
            let projectSub = "";
            let observedSubExists = false;
            if (observedRoot) {
              const baseDir = wt && (worktreeExists ?? prevBase === wt) ? wt : project.path;
              baseRoot = await resolveRoot(project.path, baseDir, false);
              if (cancelled) return;
              // No drift (the agent is in its own checkout): whether the observed root exists
              // decides nothing, so it is not checked at all.
              if (baseRoot && !sameDir(observedRoot, baseRoot)) {
                const projectRoot = await resolveRoot(project.path, project.path, false);
                if (cancelled) return;
                projectSub = relativeSub(project.path, projectRoot);
                subByProject.set(project.path, projectSub);
                // Once the panel shows this checkout, its existence falls back to the sweep
                // cadence like a confirmed worktree.
                const confirmed = observedConfirmed(prevPanel, observedRoot, projectSub);
                if (confirmed && !sweep) {
                  observedExists = true;
                } else {
                  observedExists = await invoke<boolean>("dir_exists", {
                    path: observedRoot,
                  }).catch(() => confirmed);
                  if (cancelled) return;
                }
                if (projectSub) {
                  const cand = joinDir(observedRoot, projectSub);
                  const subConfirmed = prevPanel !== undefined && sameDir(prevPanel, cand);
                  if (subConfirmed && !sweep) {
                    observedSubExists = true;
                  } else {
                    observedSubExists = await invoke<boolean>("dir_exists", { path: cand }).catch(
                      () => subConfirmed,
                    );
                    if (cancelled) return;
                  }
                }
              }
            }

            const d = decideDirs({
              projectPath: project.path,
              worktreePath: wt,
              worktreeExists,
              observedRoot,
              observedExists,
              baseRoot,
              projectSub,
              observedSubExists,
              prevBase,
            });
            if (d.shellBase !== undefined) setShellBaseDir(session.id, d.shellBase);
            if (d.panel !== undefined) setSessionDir(session.id, d.panel);
            else if (prevPanel !== undefined) clearSessionDir(session.id);
          }
        }
        // Prune entries for sessions that were deleted; the maps must not grow forever.
        // Safe only because this hook is the sole writer of them.
        pruneSessionDirs(liveIds);
        for (const id of [...keyBySession.keys()]) {
          if (!liveIds.has(id)) {
            const k = keyBySession.get(id);
            if (k) rootCache.delete(k);
            keyBySession.delete(id);
          }
        }
      } finally {
        running = false;
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), FAST_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
}
