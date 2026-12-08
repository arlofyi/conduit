import { YOU, type Project, type StreamEvent, type Task } from "@rooms/shared";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { createConversationBus } from "../chat/conversationBus";
import type { Turn } from "../chat/leadTurns";
import { SessionNotStartedError } from "../conduit/startSession";
import type { AppContext } from "../http/context";
import { HttpError } from "../http/errors";
import { taskRoutes } from "../http/routes/tasks";
import { openMemoryDb, type Db } from "../store/db";
import { ensureDirectChats, listDirectChats } from "../store/directChats";
import { hireAgent } from "../store/hiredAgents";
import { listRecentMessages } from "../store/messages";
import { createProduct } from "../store/products";
import { getProject, syncProjects } from "../store/projects";
import { createWork, WorkRefused, type Work } from "./work";

let db: Db;
let work: Work;
let signals: string[];
let turns: Turn[];
let busy: boolean;
let sessions: Array<{ task: Task; project: Project; brief: string }>;
let cto: Project;

const repo = (id: string, name: string) => ({
  id,
  name,
  path: `/${id}`,
  color: "#c4906c",
  activity: { projectId: id, status: "idle" as const, sessions: [] },
  sessions: [],
});

beforeEach(() => {
  db = openMemoryDb();
  syncProjects(db, [repo("p1", "arlo"), repo("p2", "lavvo")]);
  cto = hireAgent(db, "CTO", "Decide.").agent;
  ensureDirectChats(db);

  const bus = createConversationBus();
  signals = [];
  bus.subscribe((event: StreamEvent) => void (!("conversationId" in event) && signals.push(event.type)));

  turns = [];
  busy = false;
  sessions = [];

  work = createWork({
    db,
    bus,
    turns: { run: async (turn) => void turns.push(turn), isBusy: () => busy },
    startTaskSession: async (task, project, brief) => {
      if (task.title === "Conduit is closed") throw new SessionNotStartedError("Conduit is not running.");
      sessions.push({ task, project, brief });
      return task.title === "Hosted here" ? "ses_1" : null;
    },
  });
});

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof WorkRefused) return error.message;
    throw error;
  }
  return "(nothing was refused)";
};

describe("making a task", () => {
  it("starts it in To do at normal priority, with nobody on it, and says the tasks changed", () => {
    const task = work.create({ title: "  Fix login  " }, YOU);

    expect(task).toMatchObject({ number: 1, title: "Fix login", status: "todo", priority: "normal", assignee: null, createdBy: YOU });
    expect(signals).toEqual(["tasks.changed"]);
  });

  it("keeps labels as typed, once each", () => {
    const task = work.create({ title: "Fix login", labels: [" Bug ", "bug", "", "auth"] }, YOU);
    expect(task.labels).toEqual(["Bug", "auth"]);
  });

  it("turns away a title that is blank, a due date that is not a day, and an owner that is a service", () => {
    db.prepare("INSERT INTO projects (id, kind, handle, display_name, repo_path, color, position) VALUES ('c1', 'connector', 'sentry', 'Sentry', '', '#fff', 9)").run();

    expect(refusal(() => work.create({ title: "   " }, YOU))).toContain("needs a title");
    expect(refusal(() => work.create({ title: "Fix", dueOn: "tomorrow" }, YOU))).toContain("YYYY-MM-DD");
    expect(refusal(() => work.create({ title: "Fix", assignee: "c1" }, YOU))).toContain("one of your agents");
    expect(refusal(() => work.create({ title: "Fix", projectId: cto.id }, YOU))).toContain("not a project or a product");
    expect(work.list()).toEqual([]);
  });

  it("puts a subtask on its parent's project, and refuses a subtask of a subtask", () => {
    const parent = work.create({ title: "Release", projectId: "p1" }, YOU);
    const sub = work.create({ title: "Tag it", parentId: parent.id }, YOU);

    expect(sub).toMatchObject({ parentId: parent.id, projectId: "p1" });
    expect(refusal(() => work.create({ title: "Deeper", parentId: sub.id }, YOU))).toContain("cannot have subtasks of its own");
  });
});

