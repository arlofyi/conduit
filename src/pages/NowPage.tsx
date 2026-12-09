import { useMemo } from "react";
import { useMyOpenTasksOrUnknown } from "../agents/index";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { NowView } from "../now/NowView";
import { NowTasksContext, type NowTasks } from "../now/tasks";
import { router } from "../router/history";
import { useStore } from "../store";
import { hiddenIds } from "../workSessions";

/**
 * Route `/now`: what every project is doing. This page is also where Now meets Work: the
 * person's open tasks come from the tracker, minus the ones about a project this window's
 * profile hides, and opening one is a navigation to its place on the Work page.
 */
export function NowPage() {
  const all = useStore((s) => s.projects);
  const visible = useVisibleProjects();
  const hidden = useMemo(() => hiddenIds(all, visible), [all, visible]);
  const mine = useMyOpenTasksOrUnknown(hidden);

  const tasks = useMemo<NowTasks>(
    () => ({
      tasks:
        mine &&
        mine.map((task) => ({
          id: task.id,
          key: `T-${task.number}`,
          title: task.title,
          dueOn: task.dueOn,
          priority: task.priority,
          status: task.status,
        })),
      onOpenTask: (id) => router.navigate({ name: "work", taskId: id }),
    }),
    [mine],
  );

  return (
    <NowTasksContext value={tasks}>
      <NowView />
    </NowTasksContext>
  );
}
