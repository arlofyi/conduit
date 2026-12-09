import {
  isClosed,
  TASK_PRIORITIES,
  TASK_STATUSES,
  YOU,
  type TaskRef,
  type TaskPriority,
  type TaskStatus,
  type UpdateTaskRequest,
} from "@rooms/shared";

/**
 * How the tasks are put on screen: which ones, in which groups, in what
 * order. Nothing here knows about React, so all of it is tested directly.
 */

export const GROUPINGS = ["status", "project", "owner", "priority"] as const;
export type GroupBy = (typeof GROUPINGS)[number];

export const SORTINGS = ["manual", "priority", "due", "updated"] as const;
export type SortBy = (typeof SORTINGS)[number];

/** The group a task with no project, or no owner, falls in. */
export const NO_GROUP = "none";

export interface TaskFilter {
  text: string;
  projects: string[];
  owners: string[];
  priorities: TaskPriority[];
  labels: string[];
  /** Only what is with you. */
  withMe: boolean;
  /** Only what is with an agent. */
  agentsOnly: boolean;
  /** Also show what is done or cancelled. On a status board, Done always has its column. */
  closed: boolean;
}

export const NO_FILTER: TaskFilter = {
  text: "",
  projects: [],
  owners: [],
  priorities: [],
  labels: [],
  withMe: false,
  agentsOnly: false,
  closed: false,
};

/** How many separate things a filter narrows by, for the count on its button. */
export function countFilters(filter: TaskFilter): number {
  return (
    filter.projects.length +
    filter.owners.length +
    filter.priorities.length +
    filter.labels.length +
    Number(filter.withMe) +
    Number(filter.agentsOnly) +
    Number(filter.closed)
  );
}

const includesOrAll = <T>(wanted: readonly T[], value: T | null) =>
  wanted.length === 0 || (value !== null && wanted.includes(value));

/** True when a task passes everything in the filter except the question of closed tasks. */
export function matchesFilter(task: TaskRef, filter: TaskFilter): boolean {
  if (filter.withMe && task.assignee !== YOU) return false;
  if (filter.agentsOnly && (task.assignee === null || task.assignee === YOU)) return false;
  if (!includesOrAll(filter.projects, task.projectId)) return false;
  if (!includesOrAll(filter.owners, task.assignee)) return false;
  if (!includesOrAll(filter.priorities, task.priority)) return false;
  if (filter.labels.length > 0 && !filter.labels.some((label) => task.labels.includes(label))) return false;

  const needle = filter.text.trim().toLowerCase();
  if (!needle) return true;

  return (
    task.title.toLowerCase().includes(needle) ||
    `t-${task.number}`.startsWith(needle) ||
    task.labels.some((label) => label.toLowerCase().includes(needle))
  );
}

/**
 * The tasks a view shows. Subtasks live inside their parent, so only whole
 * tasks are listed. Cancelled work stays out of sight until asked for. Done
 * work is kept when grouping by status, where it has a column of its own.
 */
export function visibleTasks(tasks: readonly TaskRef[], filter: TaskFilter, groupBy: GroupBy): TaskRef[] {
  return tasks.filter((task) => {
    if (task.parentId !== null || !matchesFilter(task, filter)) return false;
    if (filter.closed) return true;
    return groupBy === "status" ? task.status !== "cancelled" : !isClosed(task.status);
  });
}

export interface TaskGroup {
  /** A status, a priority, a project id, an owner, or NO_GROUP. */
  key: string;
  tasks: TaskRef[];
}

export function groupKeyOf(task: TaskRef, groupBy: GroupBy): string {
  switch (groupBy) {
    case "status":
      return task.status;
    case "priority":
      return task.priority;
    case "project":
      return task.projectId ?? NO_GROUP;
    case "owner":
      return task.assignee ?? NO_GROUP;
  }
}

/** What to change on a task so that it belongs to a group: what dropping a card in a column does. */
export function patchForGroup(groupBy: GroupBy, key: string): UpdateTaskRequest {
  switch (groupBy) {
    case "status":
      return { status: key as TaskStatus };
    case "priority":
      return { priority: key as TaskPriority };
    case "project":
      return { projectId: key === NO_GROUP ? null : key };
    case "owner":
      return { assignee: key === NO_GROUP ? null : key };
  }
}