describe("changing a task", () => {
  it("records the change under whoever made it", () => {
    const task = work.create({ title: "Fix login" }, YOU);
    work.update(task.id, { status: "review", assignee: cto.id }, cto.id);

    expect(work.get(task.id).events.slice(1)).toMatchObject([
      { kind: "status", to: "review", actor: cto.id },
      { kind: "assignee", to: cto.id, actor: cto.id },
    ]);
  });

  it("will not let a task wait on itself, on a task that is not there, or on one that waits on it", () => {
    const first = work.create({ title: "First" }, YOU);
    const second = work.create({ title: "Second" }, YOU);
    work.update(second.id, { blockedBy: [first.id] }, YOU);

    expect(refusal(() => work.update(first.id, { blockedBy: [first.id] }, YOU))).toContain("cannot block itself");
    expect(refusal(() => work.update(first.id, { blockedBy: ["task_gone"] }, YOU))).toContain("does not exist");
    expect(refusal(() => work.update(first.id, { blockedBy: [second.id] }, YOU))).toContain("wait on each other");
  });

  it("says so when the task is not there", () => {
    expect(refusal(() => work.update("task_gone", { status: "done" }, YOU))).toBe("That task was not found.");
  });
});

describe("finding a task by its key", () => {
  it("takes the key however it is written", () => {
    const task = work.create({ title: "Fix login" }, YOU);

    for (const key of ["T-1", "t-1", "t1", "#1", " 1 "]) expect(work.byKey(key).id).toBe(task.id);
    expect(refusal(() => work.byKey("T-9"))).toContain("T-9 was not found");
  });
});

describe("comments", () => {
  it("are kept in the task's history and counted on its card", () => {
    const task = work.create({ title: "Fix login" }, YOU);
    work.comment(task.id, "  Reproduced on Safari.  ", cto.id);

    expect(work.get(task.id).events.at(-1)).toMatchObject({ kind: "comment", body: "Reproduced on Safari.", actor: cto.id });
    expect(work.get(task.id).task.comments).toBe(1);
    expect(refusal(() => work.comment(task.id, "  ", YOU))).toContain("needs some words");
  });
});

describe("handing a task to an agent", () => {
  const roomOf = (agent: Project) => listDirectChats(db).find((chat) => chat.projectId === agent.id)!;

  it("wakes the agent in its own room with the task in words, and leaves a line there", () => {
    const task = work.create({ title: "Pick a queue", body: "Kafka or SQS.", assignee: cto.id, priority: "high" }, YOU);

    work.handOff(task.id);

    const room = roomOf(cto);
    expect(turns).toMatchObject([{ conversationId: room.id, project: { id: cto.id }, reason: "task_assigned" }]);
    expect(listRecentMessages(db, room.id, 20)).toMatchObject([
      { authorKind: "system", systemKind: "task_handed", body: "You handed T-1 to CTO: Pick a queue" },
    ]);

    const { systemPrompt, prompt } = turns[0]!.prompts({ kind: "hired", notes: "", instructions: "Decide.", projects: "", services: "" }, []);
    expect(systemPrompt).toContain("handed you a task");
    expect(prompt).toContain("T-1: Pick a queue");
    expect(prompt).toContain("Priority: High");
    expect(prompt).toContain("Kafka or SQS.");
  });

  it("lists a project's room that was not in the sidebar, so the reply can be found", () => {
    const arlo = getProject(db, "p1")!;
    const task = work.create({ title: "Fix login", assignee: arlo.id }, YOU);
    expect(roomOf(arlo).addedAt).toBeNull();

    work.handOff(task.id);

    expect(roomOf(arlo).addedAt).not.toBeNull();
  });

  it("needs an agent to hand it to, and waits for one that is mid-reply", () => {
    const mine = work.create({ title: "Mine", assignee: YOU }, YOU);
    const theirs = work.create({ title: "Theirs", assignee: cto.id }, YOU);
    busy = true;

    expect(refusal(() => work.handOff(mine.id))).toContain("one of your agents first");
    expect(refusal(() => work.handOff(theirs.id))).toContain("in the middle of a reply");
    expect(turns).toEqual([]);
  });
});

