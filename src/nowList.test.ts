import { describe, expect, it } from "vitest";
import { needsYouCount, nowGroups, type NowLive, type NowProject } from "./nowList";

const proj = (id: string, ...sessions: (string | [string, true])[]): NowProject => ({
  id,
  name: id.toUpperCase(),
  color: id === "a" ? "#abc" : undefined,
  sessions: sessions.map((s) =>
    typeof s === "string"
      ? { id: s, name: `n-${s}`, agent: "claude" }
      : { id: s[0], name: `n-${s[0]}`, agent: "claude", stopped: true },
  ),
});
const sessionIds = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);

describe("nowGroups", () => {
  it("groups sessions by status in project then session order", () => {
    const projects = [proj("a", "a1", "a2", "a3"), proj("b", "b1", "b2", "b3")];
    const live: NowLive = {
      a1: { status: "running" },
      a2: { status: "needsInput" },
      a3: { status: "idle" },
      b1: { status: "needsInput" },
      b2: { status: "done" },
      b3: { status: "running" },
    };
    const g = nowGroups(projects, live);
    expect(sessionIds(g.needsYou)).toEqual(["a2", "b1"]);
    expect(sessionIds(g.done)).toEqual(["b2"]);
    expect(sessionIds(g.working)).toEqual(["a1", "b3"]);
  });

  it("a stopped session appears nowhere even with a stale running entry", () => {
    const g = nowGroups([proj("a", ["a1", true])], { a1: { status: "running" } });
    expect([...g.needsYou, ...g.done, ...g.working]).toEqual([]);
  });

  it("carries the project and what the session is doing onto the row", () => {
    const g = nowGroups([proj("a", "a1", "a2")], {
      a1: { status: "running", activity: "Reading foo.ts" },
      a2: { status: "needsInput", needsKind: "permission" },
    });
    expect(g.working[0]).toEqual({
      projectId: "a",
      projectName: "A",
      projectColor: "#abc",
      sessionId: "a1",
      sessionName: "n-a1",
      agent: "claude",
      activity: "Reading foo.ts",
      needsKind: undefined,
    });
    expect(g.needsYou[0].needsKind).toBe("permission");
  });

  it("an unset project colour is null", () => {
    expect(nowGroups([proj("b", "b1")], { b1: { status: "done" } }).done[0].projectColor).toBeNull();
  });

  it("empty input gives three empty groups", () => {
    expect(nowGroups([], {})).toEqual({ needsYou: [], done: [], working: [] });
  });
});

describe("needsYouCount", () => {
  it("counts only the projects it is given", () => {
    const a = proj("a", "a1", "a2");
    const b = proj("b", "b1");
    const live: NowLive = {
      a1: { status: "needsInput" },
      a2: { status: "running" },
      b1: { status: "needsInput" },
    };
    expect(needsYouCount([a, b], live)).toBe(2);
    expect(needsYouCount([a], live)).toBe(1);
    expect(needsYouCount([], live)).toBe(0);
  });
});
