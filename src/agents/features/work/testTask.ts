import type { TaskRef } from "@rooms/shared";

let counter = 0;

/** A task for tests, with only the fields a test cares about spelled out. */
export function testTask(fields: Partial<TaskRef> = {}): TaskRef {
  counter += 1;

  return {
    id: `task_${counter}`,
    number: counter,
    title: `Task ${counter}`,
    status: "todo",
    priority: "normal",
    projectId: null,
    assignee: null,
    parentId: null,
    labels: [],
    dueOn: null,
    rank: counter,
    sessionId: null,
    blockedBy: [],
    createdBy: "you",
    createdAt: "2026-11-22T10:00:00.000Z",
    updatedAt: "2026-11-22T10:00:00.000Z",
    closedAt: null,
    subtasks: { done: 0, total: 0 },
    comments: 0,
    ...fields,
  };
}
