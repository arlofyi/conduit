import {
  isClosed,
  taskKey,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  YOU,
  type Task,
  type TaskActor,
  type TaskEvent,
} from "@rooms/shared";

/**
 * Tasks in words, for agents. An agent never sees an id: a task is its key,
 * and a person or an agent is "the person" or a handle.
 */

/** A participant's handle by its id, or null for one that is gone. */
export type HandleOf = (participantId: string) => string | null;

/** Who a task is with, or who did something, as an agent is told it. */
export function actorWord(actor: TaskActor | null, handleOf: HandleOf): string {
  if (actor === null) return "nobody";
  if (actor === YOU) return "the person";

  const handle = handleOf(actor);
  return handle ? `@${handle}` : "someone no longer here";
}

/** Today as a calendar day where this machine is, which is how a due date is meant. */
export function today(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export const isOverdue = (task: Task, day: string = today()) =>
  task.dueOn !== null && !isClosed(task.status) && task.dueOn < day;

/** Orders tasks by how soon they need someone: overdue, then by priority, then by due date. */
export function mostPressingFirst(a: Task, b: Task): number {
  const day = today();
  return (
    Number(isOverdue(b, day)) - Number(isOverdue(a, day)) ||
    TASK_PRIORITIES.indexOf(a.priority) - TASK_PRIORITIES.indexOf(b.priority) ||
    (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999") ||
    a.number - b.number
  );
}

/** One task on one line: "- T-12 (In progress, High, due 2026-11-25) Fix login. With @cto, in @arlo." */
export function taskLine(task: Task, handleOf: HandleOf): string {
  const facts = [
    TASK_STATUS_LABELS[task.status],
    TASK_PRIORITY_LABELS[task.priority],
    task.dueOn && `due ${task.dueOn}${isOverdue(task) ? ", overdue" : ""}`,
  ].filter(Boolean);

  const project = task.projectId ? handleOf(task.projectId) : null;
  const place = project ? `, in @${project}` : "";

  return `- ${taskKey(task)} (${facts.join(", ")}) ${task.title}. With ${actorWord(task.assignee, handleOf)}${place}.`;
}

export interface TaskSheet {
  task: Task;
  subtasks: readonly Task[];
  /** The tasks it waits on. */
  blockers: readonly Task[];
  /** The comments to show, oldest first. Left out, none are. */
  comments?: readonly TaskEvent[];
}

/** A whole task: what an agent reads before working on it, and what a session is briefed with. */
export function taskSheet({ task, subtasks, blockers, comments = [] }: TaskSheet, handleOf: HandleOf): string {
  const project = task.projectId ? handleOf(task.projectId) : null;

  const facts = [
    `State: ${TASK_STATUS_LABELS[task.status]}`,
    `Priority: ${TASK_PRIORITY_LABELS[task.priority]}`,
    `With: ${actorWord(task.assignee, handleOf)}`,
    project && `Project: @${project}`,
    task.dueOn && `Due: ${task.dueOn}${isOverdue(task) ? " (overdue)" : ""}`,
    task.labels.length > 0 && `Labels: ${task.labels.join(", ")}`,
  ].filter(Boolean);

  const short = (other: Task) => `- ${taskKey(other)} (${TASK_STATUS_LABELS[other.status]}) ${other.title}`;

  return [
    `${taskKey(task)}: ${task.title}`,
    `${facts.join(". ")}.`,
    task.body.trim() || "(No description.)",
    blockers.length > 0 && `Blocked by:\n${blockers.map(short).join("\n")}`,
    subtasks.length > 0 && `Subtasks:\n${subtasks.map(short).join("\n")}`,
    comments.length > 0 &&
      `Comments, oldest first:\n${comments.map((comment) => `- ${actorWord(comment.actor, handleOf)}, ${comment.at.slice(0, 10)}: ${comment.body}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