/**
 * The groups in the order they are drawn. States and priorities always show
 * all of theirs, empty or not, so a board keeps its shape. Projects and
 * owners show only the ones in use, in the order given, with "none" last.
 */
export function groupTasks(
  tasks: readonly TaskRef[],
  groupBy: GroupBy,
  sortBy: SortBy,
  order: { projects: readonly string[]; owners: readonly string[]; showCancelled: boolean },
): TaskGroup[] {
  const byKey = new Map<string, TaskRef[]>();
  for (const task of tasks) {
    const key = groupKeyOf(task, groupBy);
    byKey.set(key, [...(byKey.get(key) ?? []), task]);
  }

  const fixed = fixedKeys(groupBy, order.showCancelled);
  const keys = fixed ?? inUse(byKey, groupBy === "project" ? order.projects : order.owners);

  return keys.map((key) => ({ key, tasks: sortTasks(byKey.get(key) ?? [], sortBy) }));
}

function fixedKeys(groupBy: GroupBy, showCancelled: boolean): string[] | null {
  if (groupBy === "priority") return [...TASK_PRIORITIES];
  if (groupBy === "status") return TASK_STATUSES.filter((status) => showCancelled || status !== "cancelled");
  return null;
}

function inUse(byKey: Map<string, TaskRef[]>, order: readonly string[]): string[] {
  const known = order.filter((key) => byKey.has(key));
  const strangers = [...byKey.keys()].filter((key) => key !== NO_GROUP && !order.includes(key));
  return [...known, ...strangers, ...(byKey.has(NO_GROUP) ? [NO_GROUP] : [])];
}

const PRIORITY_ORDER = new Map(TASK_PRIORITIES.map((priority, index) => [priority, index]));

/** Far enough ahead that a task with no due date sorts after every one that has one. */
const NO_DUE = "9999";

export function sortTasks(tasks: readonly TaskRef[], sortBy: SortBy): TaskRef[] {
  const byRank = (a: TaskRef, b: TaskRef) => a.rank - b.rank || a.number - b.number;

  const compare: Record<SortBy, (a: TaskRef, b: TaskRef) => number> = {
    manual: byRank,
    priority: (a, b) => PRIORITY_ORDER.get(a.priority)! - PRIORITY_ORDER.get(b.priority)! || byRank(a, b),
    due: (a, b) => (a.dueOn ?? NO_DUE).localeCompare(b.dueOn ?? NO_DUE) || byRank(a, b),
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  };

  return [...tasks].sort(compare[sortBy]);
}

/** The gap left between two ranks when there is no neighbour on one side. */
const RANK_STEP = 1024;

/**
 * A rank that sorts between two neighbours. Either may be missing: the top
 * of a column has nothing above, the bottom nothing below.
 */
export function rankBetween(above: number | undefined, below: number | undefined): number {
  if (above !== undefined && below !== undefined) return (above + below) / 2;
  if (above !== undefined) return above + RANK_STEP;
  if (below !== undefined) return below - RANK_STEP;
  return 0;
}

/** The rank for a task landing at `index` among `others`, which do not include it. */
export function rankAt(others: readonly Pick<TaskRef, "rank">[], index: number): number {
  return rankBetween(others[index - 1]?.rank, others[index]?.rank);
}

/** Open tasks that are with you, subtasks included: the number on the sidebar. */
export function countWithYou(tasks: readonly TaskRef[]): number {
  return tasks.filter((task) => task.assignee === YOU && !isClosed(task.status)).length;
}

/** Every label in use, most used first, for the label picker. */
export function labelsInUse(tasks: readonly TaskRef[]): string[] {
  const uses = new Map<string, number>();
  for (const label of tasks.flatMap((task) => task.labels)) uses.set(label, (uses.get(label) ?? 0) + 1);
  return [...uses.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label]) => label);
}
