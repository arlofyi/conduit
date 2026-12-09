import { isClosed, workRoutes, type SessionFinishedRequest, type TaskRef } from "@rooms/shared";
import { useCallback, useMemo } from "react";
import { sendJson } from "@agents/api/client";
import { useTasks } from "@agents/api/queries";
import { myOpenTasks, tasksInProfile } from "./conduitWork";
import { toDay } from "./days";

/**
 * What the rest of Conduit reads of the tracker without showing the Work view: the
 * sidebar's count, the Now page's "your tasks", and the bridge that reports a finished
 * session. Not in Rooms. Each is safe with agents switched off or the engine missing:
 * it answers with nothing, and never throws.
 */

const NONE: TaskRef[] = [];
const NO_PROJECTS: ReadonlySet<string> = new Set();

/** The tasks as last read, or none while a read is failing: a stale list is not shown as current. */
function useTaskList(): TaskRef[] {
  const tasks = useTasks();
  return tasks.error ? NONE : (tasks.data?.tasks ?? NONE);
}

/**
 * The open tasks that are with you, the most pressing first (overdue, then due, then by
 * priority). Pass the ids of the projects this window's profile hides to leave their
 * tasks out. Live: an agent that gives you a task changes it at once.
 */
export function useMyOpenTasks(hiddenProjectIds: ReadonlySet<string> = NO_PROJECTS): TaskRef[] {
  const tasks = useTaskList();
  const today = toDay(new Date());
  return useMemo(() => myOpenTasks(tasksInProfile(tasks, hiddenProjectIds), today), [tasks, hiddenProjectIds, today]);
}

/**
 * The same list for a page that must tell "none open" from "cannot say": `null` until the
 * first read has answered and while a read is failing. Conduit's Now page draws no tasks
 * panel for `null` and an empty one for `[]`.
 */
export function useMyOpenTasksOrUnknown(hiddenProjectIds: ReadonlySet<string> = NO_PROJECTS): TaskRef[] | null {
  const tasks = useTasks();
  const mine = useMyOpenTasks(hiddenProjectIds);
  return tasks.error || !tasks.data ? null : mine;
}

/**
 * For the bridge that tells the engine a session finished its turn (Conduit's
 * WorkSessionBridge): the sessions open tasks point at, and the call that reports one.
 * The engine moves that session's task to In review once, and ignores a session no task has.
 */
export function useTaskSessions(): { tied: ReadonlySet<string>; reportFinished: (sessionId: string) => void } {
  const tasks = useTaskList();

  const tied = useMemo(
    () => new Set(tasks.flatMap((task) => (task.sessionId && !isClosed(task.status) ? [task.sessionId] : []))),
    [tasks],
  );

  const reportFinished = useCallback((sessionId: string) => {
    const body: SessionFinishedRequest = { sessionId };
    // Nobody is waiting on this. A report that does not arrive leaves the task In progress, which is still true.
    void sendJson<void>("POST", workRoutes.sessionFinished(), body).catch(() => undefined);
  }, []);

  return { tied, reportFinished };
}
