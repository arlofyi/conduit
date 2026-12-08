import { describe, expect, it } from "vitest";
import { SECTION_CAPTIONS, activitySegments, pickSegment, readCollapsed } from "./rightTabs";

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
