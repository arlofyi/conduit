import { describe, expect, it } from "vitest";
import {
  activePath,
  back,
  closeTab,
  dropMissing,
  EMPTY_TABS,
  followMove,
  forward,
  GRAPH_TAB,
  graphOf,
  localGraphTab,
  openInTab,
  setMode,
  tabPathExists,
  type TabsState,
} from "./tabs";

let n = 0;
const id = () => `t${++n}`;
const open = (s: TabsState, path: string, newTab = false) => openInTab(s, path, { newTab, id });

describe("tabs", () => {
  it("opens the first note in a new tab and later ones in the same tab", () => {
    let s = open(EMPTY_TABS, "a.md");
    expect(s.tabs).toHaveLength(1);
    expect(activePath(s)).toBe("a.md");
    s = open(s, "b.md");
    expect(s.tabs).toHaveLength(1);
    expect(activePath(s)).toBe("b.md");
    expect(s.tabs[0].history).toEqual(["a.md", "b.md"]);
  });

  it("opens in a new tab when asked, beside the active one", () => {
    let s = open(EMPTY_TABS, "a.md");
    s = open(s, "b.md", true);
    expect(s.tabs.map((t) => t.history[t.at])).toEqual(["a.md", "b.md"]);
    expect(activePath(s)).toBe("b.md");
  });

  it("focuses the tab that already shows the note instead of opening it twice", () => {
    let s = open(EMPTY_TABS, "a.md");
    s = open(s, "b.md", true);
    const first = s.tabs[0].id;
    s = open(s, "a.md");
    expect(s.active).toBe(first);
    expect(s.tabs).toHaveLength(2);
    s = open(s, "b.md", true);
    expect(s.tabs).toHaveLength(2);
  });

  it("goes back and forward within a tab, and a new note cuts the forward trail", () => {
    let s = open(open(open(EMPTY_TABS, "a.md"), "b.md"), "c.md");
    s = back(s);
    expect(activePath(s)).toBe("b.md");
    s = back(back(s));
    expect(activePath(s)).toBe("a.md");
    s = forward(s);
    expect(activePath(s)).toBe("b.md");
    s = open(s, "d.md");
    expect(s.tabs[0].history).toEqual(["a.md", "b.md", "d.md"]);
    expect(activePath(forward(s))).toBe("d.md");
  });

  it("closes a tab and moves to its neighbour", () => {
    let s = open(EMPTY_TABS, "a.md");
    s = open(s, "b.md", true);
    s = open(s, "c.md", true);
    const [a, b, c] = s.tabs.map((t) => t.id);
    s = closeTab(s, c);
    expect(s.active).toBe(b);
    s = closeTab(s, a);
    expect(s.active).toBe(b);
    s = closeTab(s, b);
    expect(s).toEqual({ tabs: [], active: null });
    expect(activePath(s)).toBeNull();
  });

  it("follows a renamed note and a renamed folder through every tab's history", () => {
    let s = open(open(EMPTY_TABS, "dir/a.md"), "b.md");
    s = open(s, "dir/sub/c.md", true);
    s = followMove(s, "dir", "moved");
    expect(s.tabs[0].history).toEqual(["moved/a.md", "b.md"]);
    expect(activePath(s)).toBe("moved/sub/c.md");
    s = followMove(s, "b.md", "B.md");
    expect(s.tabs[0].history).toEqual(["moved/a.md", "B.md"]);
  });

  it("drops notes that no longer exist, and a tab left with nothing", () => {
    let s = open(open(EMPTY_TABS, "a.md"), "gone.md");
    s = open(s, "also-gone.md", true);
    s = dropMissing(s, (p) => p === "a.md");
    expect(s.tabs).toHaveLength(1);
    expect(activePath(s)).toBe("a.md");
    expect(s.active).toBe(s.tabs[0].id);
    expect(dropMissing(s, () => true)).toBe(s);
  });

  it("keeps a mode per tab, starting in live preview", () => {
    let s = open(EMPTY_TABS, "a.md");
    expect(s.tabs[0].mode).toBe("live");
    s = setMode(s, s.tabs[0].id, "reading");
    expect(s.tabs[0].mode).toBe("reading");
    expect(open(s, "b.md", true).tabs[1].mode).toBe("live");
  });
});

describe("graph tabs", () => {
  it("opens the graph once and focuses it when asked again", () => {
    let s = open(EMPTY_TABS, "a.md");
    s = open(s, GRAPH_TAB, true);
    s = open(s, "b.md", true);
    s = open(s, GRAPH_TAB, true);
    expect(s.tabs).toHaveLength(3);
    expect(activePath(s)).toBe(GRAPH_TAB);
  });

  it("tells a graph from a file", () => {
    expect(graphOf("a.md")).toBeNull();
    expect(graphOf(GRAPH_TAB)).toEqual({ note: null });
    expect(graphOf(localGraphTab("x/a.md"))).toEqual({ note: "x/a.md" });
  });

  it("keeps the graph when files go, and a note's graph only while its note is there", () => {
    let s = open(EMPTY_TABS, GRAPH_TAB);
    s = open(s, localGraphTab("a.md"), true);
    s = open(s, localGraphTab("gone.md"), true);
    const exists = (p: string) => p === "a.md";
    const kept = dropMissing(s, (p) => tabPathExists(p, exists));
    expect(kept.tabs.map((t) => t.history[t.at])).toEqual([GRAPH_TAB, localGraphTab("a.md")]);
  });

  it("moves a note's graph with the note", () => {
    let s = open(EMPTY_TABS, GRAPH_TAB);
    s = open(s, localGraphTab("old/a.md"), true);
    s = followMove(s, "old", "new");
    expect(s.tabs.map((t) => t.history[t.at])).toEqual([GRAPH_TAB, localGraphTab("new/a.md")]);
  });
});