describe("starting a session on a task", () => {
  it("briefs the session with the task, moves the task to In progress and records it", async () => {
    const task = work.create({ title: "Fix login", body: "Safari only.", projectId: "p1" }, YOU);
    work.create({ title: "Add a test", parentId: task.id }, YOU);

    const started = await work.startSession(task.id, YOU);

    expect(started).toMatchObject({ status: "doing", sessionId: null });
    expect(sessions).toMatchObject([{ project: { id: "p1" } }]);
    expect(sessions[0]!.brief).toContain("T-1: Fix login");
    expect(sessions[0]!.brief).toContain("- T-2 (To do) Add a test");
    expect(work.get(task.id).events.map((event) => event.kind)).toEqual(["created", "status", "session"]);
  });

  it("keeps the session's id when whatever hosts it gives one, and leaves a task in review where it is", async () => {
    const task = work.create({ title: "Hosted here", projectId: "p1", status: "review" }, YOU);

    expect(await work.startSession(task.id, YOU)).toMatchObject({ status: "review", sessionId: "ses_1" });
  });

  it("needs a project with a repo, and says why when the session could not start", async () => {
    const product = createProduct(db, "Arlo", "arlo-product", ["p1"]);
    const loose = work.create({ title: "No project" }, YOU);
    const wide = work.create({ title: "Whole product", projectId: product.id }, YOU);
    const closed = work.create({ title: "Conduit is closed", projectId: "p1" }, YOU);

    await expect(work.startSession(loose.id, YOU)).rejects.toThrow("Put the task on a project first");
    await expect(work.startSession(wide.id, YOU)).rejects.toThrow("Put the task on a project first");
    await expect(work.startSession(closed.id, YOU)).rejects.toThrow("Conduit is not running.");
    expect(work.get(closed.id).task.status).toBe("todo");
  });
});

describe("the routes", () => {
  const api = () => {
    const app = new Hono();
    app.route("/", taskRoutes({ work } as AppContext));
    // The app's own handler, as in http/server.ts: what the task routes do not answer themselves lands here.
    app.onError((error, c) => (error instanceof HttpError ? c.json(error.toBody(), error.status) : c.json({}, 500)));
    return app;
  };

  const send = (method: string, path: string, body?: unknown) =>
    api().request(`/api${path}`, { method, body: body ? JSON.stringify(body) : undefined });

  it("make, change, comment on and delete a task as you", async () => {
    const made = await send("POST", "/tasks", { title: "Fix login", priority: "urgent" });
    const { task } = (await made.json()) as { task: Task };
    expect(made.status).toBe(201);
    expect(task).toMatchObject({ title: "Fix login", priority: "urgent", createdBy: YOU });

    expect((await send("PATCH", `/tasks/${task.id}`, { status: "doing" })).status).toBe(200);
    expect((await send("POST", `/tasks/${task.id}/comments`, { body: "On it." })).status).toBe(201);

    const detail = (await (await send("GET", `/tasks/${task.id}`)).json()) as { events: Array<{ kind: string; actor: string }> };
    expect(detail.events.map((event) => `${event.actor} ${event.kind}`)).toEqual(["you created", "you status", "you comment"]);

    expect((await send("DELETE", `/tasks/${task.id}`)).status).toBe(204);
    expect(((await (await send("GET", "/tasks")).json()) as { tasks: Task[] }).tasks).toEqual([]);
  });

  it("answer a refusal with its reason and the right status", async () => {
    const blank = await send("POST", "/tasks", { title: " " });
    expect(blank.status).toBe(400);
    expect(await blank.json()).toMatchObject({ error: { code: "invalid_request", message: "A task needs a title." } });

    expect((await send("PATCH", "/tasks/task_gone", { status: "done" })).status).toBe(404);
    expect((await send("POST", "/tasks", { title: 12 })).status).toBe(400);

    const { task } = (await (await send("POST", "/tasks", { title: "Theirs", assignee: cto.id })).json()) as { task: Task };
    busy = true;
    expect((await send("POST", `/tasks/${task.id}/hand-off`)).status).toBe(409);
  });
});
