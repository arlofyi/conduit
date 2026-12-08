import { describe, expect, test } from "vitest";
import {
  buildEditorContext,
  closeDiffs,
  diffKey,
  diffQueueInfo,
  diffQueueState,
  ideTargetSession,
  toMarkers,
  popDiff,
  pushDiff,
  visibleDiff,
  type PendingDiff,
} from "./ideBridge";
import { createDrafts } from "./drafts";

const d = (sessionId: string, diffId: string, tabName = diffId): PendingDiff => ({
  sessionId,
  diffId,
  tabName,
  oldFilePath: "/a",
  newFilePath: "/a",
  newFileContents: "x",
});

describe("diff queue", () => {
  test("fifo per session, independent across sessions", () => {
    let q: PendingDiff[] = [];
    q = pushDiff(q, d("s1", "d1"));
    q = pushDiff(q, d("s1", "d2"));
    q = pushDiff(q, d("s2", "d3"));
    expect(visibleDiff(q, "s1")?.diffId).toBe("d1");
    q = popDiff(q, "s1", "d1");
    expect(visibleDiff(q, "s1")?.diffId).toBe("d2");
    expect(visibleDiff(q, "s2")?.diffId).toBe("d3");
    expect(visibleDiff(q, "s3")).toBeNull();
  });

  test("a duplicate diffId for the same session is not queued twice", () => {
    let q: PendingDiff[] = [];
    q = pushDiff(q, d("s1", "d1"));
    q = pushDiff(q, d("s1", "d1"));
    expect(q).toHaveLength(1);
  });

  test("closeDiffs by tab name and wholesale", () => {
    const q = [d("s1", "d1", "T1"), d("s1", "d2", "T2"), d("s2", "d3", "T3")];
    expect(closeDiffs(q, "s1", "T1").map((x) => x.diffId)).toEqual(["d2", "d3"]);
    expect(closeDiffs(q, "s1", null).map((x) => x.diffId)).toEqual(["d3"]);
    // untouched input (pure)
    expect(q).toHaveLength(3);
  });
});

test("buildEditorContext shapes tabs and active file", () => {
  const c = buildEditorContext({
    openPaths: [
      { path: "/w/src/a.ts", language: "typescript", active: true },
      { path: "/w/README.md", language: "markdown", active: false },
    ],
    selection: null,
  });
  expect(c.activeFile).toBe("/w/src/a.ts");
  expect(c.selection).toBeNull();
  expect(c.openFiles).toEqual([
    { path: "/w/src/a.ts", label: "a.ts", languageId: "typescript", active: true },
    { path: "/w/README.md", label: "README.md", languageId: "markdown", active: false },
  ]);
});

test("buildEditorContext with no active file and a selection", () => {
  const sel = {
    text: "x",
    filePath: "/w/a.ts",
    fileUrl: "file:///w/a.ts",
    selection: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 1 },
      isEmpty: false,
    },
  };
  const c = buildEditorContext({ openPaths: [], selection: sel });
  expect(c.activeFile).toBeNull();
  expect(c.selection).toEqual(sel);
});

describe("ideTargetSession", () => {
  const layout = (activeGroupId: string, groups: [string, string | null, [string, string][]][]) => ({
    activeGroupId,
    groups: groups.map(([id, activeRef, tabs]) => ({
      id,
      activeRef,
      tabs: tabs.map(([kind, ref]) => ({ kind, ref })),
    })),
  });

  test("the active group's active session tab wins", () => {
    const l = layout("g2", [
      ["g1", "s1", [["session", "s1"]]],
      ["g2", "s2", [["session", "s2"], ["file", "/a"]]],
    ]);
    expect(ideTargetSession(l)).toBe("s2");
  });

  test("a file in front falls back to another group's visible session", () => {
    const l = layout("g2", [
      ["g1", "s1", [["session", "s1"]]],
      ["g2", "/a", [["file", "/a"], ["session", "s2"]]],
    ]);
    expect(ideTargetSession(l)).toBe("s1");
  });

  test("no visible session: any session tab, active group first; none: null", () => {
    const l = layout("g1", [["g1", "/a", [["file", "/a"], ["session", "s9"]]]]);
    expect(ideTargetSession(l)).toBe("s9");
    expect(ideTargetSession(layout("g1", [["g1", "/a", [["file", "/a"]]]]))).toBeNull();
    expect(ideTargetSession(undefined)).toBeNull();
  });
});

test("toMarkers is 1-based and widens a zero-width tsc range", () => {
  const [m] = toMarkers([
    {
      message: "bad",
      severity: "Error",
      source: "ts",
      code: "TS2322",
      range: { start: { line: 2, character: 6 }, end: { line: 2, character: 6 } },
    },
  ]);
  expect(m).toMatchObject({
    severity: 8,
    startLineNumber: 3,
    startColumn: 7,
    endLineNumber: 3,
    endColumn: 8,
    code: "TS2322",
  });
  expect(toMarkers([{ ...{ message: "w", source: null, code: null }, severity: "Warning", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } } }])[0]).toMatchObject({ severity: 4, endColumn: 5 });
});

test("diffQueueInfo counts one session's queue", () => {
  const q = [d("s1", "a"), d("s1", "b"), d("s2", "c")];
  expect(diffQueueInfo(q, "s1").total).toBe(2);
  expect(diffQueueInfo(q, "s3").total).toBe(0);
});

describe("diffQueueState", () => {
  const d = (sessionId: string, diffId: string): PendingDiff => ({
    sessionId,
    diffId,
    oldFilePath: "/r/a.ts",
    newFilePath: "/r/a.ts",
    newFileContents: "proposal",
    tabName: diffId,
  });

  test("prunes hiddenDiffs and the review drafts to the queue, in one step", () => {
    const drafts = createDrafts();
    drafts.save("s1:d0", "edited d0", { live: true });
    drafts.save("s1:d1", "edited d1", { live: true });
    const next = diffQueueState({ "s1:d0": true, "s1:d1": true }, [d("s1", "d1")], drafts);
    expect(next.pendingDiffs.map(diffKey)).toEqual(["s1:d1"]);
    expect(next.hiddenDiffs).toEqual({ "s1:d1": true });
    expect(drafts.get("s1:d0")).toBeUndefined();
    expect(drafts.get("s1:d1")).toBe("edited d1");
  });

  test("a reconnected session's new d0 does not inherit the old d0's edits", () => {
    const drafts = createDrafts();
    drafts.save("s1:d0", "old edits", { live: true });
    diffQueueState({}, [], drafts); // the connection went: its diffs were closed
    diffQueueState({}, [d("s1", "d0")], drafts); // a new connection's first review
    expect(drafts.get("s1:d0")).toBeUndefined();
  });
});
