import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute, resolveRoute, sameRoute, type Exists, type Route } from "./routes";

const HOME: Route = { name: "home" };

const table: Array<[string, Route]> = [
  ["/", { name: "home" }],
  ["/project/p1", { name: "project", projectId: "p1", mode: "panes" }],
  ["/project/p1/s/s1", { name: "project", projectId: "p1", mode: "panes", sessionId: "s1" }],
  ["/project/p1/board", { name: "project", projectId: "p1", mode: "board" }],
  ["/project/p1/continuity", { name: "project", projectId: "p1", mode: "continuity" }],
  ["/canvas", { name: "canvas" }],
  ["/rooms/c1", { name: "room", chatId: "c1" }],
  ["/now", { name: "now" }],
  ["/work", { name: "work" }],
  ["/work/t/task_1", { name: "work", taskId: "task_1" }],
  ["/docs", { name: "docs" }],
  ["/agents/a1", { name: "agent", agentId: "a1" }],
  ["/lead/p1", { name: "lead", projectId: "p1" }],
  ["/plugin/linear/issues", { name: "plugin", pluginId: "linear", viewId: "issues" }],
];

describe("parse/format", () => {
  it.each(table)("round-trips %s", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
    expect(formatRoute(route)).toBe(path);
    expect(parseRoute(formatRoute(route))).toEqual(route);
  });

  it.each([
    "", "/", "/nope", "/project/", "/project", "/project//board", "/rooms/", "/rooms",
    "/now/", "/now/x", "/project/a/s", "/project/a/s/", "/project/a/s/b/extra",
    "/project/a/other", "/project/a/board/x", "/project/%E0%A4%A/board", "/rooms/%",
    "/work/", "/work/t", "/work/t/", "/work/x/task_1", "/work/t/task_1/extra", "/work/t/%",
    "project/a", "/agents", "/agents/", "/agents/a/b", "/agent/a", "/lead", "/lead/",
    "/lead/p/x", "/agents/%", "/lead/%E0%A4%A",
    "/plugin", "/plugin/linear", "/plugin/linear/issues/extra", "/plugin//issues", "/plugin/li near/x",
  ])("parses %j to home", (p) => {
    expect(parseRoute(p)).toEqual(HOME);
  });

  it("treats a reserved word in id position as an id", () => {
    expect(parseRoute("/project/board")).toEqual({ name: "project", projectId: "board", mode: "panes" });
    expect(parseRoute("/project/s/s/s")).toEqual({ name: "project", projectId: "s", mode: "panes", sessionId: "s" });
  });

  it("round-trips awkward ids", () => {
    for (const id of ["a/b", "50%", "a b", "héllo-日本", "?#&=", "..", "%2F"]) {
      const r: Route = { name: "project", projectId: id, mode: "panes", sessionId: id + "x" };
      expect(parseRoute(formatRoute(r))).toEqual(r);
      expect(parseRoute(formatRoute({ name: "room", chatId: id }))).toEqual({ name: "room", chatId: id });
    }
    expect(formatRoute({ name: "room", chatId: "a/b" })).not.toContain("a/b");
    for (const id of ["a/b", "50%", "a b", "héllo-日本", "?#&=", "..", "%2F", "agents", "lead"]) {
      expect(parseRoute(formatRoute({ name: "agent", agentId: id }))).toEqual({ name: "agent", agentId: id });
      expect(parseRoute(formatRoute({ name: "lead", projectId: id }))).toEqual({ name: "lead", projectId: id });
    }
    expect(formatRoute({ name: "agent", agentId: "a/b" })).toBe("/agents/a%2Fb");
    expect(formatRoute({ name: "lead", projectId: "a/b" })).toBe("/lead/a%2Fb");
  });

  it("never throws on junk", () => {
    for (const p of ["%", "/%", "/project/%ZZ", "\u0000", "//", "///"]) {
      expect(() => parseRoute(p)).not.toThrow();
    }
  });

  it("ignores sessionId outside panes when formatting", () => {
    expect(formatRoute({ name: "project", projectId: "p", mode: "board", sessionId: "s" })).toBe("/project/p/board");
    expect(formatRoute({ name: "project", projectId: "p", mode: "continuity", sessionId: "s" })).toBe("/project/p/continuity");
  });
});

