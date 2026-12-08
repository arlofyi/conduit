import { useEffect } from "react";
import { useStore, WINDOWED } from "../store";
import { mountedInWindow } from "../profiles";
import { forget, markEnded, runtimeOf } from "../sessionRuntime";
import { idsToStart, newlyStopped, removedIds } from "../sessionStart";
import { ensureSpawned } from "../sessionSpawn";
import { reportError } from "../reportError";

/**
 * Starts sessions that should run without waiting for a terminal to mount.
 *
 * `runtimeOf(id).spawned` is the single "is it running" answer. The runtime map is not
 * reactive; this recomputes on every store change, which is enough because every
 * transition that matters (stopped, parked, launchResume, selection) is a store change.
 * It fires only when the derived list of ids to start changes.
 */
export function useSessionStarter(): void {
  useEffect(() => {
    let lastKey: string | null = null;
    let known = new Set<string>();
    const run = () => {
      const s = useStore.getState();
      const present = new Set<string>();
      for (const p of s.projects) for (const x of p.sessions) present.add(x.id);
      for (const id of removedIds(known, present)) forget(id);
      known = present;

      // A stopped record whose runtime still says spawned: the process is gone, so it
      // becomes a start candidate again once `stopped` clears.
      for (const id of newlyStopped(
        s.projects.flatMap((p) =>
          p.sessions.map((x) => ({
            id: x.id,
            stopped: x.stopped ?? false,
            spawned: runtimeOf(x.id).spawned,
          })),
        ),
      )) {
        markEnded(id, "stopped");
      }

      const known2 = new Set(s.profiles.map((p) => p.id));
      const ids = idsToStart(
        s.projects
          .filter((p) => mountedInWindow(p, WINDOWED, s.windowProfile.profileId, known2))
          .flatMap((p) =>
            p.sessions.map((x) => ({
              id: x.id,
              shellOnly: false,
              stopped: x.stopped ?? false,
              parked: !!s.parkedSessions[x.id],
              launchResume: !!s.launchResume[x.id],
              createdThisRun: s.launchSessionIds[x.id] !== true,
              launchMode: s.sessionLifecycle.launchRestore,
              inCurrentProject: p.id === s.selectedProjectId,
              spawned: runtimeOf(x.id).spawned,
            })),
          ),
      );
      const key = ids.join("\n");
      if (key === lastKey) return;
      lastKey = key;
      for (const id of ids) {
        ensureSpawned(id, { cols: 80, rows: 24 }).catch((e) => {
          // ensureSpawned un-marked the session, so it is a candidate again. Forget the
          // key so the NEXT store change re-evaluates the list: one retry per store
          // change, no timer, no hot loop. Only session id and error text are logged.
          lastKey = null;
          reportError("error", e, `session-start:${id}`);
        });
      }
    };
    run();
    return useStore.subscribe(run);
  }, []);
}
