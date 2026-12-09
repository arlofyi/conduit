import { describe, expect, it } from "vitest";
import { fleetAge, fleetRow, fleetRows, latestResults, sameBoard, type FleetRecord } from "./fleetBoard";

const rec = (id: string, kind: string, payload: unknown, authorSession = "s1", createdAt = 1000): FleetRecord => ({
  id,
  projectId: "p",
  authorSession,
  kind,
  payload,
  createdAt,
});
const names = { s1: "fix-auth", s2: "docs" };

describe("fleetRow", () => {
  it("draws a result with its outcome, summary and files", () => {
    const row = fleetRow(
      rec("r1", "result", { status: "success", summary: " Tokens rotate now. ", artifactPaths: ["src/auth.ts", "src/auth.ts", 7, ""] }),
      names,
    );
    expect(row).toMatchObject({
      kind: "result",
      who: "fix-auth",
      sessionExists: true,
      label: "Result",
      tag: "done",
      tone: "good",
      text: "Tokens rotate now.",
      paths: ["src/auth.ts"],
    });
  });
  it("words failure and partial, and an unknown status gets no tag", () => {
    expect(fleetRow(rec("a", "result", { status: "failure", summary: "x" }), names)?.tag).toBe("failed");
    expect(fleetRow(rec("a", "result", { status: "failure", summary: "x" }), names)?.tone).toBe("bad");
    expect(fleetRow(rec("a", "result", { status: "partial", summary: "x" }), names)?.tag).toBe("partly done");
    expect(fleetRow(rec("a", "result", { status: "weird", summary: "x" }), names)?.tag).toBeNull();
  });
  it("draws a brief and a note", () => {
    expect(fleetRow(rec("m", "mission", { agent: "codex", objective: "Update the tests" }), names)).toMatchObject({
      label: "Brief",
      tag: "codex",
      text: "Update the tests",
    });
    expect(fleetRow(rec("n", "note", { channel: "project", text: "schema is v3" }, "s2"), names)).toMatchObject({
      label: "Note",
      tag: "project",
      who: "docs",
      text: "schema is v3",
    });
  });
  it("says so when a payload is empty or not an object, instead of drawing nothing", () => {
    expect(fleetRow(rec("r", "result", null), names)?.text).toBe("Reported a result with no summary.");
    expect(fleetRow(rec("m", "mission", "nope"), names)?.text).toBe("Started with no written brief.");
    expect(fleetRow(rec("n", "note", { text: 4 }), names)?.text).toBe("An empty note.");
  });
  it("names a session that is gone and marks it unopenable", () => {
    const row = fleetRow(rec("r", "result", { summary: "ok" }, "gone"), names);
    expect(row?.who).toBe("A session that was removed");
    expect(row?.sessionExists).toBe(false);
  });
  it("drops a kind it does not know and a path with a control byte", () => {
    expect(fleetRow(rec("x", "telemetry", {}), names)).toBeNull();
    expect(fleetRow(rec("r", "result", { summary: "s", artifactPaths: ["a\nb", "ok.md"] }), names)?.paths).toEqual(["ok.md"]);
  });
});

describe("the list", () => {
  const records = [
    rec("1", "mission", { objective: "a" }, "s1", 1),
    rec("2", "result", { status: "partial", summary: "first" }, "s1", 2),
    rec("3", "note", { channel: "project", text: "n" }, "s2", 3),
    rec("4", "result", { status: "success", summary: "second" }, "s1", 4),
  ];
  it("is newest first", () => {
    expect(fleetRows(records, names).map((r) => r.id)).toEqual(["4", "3", "2", "1"]);
  });
  it("keeps the latest result per session", () => {
    const latest = latestResults(fleetRows(records, names));
    expect(latest.s1.text).toBe("second");
    expect(latest.s2).toBeUndefined();
  });
  it("knows an unchanged read from a changed one", () => {
    expect(sameBoard(records, [...records])).toBe(true);
    expect(sameBoard(records, records.slice(0, 3))).toBe(false);
    expect(sameBoard(records, [...records.slice(1), rec("5", "note", {})])).toBe(false);
    expect(sameBoard([], [])).toBe(true);
  });
});

describe("fleetAge", () => {
  it("reads as now, minutes, hours, days, and never negative", () => {
    expect(fleetAge(1000, 500)).toBe("now");
    expect(fleetAge(0, 5 * 60_000)).toBe("5m");
    expect(fleetAge(0, 2 * 3_600_000)).toBe("2h");
    expect(fleetAge(0, 3 * 86_400_000)).toBe("3d");
  });
});
