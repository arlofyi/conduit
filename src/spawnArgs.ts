/**
 * Pure pieces of `sessionSpawn.ts`'s argument builder, kept out of it because it imports
 * the store (which the node-env vitest cannot load).
 */
import { shellOwner } from "./shells";

/** Which session a `pty_spawn` id runs for, and whether it is a companion shell. Shell ids
 *  are main's grammar (`shells.ts shellOwner`, the twin of Rust's `shell_ids::owner`). */
export function spawnTarget(id: string): { ownerId: string; shellOnly: boolean } {
  const owner = shellOwner(id);
  return owner === null ? { ownerId: id, shellOnly: false } : { ownerId: owner, shellOnly: true };
}

/**
 * The directory a companion shell spawns in, or null while it is not known yet.
 *
 * `given` is what the mounted shell row chose (`TerminalsTab`: a "New shell there"
 * directory, else the session's shell base, else the project root); it is authoritative,
 * because the row compares the runtime's `spawnedDir` with it and respawns on a mismatch.
 * Without one (no caller does that today: shells are only started by a mounted row), the
 * row's own rule is applied: the shell base (`shellBaseDirs`, never the drift-aware
 * `sessionDirs`), else the project root, and nothing at all for a worktree session whose
 * base is still pending.
 */
export function shellSpawnDir(i: {
  given: string | undefined;
  baseDir: string | undefined;
  projectPath: string;
  hasWorktree: boolean;
}): string | null {
  if (i.given !== undefined) return i.given;
  if (i.baseDir !== undefined) return i.baseDir;
  return i.hasWorktree ? null : i.projectPath;
}
