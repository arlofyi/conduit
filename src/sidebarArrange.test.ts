import { describe, expect, it } from "vitest";
import {
  arrangeSidebar,
  parseQuietOpen,
  projectStatus,
  type ArrangeProject,
  type LiveStatuses,
} from "./sidebarArrange";

/** A project whose sessions are named `<project id>-<n>`; `!` marks a stopped one. */
function p(id: string, ...sessions: string[]): ArrangeProject {
  return {
    id,
    sessions: sessions.map((s) =>
      s.endsWith("!") ? { id: s.slice(0, -1), stopped: true } : { id: s },
    ),
  };
}
const live = (m: Record<string, string>): LiveStatuses =>
  Object.fromEntries(Object.entries(m).map(([k, status]) => [k, { status }]));

describe("projectStatus", () => {
  it("rollup takes the most pressing session", () => {
    expect(projectStatus(p("a", "s1", "s2"), live({ s1: "running", s2: "needsInput" }))).toBe(
      "needs_you",
    );
    expect(projectStatus(p("a", "s1", "s2"), live({ s1: "running", s2: "done" }))).toBe("done");
    expect(projectStatus(p("a", "s1"), live({ s1: "running" }))).toBe("working");
    expect(projectStatus(p("a", "s1"), live({ s1: "idle" }))).toBe("idle");
  });

  it("a stopped session is idle even with a stale live entry", () => {
    expect(projectStatus(p("a", "s!"), live({ s: "running" }))).toBe("idle");
  });
});

describe("arrangeSidebar", () => {
  const ids = (xs: { project: { id: string } }[]) => xs.map((x) => x.project.id);

  it("orders needs_you, done, working, idle and keeps input order on ties", () => {
    const projects = [
      p("w1", "a"),
      p("idleStarted", "b"),
      p("n1", "c"),
      p("d1", "d"),
      p("w2", "e"),
      p("n2", "f"),
    ];
    const l = live({ a: "running", b: "idle", c: "needsInput", d: "done", e: "running", f: "needsInput" });
    const { entries, quiet } = arrangeSidebar(projects, l, null);
    expect(ids(entries)).toEqual(["n1", "n2", "d1", "w1", "w2", "idleStarted"]);
    expect(quiet).toEqual([]);
  });

  it("a project with only stopped or never-started sessions is quiet", () => {
    const projects = [p("a", "s1!", "s2")];
    const { entries, quiet } = arrangeSidebar(projects, live({ s1: "running" }), null);
    expect(entries).toEqual([]);
    expect(quiet.map((q) => q.id)).toEqual(["a"]);
  });

  it("the selected project is never quiet", () => {
    const { entries, quiet } = arrangeSidebar([p("a", "s1!")], {}, "a");
    expect(entries).toEqual([{ kind: "project", project: p("a", "s1!"), status: "idle" }]);
    expect(quiet).toEqual([]);
  });

  it("a started idle session keeps its project, ranked idle", () => {
    const { entries } = arrangeSidebar([p("a", "s")], live({ s: "idle" }), null);
    expect(entries.map((e) => [e.project.id, e.status])).toEqual([["a", "idle"]]);
  });

  it("a project with no sessions is quiet", () => {
    expect(arrangeSidebar([p("a")], {}, null).quiet.map((q) => q.id)).toEqual(["a"]);
  });

  it("every project appears exactly once", () => {
    const projects = [
      p("1", "a"), p("2"), p("3", "c!"), p("4", "d"), p("5", "e"), p("6", "f"), p("7"), p("8", "h"),
    ];
    const l = live({ a: "running", c: "running", d: "needsInput", e: "idle", f: "done" });
    const { entries, quiet } = arrangeSidebar(projects, l, "7");
    const all = [...ids(entries), ...quiet.map((q) => q.id)];
    expect([...all].sort()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(new Set(all).size).toBe(8);
  });

  it("does not reorder its input", () => {
    const projects = [p("w", "a"), p("n", "b")];
    arrangeSidebar(projects, live({ a: "running", b: "needsInput" }), null);
    expect(projects.map((x) => x.id)).toEqual(["w", "n"]);
  });
});

describe("parseQuietOpen", () => {
  it("is open only for the exact stored flag", () => {
    expect(parseQuietOpen("1")).toBe(true);
    for (const raw of [null, "", "true", "{", "0"]) expect(parseQuietOpen(raw)).toBe(false);
  });
});
