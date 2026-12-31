import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { idleStopTargets, keepRunningIds } from "../sessionLifecycle";
import { sessionsOnScreen } from "../inFront";
import { router } from "../router/history";

/** How often finished sessions are checked. A minute of slack on a 5-minute rule. */
const CHECK_EVERY_MS = 30_000;

/**
 * Settings → Sessions "Stop sessions after the agent finishes": once an agent has been
 * done (or idle) for the configured minutes, stop its session through the same path as
 * the Stop button -- processes ended, conversation and scrollback kept, a click or key in
 * the pane resumes it. The decision is `idleStopTargets` (pure, tested); this only feeds
 * it the store and what is on screen.
 *
 * A finished TURN is not a finished agent: one that started a background command (a dev
 * server, a watcher, a CI watch it will be woken by) reports `done` and waits. Before
 * stopping anything this asks Rust (`busy_sessions`) which candidates still have a shell
 * running under the agent, and leaves those alone. Sessions pinned "keep running" are
 * never candidates.
 */
export function useAutoStopIdle() {
  useEffect(() => {
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      const st = useStore.getState();
      const prefs = st.sessionLifecycle;
      if (!prefs.autoStopIdle) return;
      const candidates = (onPhone?: Set<string>) => idleStopTargets({
        now: Date.now(),
        sessions: st.projects.flatMap((p) =>
          p.sessions.map((s) => ({ ...s, projectId: p.id })),
        ),
        live: st.live,
        // What is drawn now, from the route (`sessionsOnScreen`).
        visible: sessionsOnScreen(
          router.current(),
          st.layouts,
          st.canvas.nodes.map((n) => n.ref),
        ),
        pinned: keepRunningIds(st.projects.flatMap((p) => p.sessions)),
        onPhone,
        prefs,
      });
      if (!candidates().length) return;
      inFlight = true;
      try {
        const targets = candidates(new Set(await invoke<string[]>("phone_viewing")));
        if (!targets.length) return;
        // If the check itself fails, stop nothing: a wrong "idle" kills work, a wrong
        // "busy" only costs memory until the next tick.
        const busy = new Set(
          await invoke<string[]>("busy_sessions", {
            sessionIds: targets.map((t) => t.sessionId),
          }),
        );
        const now = useStore.getState();
        const pinned = keepRunningIds(now.projects.flatMap((p) => p.sessions));
        for (const t of targets) {
          if (busy.has(t.sessionId)) continue;
          // Re-read: the agent may have started again while the check ran.
          const status = now.live[t.sessionId]?.status;
          if (status === "running" || pinned.has(t.sessionId)) continue;
          void now.stopSession(t.projectId, t.sessionId);
        }
      } catch {
        /* see above -- stop nothing */
      } finally {
        inFlight = false;
      }
    };
    const id = window.setInterval(() => void tick(), CHECK_EVERY_MS);
    return () => window.clearInterval(id);
  }, []);
}
