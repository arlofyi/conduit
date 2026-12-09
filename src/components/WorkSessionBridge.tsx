import { useEffect, useRef } from "react";
import { useTaskSessions } from "../agents/index";
import { useStore } from "../store";
import { finishedToReport, isPrivateSession, statusSnapshot, type StatusSnapshot } from "../workSessions";

/**
 * Tells the agents engine when a session that is working on a task finishes its turn, so
 * the task moves to In review. In Conduit Rooms a watcher in the engine does this; inside
 * Conduit that watcher is off, and Conduit is the one that knows (`live[id].status` going
 * from running to done).
 *
 * Mounted once, beside the pages and never inside one: a session finishes whether or not
 * the Work page is open. It draws nothing. The decision is `finishedToReport`
 * (workSessions.ts): once for each running-to-done change, never for a private session,
 * never while agents are off. Main window only: every window sees the same `live` map,
 * and one report is enough.
 */
export function WorkSessionBridge() {
  const live = useStore((s) => s.live);
  const agentsEnabled = useStore((s) => s.agentsEnabled);
  const isMain = useStore((s) => s.windowProfile.isMain);
  const { tied, reportFinished } = useTaskSessions();
  const before = useRef<StatusSnapshot | null>(null);

  useEffect(() => {
    const after = statusSnapshot(live);
    const was = before.current;
    before.current = after;
    // The first look has nothing to compare with: a session already done is not a finish.
    if (!was || !isMain) return;

    const isPrivate = (sessionId: string) => {
      for (const project of useStore.getState().projects) {
        const session = project.sessions.find((s) => s.id === sessionId);
        if (session) return isPrivateSession(session);
      }
      // Not in the store: nothing is known about it, so nothing is said about it.
      return true;
    };

    for (const sessionId of finishedToReport({ before: was, after, tied, isPrivate, agentsEnabled })) {
      reportFinished(sessionId);
    }
  }, [live, tied, agentsEnabled, isMain, reportFinished]);

  return null;
}
