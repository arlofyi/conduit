import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { idleStopTargets, keepRunningIds, onScreenSessions } from "../sessionLifecycle";
import { router } from "../router/history";
import { pageKindOf } from "../shortcutScope";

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
      const targets = idleStopTargets({
        now: Date.now(),
        sessions: st.projects.flatMap((p) =>
          p.sessions.map((s) => ({ ...s, projectId: p.id })),
        ),
        live: st.live,
        visible: visibleSessions(st),
        pinned: keepRunningIds(st.projects.flatMap((p) => p.sessions)),
        prefs,
      });
      if (!targets.length) return;
      inFlight = true;
      try {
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

/** The sessions currently on screen (`onScreenSessions`), from the ROUTE, not from the
 *  store's "last project": that one stays set under every cover page. */
function visibleSessions(st: ReturnType<typeof useStore.getState>): Set<string> {
  const route = router.current();
  const kind = pageKindOf(route);
  const layout = route.name === "project" ? st.layouts[route.projectId] : undefined;
  return onScreenSessions(
    kind === "panes" ? "panes" : kind === "canvas" ? "canvas" : "other",
    (layout?.groups ?? []).map((g) => g.activeRef),
    st.canvas.nodes.map((n) => n.ref),
  );
}
