import {
  isClosed,
  newId,
  type Task,
  type TaskActor,
  type TaskEvent,
  type TaskEventKind,
  type TaskPriority,
  type TaskRef,
  type TaskStatus,
} from "@rooms/shared";
import { transaction, type Db } from "./db";

/**
 * Tasks, their history and what blocks what (packages/shared/src/work.ts).
 *
 * This file stores what it is given. Whether a title is too long or an
 * assignee exists is decided one level up, in work/work.ts.
 */

interface TaskRow {
  number: number;
  id: string;
  title: string;
  body: string;
  status: TaskStatus;
  priority: TaskPriority;
  project_id: string | null;
  assignee: string | null;
  parent_id: string | null;
  labels: string;
  due_on: string | null;
  rank: number;
  session_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  subtasks_total: number;
  subtasks_done: number;
  comments: number;
  blocked_by: string;
}

// The counts a card shows are worked out here, so a list never loads every task's history.
// A cancelled subtask is not counted either way: it is no longer part of the work.
const COUNTS = `
    (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id AND s.status <> 'cancelled') AS subtasks_total,
    (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id AND s.status = 'done') AS subtasks_done,
    (SELECT COUNT(*) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'comment') AS comments,
    (SELECT json_group_array(b.blocked_by) FROM task_blockers b WHERE b.task_id = t.id) AS blocked_by`;

const SELECT_TASKS = `SELECT t.*, ${COUNTS} FROM tasks t`;

// Every column but the description, which is the bulk of a task and which no list shows.
const SELECT_TASK_REFS = `
  SELECT t.number, t.id, t.title, t.status, t.priority, t.project_id, t.assignee, t.parent_id, t.labels,
         t.due_on, t.rank, t.session_id, t.created_by, t.created_at, t.updated_at, t.closed_at, ${COUNTS}
  FROM tasks t`;

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    number: row.number,
    title: row.title,
    body: row.body,
    status: row.status,
    priority: row.priority,
    projectId: row.project_id,
    assignee: row.assignee,
    parentId: row.parent_id,
    labels: JSON.parse(row.labels) as string[],
    dueOn: row.due_on,
    rank: row.rank,
    sessionId: row.session_id,
    blockedBy: (JSON.parse(row.blocked_by) as string[]).sort(),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    subtasks: { done: row.subtasks_done, total: row.subtasks_total },
    comments: row.comments,
  };
}

// ---- Reading ----

export function listTasks(db: Db): Task[] {
  const rows = db.prepare(`${SELECT_TASKS} ORDER BY t.number`).all() as unknown as TaskRow[];
  return rows.map(toTask);
}

/** Every task without its description, for the board and the list. */
export function listTaskRefs(db: Db): TaskRef[] {
  const rows = db.prepare(`${SELECT_TASK_REFS} ORDER BY t.number`).all() as unknown as Array<Omit<TaskRow, "body">>;
  return rows.map((row) => {
    const { body: _none, ...ref } = toTask({ ...row, body: "" });
    return ref;
  });
}

/** The task a session was started for, if it was started for one. */
export function getTaskBySession(db: Db, sessionId: string): Task | null {
  const row = db.prepare(`${SELECT_TASKS} WHERE t.session_id = ?`).get(sessionId) as TaskRow | undefined;
  return row ? toTask(row) : null;
}

export function getTask(db: Db, id: string): Task | null {
  const row = db.prepare(`${SELECT_TASKS} WHERE t.id = ?`).get(id) as TaskRow | undefined;
  return row ? toTask(row) : null;
}

/** A task by the number in its key: 12 for T-12. */
export function getTaskByNumber(db: Db, number: number): Task | null {
  const row = db.prepare(`${SELECT_TASKS} WHERE t.number = ?`).get(number) as TaskRow | undefined;
  return row ? toTask(row) : null;
}

export function listSubtasks(db: Db, parentId: string): Task[] {
  const rows = db.prepare(`${SELECT_TASKS} WHERE t.parent_id = ? ORDER BY t.number`).all(parentId) as unknown as TaskRow[];
  return rows.map(toTask);
}

// ---- Writing ----

export type NewTask = Pick<
  Task,
  "title" | "body" | "status" | "priority" | "projectId" | "assignee" | "parentId" | "labels" | "dueOn"
>;

