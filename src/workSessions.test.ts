import { describe, expect, it } from "vitest";
import { hiddenIds, statusKey, workCountTitle,
  finishedToReport, newSessionId, projectOfSession, statusSnapshot, workSessionOf, workSessionStatus } from "./workSessions";

const projects = [
  {
    id: "p1",
    sessions: [
      { id: "s1", name: "Fix login", agent: "claude" },
      { id: "s2", name: "Secret", agent: "claude", silo: true },
      { id: "s3", name: "Local", agent: "codex", localOnly: true },
      { id: "s4", name: "Parked", agent: "claude", stopped: true },
    ],
  },
  { id: "p2", sessions: [{ id: "s5", name: "Other profile", agent: "claude" }] },
];
const visible = new Set(["p1"]);

describe("workSessionStatus", () => {
  it("uses the sidebar's words", () => {
    expect(workSessionStatus({ id: "s" }, { s: { status: "needsInput" } })).toBe("needs_you");
    expect(workSessionStatus({ id: "s" }, { s: { status: "running" } })).toBe("working");
    expect(workSessionStatus({ id: "s" }, { s: { status: "done" } })).toBe("done");
    expect(workSessionStatus({ id: "s" }, { s: { status: "idle" } })).toBe("idle");
    expect(workSessionStatus({ id: "s" }, {})).toBe("idle");
  });

  it("calls a stopped session stopped whatever a stale live entry says", () => {
    expect(workSessionStatus({ id: "s", stopped: true }, { s: { status: "running" } })).toBe("stopped");
  });
});

describe("workSessionOf", () => {
  it("names a session this window shows", () => {
    expect(workSessionOf("s1", projects, visible, { s1: { status: "running" } })).toEqual({
      kind: "known",
      id: "s1",
      name: "Fix login",
      agent: "claude",
      status: "working",
    });
    expect(workSessionOf("s4", projects, visible, {})).toMatchObject({ kind: "known", status: "stopped" });
  });

  it("gives no name and no state for a private session or one in a hidden project", () => {
    expect(workSessionOf("s2", projects, visible, { s2: { status: "needsInput" } })).toEqual({ kind: "private" });
    expect(workSessionOf("s3", projects, visible, {})).toEqual({ kind: "private" });
    expect(workSessionOf("s5", projects, visible, {})).toEqual({ kind: "private" });
  });

  it("says a session Conduit no longer has is gone", () => {
    expect(workSessionOf("removed", projects, visible, {})).toEqual({ kind: "gone" });
  });
});

describe("finding sessions", () => {
  it("finds a session's project", () => {
    expect(projectOfSession("s5", projects)).toBe("p2");
    expect(projectOfSession("nope", projects)).toBeNull();
  });

  it("finds the session that was just added", () => {
    expect(newSessionId(new Set(["a", "b"]), [{ id: "a" }, { id: "b" }, { id: "c" }])).toBe("c");
    expect(newSessionId(new Set(["a"]), [{ id: "a" }])).toBeNull();
  });
});

describe("finishedToReport", () => {
  const isPrivate = (id: string) => id === "s2";
  const base = { tied: new Set(["s1", "s2"]), isPrivate, agentsEnabled: true };

  it("reports a tied session whose turn just ended", () => {
    expect(finishedToReport({ ...base, before: { s1: "running" }, after: { s1: "done" } })).toEqual(["s1"]);
  });

  it("reports nothing for the same snapshot twice, so a re-render is not a second report", () => {
    const done = { s1: "done" };
    expect(finishedToReport({ ...base, before: done, after: done })).toEqual([]);
  });

  it("does not report a session that was already done, or one that only stopped needing input", () => {
    expect(finishedToReport({ ...base, before: {}, after: { s1: "done" } })).toEqual([]);
    expect(finishedToReport({ ...base, before: { s1: "needsInput" }, after: { s1: "done" } })).toEqual([]);
    expect(finishedToReport({ ...base, before: { s1: "running" }, after: { s1: "needsInput" } })).toEqual([]);
  });

  it("never reports a private session, one no task points at, or anything while agents are off", () => {
    const flip = { before: { s1: "running", s2: "running", s9: "running" }, after: { s1: "done", s2: "done", s9: "done" } };

    expect(finishedToReport({ ...base, ...flip })).toEqual(["s1"]);
    expect(finishedToReport({ ...base, ...flip, agentsEnabled: false })).toEqual([]);
    expect(finishedToReport({ ...base, ...flip, tied: new Set() })).toEqual([]);
  });
});

describe("statusKey", () => {
  it("is the same for the same statuses, whatever else a live entry carries or its order", () => {
    const a = statusKey({ x: { status: "running" }, y: { status: "done" } });
    const b = statusKey({ y: { status: "done", activity: "Edit" } as { status: string }, x: { status: "running" } });
    expect(a).toBe(b);
    expect(statusKey({ x: { status: "done" }, y: { status: "done" } })).not.toBe(a);
  });
});

describe("statusSnapshot", () => {
  it("keeps only each session's status", () => {
    expect(statusSnapshot({ a: { status: "running" }, b: undefined })).toEqual({ a: "running" });
  });
});

describe("the sidebar's count", () => {
  it("knows which projects the profile hides", () => {
    expect([...hiddenIds([{ id: "a" }, { id: "b" }, { id: "c" }], [{ id: "b" }])]).toEqual(["a", "c"]);
    expect(hiddenIds([{ id: "a" }], [{ id: "a" }]).size).toBe(0);
  });

  it("words its tooltip for one and for many", () => {
    expect(workCountTitle(1)).toBe("1 open task is with you");
    expect(workCountTitle(3)).toBe("3 open tasks are with you");
  });
});
