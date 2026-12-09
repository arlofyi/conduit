import { YOU, type Project } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { leadName, missesProject, myOpenTasks, NO_COLOR, peopleFrom, tasksInProfile, whyNoSession, workGate } from "./conduitWork";
import { testTask } from "./testTask";

const engine = (id: string, kind: Project["kind"], name: string): Project => ({
  id,
  kind,
  handle: name.toLowerCase(),
  displayName: name,
  repoPath: kind === "project" ? `/${id}` : null,
  productId: null,
  color: "#111111",
});

const ENGINE = [engine("p1", "project", "arlo"), engine("p2", "project", "lavvo"), engine("a1", "hired", "CTO"), engine("s1", "connector", "Sentry")];

describe("peopleFrom", () => {
  it("offers you, hired agents and the Lead of each shown project, never a service", () => {
    const people = peopleFrom(ENGINE, [{ id: "p2", name: "Lavvo", color: "#abcdef" }], new Set(["p1"]));

    expect(people.owners.map((person) => person.name)).toEqual(["You", "CTO", "Lavvo Lead"]);
    expect(people.projects.map((project) => project.id)).toEqual(["p2"]);
  });

  it("shows a project under Conduit's name and colour, not the engine's older copy", () => {
    const people = peopleFrom(ENGINE, [{ id: "p1", name: "Arlo renamed", color: "#00ff00" }, { id: "p2", name: "lavvo", color: null }], new Set());

    expect(people.projectOf("p1")).toMatchObject({ displayName: "Arlo renamed", color: "#00ff00", handle: "arlo" });
    expect(people.projectOf("p2")?.color).toBe(NO_COLOR);
    expect(people.personOf("p1").name).toBe(leadName("Arlo renamed"));
  });

  it("keeps Conduit's order, and leaves out a project the engine has not mirrored yet", () => {
    const shown = [{ id: "p2", name: "lavvo", color: null }, { id: "new", name: "fresh", color: null }, { id: "p1", name: "arlo", color: null }];
    const people = peopleFrom(ENGINE, shown, new Set());

    expect(people.projects.map((project) => project.id)).toEqual(["p2", "p1"]);
    expect(missesProject(ENGINE, shown)).toBe(true);
    expect(missesProject(ENGINE, shown.filter((project) => project.id !== "new"))).toBe(false);
  });

  it("names nothing about a project the profile hides", () => {
    const people = peopleFrom(ENGINE, [], new Set(["p1"]));

    expect(people.projectOf("p1")).toBeUndefined();
    expect(people.personOf("p1")).toMatchObject({ name: "A Lead in another profile", handle: null, kind: "gone" });
    expect(people.personOf("nobody").name).toBe("Someone who left");
    expect(people.personOf(YOU).kind).toBe("you");
  });
});

describe("tasksInProfile", () => {
  it("leaves out a task about a hidden project, and its subtasks with it", () => {
    const tasks = [
      testTask({ id: "a", projectId: "p1" }),
      testTask({ id: "a1", parentId: "a", projectId: null }),
      testTask({ id: "b", projectId: "p2" }),
      testTask({ id: "c", projectId: null }),
    ];

    expect(tasksInProfile(tasks, new Set(["p1"])).map((task) => task.id)).toEqual(["b", "c"]);
    expect(tasksInProfile(tasks, new Set()).map((task) => task.id)).toEqual(["a", "a1", "b", "c"]);
  });
});

describe("myOpenTasks", () => {
  it("lists what is with you and open: overdue first, then due, then by priority", () => {
    const tasks = [
      testTask({ id: "low", number: 1, assignee: YOU, priority: "low" }),
      testTask({ id: "urgent", number: 2, assignee: YOU, priority: "urgent" }),
      testTask({ id: "due", number: 3, assignee: YOU, dueOn: "2026-12-12" }),
      testTask({ id: "sooner", number: 4, assignee: YOU, dueOn: "2026-12-10" }),
      testTask({ id: "late", number: 5, assignee: YOU, dueOn: "2026-12-01", priority: "low" }),
      testTask({ id: "done", number: 6, assignee: YOU, status: "done" }),
      testTask({ id: "cancelled", number: 7, assignee: YOU, status: "cancelled" }),
      testTask({ id: "theirs", number: 8, assignee: "a1" }),
      testTask({ id: "nobody", number: 9, assignee: null }),
    ];

    expect(myOpenTasks(tasks, "2026-12-09").map((task) => task.id)).toEqual(["late", "sooner", "due", "urgent", "low"]);
  });

  it("is empty for no tasks", () => {
    expect(myOpenTasks([], "2026-12-09")).toEqual([]);
  });
});

describe("workGate", () => {
  it("says agents are off before anything else, whatever was read before", () => {
    expect(workGate({ enabled: false, hasTasks: true, error: null })).toEqual({ show: "off" });
    expect(workGate({ enabled: false, hasTasks: false, error: "Agents are switched off." })).toEqual({ show: "off" });
  });

  it("shows the tasks it has, even when a later read failed", () => {
    expect(workGate({ enabled: true, hasTasks: true, error: "gone" })).toEqual({ show: "work" });
  });

  it("gives the reason when the first read failed, and only loads while there is none", () => {
    expect(workGate({ enabled: true, hasTasks: false, error: "This build has no agents engine." })).toEqual({
      show: "failed",
      message: "This build has no agents engine.",
    });
    expect(workGate({ enabled: true, hasTasks: false, error: null })).toEqual({ show: "loading" });
  });
});

describe("whyNoSession", () => {
  const projectOf = (id: string) => [engine("p1", "project", "arlo"), engine("prod", "product", "Suite")].find((project) => project.id === id);

  it("allows a session only for a task on a project", () => {
    expect(whyNoSession({ projectId: "p1" }, projectOf)).toBeNull();
    expect(whyNoSession({ projectId: null }, projectOf)).toContain("Put the task on a project first");
    expect(whyNoSession({ projectId: "prod" }, projectOf)).toContain("not on a product");
    expect(whyNoSession({ projectId: "gone" }, projectOf)).toContain("no longer in Conduit");
  });
});
