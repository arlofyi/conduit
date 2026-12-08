import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import {
  SHELLS_KEY,
  addShell,
  closeShell,
  parseShells,
  pruneShells,
  renameShell,
  shellsOf,
  type Shell,
  type ShellMap,
} from "../shells";
import { shellToken, SHELL_TOKEN_LEN } from "../shellRows";

const BAK_KEY = `${SHELLS_KEY}.bak`;

function readStored(): { map: ShellMap; corruptRaw: string | null } {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SHELLS_KEY);
  } catch {
    return { map: {}, corruptRaw: null };
  }
  const { map, corrupt } = parseShells(raw);
  return { map, corruptRaw: corrupt ? raw : null };
}

function randomToken(): string {
  const bytes = new Uint8Array(SHELL_TOKEN_LEN);
  crypto.getRandomValues(bytes);
  return shellToken(bytes);
}

export interface ShellsApi {
  map: ShellMap;
  add(sessionId: string): Shell;
  /** Close a shell; true when it was the session's last (a fresh first shell replaces it). */
  close(sessionId: string, shellId: string): boolean;
  rename(sessionId: string, shellId: string, name: string): void;
}

/**
 * Every session's list of companion shells, persisted in localStorage (`conduit.shells`),
 * never state.json (the orphan-sweep rule). Read once; written on every change. A value
 * that will not parse reads as "one shell per session" and is copied to
 * `conduit.shells.bak` once, before the first write replaces it (the `conduit.canvas` rule).
 * Entries for sessions that no longer exist are pruned whenever the project list changes.
 */
export function useShells(): ShellsApi {
  const projects = useStore((s) => s.projects);
  const initial = useRef<ReturnType<typeof readStored> | null>(null);
  if (initial.current === null) initial.current = readStored();
  const [map, setMap] = useState<ShellMap>(() => initial.current!.map);
  // The source of truth for the mutators, so `add` can answer synchronously.
  const mapRef = useRef(map);
  const corruptRaw = useRef(initial.current.corruptRaw);
  const firstWrite = useRef(true);

  const update = useCallback((next: ShellMap) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  useEffect(() => {
    // Nothing changed yet on the first run: leave the stored value (and any corrupt one)
    // exactly as it is until there is something to write.
    if (firstWrite.current) {
      firstWrite.current = false;
      return;
    }
    try {
      if (corruptRaw.current !== null) {
        localStorage.setItem(BAK_KEY, corruptRaw.current);
        corruptRaw.current = null;
      }
      localStorage.setItem(SHELLS_KEY, JSON.stringify(map));
    } catch {
      /* storage unavailable: the list lives for this run only */
    }
  }, [map]);

  // Prune against the whole store (every profile), never a filtered list. An empty list is
  // the store before load(), not "every session deleted", so it prunes nothing.
  useEffect(() => {
    if (projects.length === 0) return;
    const live = new Set(projects.flatMap((p) => p.sessions.map((s) => s.id)));
    const current = mapRef.current;
    const pruned = pruneShells(current, live);
    if (Object.keys(pruned).length !== Object.keys(current).length) update(pruned);
  }, [projects, update]);

  const add = useCallback(
    (sessionId: string): Shell => {
      // A 6-char token colliding with a sibling is ~1 in 2 billion; retry rather than throw.
      for (let i = 0; ; i++) {
        try {
          const r = addShell(mapRef.current, sessionId, randomToken());
          update(r.map);
          return r.shell;
        } catch (e) {
          if (i >= 4) throw e;
        }
      }
    },
    [update],
  );

  const close = useCallback(
    (sessionId: string, shellId: string): boolean => {
      const wasLast = shellsOf(mapRef.current, sessionId).length <= 1;
      update(closeShell(mapRef.current, sessionId, shellId));
      return wasLast;
    },
    [update],
  );

  const rename = useCallback(
    (sessionId: string, shellId: string, name: string) =>
      update(renameShell(mapRef.current, sessionId, shellId, name)),
    [update],
  );

  return { map, add, close, rename };
}
