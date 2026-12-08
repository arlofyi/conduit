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
import { applyToStored, shellToken, SHELL_TOKEN_LEN } from "../shellRows";

const BAK_KEY = `${SHELLS_KEY}.bak`;

function readStored(): { map: ShellMap } {
  try {
    return { map: parseShells(localStorage.getItem(SHELLS_KEY)).map };
  } catch {
    return { map: {} };
  }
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
 * never state.json (the orphan-sweep rule).
 *
 * Several windows share that key, so every change is read-modify-write: the op is applied
 * to what storage holds at that moment (`applyToStored`), written back, and adopted as this
 * window's state. Another window's write arrives through the `storage` event and is adopted
 * as is. A stored value that will not parse reads as "one shell per session"; the op then
 * applies to this window's copy, and the unreadable value is copied to `conduit.shells.bak`
 * once, before the first write replaces it (the `conduit.canvas` rule).
 *
 * Entries for sessions that no longer exist are pruned when the project list changes, by
 * the MAIN window only: a secondary window whose store has not caught up with a session
 * created elsewhere would otherwise prune that session's shells out from under it.
 */
export function useShells(): ShellsApi {
  const projects = useStore((s) => s.projects);
  const isMain = useStore((s) => s.windowProfile.isMain);
  const [map, setMap] = useState<ShellMap>(() => readStored().map);
  // The source of truth for the mutators, so `add` can answer synchronously.
  const mapRef = useRef(map);
  const bakTaken = useRef(false);

  const adopt = useCallback((next: ShellMap) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  /** Apply `op` to the stored list as it is NOW, write it, and adopt the result. */
  const commit = useCallback(
    (op: (m: ShellMap) => ShellMap): ShellMap => {
      let raw: string | null = null;
      let readable = true;
      try {
        raw = localStorage.getItem(SHELLS_KEY);
      } catch {
        readable = false;
      }
      const r = readable
        ? applyToStored(raw, mapRef.current, op)
        : { map: op(mapRef.current), corrupt: false };
      try {
        if (r.corrupt && raw !== null && !bakTaken.current) {
          localStorage.setItem(BAK_KEY, raw);
          bakTaken.current = true;
        }
        localStorage.setItem(SHELLS_KEY, JSON.stringify(r.map));
      } catch {
        /* storage unavailable: the list lives for this run only */
      }
      adopt(r.map);
      return r.map;
    },
    [adopt],
  );

  // Another window changed the list. Only a parseable value is adopted: a corrupt or
  // removed key says nothing about which shells exist, and adopting "none" would unmount
  // shells that are still alive.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SHELLS_KEY || e.newValue === null) return;
      const { map: next, corrupt } = parseShells(e.newValue);
      if (!corrupt) adopt(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [adopt]);

  // Prune against the whole store (every profile), never a filtered list. An empty list is
  // the store before load(), not "every session deleted", so it prunes nothing.
  useEffect(() => {
    if (!isMain || projects.length === 0) return;
    const live = new Set(projects.flatMap((p) => p.sessions.map((s) => s.id)));
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(SHELLS_KEY);
    } catch {
      return;
    }
    const parsed = parseShells(raw);
    const current = parsed.corrupt ? mapRef.current : parsed.map;
    // Nothing to remove: write nothing (a corrupt value stays untouched until a real change).
    if (Object.keys(pruneShells(current, live)).length === Object.keys(current).length) return;
    commit((m) => pruneShells(m, live));
  }, [projects, isMain, commit]);

  const add = useCallback(
    (sessionId: string): Shell => {
      let shell: Shell | null = null;
      commit((m) => {
        // A 6-char token colliding with a sibling is ~1 in 2 billion; retry rather than throw.
        for (let i = 0; ; i++) {
          try {
            const r = addShell(m, sessionId, randomToken());
            shell = r.shell;
            return r.map;
          } catch (e) {
            if (i >= 4) throw e;
          }
        }
      });
      return shell!;
    },
    [commit],
  );

  const close = useCallback(
    (sessionId: string, shellId: string): boolean => {
      let wasLast = false;
      commit((m) => {
        wasLast = shellsOf(m, sessionId).length <= 1;
        return closeShell(m, sessionId, shellId);
      });
      return wasLast;
    },
    [commit],
  );

  const rename = useCallback(
    (sessionId: string, shellId: string, name: string) => {
      commit((m) => renameShell(m, sessionId, shellId, name));
    },
    [commit],
  );

  return { map, add, close, rename };
}
