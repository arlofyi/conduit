/**
 * Per-session process state that outlives any mounted terminal. Plain module state, not
 * the Zustand store: nothing renders from it, and it must stay importable under the
 * node-env vitest (the store touches `localStorage` at module scope).
 *
 * Keyed by the full `pty_spawn` id: an agent's session id, or a companion shell's id
 * (`<session>::term`, `<session>::term-<k>`; grammar in `shells.ts`).
 */
import { shellOwner } from "./shells";
export type Runtime = {
  spawned: boolean;
  spawnedDir: string | null;
  gen: number;
  hint: "stopped" | "parked" | null;
};

const runtimes = new Map<string, Runtime>();

/** The entry for a session, created with defaults on first ask. */
export function runtimeOf(id: string): Runtime {
  let r = runtimes.get(id);
  if (!r) {
    r = { spawned: false, spawnedDir: null, gen: 0, hint: null };
    runtimes.set(id, r);
  }
  return r;
}

export function markSpawned(id: string, dir: string): void {
  const r = runtimeOf(id);
  r.spawned = true;
  r.spawnedDir = dir;
  r.hint = null;
}

/** The process is gone (stopped, failed to start, torn down). Returns the new generation. */
export function markEnded(id: string, hint: Runtime["hint"]): number {
  const r = runtimeOf(id);
  r.spawned = false;
  r.gen += 1;
  r.hint = hint;
  return r.gen;
}

/** The session was removed. */
export function forget(id: string): void {
  runtimes.delete(id);
}

/** The ids of every shell of `sessionId` this map knows. */
function shellIdsOf(sessionId: string): string[] {
  return [...runtimes.keys()].filter((id) => shellOwner(id) === sessionId);
}

/** Rust tore down every shell of `sessionId` (a stop retires them): none of them runs now,
 *  so the next mount of one spawns it again rather than believing it re-attaches. */
export function endShellsOf(sessionId: string): void {
  for (const id of shellIdsOf(sessionId)) if (runtimeOf(id).spawned) markEnded(id, null);
}

/** `sessionId` was removed: drop its shells' entries too. */
export function forgetShellsOf(sessionId: string): void {
  for (const id of shellIdsOf(sessionId)) runtimes.delete(id);
}
