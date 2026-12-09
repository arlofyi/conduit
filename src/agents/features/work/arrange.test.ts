import { YOU } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import {
  countWithYou,
  groupTasks,
  labelsInUse,
  matchesFilter,
  NO_FILTER,
  NO_GROUP,
  patchForGroup,
  rankAt,
  rankBetween,
  sortTasks,
  visibleTasks,
} from "./arrange";
import { testTask } from "./testTask";

const titles = (tasks: { title: string }[]) => tasks.map((task) => task.title);
const order = { projects: ["arlo", "orbit"], owners: [YOU, "cto"], showCancelled: false };

describe("matchesFilter", () => {
  const task = testTask({ title: "Fix login redirect", number: 12, assignee: "cto", projectId: "arlo", labels: ["auth"] });

  it("passes everything when nothing is asked for", () => {
    expect(matchesFilter(task, NO_FILTER)).toBe(true);
  });

  it("finds a task by its title, its key or a label", () => {
    expect(matchesFilter(task, { ...NO_FILTER, text: "LOGIN" })).toBe(true);
    expect(matchesFilter(task, { ...NO_FILTER, text: "t-12" })).toBe(true);
    expect(matchesFilter(task, { ...NO_FILTER, text: "aut" })).toBe(true);
    expect(matchesFilter(task, { ...NO_FILTER, text: "billing" })).toBe(false);
  });

  it("tells your work from an agent's", () => {
    expect(matchesFilter(task, { ...NO_FILTER, withMe: true })).toBe(false);
    expect(matchesFilter(task, { ...NO_FILTER, agentsOnly: true })).toBe(true);
    expect(matchesFilter(testTask({ assignee: null }), { ...NO_FILTER, agentsOnly: true })).toBe(false);
  });

  it("needs every kind of filter to pass, and any one value within a kind", () => {
    expect(matchesFilter(task, { ...NO_FILTER, projects: ["arlo", "orbit"], owners: ["cto"] })).toBe(true);
    expect(matchesFilter(task, { ...NO_FILTER, projects: ["orbit"], owners: ["cto"] })).toBe(false);
    expect(matchesFilter(task, { ...NO_FILTER, labels: ["auth", "ui"] })).toBe(true);
  });
});

describe("visibleTasks", () => {
  const open = testTask({ title: "open" });
  const done = testTask({ title: "done", status: "done" });
  const cancelled = testTask({ title: "cancelled", status: "cancelled" });
  const child = testTask({ title: "child", parentId: open.id });
  const all = [open, done, cancelled, child];

  it("keeps done work on a status board and leaves subtasks to their parent", () => {
    expect(titles(visibleTasks(all, NO_FILTER, "status"))).toEqual(["open", "done"]);
  });

  it("shows only open work under any other grouping", () => {
    expect(titles(visibleTasks(all, NO_FILTER, "owner"))).toEqual(["open"]);
  });

  it("shows closed work when asked", () => {
    expect(titles(visibleTasks(all, { ...NO_FILTER, closed: true }, "owner"))).toEqual(["open", "done", "cancelled"]);
  });
});

describe("groupTasks", () => {
  it("always draws every open state, in order, even when empty", () => {
    const groups = groupTasks([testTask({ status: "doing" })], "status", "manual", order);
    expect(groups.map((group) => group.key)).toEqual(["backlog", "todo", "doing", "review", "done"]);
    expect(groups.map((group) => group.tasks.length)).toEqual([0, 0, 1, 0, 0]);
  });

  it("draws only the projects in use, in the given order, with unfiled work last", () => {
    const tasks = [testTask({ projectId: null }), testTask({ projectId: "orbit" }), testTask({ projectId: "arlo" })];
    expect(groupTasks(tasks, "project", "manual", order).map((group) => group.key)).toEqual(["arlo", "orbit", NO_GROUP]);
  });

  it("keeps an owner it was not told about, such as an agent that was dismissed", () => {
    const groups = groupTasks([testTask({ assignee: "gone" }), testTask({ assignee: YOU })], "owner", "manual", order);
    expect(groups.map((group) => group.key)).toEqual([YOU, "gone"]);
  });
});

describe("patchForGroup", () => {
  it("turns a column into the change that puts a task in it", () => {
    expect(patchForGroup("status", "review")).toEqual({ status: "review" });
    expect(patchForGroup("owner", NO_GROUP)).toEqual({ assignee: null });
    expect(patchForGroup("project", "arlo")).toEqual({ projectId: "arlo" });
  });
});

describe("sortTasks", () => {
  const a = testTask({ title: "a", rank: 3, priority: "low", dueOn: "2026-12-01" });
  const b = testTask({ title: "b", rank: 1, priority: "urgent", dueOn: null });
  const c = testTask({ title: "c", rank: 2, priority: "urgent", dueOn: "2026-11-25" });

  it("orders by hand, by priority and by due date, undated last", () => {
    expect(titles(sortTasks([a, b, c], "manual"))).toEqual(["b", "c", "a"]);
    expect(titles(sortTasks([a, b, c], "priority"))).toEqual(["b", "c", "a"]);
    expect(titles(sortTasks([a, b, c], "due"))).toEqual(["c", "a", "b"]);
  });
});

describe("ranks", () => {
  it("lands between two neighbours, or a step beyond the only one", () => {
    expect(rankBetween(2, 4)).toBe(3);
    expect(rankBetween(2, undefined)).toBe(1026);
    expect(rankBetween(undefined, 2)).toBe(-1022);
    expect(rankBetween(undefined, undefined)).toBe(0);
  });

  it("places a task at an index among the others", () => {
    const others = [{ rank: 10 }, { rank: 20 }];
    expect(rankAt(others, 0)).toBeLessThan(10);
    expect(rankAt(others, 1)).toBe(15);
    expect(rankAt(others, 2)).toBeGreaterThan(20);
  });
});

describe("counts", () => {
  it("counts open work that is with you, subtasks included", () => {
    const tasks = [
      testTask({ assignee: YOU }),
      testTask({ assignee: YOU, parentId: "x" }),
      testTask({ assignee: YOU, status: "done" }),
      testTask({ assignee: "cto" }),
    ];
    expect(countWithYou(tasks)).toBe(2);
  });

  it("lists labels with the most used first", () => {
    const tasks = [testTask({ labels: ["ui"] }), testTask({ labels: ["auth", "ui"] })];
    expect(labelsInUse(tasks)).toEqual(["ui", "auth"]);
  });
});
