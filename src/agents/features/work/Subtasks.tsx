import type { TaskRef } from "@rooms/shared";
import { cn } from "@agents/lib/cn";
import { InlineAdd } from "./InlineAdd";
import { OwnerMark, StatusMark } from "./marks";
import { useWork } from "./useWork";

/**
 * A task's subtasks as a checklist. Ticking one is the whole of finishing
 * it. Its title opens it as a task of its own, with everything a task has.
 */
export function Subtasks({ task, subtasks }: { task: TaskRef; subtasks: TaskRef[] }) {
  const { people, openTask, act } = useWork();
  const done = subtasks.filter((subtask) => subtask.status === "done").length;

  return (
    <section aria-label="Subtasks">
      <header className="tw:mb-1 tw:flex tw:items-center tw:gap-2">
        <h3 className="tw:text-ui tw:font-medium tw:text-bright">Subtasks</h3>
        {subtasks.length > 0 && (
          <>
            <span className="tw:text-label tw:tabular-nums tw:text-dim">
              {done} of {subtasks.length}
            </span>
            <span aria-hidden className="tw:h-[3px] tw:flex-1 tw:overflow-hidden tw:rounded-full tw:bg-selection">
              <span
                className="tw:block tw:h-full tw:rounded-full tw:bg-good tw:transition-[width] tw:duration-300 tw:ease-settle"
                style={{ width: `${(done / subtasks.length) * 100}%` }}
              />
            </span>
          </>
        )}
      </header>

      <ul>
        {[...subtasks]
          .sort((a, b) => a.rank - b.rank || a.number - b.number)
          .map((subtask) => (
            <li key={subtask.id} className="tw:group/sub tw:flex tw:items-center tw:gap-2 tw:rounded-row tw:px-1 tw:py-[3px] tw:hover:bg-hover">
              <button
                type="button"
                aria-label={subtask.status === "done" ? "Mark as not done" : "Mark as done"}
                onClick={() => void act.update(subtask.id, { status: subtask.status === "done" ? "todo" : "done" })}
                className="tw:flex tw:cursor-pointer tw:rounded-full tw:transition-[scale] tw:duration-100 tw:active:scale-90"
              >
                <StatusMark status={subtask.status} size={13} />
              </button>
              <button
                type="button"
                onClick={() => openTask(subtask.id)}
                className={cn(
                  "tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:truncate tw:text-left tw:text-ui tw:hover:underline",
                  subtask.status === "done" ? "tw:text-dim tw:line-through" : "tw:text-bright",
                )}
              >
                {subtask.title}
              </button>
              {subtask.assignee && <OwnerMark person={people.personOf(subtask.assignee)} size={14} />}
            </li>
          ))}
      </ul>

      <InlineAdd label="Add a subtask" preset={{ parentId: task.id, projectId: task.projectId, status: "todo" }} />
    </section>
  );
}
