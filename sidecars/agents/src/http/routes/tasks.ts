import {
  API_PREFIX,
  TASK_PRIORITIES,
  TASK_STATUSES,
  YOU,
  type AttachSessionRequest,
  type CommentOnTaskRequest,
  type CreateTaskRequest,
  type SessionFinishedRequest,
  type TaskBriefResponse,
  type TaskDetailResponse,
  type TaskEventResponse,
  type TaskResponse,
  type TasksResponse,
  type UpdateTaskRequest,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { WorkRefused } from "../../work/work";
import type { AppContext } from "../context";
import { HttpError, invalid } from "../errors";

// Only the shape of a request is checked here. What a task may say is decided in work/work.ts,
// so that an agent's tool and the app are held to the same rules.
const fields = {
  title: z.string(),
  body: z.string(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  projectId: z.string().nullable(),
  assignee: z.string().nullable(),
  labels: z.array(z.string()),
  dueOn: z.string().nullable(),
};

const createBody = z.object({
  ...fields,
  parentId: z.string().nullable(),
})
  .partial()
  .required({ title: true }) satisfies z.ZodType<CreateTaskRequest>;

const updateBody = z
  .object({ ...fields, rank: z.number().finite(), blockedBy: z.array(z.string()) })
  .partial() satisfies z.ZodType<UpdateTaskRequest>;

const commentBody = z.object({ body: z.string() }) satisfies z.ZodType<CommentOnTaskRequest>;

// A session is named by Conduit's own id for it, which is short and has no spaces.
const sessionId = z.string().regex(/^[\w.:-]{1,128}$/);
const attachBody = z.object({ sessionId }) satisfies z.ZodType<AttachSessionRequest>;
const finishedBody = z.object({ sessionId }) satisfies z.ZodType<SessionFinishedRequest>;

async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw invalid("That is not a task as the tracker expects one.");
  return parsed.data;
}

// Written out, as in every route file, so the router knows the name of the parameter. They match workRoutes.
const TASKS = `${API_PREFIX}/tasks`;
const TASK = `${API_PREFIX}/tasks/:taskId`;

const REFUSED_AS = { invalid: "invalid_request", missing: "not_found", conflict: "conflict" } as const;

/**
 * The tracker, for the app. Everything done through these routes is done by
 * you, and is recorded in a task's history as yours.
 *
 *   GET    /tasks                every task
 *   POST   /tasks                make one
 *   GET    /tasks/:id            one task, its subtasks and its history
 *   PATCH  /tasks/:id            change it
 *   DELETE /tasks/:id            delete it, with its subtasks
 *   POST   /tasks/:id/comments   comment on it
 *   POST   /tasks/:id/hand-off   have the agent it is with take it on now
 *   POST   /tasks/:id/session    start a session on it
 *
 * Inside Conduit only (config.ts `embedded`). There the window starts the session with
 * Conduit's own action, which knows the session's id, and then says which one it was:
 *
 *   GET    /tasks/:id/brief            what that session is called and told
 *   POST   /tasks/:id/attach-session   tie the task to the session Conduit started
 *   POST   /tasks/session-finished     a session finished its turn (Rooms' watcher is off there)
 */
export function taskRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { work } = ctx;

  // A refusal from the tracker is answered here. Anything else goes on to the app's own handler.
  app.onError((error, c) => {
    if (!(error instanceof WorkRefused)) throw error;

    const refusal = new HttpError(REFUSED_AS[error.why], error.message);
    return c.json(refusal.toBody(), refusal.status);
  });

  app.get(TASKS, (c) => c.json<TasksResponse>({ tasks: work.refs() }));

  app.post(TASKS, async (c) => {
    const task = work.create(await parseBody(c.req.raw, createBody), YOU);
    return c.json<TaskResponse>({ task }, 201);
  });

  app.get(TASK, (c) => c.json<TaskDetailResponse>(work.get(c.req.param("taskId"))));

  app.patch(TASK, async (c) => {
    const task = work.update(c.req.param("taskId"), await parseBody(c.req.raw, updateBody), YOU);
    return c.json<TaskResponse>({ task });
  });

  app.delete(TASK, (c) => {
    work.remove(c.req.param("taskId"));
    return c.body(null, 204);
  });

  app.post(`${TASK}/comments`, async (c) => {
    const { body } = await parseBody(c.req.raw, commentBody);
    return c.json<TaskEventResponse>({ event: work.comment(c.req.param("taskId"), body, YOU) }, 201);
  });

  // Answers as soon as the agent has been woken. Its reply arrives in its room.
  app.post(`${TASK}/hand-off`, (c) =>
    c.json<TaskResponse>({ task: work.handOff(c.req.param("taskId")) }, 202),
  );

  app.post(`${TASK}/session`, async (c) =>
    c.json<TaskResponse>({ task: await work.startSession(c.req.param("taskId"), YOU) }),
  );

  if (ctx.config.embedded) {
    app.get(`${TASK}/brief`, (c) => {
      const { name, brief, project } = work.sessionBriefOf(c.req.param("taskId"));
      return c.json<TaskBriefResponse>({ name, brief, projectId: project.id });
    });

    app.post(`${TASK}/attach-session`, async (c) => {
      const { sessionId: started } = await parseBody(c.req.raw, attachBody);
      return c.json<TaskResponse>({ task: work.attachSession(c.req.param("taskId"), started, YOU) });
    });

    // Not under :taskId: the window knows the session, and only the tracker knows whose it is.
    app.post(`${TASKS}/session-finished`, async (c) => {
      const { sessionId: finished } = await parseBody(c.req.raw, finishedBody);
      work.sessionFinished(finished);
      return c.body(null, 204);
    });
  }

  return app;
}
