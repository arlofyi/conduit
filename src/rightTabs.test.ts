import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
    const src = readFileSync(fileURLToPath(new URL("./components/RightColumn.tsx", import.meta.url)), "utf8");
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
  });
  it("keeps the current segment when it still exists, else the first", () => {
    expect(pickSegment("decisions", ["jobs", "decisions", "messages"])).toBe("decisions");
    expect(pickSegment("jobs", ["decisions", "messages"])).toBe("decisions");
    expect(pickSegment(null, ["jobs"])).toBe("jobs");
    expect(pickSegment("jobs", [])).toBeNull();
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
