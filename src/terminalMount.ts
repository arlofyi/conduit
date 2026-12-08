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

/**
 * Is a mounted terminal's channel data still wanted?
 *
 * `issuedGen` is the runtime gen at the moment the channel's `pty_spawn` was actually ISSUED
 * (after any wait in the per-session queue and after the spawn decision), null until then.
 * Never the gen at the moment `attach` was called: an attach queued behind a headless start
 * that FAILS becomes the real spawn after `markEnded` moved the gen on, and judging it by
 * the call-time gen dropped every frame of a running agent. Nothing legitimate arrives
 * before the call is issued. After it, the runtime gen moving on means the process this
 * channel was wired to has ended (a stop, a shell respawn, a failed spawn), and a newer
 * channel in the same mount supersedes this one.
 */
export function channelLive(i: {
  disposed: boolean;
  issuedGen: number | null;
  runtimeGen: number;
  mountSeq: number;
  latestMountSeq: number;
}): boolean {
  if (i.disposed || i.issuedGen === null) return false;
  return i.issuedGen === i.runtimeGen && i.mountSeq === i.latestMountSeq;
}
