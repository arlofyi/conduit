import type { TaskRef } from "@rooms/shared";
import { useEffect, useRef, useState, type HTMLAttributes, type Ref } from "react";
import { cn } from "@agents/lib/cn";
import { FieldPicker } from "./fields";
import { OwnerMark, PriorityMark, ProjectDot, StatusMark, TaskKey } from "./marks";
import { TaskSignals } from "./TaskSignals";
import { useIsFocused } from "./taskFocus";
import { useWork } from "./useWork";

/** The DOM id of a task's card or row, so the keyboard can move real focus to it. */
export const taskElementId = (taskId: string) => `task-${taskId}`;

/** True for the moment after a task turns done, so its card can acknowledge it once. */
export function useJustDone(task: Pick<TaskRef, "status">): boolean {
  const previous = useRef(task.status);
  const [justDone, setJustDone] = useState(false);

  useEffect(() => {
    const finished = task.status === "done" && previous.current !== "done";
    previous.current = task.status;
    if (!finished) return;

    setJustDone(true);
    const timer = setTimeout(() => setJustDone(false), 900);
    return () => clearTimeout(timer);
  }, [task.status]);

  return justDone;
}

interface TaskCardProps extends HTMLAttributes<HTMLDivElement> {
  task: TaskRef;
  ref?: Ref<HTMLDivElement>;
  /** Drawn lifted, under the pointer, while it is being dragged. */
  lifted?: boolean;
  /** The gap left behind in the column while its card is in the air. */
  ghost?: boolean;
}

/**
 * One task on the board. Top line: where it stands, what it is, who has it.
 * Bottom line: its key, its priority, its project, and whatever else it has
 * to say. The state and the owner are changed right on the card.
 */
export function TaskCard({ task, ref, lifted = false, ghost = false, className, ...rest }: TaskCardProps) {
  const { people, focus, openId, openTask, sessionOf } = useWork();
  const isFocused = useIsFocused(task.id);
  const justDone = useJustDone(task);

  const project = task.projectId ? people.projectOf(task.projectId) : undefined;
  const owner = task.assignee ? people.personOf(task.assignee) : null;
  const session = sessionOf(task.sessionId);
  const needsYou = session?.kind === "known" && session.status === "needs_you";

  return (
    <div
      ref={ref}
      id={lifted ? undefined : taskElementId(task.id)}
      onClick={() => openTask(task.id)}
      onFocus={() => focus(task.id)}
      className={cn(
        "tw:group/card tw:flex tw:cursor-pointer tw:flex-col tw:gap-2 tw:rounded-card tw:border tw:bg-sidebar tw:px-2.5 tw:py-2 tw:text-left tw:outline-none",
        "tw:transition-[border-color,background-color,box-shadow,opacity] tw:duration-[120ms]",
        needsYou ? "tw:border-warn/45" : "tw:border-line",
        openId === task.id && "tw:bg-selection",
        isFocused && !lifted && "tw:border-accent-edge tw:shadow-[0_0_0_1px_var(--accent-edge)]",
        !lifted && !ghost && "tw:hover:border-line-strong",
        lifted && "tw:rotate-[1.2deg] tw:cursor-grabbing tw:border-accent-edge tw:shadow-menu",
        ghost && "tw:opacity-30",
        justDone && "tw:animate-task-done",
        className,
      )}
      {...rest}
    >
      <div className="tw:flex tw:items-start tw:gap-2">
        <span onClick={(event) => event.stopPropagation()} className="tw:mt-px tw:flex">
          <FieldPicker task={task} field="status" className="tw:flex tw:rounded-full tw:transition-[scale] tw:duration-100 tw:active:scale-90">
            <StatusMark status={task.status} />
          </FieldPicker>
        </span>

        <p
          className={cn(
            "tw:line-clamp-3 tw:min-w-0 tw:flex-1 tw:text-name tw:leading-[1.35]",
            task.status === "done" || task.status === "cancelled" ? "tw:text-mid" : "tw:text-bright",
            task.status === "cancelled" && "tw:line-through tw:decoration-dim",
          )}
        >
          {task.title}
        </p>

        <span onClick={(event) => event.stopPropagation()} className="tw:flex">
          <FieldPicker task={task} field="owner" className="tw:flex tw:rounded-full tw:transition-[scale] tw:duration-100 tw:active:scale-90">
            <OwnerMark person={owner} />
          </FieldPicker>
        </span>
      </div>

      <div className="tw:flex tw:items-center tw:gap-2.5 tw:pl-[22px] tw:text-label">
        <TaskKey task={task} />
        <PriorityMark priority={task.priority} size={11} />
        {project && (
          <span className="tw:flex tw:min-w-0 tw:items-center tw:gap-1.5 tw:text-mid">
            <ProjectDot color={project.color} size={7} />
            <span className="tw:truncate">{project.displayName}</span>
          </span>
        )}
        <TaskSignals task={task} className="tw:ml-auto" />
      </div>

      {task.labels.length > 0 && (
        <ul className="tw:flex tw:flex-wrap tw:gap-1 tw:pl-[22px]">
          {task.labels.map((label) => (
            <li key={label} className="tw:rounded-full tw:border tw:border-line tw:px-1.5 tw:text-badge tw:leading-[15px] tw:text-mid">
              {label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
