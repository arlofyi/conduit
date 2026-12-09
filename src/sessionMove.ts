/**
 * "Move to project" for a session, from its context menu. The rules are Rust's
 * (`app_control::move_refusal`, the same ones the `session_move` tool enforces): a session's
 * working directory, worktree and resume transcript are rooted in its project, so only a
 * stopped session with no worktree that is not a Conductor can move. Rust decides again
 * when the move is asked for; this only words why the menu item is off.
 *
 * Pure and standalone: `store.ts` cannot be imported under the node-env vitest.
 */
export interface MovableSession {
  stopped?: boolean;
  useWorktree?: boolean;
  worktreePath?: string | null;
  role?: string;
}

/** Why this session cannot move, or null when it can. */
export function moveRefusal(s: MovableSession): string | null {
  if (!s.stopped) return "Only a stopped session can be moved. Stop it first.";
  if (s.useWorktree || s.worktreePath)
    return "It works in its own worktree, which belongs to this project.";
  if (s.role === "conductor") return "A Conductor belongs to its project.";
  return null;
}

/** The projects a session can go to: every one this window shows but its own. */
export function moveTargets<P extends { id: string }>(visible: P[], fromProjectId: string): P[] {
  return visible.filter((p) => p.id !== fromProjectId);
}
