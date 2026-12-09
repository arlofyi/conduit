import type { CreateTaskRequest, TaskRef } from "@rooms/shared";
import { memo } from "react";
import { ChevronRightIcon, PlusIcon } from "@agents/components/Icons";
import { IconButton } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { RevealMore, useReveal } from "@agents/lib/useReveal";
import { useStoredValue } from "@agents/lib/useStoredValue";
import { patchForGroup, type TaskGroup } from "./arrange";
import { FieldPicker, fieldValue } from "./fields";
import { InlineAdd } from "./InlineAdd";
import { OwnerMark, PriorityMark, ProjectDot, StatusMark, TaskKey } from "./marks";
import { taskElementId, useJustDone } from "./TaskCard";
import { useFocusedPlace, useIsFocused } from "./taskFocus";
import { Count, TaskSignals } from "./TaskSignals";
import { useWork } from "./useWork";

const readKeys = (stored: unknown) => (Array.isArray(stored) ? stored.map(String) : null);

/**
 * The list: the same groups as the board, as dense rows. It trades the
 * board's sense of flow for seeing three times as much at once, and it is
 * the layout that can be sorted.
 */
export function TaskList({ groups }: { groups: TaskGroup[] }) {
  const { groupBy, people, startAdding } = useWork();
  const [folded, setFolded] = useStoredValue<string[]>(`conduit.work.folded.${groupBy}`, [], readKeys);

  const toggle = (key: string) =>
    setFolded(folded.includes(key) ? folded.filter((other) => other !== key) : [...folded, key]);

  return (
    <div className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:px-3 tw:pb-6">
      {groups.map((group) => {
        const { label, mark } = fieldValue(groupBy, group.key, people);
        const open = !folded.includes(group.key);
        const preset = patchForGroup(groupBy, group.key);

        return (
          // Capped, so on a wide window a row's title and its owner stay within one glance of each other.
          <section key={group.key} aria-label={label} className="tw:mb-1 tw:max-w-[1240px]">
            <header className="tw:sticky tw:top-0 tw:z-10 tw:flex tw:h-8 tw:items-center tw:gap-2 tw:bg-panel tw:px-1">
              <button
                type="button"
                onClick={() => toggle(group.key)}
                aria-expanded={open}
                className="tw:flex tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-2 tw:rounded-row tw:py-1 tw:pr-2 tw:text-left tw:hover:text-bright"
              >
                <ChevronRightIcon size={11} className={cn("tw:text-dim tw:transition-transform tw:duration-150 tw:ease-settle", open && "tw:rotate-90")} />
                {mark}
                <h3 className="tw:truncate tw:text-ui tw:font-medium tw:text-bright">{label}</h3>
                <span className="tw:text-label tw:text-dim">
                  <Count value={group.tasks.length} />
                </span>
              </button>
              <IconButton label={`Add a task to ${label}`} onClick={() => startAdding(preset)} className="tw:ml-auto">
                <PlusIcon size={12} />
              </IconButton>
            </header>

            {open && <GroupRows tasks={group.tasks} preset={preset} />}
          </section>
        );
      })}
    </div>
  );
}

/** One group's rows. Only the ones near where you are in it are drawn, and the one the keyboard is on always is. */
function GroupRows({ tasks, preset }: { tasks: TaskRef[]; preset: Partial<CreateTaskRequest> }) {
  const reveal = useReveal(tasks.length, useFocusedPlace(tasks));

  return (
    <div className="tw:flex tw:flex-col">
      {tasks.slice(0, reveal.shown).map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
      <RevealMore reveal={reveal} />
      {!reveal.hasMore && (
        <div className="tw:pl-5">
          <InlineAdd preset={preset} />
        </div>
      )}
    </div>
  );
}

/** Memoised: its group redraws as the keyboard moves through it, and a row that did not change should not. */
const TaskRow = memo(function TaskRow({ task }: { task: TaskRef }) {
  const { people, focus, openId, openTask } = useWork();
  const isFocused = useIsFocused(task.id);
  const justDone = useJustDone(task);

  const project = task.projectId ? people.projectOf(task.projectId) : undefined;
  const owner = task.assignee ? people.personOf(task.assignee) : null;
  const closed = task.status === "done" || task.status === "cancelled";

  return (
    <div
      id={taskElementId(task.id)}
      tabIndex={0}
      onClick={() => openTask(task.id)}
      onFocus={() => focus(task.id)}
      className={cn(
        "tw:flex tw:h-[34px] tw:cursor-pointer tw:items-center tw:gap-2.5 tw:rounded-row tw:border-b tw:border-line/60 tw:pl-5 tw:pr-2 tw:outline-none tw:transition-colors tw:duration-100",
        openId === task.id ? "tw:bg-selection" : "tw:hover:bg-hover",
        isFocused && "tw:shadow-[inset_0_0_0_1px_var(--accent-edge)]",
        justDone && "tw:animate-task-done",
      )}
    >
      <span onClick={(event) => event.stopPropagation()} className="tw:flex">
        <FieldPicker task={task} field="status" className="tw:flex tw:rounded-full tw:transition-[scale] tw:duration-100 tw:active:scale-90">
          <StatusMark status={task.status} />
        </FieldPicker>
      </span>

      <TaskKey task={task} className="tw:w-10" />

      <p className={cn("tw:min-w-0 tw:shrink tw:truncate tw:text-name", closed ? "tw:text-mid" : "tw:text-bright", task.status === "cancelled" && "tw:line-through tw:decoration-dim")}>
        {task.title}
      </p>

      {task.labels.map((label) => (
        <span key={label} className="tw:hidden tw:shrink-0 tw:rounded-full tw:border tw:border-line tw:px-1.5 tw:text-badge tw:leading-[15px] tw:text-mid tw:@3xl:inline">
          {label}
        </span>
      ))}

      <TaskSignals task={task} className="tw:ml-auto tw:shrink-0" />

      {project && (
        <span className="tw:hidden tw:w-28 tw:shrink-0 tw:items-center tw:gap-1.5 tw:text-label tw:text-mid tw:@2xl:flex">
          <ProjectDot color={project.color} size={7} />
          <span className="tw:truncate">{project.displayName}</span>
        </span>
      )}

      <span onClick={(event) => event.stopPropagation()} className="tw:flex tw:items-center tw:gap-2.5">
        <FieldPicker task={task} field="priority" className="tw:flex tw:rounded-row tw:p-0.5 tw:hover:bg-selection">
          <PriorityMark priority={task.priority} />
        </FieldPicker>
        <FieldPicker task={task} field="owner" className="tw:flex tw:rounded-full tw:transition-[scale] tw:duration-100 tw:active:scale-90">
          <OwnerMark person={owner} />
        </FieldPicker>
      </span>
    </div>
  );
});
