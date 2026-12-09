import { describe, expect, it } from "vitest";
// @ts-expect-error -- vitest runs in node; the app tsconfig has no node types
import { readFileSync } from "node:fs";
import {
  BOTTOM_TABS,
  SECTION_CAPTIONS,
  TOP_TABS,
  TOP_TAB_IDS,
  activitySegments,
  bottomTabIds,
  pickSegment,
  readCollapsed,
  shouldFocusShell,
} from "./rightTabs";
import { activeTabOr } from "./extensions/select";
import type { ActivitySegment } from "./rightTabs";

describe("the tab lists", () => {
  it("keeps every built-in top tab when it is the stored one", () => {
    expect(TOP_TAB_IDS).toEqual(["files", "changes", "history", "search"]);
    for (const t of TOP_TABS) expect(activeTabOr(t.id, TOP_TAB_IDS, [], "files")).toBe(t.id);
    expect(activeTabOr("gone", TOP_TAB_IDS, [], "files")).toBe("files");
  });
  it("offers Activity only while it has a segment", () => {
    expect(bottomTabIds(true)).toEqual(BOTTOM_TABS.map((t) => t.id));
    expect(bottomTabIds(false)).toEqual(["terminals", "session"]);
    expect(activeTabOr("activity", bottomTabIds(false), [], "terminals")).toBe("terminals");
  });
  it("is the only list the right column reads", () => {
    const src = readFileSync("src/components/RightColumn.tsx", "utf8") as string;
    // A hand-written list of tab ids beside this one is how Search became unreachable.
    expect(src).not.toMatch(/activeTabOr\([^)]*\[/);
    for (const t of [...TOP_TABS, ...BOTTOM_TABS]) {
      expect(src).not.toContain(`<PanelTab label="${t.label}"`);
    }
    expect(src).toContain("TOP_TAB_IDS");
    expect(src).toContain("bottomTabIds(");
  });
});

describe("activity segments", () => {
  it("lists only what has content", () => {
    expect(activitySegments(0, false)).toEqual([]);
    expect(activitySegments(2, false)).toEqual(["jobs"]);
    expect(activitySegments(0, true)).toEqual(["decisions", "messages"]);
    expect(activitySegments(1, true)).toEqual(["jobs", "decisions", "messages"]);
    // The fleet segment exists only once a session has reported something.
    expect(activitySegments(0, false, 3)).toEqual(["fleet"]);
    expect(activitySegments(1, true, 1)).toEqual(["jobs", "fleet", "decisions", "messages"]);
    expect(activitySegments(1, true, 0)).toEqual(["jobs", "decisions", "messages"]);
  });
  it("keeps the current segment when it still exists, else the first", () => {
    expect(pickSegment("decisions", ["jobs", "decisions", "messages"])).toBe("decisions");
    expect(pickSegment("jobs", ["decisions", "messages"])).toBe("decisions");
    expect(pickSegment(null, ["jobs"])).toBe("jobs");
    expect(pickSegment("jobs", [])).toBeNull();
  });
});

describe("the Activity segment on screen", () => {
  // The tab feeds what it shows back in as `current`, render after render.
  const run = (steps: ActivitySegment[][], clicks: Record<number, ActivitySegment> = {}) => {
    let showing: ActivitySegment | null = null;
    const seen: (ActivitySegment | null)[] = [];
    steps.forEach((available, i) => {
      if (clicks[i]) showing = clicks[i];
      showing = pickSegment(showing, available);
      seen.push(showing);
    });
    return seen;
  };
  it("does not jump to Jobs when the first job appears while Decisions is read", () => {
    expect(run([["decisions", "messages"], ["jobs", "decisions", "messages"]])).toEqual(["decisions", "decisions"]);
  });
  it("follows a click, and falls back only when the segment shown is gone", () => {
    expect(
      run(
        [["jobs", "decisions", "messages"], ["jobs", "decisions", "messages"], ["decisions", "messages"], ["jobs", "decisions", "messages"]],
        { 1: "jobs" },
      ),
      // Jobs clicked, the jobs end (Decisions), a new job starts: Decisions stays.
    ).toEqual(["jobs", "jobs", "decisions", "decisions"]);
  });
});

describe("session sections", () => {
  it("has captions", () => {
    expect(SECTION_CAPTIONS.model.caption).toBe("What this session runs on.");
    expect(SECTION_CAPTIONS.subagents).toEqual({ title: "Subagents", caption: "Helpers this session started." });
    expect(SECTION_CAPTIONS.profile).toEqual({ title: "Agent profile", caption: "What this agent knows and can reach." });
  });
  it("reads the collapsed set defensively", () => {
    expect(readCollapsed("not json")).toEqual([]);
    expect(readCollapsed(null)).toEqual([]);
    expect(readCollapsed('["model","bogus"]')).toEqual(["model"]);
  });
});

describe("shouldFocusShell", () => {
  it("focuses the shell when a click opens Terminals from another tab", () => {
    expect(shouldFocusShell("session", "terminals", true)).toBe(true);
  });
  it("does not when Terminals is reached by a fallback (a plugin tab unloaded, Activity vanished)", () => {
    expect(shouldFocusShell("plugin:hello:tab", "terminals", false)).toBe(false);
    expect(shouldFocusShell("activity", "terminals", false)).toBe(false);
  });
  it("does not when Terminals was already showing, or another tab was clicked", () => {
    expect(shouldFocusShell("terminals", "terminals", true)).toBe(false);
    expect(shouldFocusShell("terminals", "session", true)).toBe(false);
  });
});
