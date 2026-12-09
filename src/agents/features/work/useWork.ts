import type { CreateTaskRequest, TaskRef, UpdateTaskRequest } from "@rooms/shared";
import { createContext, use } from "react";
import type { GroupBy, SortBy, TaskFilter } from "./arrange";
import type { TaskSession } from "./host";
import type { People, Person } from "./people";
import type { TaskFocus } from "./taskFocus";

export type WorkLayout = "board" | "list";

/** A property of the focused task that a shortcut can open a picker for. */
export type QuickField = "status" | "priority" | "owner";

export interface Work {
  /** Every task, subtasks included. */
  tasks: TaskRef[];
  taskOf: (id: string) => TaskRef | undefined;
  people: People;
  /** The session a task points at, as Conduit knows it right now. Null for a task with none. */
  sessionOf: (sessionId: string | null) => TaskSession | null;
  /** Shows a session's terminal. */
  openSession: (sessionId: string) => void;
  /** Shows the chat of whoever a task is with: a hired agent's, or a project's Lead's. */
  openChat: (person: Person) => void;

  layout: WorkLayout;
  setLayout: (layout: WorkLayout) => void;
  groupBy: GroupBy;
  setGroupBy: (groupBy: GroupBy) => void;
  sortBy: SortBy;
  setSortBy: (sortBy: SortBy) => void;
  filter: TaskFilter;
  setFilter: (filter: TaskFilter) => void;

  /** The card the keyboard is on. Read it with useIsFocused, so a step redraws two cards and not all of them. */
  focused: TaskFocus;
  focus: (taskId: string | null) => void;
  /** The task that is open in front of the rest. */
  openId: string | null;
  /** `step` moves between tasks without adding to the window's history (J and K). */
  openTask: (taskId: string | null, how?: { step?: boolean }) => void;

  /** Opens the quick-add box. What is passed is already decided: the column it was opened from. */
  startAdding: (preset?: Partial<CreateTaskRequest>) => void;
  /** Opens a picker for one property of a task, from the keyboard. */
  startSetting: (taskId: string, field: QuickField) => void;

  /**
   * What can be done to a task. A failure is shown at the foot of the view instead of
   * being thrown: `create` answers null then, and the two that start work answer false.
   */
  act: {
    create: (request: CreateTaskRequest) => Promise<TaskRef | null>;
    update: (taskId: string, patch: UpdateTaskRequest) => Promise<void>;
    remove: (taskId: string) => Promise<void>;
    comment: (taskId: string, body: string) => Promise<void>;
    /** Tells the agent or the Lead the task is with to take it on now. It answers in its own chat. */
    handOff: (taskId: string) => Promise<boolean>;
    /** Starts a session in the task's project with the task as its brief, and ties the two together. */
    startSession: (taskId: string) => Promise<boolean>;
  };
}

/** In its own file so that a change to the provider during development does not make a second context. */
export const WorkContext = createContext<Work | null>(null);

export function useWork(): Work {
  const work = use(WorkContext);
  if (!work) throw new Error("useWork must be used inside <WorkProvider>.");
  return work;
}
