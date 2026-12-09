/**
 * Work: the tracker you and your agents share. A task is one piece of work
 * with a state, an owner and a history. You make tasks, and so do agents:
 * a lead breaks a request into tasks, hands one to a session, and moves it
 * along as the session reports back.
 */

import { API_PREFIX } from "./api";

// ---- States ----

/** In the order a task moves through them. The last two are closed. */
export const TASK_STATUSES = ["backlog", "todo", "doing", "review", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  doing: "In progress",
  review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

export const isClosed = (status: TaskStatus) => status === "done" || status === "cancelled";

/** Most pressing first. */
export const TASK_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  urgent: "Urgent",
  high: "High",
  normal: "Normal",
  low: "Low",
};

// ---- Who ----

/**
 * Who did something, or who a task is with: you, or one of your agents by
 * its participant id. Agents and you share one field so a list can be
 * grouped by owner without caring which kind the owner is.
 */
export type TaskActor = string;
export const YOU: TaskActor = "you";

// ---- The records ----

export interface Task {
  id: string;
  /** Counts up from 1 and never changes. Shown and typed as T-12. */
  number: number;
  title: string;
  /** Markdown. What done looks like, and anything the owner needs to know. */
  body: string;
  status: TaskStatus;
  priority: TaskPriority;
  /** The project or product it is about. Null for work that belongs to none. */
  projectId: string | null;
  /** Who it is with. Null while nobody has it. */
  assignee: TaskActor | null;
  /** Set on a subtask. Subtasks do not nest further. */
  parentId: string | null;
  labels: string[];
  /** A calendar day, YYYY-MM-DD. */
  dueOn: string | null;
  /** Where it sits among the tasks in the same state. Smaller is higher. */
  rank: number;
  /** The session working on it, once one was started for it. */
  sessionId: string | null;
  /** The tasks that must close before this one can move. */
  blockedBy: string[];
  createdBy: TaskActor;
  createdAt: string;
  updatedAt: string;
  /** When it was last moved to done or cancelled. Null while open. */
  closedAt: string | null;
  /** Counted for the card, so a list never loads every task's history. */
  subtasks: { done: number; total: number };
  comments: number;
}

export const taskKey = (task: Pick<Task, "number">) => `T-${task.number}`;

/** What one entry in a task's history records. A comment is an entry like any other. */
export type TaskEventKind =
  | "created"
  | "comment"
  | "title"
  | "body"
  | "status"
  | "priority"
  | "assignee"
  | "project"
  | "labels"
  | "due"
  | "blocked"
  | "session";

export interface TaskEvent {
  id: string;
  taskId: string;
  actor: TaskActor;
  kind: TaskEventKind;
  /** What it was and what it became, as stored values. Both null for a comment. */
  from: string | null;
  to: string | null;
  /** A comment's words, in Markdown. Null for every other kind. */
  body: string | null;
  at: string;
}

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_BODY_MAX_LENGTH = 20_000;
export const TASK_COMMENT_MAX_LENGTH = 8_000;
export const TASK_LABEL_MAX_LENGTH = 24;
export const TASK_LABELS_MAX = 8;

// ---- Routes ----

export const workRoutes = {
  tasks: () => `${API_PREFIX}/tasks`,
  task: (taskId: string) => `${API_PREFIX}/tasks/${taskId}`,
  taskComments: (taskId: string) => `${API_PREFIX}/tasks/${taskId}/comments`,
  /** Tells the agent a task is with to pick it up now. It answers in its own room. */
  taskHandOff: (taskId: string) => `${API_PREFIX}/tasks/${taskId}/hand-off`,
  /** Starts a session on the task's project, with the task as its brief. */
  taskSession: (taskId: string) => `${API_PREFIX}/tasks/${taskId}/session`,
  /** Inside Conduit only. What a session started on the task is called and told. */
  taskBrief: (taskId: string) => `${API_PREFIX}/tasks/${taskId}/brief`,
  /** Inside Conduit only. Ties the task to a session Conduit's window started for it. */
  taskAttachSession: (taskId: string) => `${API_PREFIX}/tasks/${taskId}/attach-session`,
  /** Inside Conduit only. A session finished its turn: the task it works on is ready to look at. */
  sessionFinished: () => `${API_PREFIX}/tasks/session-finished`,
} as const;

/** What Conduit's window starts a task's session with. */
export interface TaskBriefResponse {
  /** The session's name: the task's key and title. */
  name: string;
  /** The first message the session is given. */
  brief: string;
  /** The project the session runs in. Conduit's own id for it. */
  projectId: string;
}

export interface AttachSessionRequest {
  /** Conduit's id for the session. */
  sessionId: string;
}

export interface SessionFinishedRequest {
  sessionId: string;
}

/** A task without its description, which is what a board, a list or a search needs of it. */
export type TaskRef = Omit<Task, "body">;

export interface TasksResponse {
  /** Every task, open and closed, in no particular order. The app arranges them. */
  tasks: TaskRef[];
}

export interface TaskResponse {
  task: Task;
}

export interface TaskDetailResponse {
  task: Task;
  subtasks: Task[];
  /** Oldest first. */
  events: TaskEvent[];
}

export interface CreateTaskRequest {
  title: string;
  body?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  projectId?: string | null;
  assignee?: TaskActor | null;
  parentId?: string | null;
  labels?: string[];
  dueOn?: string | null;
}

/** Send only what changes. `labels` and `blockedBy` each replace the whole list. */
export type UpdateTaskRequest = Partial<Omit<CreateTaskRequest, "parentId">> & {
  rank?: number;
  blockedBy?: string[];
};

export interface CommentOnTaskRequest {
  body: string;
}

export interface TaskEventResponse {
  event: TaskEvent;
}
