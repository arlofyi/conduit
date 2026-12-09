import { describe, expect, it } from "vitest";
import type { WsTab } from "./store";
import {
  cycleShownRef,
  modelLabel,
  nearestOnRef,
  offTabs,
  shownTabAt,
  shownTabs,
  statusWord,
  tabShown,
} from "./sessionHeader";

const s = (ref: string): WsTab => ({ kind: "session", ref });
const f = (ref: string): WsTab => ({ kind: "file", ref });
const offSet = (...refs: string[]) => (t: WsTab) => t.kind === "session" && refs.includes(t.ref);

describe("tabShown", () => {
  it("shows a session that is on and hides one that is off", () => {
    expect(tabShown(s("a"), "x", offSet("b"))).toBe(true);
    expect(tabShown(s("b"), "x", offSet("b"))).toBe(false);
  });
  it("keeps the active tab even while its session is off", () => {
    expect(tabShown(s("b"), "b", offSet("b"))).toBe(true);
  });
  it("always shows a file", () => {
    expect(tabShown(f("/x.ts"), null, offSet("/x.ts"))).toBe(true);
  });
});

describe("nearestOnRef", () => {
  const tabs = [s("a"), s("b"), s("c"), s("d"), s("e")];
  it("does nothing while the active tab is on", () => {
    expect(nearestOnRef(tabs, "c", offSet("a"))).toBeNull();
  });
  it("goes to the right-hand neighbour first", () => {
    expect(nearestOnRef(tabs, "c", offSet("c"))).toBe("d");
  });
  it("goes left when the right-hand neighbour is off too", () => {
    expect(nearestOnRef(tabs, "c", offSet("c", "d"))).toBe("b");
  });
  it("takes the nearer of two, whichever side it is on", () => {
    expect(nearestOnRef(tabs, "c", offSet("c", "d", "b"))).toBe("e");
    expect(nearestOnRef(tabs, "d", offSet("d", "e", "c"))).toBe("b");
  });
  it("works at either end", () => {
    expect(nearestOnRef(tabs, "a", offSet("a"))).toBe("b");
    expect(nearestOnRef(tabs, "e", offSet("e"))).toBe("d");
  });
  it("is null when nothing else is on, or the active tab is unknown", () => {
    expect(nearestOnRef(tabs, "c", offSet("a", "b", "c", "d", "e"))).toBeNull();
    expect(nearestOnRef([s("a")], "a", offSet("a"))).toBeNull();
    expect(nearestOnRef(tabs, "zz", offSet("a"))).toBeNull();
    expect(nearestOnRef(tabs, null, offSet("a"))).toBeNull();
  });
  it("counts a file as on", () => {
    expect(nearestOnRef([s("a"), f("/x.ts")], "a", offSet("a"))).toBe("/x.ts");
  });
});

describe("modelLabel", () => {
  it("names a Claude model the way a person does", () => {
    expect(modelLabel("claude-fable-5-2")).toBe("Fable 5.2");
    expect(modelLabel("claude-opus-4-8[1m]")).toBe("Opus 4.8");
    expect(modelLabel("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
    expect(modelLabel("claude-opus-4-20250514")).toBe("Opus 4");
    expect(modelLabel("claude-3-5-sonnet-20241022")).toBe("Sonnet 3.5");
    expect(modelLabel("opus")).toBe("Opus");
  });
  it("leaves another vendor's id alone", () => {
    expect(modelLabel("deepseek/deepseek-v4-flash")).toBe("deepseek/deepseek-v4-flash");
    expect(modelLabel("gpt-5.1-codex")).toBe("gpt-5.1-codex");
  });
  it("is null for nothing", () => {
    expect(modelLabel(null)).toBeNull();
    expect(modelLabel("  ")).toBeNull();
  });
});

describe("statusWord", () => {
  it("says off for a stopped session whatever the stale status is", () => {
    expect(statusWord("running", true).text).toBe("off");
  });
  it("uses the words the sidebar uses", () => {
    expect(statusWord("running", false).text).toBe("working");
    expect(statusWord("needsInput", false, "permission").text).toBe("approve?");
    expect(statusWord("needsInput", false).text).toBe("needs you");
    expect(statusWord("done", false).text).toBe("done");
    expect(statusWord(undefined, false).text).toBe("idle");
    expect(statusWord("idle", false).text).toBe("idle");
  });
});

describe("the tab keys walk the tabs the row draws", () => {
  // A, B (stopped, hidden), C, a file, D (stopped, hidden).
  const tabs = [s("a"), s("b"), s("c"), f("/x.ts"), s("d")];
  const off = offTabs((id) => id === "b" || id === "d");
  it("draws the tabs that are on, and the active one even when it is off", () => {
    expect(shownTabs(tabs, "a", off).map((t) => t.ref)).toEqual(["a", "c", "/x.ts"]);
    expect(shownTabs(tabs, "b", off).map((t) => t.ref)).toEqual(["a", "b", "c", "/x.ts"]);
  });
  it("Ctrl+Tab steps over a hidden tab, both ways, and wraps", () => {
    expect(cycleShownRef(tabs, "a", 1, off)).toBe("c");
    expect(cycleShownRef(tabs, "c", -1, off)).toBe("a");
    expect(cycleShownRef(tabs, "/x.ts", 1, off)).toBe("a");
    expect(cycleShownRef(tabs, "a", -1, off)).toBe("/x.ts");
  });
  it("leaves a stopped active tab for its drawn neighbour", () => {
    expect(cycleShownRef(tabs, "b", 1, off)).toBe("c");
    expect(cycleShownRef(tabs, "b", -1, off)).toBe("a");
  });
  it("has nowhere to go with fewer than two tabs drawn", () => {
    expect(cycleShownRef([s("a"), s("b")], "a", 1, off)).toBeNull();
    expect(cycleShownRef([], null, 1, off)).toBeNull();
  });
  it("a digit is the Nth tab on the row, and 9 the last", () => {
    expect(shownTabAt(tabs, "a", 1, off)).toBe("a");
    expect(shownTabAt(tabs, "a", 2, off)).toBe("c"); // not hidden B
    expect(shownTabAt(tabs, "a", 3, off)).toBe("/x.ts");
    expect(shownTabAt(tabs, "a", 4, off)).toBeNull();
    expect(shownTabAt(tabs, "a", 9, off)).toBe("/x.ts"); // not hidden D
    expect(shownTabAt([], null, 1, off)).toBeNull();
    expect(shownTabAt(tabs, "a", 0, off)).toBeNull();
  });
  it("a file tab is never off", () => {
    expect(offTabs(() => true)(f("/x.ts"))).toBe(false);
  });
});
