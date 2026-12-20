import { useEffect } from "react";
import { useStore, WINDOWED } from "../store";
import { mountedInWindow } from "../profiles";
import { endShellsOf, forget, forgetShellsOf, markEnded, runtimeOf } from "../sessionRuntime";
import {
  idsToStart,
  mayAttempt,
  newlyStopped,
  removedIds,
  MAX_START_ATTEMPTS,
  retriesAfter,
  START_RETRY_MS,
} from "../sessionStart";
import { ensureSpawned } from "../sessionSpawn";
import { reportError } from "../reportError";
import { startGaveUp } from "../plainError";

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
    // Headless start attempts per id: at most MAX_START_ATTEMPTS, START_RETRY_MS apart.
    const attempts = new Map<string, { attempts: number; lastAt: number }>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      const s = useStore.getState();
      const present = new Set<string>();
      for (const p of s.projects) for (const x of p.sessions) present.add(x.id);
      for (const id of removedIds(known, present)) {
        forget(id);
        // Its shells went with it (`pty_kill_shells` / Rust's removal).
        forgetShellsOf(id);
        attempts.delete(id);
      }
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
        // A stop retires every shell of the session too (Rust), and nothing re-starts a
        // shell by itself: the next mount of one spawns it again.
        endShellsOf(id);
      }

      // A deliberate stop gives the next start a fresh set of tries.
      for (const p of s.projects) for (const x of p.sessions) if (x.stopped) attempts.delete(x.id);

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
      const now = Date.now();
      const allowed = ids.filter((id) => mayAttempt(attempts.get(id), now));

      // ONE timer for the earliest id that is only waiting out its interval, since a
      // quiet store would never look at it again.
      if (timer) clearTimeout(timer);
      timer = null;
      let next = Infinity;
      for (const id of ids) {
        const a = attempts.get(id);
        if (a && a.attempts < MAX_START_ATTEMPTS && !allowed.includes(id)) {
          next = Math.min(next, a.lastAt + START_RETRY_MS);
        }
      }
      if (next !== Infinity) timer = setTimeout(run, Math.max(0, next - now));

      const key = allowed.join("\n");
      if (key === lastKey) return;
      lastKey = key;
      for (const id of allowed) {
        const prev = attempts.get(id);
        const n = (prev?.attempts ?? 0) + 1;
        const rec = { attempts: n, lastAt: now };
        attempts.set(id, rec);
        ensureSpawned(id, { cols: 80, rows: 24 })
          .then((outcome) => {
            if (outcome !== "skipped") {
              attempts.delete(id);
              return;
            }
            // Nothing was tried (another caller already started it, or it was stopped while
            // this waited): neither a success nor a failure, so the try is handed back.
            if (attempts.get(id) !== rec) return; // a newer attempt owns the record
            if (prev) attempts.set(id, prev);
            else attempts.delete(id);
          })
          .catch((e) => {
            // A private session waiting for the person's yes is not a failure to retry: it
            // is stopped now, and the window asks (`cloudConsent.ts`).
            if (!retriesAfter(e)) {
              attempts.delete(id);
              useStore.getState().holdForCloudConsent(id);
              return;
            }
            // Only session id and error text are logged: the first failure and the give-up.
            if (n === 1) reportError("error", e, `session-start:${id}`);
            if (n >= MAX_START_ATTEMPTS) {
              reportError(
                "error",
                new Error(`starter stopped trying after ${MAX_START_ATTEMPTS} attempts: ${e}`),
                `session-start:${id}`,
              );
              // And the person is told, once: nothing tries again after this, and with no
              // terminal mounted the only other sign was `[spawn error]` in a tab they
              // had no reason to open. `attempts` stays at the limit, so this cannot repeat
              // until a deliberate stop hands the session a fresh set of tries.
              const now = useStore.getState();
              const session = now.projects.flatMap((p) => p.sessions).find((x) => x.id === id);
              if (session) now.pushToast(startGaveUp(session.name, MAX_START_ATTEMPTS), "error");
            }
            run(); // reschedules the retry timer; mayAttempt bounds it
          });
      }
    };
    run();
    const unsub = useStore.subscribe(run);
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);
}
