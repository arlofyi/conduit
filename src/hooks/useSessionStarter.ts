import { useEffect } from "react";
import { useStore, WINDOWED } from "../store";
import { mountedInWindow } from "../profiles";
import { runtimeOf } from "../sessionRuntime";
import { shouldStartHeadless } from "../sessionStart";
import { ensureSpawned } from "../sessionSpawn";

/**
 * Starts sessions that should run without waiting for a terminal to mount. Each id is
 * asked at most once per run; a failed start is forgotten so a later change retries it.
 */
export function useSessionStarter(): void {
  useEffect(() => {
    const asked = new Set<string>();
    let lastKey = "";
    const run = () => {
      const s = useStore.getState();
      // Cheap change check: only the inputs the rule reads.
      const key = [
        s.selectedProjectId,
        s.sessionLifecycle.launchRestore,
        s.projects.length,
        s.projects.reduce((n, p) => n + p.sessions.length, 0),
        Object.keys(s.parkedSessions).length,
        Object.keys(s.launchResume).length,
        s.projects.reduce((n, p) => n + p.sessions.filter((x) => x.stopped).length, 0),
      ].join("|");
      if (key === lastKey) return;
      lastKey = key;
      const known = new Set(s.profiles.map((p) => p.id));
      for (const project of s.projects) {
        if (!mountedInWindow(project, WINDOWED, s.windowProfile.profileId, known)) continue;
        for (const session of project.sessions) {
          if (asked.has(session.id)) continue;
          const go = shouldStartHeadless({
            shellOnly: false,
            stopped: session.stopped ?? false,
            parked: !!s.parkedSessions[session.id],
            launchResume: !!s.launchResume[session.id],
            createdThisRun: s.launchSessionIds[session.id] !== true,
            launchMode: s.sessionLifecycle.launchRestore,
            inCurrentProject: project.id === s.selectedProjectId,
            spawned: runtimeOf(session.id).spawned,
          });
          if (!go) continue;
          asked.add(session.id);
          ensureSpawned(session.id, { cols: 80, rows: 24 }).catch(() => {
            asked.delete(session.id);
          });
        }
      }
    };
    run();
    return useStore.subscribe(run);
  }, []);
}