export function insertTask(db: Db, task: NewTask, actor: TaskActor): Task {
  const id = newId("task");
  const now = new Date().toISOString();

  transaction(db, () => {
    db.prepare(
      `INSERT INTO tasks
         (id, title, body, status, priority, project_id, assignee, parent_id, labels, due_on,
          rank, created_by, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      task.title,
      task.body,
      task.status,
      task.priority,
      task.projectId,
      task.assignee,
      task.parentId,
      JSON.stringify(task.labels),
      task.dueOn,
      bottomOf(db, task.status),
      actor,
      now,
      now,
      isClosed(task.status) ? now : null,
    );

    addTaskEvent(db, { taskId: id, actor, kind: "created" });
  });

  return getTask(db, id)!;
}

/** A rank below every task in this state, so a task that arrives goes to the bottom of its column. */
function bottomOf(db: Db, status: TaskStatus): number {
  const { bottom } = db.prepare("SELECT COALESCE(MAX(rank), 0) + 1 AS bottom FROM tasks WHERE status = ?").get(status) as {
    bottom: number;
  };
  return bottom;
}

/** What can change on a task. Anything left out stays as it is. */
export type TaskChanges = Partial<
  Pick<
    Task,
    "title" | "body" | "status" | "priority" | "projectId" | "assignee" | "labels" | "dueOn" | "rank" | "blockedBy" | "sessionId"
  >
>;

/**
 * The fields whose changes go into a task's history, and how each is written
 * there. The rank is left out: dragging a card up a column is not history.
 * The session is recorded by whoever started it, since a session started in
 * Conduit has no id to compare.
 */
const RECORDED: ReadonlyArray<{ kind: TaskEventKind; read: (task: Task) => string | null }> = [
  { kind: "title", read: (task) => task.title },
  { kind: "status", read: (task) => task.status },
  { kind: "priority", read: (task) => task.priority },
  { kind: "assignee", read: (task) => task.assignee },
  { kind: "project", read: (task) => task.projectId },
  { kind: "labels", read: (task) => task.labels.join(", ") || null },
  { kind: "due", read: (task) => task.dueOn },
  { kind: "blocked", read: (task) => task.blockedBy.join(",") || null },
];

/** Applies changes to a task that exists, and writes one history entry for each field that really changed. */
export function updateTask(db: Db, id: string, changes: TaskChanges, actor: TaskActor): Task {
  return transaction(db, () => {
    const before = getTask(db, id)!;
    const now = new Date().toISOString();
    const next = { ...before, ...withoutUndefined(changes) };

    if (next.status !== before.status) {
      // Moved to another column without being placed in it: it goes to the bottom.
      if (changes.rank === undefined) next.rank = bottomOf(db, next.status);
      next.closedAt = isClosed(next.status) ? now : null;
    }

    db.prepare(
      `UPDATE tasks
          SET title = ?, body = ?, status = ?, priority = ?, project_id = ?, assignee = ?, labels = ?,
              due_on = ?, rank = ?, session_id = ?, updated_at = ?, closed_at = ?
        WHERE id = ?`,
    ).run(
      next.title,
      next.body,
      next.status,
      next.priority,
      next.projectId,
      next.assignee,
      JSON.stringify(next.labels),
      next.dueOn,
      next.rank,
      next.sessionId,
      now,
      next.closedAt,
      id,
    );

    if (changes.blockedBy) setBlockers(db, id, changes.blockedBy);

    const after = getTask(db, id)!;
    for (const { kind, read } of RECORDED) {
      const from = read(before);
      const to = read(after);
      if (from !== to) addTaskEvent(db, { taskId: id, actor, kind, from, to });
    }
    // A body can be pages long, so the history says that it changed and not what it was.
    if (after.body !== before.body) addTaskEvent(db, { taskId: id, actor, kind: "body" });

    return after;
  });
}

function withoutUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

function setBlockers(db: Db, taskId: string, blockedBy: readonly string[]): void {
  db.prepare("DELETE FROM task_blockers WHERE task_id = ?").run(taskId);

  const insert = db.prepare("INSERT INTO task_blockers (task_id, blocked_by) VALUES (?, ?)");
  for (const blocker of new Set(blockedBy)) insert.run(taskId, blocker);
}

/** Deletes a task with its subtasks, its history and every blocker row that names it. The schema cascades. */
export function deleteTask(db: Db, id: string): void {
  db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
}

// ---- History ----

export interface NewTaskEvent {
  taskId: string;
  actor: TaskActor;
  kind: TaskEventKind;
  from?: string | null;
  to?: string | null;
  /** A comment's words. */
  body?: string;
}

/** Adds one entry to a task's history. A comment also counts as the task having been touched. */
export function addTaskEvent(db: Db, event: NewTaskEvent): TaskEvent {
  const entry: TaskEvent = {
    id: newId("taskEvent"),
    taskId: event.taskId,
    actor: event.actor,
    kind: event.kind,
    from: event.from ?? null,
    to: event.to ?? null,
    body: event.body ?? null,
    at: new Date().toISOString(),
  };

  db.prepare(
    "INSERT INTO task_events (id, task_id, actor, kind, from_value, to_value, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(entry.id, entry.taskId, entry.actor, entry.kind, entry.from, entry.to, entry.body, entry.at);

  if (entry.kind === "comment") db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(entry.at, entry.taskId);
  return entry;
}

interface TaskEventRow {
  id: string;
  task_id: string;
  actor: string;
  kind: TaskEventKind;
  from_value: string | null;
  to_value: string | null;
  body: string | null;
  at: string;
}

/** A task's history, oldest first. */
export function listTaskEvents(db: Db, taskId: string): TaskEvent[] {
  const rows = db.prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY id").all(taskId) as unknown as TaskEventRow[];

  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    actor: row.actor,
    kind: row.kind,
    from: row.from_value,
    to: row.to_value,
    body: row.body,
    at: row.at,
  }));
}
