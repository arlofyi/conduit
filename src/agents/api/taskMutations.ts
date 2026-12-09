import {
  isClosed,
  workRoutes,
  type CommentOnTaskRequest,
  type AttachSessionRequest,
  type CreateTaskRequest,
  type TaskBriefResponse,
  type TaskRef,
  type TaskDetailResponse,
  type TaskEventResponse,
  type TaskResponse,
  type TasksResponse,
  type UpdateTaskRequest,
} from "@rooms/shared";
import { useMemo } from "react";
import { useSWRConfig, type ScopedMutator } from "swr";
import { getJson, sendJson } from "./client";

/**
 * Everything the app asks the sidecar to change about tasks.
 *
 * A change shows on screen at once and is undone if the sidecar refuses it:
 * a card you drop must not jump back and then forward again while the
 * request is in the air. The sidecar's own word arrives afterwards, on the
 * "tasks.changed" signal, and replaces the guess.
 */

export interface TaskActions {
  create: (request: CreateTaskRequest) => Promise<TaskRef>;
  update: (taskId: string, patch: UpdateTaskRequest) => Promise<void>;
  remove: (taskId: string) => Promise<void>;
  comment: (taskId: string, body: string) => Promise<void>;
  /** Tells the agent the task is with to pick it up. It answers in its own room. */
  handOff: (taskId: string) => Promise<void>;
  // Not Rooms' startSession (POST /tasks/:id/session): that asks Conduit through its CLI and
  // learns no session id. Here the window starts the session itself, so it asks for the
  // brief, and afterwards says which session it started (features/work/WorkProvider.tsx).
  /** What a session started on the task is called and told, and the project it runs in. */
  sessionBrief: (taskId: string) => Promise<TaskBriefResponse>;
  /** Ties the task to the session Conduit started for it. */
  attachSession: (taskId: string, sessionId: string) => Promise<void>;
}

export function useTaskActions(): TaskActions {
  const { mutate } = useSWRConfig();

  return useMemo<TaskActions>(
    () => ({
      async create(request) {
        const { task } = await sendJson<TaskResponse>("POST", workRoutes.tasks(), request);
        editTasks(mutate, (tasks) => [...tasks.filter((existing) => existing.id !== task.id), task]);
        if (task.parentId) void mutate(workRoutes.task(task.parentId));
        return task;
      },

      async update(taskId, patch) {
        const apply = <T extends TaskRef>(task: T): T => (task.id === taskId ? applyPatch(task, patch) : task);

        const saving = sendJson<TaskResponse>("PATCH", workRoutes.task(taskId), patch);

        // The open panel shows the same task, and its subtasks are tasks too.
        void mutate<TaskDetailResponse>(
          (key) => typeof key === "string" && key.startsWith(`${workRoutes.tasks()}/`),
          (detail) => detail && { ...detail, task: apply(detail.task), subtasks: detail.subtasks.map(apply) },
          { revalidate: false },
        );

        await mutate<TasksResponse>(
          workRoutes.tasks(),
          async (current) => {
            const { task } = await saving;
            return current && { tasks: current.tasks.map((existing) => (existing.id === task.id ? task : existing)) };
          },
          {
            optimisticData: (current) => ({ tasks: (current?.tasks ?? []).map(apply) }),
            rollbackOnError: true,
            revalidate: false,
          },
        ).finally(() => mutate(workRoutes.task(taskId)));
      },

      async remove(taskId) {
        await mutate<TasksResponse>(
          workRoutes.tasks(),
          async (current) => {
            await sendJson<void>("DELETE", workRoutes.task(taskId));
            return current && { tasks: without(current.tasks, taskId) };
          },
          {
            optimisticData: (current) => ({ tasks: without(current?.tasks ?? [], taskId) }),
            rollbackOnError: true,
            revalidate: false,
          },
        );
      },

      async comment(taskId, body) {
        const request: CommentOnTaskRequest = { body };
        const { event } = await sendJson<TaskEventResponse>("POST", workRoutes.taskComments(taskId), request);

        void mutate<TaskDetailResponse>(
          workRoutes.task(taskId),
          (detail) => detail && { ...detail, events: [...detail.events.filter((known) => known.id !== event.id), event] },
          { revalidate: false },
        );
        editTasks(mutate, (tasks) =>
          tasks.map((task) => (task.id === taskId ? { ...task, comments: task.comments + 1 } : task)),
        );
      },

      async handOff(taskId) {
        await sendJson<unknown>("POST", workRoutes.taskHandOff(taskId));
        void mutate(workRoutes.task(taskId));
      },

      sessionBrief: (taskId) => getJson<TaskBriefResponse>(workRoutes.taskBrief(taskId)),

      async attachSession(taskId, sessionId) {
        const request: AttachSessionRequest = { sessionId };
        await sendJson<unknown>("POST", workRoutes.taskAttachSession(taskId), request);
        void mutate(workRoutes.tasks());
        void mutate(workRoutes.task(taskId));
      },
    }),
    [mutate],
  );
}

function editTasks(mutate: ScopedMutator, edit: (tasks: TaskRef[]) => TaskRef[]): void {
  void mutate<TasksResponse>(workRoutes.tasks(), (current) => current && { tasks: edit(current.tasks) }, {
    revalidate: false,
  });
}

/** A task and its subtasks, which the sidecar removes with it. */
const without = (tasks: TaskRef[], taskId: string) =>
  tasks.filter((task) => task.id !== taskId && task.parentId !== taskId);

/** The task as it will read once a change is saved, so the screen does not wait for the answer. */
function applyPatch<T extends TaskRef>(task: T, patch: UpdateTaskRequest): T {
  const next = { ...task, ...patch } as T;

  if (patch.status && isClosed(patch.status) !== isClosed(task.status)) {
    next.closedAt = isClosed(patch.status) ? new Date().toISOString() : null;
  }
  return next;
}
