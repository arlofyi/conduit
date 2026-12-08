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
  ["/docs", { name: "docs" }],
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
    "project/a",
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
  });
});

describe("resolveRoute", () => {
  const e: Exists = {
    project: (id) => id === "p",
    session: (p, id) => p === "p" && id === "s",
    room: (id) => id === "r",
    boardEnabled: true, continuityEnabled: true, canvasEnabled: true,
  };

  it("returns the same object when nothing changes", () => {
    for (const r of [
      HOME, { name: "now" }, { name: "docs" },
      { name: "canvas" }, { name: "room", chatId: "r" },
      { name: "project", projectId: "p", mode: "panes" },
      { name: "project", projectId: "p", mode: "panes", sessionId: "s" },
      { name: "project", projectId: "p", mode: "board" },
      { name: "project", projectId: "p", mode: "continuity" },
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
});
