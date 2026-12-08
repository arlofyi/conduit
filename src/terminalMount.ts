/**
 * What a mounted terminal does when it finds itself on screen and not yet attached to its
 * session. Pure, and deliberately free of `store.ts` so the node-env vitest can load it.
 *
 * - `wait`: the directory is not confirmed yet (a worktree shell); nothing may spawn.
 * - `hint-stopped` / `hint-parked`: the session waits for the person; write the hint line
 *   and attach nothing. A stopped session is never `attach`, whatever its runtime says:
 *   attaching would start it again and silently undo the stop.
 * - `respawn-shell`: a companion shell's process runs in a directory that is no longer the
 *   session's (its worktree was deleted, or came back while no terminal was mounted). Kill
 *   it and spawn it again in the right one. Agents are never respawned this way.
 * - `attach`: spawn the session if its process does not exist, else re-attach to it.
 */
export type MountAction = "attach" | "hint-stopped" | "hint-parked" | "respawn-shell" | "wait";

export function onMountAction(i: {
  shellOnly: boolean;
  stopped: boolean;
  parked: boolean;
  dirReady: boolean;
  spawned: boolean;
  spawnedDir: string | null;
  workingDirectory: string;
}): MountAction {
  if (!i.dirReady) return "wait";
  if (i.stopped) return "hint-stopped";
  if (i.parked && !i.shellOnly) return "hint-parked";
  if (i.shellOnly && i.spawned && i.spawnedDir !== i.workingDirectory) return "respawn-shell";
  return "attach";
}
