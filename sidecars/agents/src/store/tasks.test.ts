import { YOU } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDb, type Db } from "./db";
import { syncProjects } from "./projects";
import {
  addTaskEvent,
  deleteTask,
  getTask,
  getTaskByNumber,
  getTaskBySession,
  insertTask,
  listSubtasks,
  listTaskEvents,
  listTaskRefs,
  listTasks,
  updateTask,
  type NewTask,
} from "./tasks";

let db: Db;

const task = (title: string, extra: Partial<NewTask> = {}): NewTask => ({
  title,
  body: "",
  status: "todo",
  priority: "normal",
  projectId: null,
  assignee: null,
  parentId: null,
  labels: [],
  dueOn: null,
  ...extra,
});

const kinds = (taskId: string) => listTaskEvents(db, taskId).map((event) => event.kind);

beforeEach(() => {
  db = openMemoryDb();
  syncProjects(db, [
    { id: "p1", name: "arlo", path: "/p1", color: "#c4906c", activity: { projectId: "p1", status: "idle", sessions: [] }, sessions: [] },
  ]);
});

describe("making a task", () => {
  it("numbers tasks from 1 and records who made each", () => {
    const first = insertTask(db, task("Fix login"), YOU);
    const second = insertTask(db, task("Ship it", { projectId: "p1" }), "p1");

    expect([first.number, second.number]).toEqual([1, 2]);
    expect(second).toMatchObject({ createdBy: "p1", projectId: "p1", closedAt: null, comments: 0 });
    expect(listTaskEvents(db, second.id)).toMatchObject([{ kind: "created", actor: "p1" }]);
  });

  it("never hands a deleted task's number out again", () => {
    insertTask(db, task("One"), YOU);
    const second = insertTask(db, task("Two"), YOU);
    deleteTask(db, second.id);

    expect(insertTask(db, task("Three"), YOU).number).toBe(3);
    expect(getTaskByNumber(db, 2)).toBeNull();
  });

  it("puts a new task at the bottom of its state", () => {
    const first = insertTask(db, task("One"), YOU);
    const second = insertTask(db, task("Two"), YOU);
    const elsewhere = insertTask(db, task("Three", { status: "backlog" }), YOU);

    expect(second.rank).toBeGreaterThan(first.rank);
    expect(elsewhere.rank).toBe(1);
  });
});

describe("changing a task", () => {
  it("writes one history entry for each field that changed, with what it was and what it became", () => {
    const made = insertTask(db, task("Fix login"), YOU);

    updateTask(db, made.id, { status: "doing", priority: "high", assignee: "p1", title: "Fix login" }, "p1");

    expect(listTaskEvents(db, made.id).slice(1)).toMatchObject([
      { kind: "status", from: "todo", to: "doing", actor: "p1" },
      { kind: "priority", from: "normal", to: "high" },
      { kind: "assignee", from: null, to: "p1" },
    ]);
  });

  it("says that a description changed without keeping what it was", () => {
    const made = insertTask(db, task("Fix login"), YOU);
    updateTask(db, made.id, { body: "Steps to reproduce." }, YOU);

    expect(listTaskEvents(db, made.id).at(-1)).toMatchObject({ kind: "body", from: null, to: null });
  });

  it("does not record a card being dragged up its column", () => {
    const made = insertTask(db, task("Fix login"), YOU);
    updateTask(db, made.id, { rank: 0.5 }, YOU);

    expect(getTask(db, made.id)?.rank).toBe(0.5);
    expect(kinds(made.id)).toEqual(["created"]);
  });

  it("sends a task to the bottom of the state it is moved to, unless it was placed", () => {
    insertTask(db, task("Already doing", { status: "doing" }), YOU);
    const moved = insertTask(db, task("Moved"), YOU);
    const placed = insertTask(db, task("Placed"), YOU);

    expect(updateTask(db, moved.id, { status: "doing" }, YOU).rank).toBe(2);
    expect(updateTask(db, placed.id, { status: "doing", rank: 0.5 }, YOU).rank).toBe(0.5);
  });

  it("stamps a task when it closes and clears the stamp when it reopens", () => {
    const made = insertTask(db, task("Fix login"), YOU);

    expect(updateTask(db, made.id, { status: "done" }, YOU).closedAt).not.toBeNull();
    expect(updateTask(db, made.id, { status: "todo" }, YOU).closedAt).toBeNull();
  });

  it("replaces the whole list of what a task waits on", () => {
    const [a, b, c] = ["A", "B", "C"].map((title) => insertTask(db, task(title), YOU));

    updateTask(db, c!.id, { blockedBy: [a!.id, b!.id] }, YOU);
    const after = updateTask(db, c!.id, { blockedBy: [b!.id] }, YOU);

    expect(after.blockedBy).toEqual([b!.id]);
    expect(kinds(c!.id)).toEqual(["created", "blocked", "blocked"]);
  });
});

describe("subtasks and comments", () => {
  it("counts them for the card, leaving cancelled subtasks out", () => {
    const parent = insertTask(db, task("Release"), YOU);
    insertTask(db, task("Write notes", { parentId: parent.id, status: "done" }), YOU);
    insertTask(db, task("Tag it", { parentId: parent.id }), YOU);
    insertTask(db, task("Dropped", { parentId: parent.id, status: "cancelled" }), YOU);
    addTaskEvent(db, { taskId: parent.id, actor: "p1", kind: "comment", body: "Notes are in." });

    expect(getTask(db, parent.id)).toMatchObject({ subtasks: { done: 1, total: 2 }, comments: 1 });
    expect(listSubtasks(db, parent.id).map((sub) => sub.title)).toEqual(["Write notes", "Tag it", "Dropped"]);
  });
});

describe("deleting a task", () => {
  it("takes its subtasks, its history and every blocker row that names it", () => {
    const parent = insertTask(db, task("Release"), YOU);
    const sub = insertTask(db, task("Tag it", { parentId: parent.id }), YOU);
    const waiting = insertTask(db, task("Announce"), YOU);
    updateTask(db, waiting.id, { blockedBy: [parent.id] }, YOU);

    deleteTask(db, parent.id);

    expect(listTasks(db).map((entry) => entry.title)).toEqual(["Announce"]);
    expect(getTask(db, waiting.id)?.blockedBy).toEqual([]);
    expect(listTaskEvents(db, sub.id)).toEqual([]);
  });
});

describe("the list the app draws from", () => {
  it("carries everything a card shows and leaves the description out", () => {
    const parent = insertTask(db, task("Ship it", { body: "A long description." }), YOU);
    insertTask(db, task("A part of it", { parentId: parent.id, status: "done" }), YOU);
    addTaskEvent(db, { taskId: parent.id, actor: YOU, kind: "comment", body: "On it." });

    const [ref] = listTaskRefs(db);

    expect(ref).toMatchObject({ id: parent.id, title: "Ship it", subtasks: { done: 1, total: 1 }, comments: 1 });
    expect(ref).not.toHaveProperty("body");
  });
});

describe("the task a session was started for", () => {
  it("is found by the session, and is nothing for a session started on its own", () => {
    const made = insertTask(db, task("Fix the build"), YOU);
    updateTask(db, made.id, { sessionId: "ses_1" }, YOU);

    expect(getTaskBySession(db, "ses_1")?.id).toBe(made.id);
    expect(getTaskBySession(db, "ses_2")).toBeNull();
  });
});
