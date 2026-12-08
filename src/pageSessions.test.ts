import { describe, expect, it } from "vitest";
import type { ProjectLayout } from "./store";
import type { CanvasNode } from "./canvas";
import { canvasSessionIds, entryFocus, workspaceSessionIds } from "./pageSessions";

const layout = (groups: ProjectLayout["groups"]): ProjectLayout => ({
  groups,
  activeGroupId: groups[0]?.id ?? null,
  weights: groups.map(() => 1 / groups.length),
});

const node = (ref: string, projectId = "p"): CanvasNode => ({ ref, projectId, x: 0, y: 0 });

describe("workspaceSessionIds", () => {
  it("is empty for an undefined layout", () => {
    expect(workspaceSessionIds(undefined)).toEqual([]);
  });

  it("includes a borrowed session tab", () => {
    const l = layout([
      {
        id: "g1",
        activeRef: "s1",
        tabs: [
          { kind: "session", ref: "s1" },
          { kind: "session", ref: "x9", projectId: "other" },
        ],
      },
    ]);
    expect(workspaceSessionIds(l)).toEqual(["s1", "x9"]);
  });

  it("leaves out file tabs", () => {
    const l = layout([
      {
        id: "g1",
        activeRef: "/repo/a.ts",
        tabs: [
          { kind: "file", ref: "/repo/a.ts" },
          { kind: "session", ref: "s1" },
        ],
      },
    ]);
    expect(workspaceSessionIds(l)).toEqual(["s1"]);
  });

  it("lists a session held by two groups once", () => {
    const l = layout([
      { id: "g1", activeRef: "s1", tabs: [{ kind: "session", ref: "s1" }] },
      {
        id: "g2",
        activeRef: "s1",
        tabs: [
          { kind: "session", ref: "s1" },
          { kind: "session", ref: "s2" },
        ],
      },
    ]);
    expect(workspaceSessionIds(l)).toEqual(["s1", "s2"]);
  });

  it("orders by id, not by tab order", () => {
    const l = layout([
      {
        id: "g1",
        activeRef: "c",
        tabs: [
          { kind: "session", ref: "c" },
          { kind: "session", ref: "a" },
        ],
      },
      { id: "g2", activeRef: "b", tabs: [{ kind: "session", ref: "b" }] },
    ]);
    expect(workspaceSessionIds(l)).toEqual(["a", "b", "c"]);
  });
});

describe("canvasSessionIds", () => {
  it("is empty for no nodes", () => {
    expect(canvasSessionIds([])).toEqual([]);
  });

  it("gives each node's session once, sorted by id, across projects", () => {
    expect(canvasSessionIds([node("s3", "p"), node("s1", "q"), node("s3", "p"), node("s2")])).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
  });
});

describe("entryFocus", () => {
  it("does nothing with no session in the route", () => {
    expect(entryFocus({ routeSessionId: undefined, activeSessionId: "a", showable: false })).toBe("none");
    expect(entryFocus({ routeSessionId: undefined, activeSessionId: null, showable: true })).toBe("none");
  });
  it("does nothing when the route names the session already active", () => {
    // Every panes route carries the active session: arriving must not touch it.
    expect(entryFocus({ routeSessionId: "a", activeSessionId: "a", showable: true })).toBe("none");
  });
  it("focuses a different session this layout can show", () => {
    expect(entryFocus({ routeSessionId: "b", activeSessionId: "a", showable: true })).toBe("focus");
    expect(entryFocus({ routeSessionId: "b", activeSessionId: null, showable: true })).toBe("focus");
  });
  it("ignores a different session this layout cannot show", () => {
    expect(entryFocus({ routeSessionId: "gone", activeSessionId: "a", showable: false })).toBe("none");
  });
});