describe("sameRoute", () => {
  it("compares structurally", () => {
    expect(sameRoute({ name: "home" }, { name: "home" })).toBe(true);
    expect(sameRoute({ name: "now" }, { name: "work" })).toBe(false);
    // The open task is part of where you are: opening one is a new place to go back from.
    expect(sameRoute({ name: "work" }, { name: "work" })).toBe(true);
    expect(sameRoute({ name: "work" }, { name: "work", taskId: "t1" })).toBe(false);
    expect(sameRoute({ name: "work", taskId: "t1" }, { name: "work", taskId: "t1" })).toBe(true);
    expect(sameRoute({ name: "work", taskId: "t1" }, { name: "work", taskId: "t2" })).toBe(false);
    expect(sameRoute(
      { name: "project", projectId: "a", mode: "panes" },
      { name: "project", projectId: "a", mode: "panes", sessionId: undefined })).toBe(true);
    expect(sameRoute(
      { name: "project", projectId: "a", mode: "panes", sessionId: "s" },
      { name: "project", projectId: "a", mode: "panes" })).toBe(false);
    expect(sameRoute(
      { name: "project", projectId: "a", mode: "panes" },
      { name: "project", projectId: "a", mode: "board" })).toBe(false);
    expect(sameRoute({ name: "room", chatId: "a" }, { name: "room", chatId: "b" })).toBe(false);
    expect(sameRoute({ name: "agent", agentId: "a" }, { name: "agent", agentId: "a" })).toBe(true);
    expect(sameRoute({ name: "agent", agentId: "a" }, { name: "agent", agentId: "b" })).toBe(false);
    expect(sameRoute({ name: "lead", projectId: "p" }, { name: "lead", projectId: "p" })).toBe(true);
    expect(sameRoute({ name: "lead", projectId: "p" }, { name: "lead", projectId: "q" })).toBe(false);
    expect(sameRoute({ name: "lead", projectId: "p" }, { name: "project", projectId: "p", mode: "panes" })).toBe(false);
    expect(sameRoute({ name: "agent", agentId: "p" }, { name: "lead", projectId: "p" })).toBe(false);
  });
});

describe("resolveRoute", () => {
  const e: Exists = {
    project: (id) => id === "p",
    session: (p, id) => p === "p" && id === "s",
    room: (id) => id === "r",
    boardEnabled: true, continuityEnabled: true, canvasEnabled: true, agentsEnabled: true,
    pluginPage: () => false,
  };

  it("returns the same object when nothing changes", () => {
    for (const r of [
      HOME, { name: "now" }, { name: "docs" },
      { name: "canvas" }, { name: "room", chatId: "r" },
      { name: "project", projectId: "p", mode: "panes" },
      { name: "project", projectId: "p", mode: "panes", sessionId: "s" },
      { name: "project", projectId: "p", mode: "board" },
      { name: "project", projectId: "p", mode: "continuity" },
      { name: "agent", agentId: "any-id" }, { name: "lead", projectId: "p" },
    ] as Route[]) {
      expect(resolveRoute(r, e)).toBe(r);
    }
  });

  it("missing project goes home", () => {
    expect(resolveRoute({ name: "project", projectId: "x", mode: "board" }, e)).toEqual(HOME);
  });
  it("missing session drops the session", () => {
    expect(resolveRoute({ name: "project", projectId: "p", mode: "panes", sessionId: "nope" }, e))
      .toEqual({ name: "project", projectId: "p", mode: "panes" });
  });
  it("missing room goes home", () => {
    expect(resolveRoute({ name: "room", chatId: "x" }, e)).toEqual(HOME);
  });
  it("disabled board or continuity falls back to panes", () => {
    expect(resolveRoute({ name: "project", projectId: "p", mode: "board" }, { ...e, boardEnabled: false }))
      .toEqual({ name: "project", projectId: "p", mode: "panes" });
    expect(resolveRoute({ name: "project", projectId: "p", mode: "continuity" }, { ...e, continuityEnabled: false }))
      .toEqual({ name: "project", projectId: "p", mode: "panes" });
  });
  it("disabled canvas goes home", () => {
    expect(resolveRoute({ name: "canvas" }, { ...e, canvasEnabled: false })).toEqual(HOME);
  });
  it("a Lead of a missing project goes home", () => {
    expect(resolveRoute({ name: "lead", projectId: "x" }, e)).toEqual(HOME);
  });
  it("agents switched off: an agent's chat and a Lead go home", () => {
    const off = { ...e, agentsEnabled: false };
    expect(resolveRoute({ name: "agent", agentId: "a" }, off)).toEqual(HOME);
    expect(resolveRoute({ name: "lead", projectId: "p" }, off)).toEqual(HOME);
  });
  it("an agent id is not checked: the page handles an unknown one", () => {
    const r: Route = { name: "agent", agentId: "never-heard-of-it" };
    expect(resolveRoute(r, e)).toBe(r);
  });
  it("a plugin page resolves only while its plugin has registered it", () => {
    const r = { name: "plugin", pluginId: "a", viewId: "x" } as const;
    expect(resolveRoute(r, { ...e, pluginPage: () => true })).toEqual(r);
    expect(resolveRoute(r, { ...e, pluginPage: () => false })).toEqual(HOME);
  });
  it("sameRoute compares both ids", () => {
    const a = { name: "plugin", pluginId: "a", viewId: "x" } as const;
    expect(sameRoute(a, { ...a })).toBe(true);
    expect(sameRoute(a, { ...a, viewId: "y" })).toBe(false);
  });
});
