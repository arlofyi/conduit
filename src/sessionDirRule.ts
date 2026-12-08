// Pure rule for which directory a session's panels and its companion shell use.
// Kept free of store.ts so vitest can import it (see rightTabs.ts).

export interface DirFacts {
  projectPath: string;
  /** Session.worktreePath */
  worktreePath: string | null;
  /** null = not checked this tick */
  worktreeExists: boolean | null;
  /** Git toplevel of the hook cwd; null if none or foreign. */
  observedRoot: string | null;
  observedExists: boolean;
  /** Git toplevel of the session's BASE directory (worktree or project path); null = unknown. */
  baseRoot: string | null;
  /** Project path relative to its own repo root ("" when it is the root). */
  projectSub: string;
  /** Whether `<observedRoot>/<projectSub>` exists (ignored when projectSub is ""). */
  observedSubExists: boolean;
  /** Current shellBaseDirs entry. */
  prevBase: string | undefined;
}

export interface DirDecision {
  panel: string | undefined;
  shellBase: string | undefined;
}

export function decideDirs(f: DirFacts): DirDecision {
  let shellBase: string | undefined;
  if (!f.worktreePath) {
    shellBase = f.projectPath;
  } else if (f.worktreeExists === null) {
    shellBase = f.prevBase;
  } else if (f.worktreeExists) {
    shellBase = f.worktreePath;
  } else if (f.prevBase === f.worktreePath) {
    // Confirmed once, now gone: fall back so the shell respawns instead of going blank.
    shellBase = f.projectPath;
  } else {
    // Pending (never confirmed): keep what we have, else no entry.
    shellBase = f.prevBase;
  }
  let panel = shellBase;
  if (f.observedRoot && f.baseRoot && f.observedExists && !sameDir(f.observedRoot, f.baseRoot)) {
    panel =
      f.projectSub && f.observedSubExists ? joinDir(f.observedRoot, f.projectSub) : f.observedRoot;
  }
  return { panel, shellBase };
}

export const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
export const sameDir = (a: string, b: string) => norm(a) === norm(b);
export const joinDir = (root: string, sub: string) => norm(root) + "/" + sub;

/**
 * Is the panel already showing the observed checkout (confirmed on an earlier tick)? Then
 * its existence is re-checked only on the sweep cadence, not every tick. Compared as
 * directories, not strings: git prints `C:/…` where the stored path may say `C:\…`, and a
 * subfolder project's panel is `<observedRoot>/<projectSub>`, not the root itself.
 */
export function observedConfirmed(
  prevPanel: string | undefined,
  observedRoot: string,
  projectSub: string,
): boolean {
  if (prevPanel === undefined) return false;
  if (sameDir(prevPanel, observedRoot)) return true;
  return projectSub !== "" && sameDir(prevPanel, joinDir(observedRoot, projectSub));
}

/**
 * The directory a hook body reports, if it may move the panels. A subagent's hooks carry a
 * non-empty `agent_id` (the main thread's never do), and a subagent can wander or run in its
 * own isolated worktree: following it would move the panels off the session's real work.
 */
export function hookCwd(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const { cwd, agent_id } = body as { cwd?: unknown; agent_id?: unknown };
  if (typeof agent_id === "string" && agent_id !== "") return null;
  return typeof cwd === "string" && cwd !== "" ? cwd : null;
}

/** Path of `projectPath` relative to its repo root ("" if equal or not beneath it). */
export function relativeSub(projectPath: string, projectRoot: string | null): string {
  if (!projectRoot) return "";
  const p = norm(projectPath);
  const r = norm(projectRoot);
  return p.startsWith(r + "/") ? p.slice(r.length + 1) : "";
}

export function branchBarLabel(
  effective: string,
  projectPath: string,
  worktreePath: string | null,
  sessionBranch: string | null,
  gitBranch: string | null,
  /** Subfolder the effective dir was mapped into (see relativeSub); named by its repo root. */
  sub = "",
): string {
  let e = norm(effective);
  if (sub && e.endsWith("/" + sub) && e !== norm(projectPath) &&
    !(worktreePath && e === norm(worktreePath))) {
    e = e.slice(0, e.length - sub.length - 1);
  }
  if (worktreePath && e === norm(worktreePath)) return `worktree · ${sessionBranch ?? "session"}`;
  if (e !== norm(projectPath)) {
    const last = e.split("/").pop();
    if (last) return `worktree · ${last}`;
  }
  return gitBranch ?? "no branch";
}
