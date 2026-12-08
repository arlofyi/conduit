// Pure rule for which directory a session's panels and its companion shell use.
// Kept free of store.ts so vitest can import it (see rightTabs.ts).

export interface DirFacts {
  projectPath: string;
  /** Session.worktreePath */
  worktreePath: string | null;
  /** null = not checked this tick */
  worktreeExists: boolean | null;
  /** Resolved root of the hook cwd; null if none or foreign. */
  observedRoot: string | null;
  observedExists: boolean;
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
  const panel = f.observedRoot && f.observedExists ? f.observedRoot : shellBase;
  return { panel, shellBase };
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

export function branchBarLabel(
  effective: string,
  projectPath: string,
  worktreePath: string | null,
  sessionBranch: string | null,
  gitBranch: string | null,
): string {
  const e = norm(effective);
  if (worktreePath && e === norm(worktreePath)) return `worktree · ${sessionBranch ?? "session"}`;
  if (e !== norm(projectPath)) {
    const last = e.split("/").pop();
    if (last) return `worktree · ${last}`;
  }
  return gitBranch ?? "no branch";
}
