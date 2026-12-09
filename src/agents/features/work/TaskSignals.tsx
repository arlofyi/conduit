import { isClosed, SESSION_STATUS_LABEL, type SessionStatus, type TaskRef } from "@rooms/shared";
import { BlockedIcon, CalendarIcon, CommentIcon, SubtasksIcon } from "@agents/components/RoomsIcons";
import { Pulse } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { readDue, toDay, type DueTone } from "./days";
import { useWork } from "./useWork";

const DUE_TONE: Record<DueTone, string> = { late: "tw:text-bad", soon: "tw:text-warn", plain: "tw:text-mid" };

/** A due date as a card shows it: a day in words, colored by how close it is. */
export function DueMark({ task }: { task: Pick<TaskRef, "dueOn" | "status"> }) {
  if (!task.dueOn) return null;
  const { label, tone } = readDue(task.dueOn, toDay(new Date()), isClosed(task.status));

  return (
    <span className={cn("tw:flex tw:shrink-0 tw:items-center tw:gap-1", DUE_TONE[tone])} title={`Due ${task.dueOn}`}>
      <CalendarIcon size={11} />
      {label}
    </span>
  );
}

/** A number that rolls into place when it changes. */
export function Count({ value }: { value: number | string }) {
  return (
    <span key={value} className="tw:inline-block tw:animate-tick tw:tabular-nums">
      {value}
    </span>
  );
}

const SESSION_TONE: Partial<Record<SessionStatus, string>> = { working: "tw:text-accent", needs_you: "tw:text-warn", done: "tw:text-good" };

/**
 * What the session working on a task is doing right now, in the sidebar's words. Nothing
 * for a task with no session, a quiet one, or one this window may not name (host.ts).
 */
export function SessionMark({ task }: { task: Pick<TaskRef, "sessionId"> }) {
  const session = useWork().sessionOf(task.sessionId);
  if (session?.kind !== "known") return null;

  const tone = SESSION_TONE[session.status];
  if (!tone) return null;

  return (
    <span className={cn("tw:flex tw:shrink-0 tw:items-center tw:gap-1.5", tone)} title={`Session "${session.name}"`}>
      {session.status === "working" ? <Pulse className="tw:size-1.5" /> : <span aria-hidden className="tw:size-1.5 tw:rounded-full tw:bg-current" />}
      session {SESSION_STATUS_LABEL[session.status]}
    </span>
  );
}

/**
 * Everything a task says about itself beyond its title, in one line: when it
 * is due, how far its subtasks are, whether anyone has commented, whether it
 * is blocked, and what its session is doing. Each part appears only when it
 * has something to say, so a plain task stays a plain card.
 */
export function TaskSignals({ task, className }: { task: TaskRef; className?: string }) {
  const { taskOf } = useWork();
  const blockers = task.blockedBy.map(taskOf).filter((blocker) => blocker && !isClosed(blocker.status));

  return (
    <span className={cn("tw:flex tw:min-w-0 tw:items-center tw:gap-2.5 tw:text-label tw:text-mid", className)}>
      <DueMark task={task} />

      {task.subtasks.total > 0 && (
        <span
          className={cn("tw:flex tw:shrink-0 tw:items-center tw:gap-1", task.subtasks.done === task.subtasks.total && "tw:text-good")}
          title={`${task.subtasks.done} of ${task.subtasks.total} subtasks done`}
        >
          <SubtasksIcon size={11} />
          <Count value={`${task.subtasks.done}/${task.subtasks.total}`} />
        </span>
      )}

      {task.comments > 0 && (
        <span className="tw:flex tw:shrink-0 tw:items-center tw:gap-1" title={`${task.comments} comments`}>
          <CommentIcon size={11} />
          <Count value={task.comments} />
        </span>
      )}

      {blockers.length > 0 && (
        <span
          className="tw:flex tw:shrink-0 tw:items-center tw:gap-1 tw:text-bad"
          title={`Blocked by ${blockers.map((blocker) => `T-${blocker!.number}`).join(", ")}`}
        >
          <BlockedIcon size={11} />
          blocked
        </span>
      )}

      <SessionMark task={task} />
    </span>
  );
}
