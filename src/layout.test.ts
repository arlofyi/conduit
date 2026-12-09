import { describe, it, expect } from "vitest";
import sharedPalette from "../src-tauri/src/project_palette.json";
import {
  addTabInBackground,
  cycleTabRef,
  isMixedLayout,
  layoutProjectIds,
  moveTab,
  openBeside,
  projectAccent,
  projectHue,
  PROJECT_PALETTE,
  resolveProjectColor,
  reopenTabAt,
  hasSessionDrag,
  insertTabAt,
  readSessionDrag,
  repairLayout,
  SESSION_DRAG_MIME,
  splitTab,
  tabProjectId,
  type LayoutProject,
  joinGroup,
} from "./layout";
import type { ProjectLayout } from "./store";
import { rects, treeOf } from "./grid";

const L = (): ProjectLayout => ({
  groups: [
    { id: "g1", tabs: [{ kind: "file", ref: "/a" }, { kind: "file", ref: "/b" }], activeRef: "/a" },
    { id: "g2", tabs: [{ kind: "session", ref: "s1" }], activeRef: "s1" },
  ],
  activeGroupId: "g1",
  weights: [0.6, 0.4],
});

describe("moveTab", () => {
  it("reorders within a group and activates the tab", () => {
    const r = moveTab(L(), "g1", "/a", "g1", 2); // move /a to the end
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/b", "/a"]);
    expect(r.groups[0].activeRef).toBe("/a");
    expect(r.activeGroupId).toBe("g1");
  });
  it("moves across groups at an index", () => {
    const r = moveTab(L(), "g1", "/b", "g2", 0);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a"]);
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["/b", "s1"]);
    expect(r.groups[1].activeRef).toBe("/b");
    expect(r.activeGroupId).toBe("g2");
  });
  it("is a no-op for an unknown ref or group", () => {
    const base = L();
    expect(moveTab(base, "g1", "/nope", "g2", 0)).toBe(base);
    expect(moveTab(base, "gX", "/a", "g2", 0)).toBe(base);
  });
});

describe("splitTab", () => {
  it("splits right: new column after target, target weight halved", () => {
    const r = splitTab(L(), "/b", "g1", "right", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "gNew", "g2"]);
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["/b"]);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a"]); // /b removed from source
    expect(r.weights).toEqual([0.3, 0.3, 0.4]); // g1 halved 0.6 -> 0.3 + new 0.3
    expect(r.activeGroupId).toBe("gNew");
  });
  it("splits left: new column before target", () => {
    const r = splitTab(L(), "s1", "g1", "left", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["gNew", "g1", "g2"]);
    expect(r.weights).toEqual([0.3, 0.3, 0.4]);
  });
  it("fixes source activeRef when the active tab is split out", () => {
    const r = splitTab(L(), "/a", "g1", "right", "gNew");
    expect(r.groups[0].activeRef).toBe("/b"); // was /a, now the remaining tab
  });
  it("is a no-op for an unknown target group", () => {
    const base = L();
    expect(splitTab(base, "/a", "gX", "right", "gNew")).toBe(base);
  });
});

describe("openBeside", () => {
  const file = (ref: string) => ({ kind: "file" as const, ref });
  const one = (): ProjectLayout => ({
    groups: [{ id: "g1", tabs: [{ kind: "session", ref: "s1" }], activeRef: "s1" }],
    activeGroupId: "g1",
    weights: [1],
  });
  it("opens a new column to the right of the terminal, half its width", () => {
    const r = openBeside(one(), file("/a"), "s1", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "gNew"]);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["s1"]);
    expect(r.groups[0].activeRef).toBe("s1"); // the terminal stays showing
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["/a"]);
    expect(r.weights).toEqual([0.5, 0.5]);
    expect(r.activeGroupId).toBe("gNew");
  });
  it("reuses the file column already on the right instead of adding another", () => {
    const first = openBeside(one(), file("/a"), "s1", "gNew");
    const r = openBeside(first, file("/b"), "s1", "gOther");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "gNew"]);
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["/a", "/b"]);
    expect(r.groups[1].activeRef).toBe("/b");
    expect(r.weights).toEqual([0.5, 0.5]);
  });
  it("never lands on a neighbouring agent's terminal", () => {
    const two: ProjectLayout = {
      groups: [
        { id: "g1", tabs: [{ kind: "session", ref: "s1" }], activeRef: "s1" },
        { id: "g2", tabs: [{ kind: "session", ref: "s2" }], activeRef: "s2" },
      ],
      activeGroupId: "g1",
      weights: [0.5, 0.5],
    };
    const r = openBeside(two, file("/a"), "s1", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "gNew", "g2"]);
    expect(r.groups[2].tabs.map((t) => t.ref)).toEqual(["s2"]);
    expect(r.weights).toEqual([0.25, 0.25, 0.5]);
  });
  it("does not use a file column on the LEFT of the terminal", () => {
    const r = openBeside(L(), file("/c"), "s1", "gNew"); // g1 files, g2 holds s1
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "g2", "gNew"]);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/b"]);
  });
  it("focuses a file that is already open, wherever it is", () => {
    const r = openBeside(L(), file("/b"), "s1", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(r.groups[0].activeRef).toBe("/b");
    expect(r.activeGroupId).toBe("g1");
  });
  it("falls back to the active group for a ref that is no tab (a companion shell)", () => {
    const r = openBeside(one(), file("/a"), "s1::term", "gNew");
    expect(r.groups.map((g) => g.id)).toEqual(["g1", "gNew"]);
  });
  it("does not change the layout it was given", () => {
    const base = one();
    openBeside(base, file("/a"), "s1", "gNew");
    expect(base.groups).toHaveLength(1);
    expect(base.weights).toEqual([1]);
  });
});

describe("cycleTabRef", () => {
  const g = L().groups[0]; // tabs /a, /b — active /a
  it("steps forward and backward with wrapping", () => {
    expect(cycleTabRef(g, 1)).toBe("/b");
    expect(cycleTabRef(g, -1)).toBe("/b"); // wraps from index 0 to the end
    expect(cycleTabRef({ ...g, activeRef: "/b" }, 1)).toBe("/a"); // wraps forward
  });
  it("returns null with fewer than two tabs", () => {
    expect(cycleTabRef(L().groups[1], 1)).toBe(null);
    expect(cycleTabRef({ tabs: [], activeRef: null }, 1)).toBe(null);
  });
  it("starts from the first tab when activeRef dangles", () => {
    expect(cycleTabRef({ ...g, activeRef: "/gone" }, 1)).toBe("/b");
  });
});

describe("reopenTabAt", () => {
  const tab = { kind: "file", ref: "/c" } as const;
  it("restores at the recorded index in the original group", () => {
    const r = reopenTabAt(L(), "g1", 1, { ...tab });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/c", "/b"]);
    expect(r.groups[0].activeRef).toBe("/c");
    expect(r.activeGroupId).toBe("g1");
  });
  it("clamps an out-of-range index", () => {
    const r = reopenTabAt(L(), "g1", 99, { ...tab });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/b", "/c"]);
  });
  it("falls back to the active group when the original group is gone", () => {
    const r = reopenTabAt(L(), "gGone", 0, { ...tab });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/c", "/a", "/b"]);
    expect(r.activeGroupId).toBe("g1");
  });
  it("focuses an existing tab instead of duplicating", () => {
    const r = reopenTabAt(L(), "g2", 0, { kind: "file", ref: "/b" });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/b"]);
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["s1"]);
    expect(r.groups[0].activeRef).toBe("/b");
    expect(r.activeGroupId).toBe("g1");
  });
});


// ---- cross-project panes ----

/** Project A hosts the layout; project B's session s2 is BORROWED into a second pane. */
const MIXED = (): ProjectLayout => ({
  groups: [
    { id: "g1", tabs: [{ kind: "session", ref: "s1" }], activeRef: "s1" },
    { id: "g2", tabs: [{ kind: "session", ref: "s2", projectId: "B" }], activeRef: "s2" },
  ],
  activeGroupId: "g1",
  weights: [0.5, 0.5],
});
const PROJECTS: LayoutProject[] = [
  { id: "A", sessions: [{ id: "s1" }] },
  { id: "B", sessions: [{ id: "s2" }] },
];

describe("tabProjectId", () => {
  it("falls back to the host, which is what every pre-feature tab is", () => {
    expect(tabProjectId({ kind: "session", ref: "s1" }, "A")).toBe("A");
  });
  it("honours an explicit owner", () => {
    expect(tabProjectId({ kind: "session", ref: "s2", projectId: "B" }, "A")).toBe("B");
  });
});

describe("layoutProjectIds / isMixedLayout", () => {
  it("lists the host first, then borrowed projects in first-appearance order", () => {
    expect(layoutProjectIds(MIXED(), "A")).toEqual(["A", "B"]);
  });
  it("does not call an all-local layout mixed", () => {
    // The common case must stay badge-free, or every user pays for a feature few use.
    expect(isMixedLayout(L(), "A")).toBe(false);
    expect(isMixedLayout(MIXED(), "A")).toBe(true);
  });
  it("counts the host even when it contributes no tabs", () => {
    const l: ProjectLayout = {
      groups: [{ id: "g1", tabs: [{ kind: "session", ref: "s2", projectId: "B" }], activeRef: "s2" }],
      activeGroupId: "g1",
      weights: [1],
    };
    expect(isMixedLayout(l, "A")).toBe(true);
  });
});

describe("projectAccent", () => {
  it("is stable for an id and lands inside the curated palette", () => {
    expect(projectHue("A")).toBe(projectHue("A"));
    for (const id of ["A", "B", "conduit", "9f3c1e", ""]) {
      const h = projectHue(id);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
      expect(PROJECT_PALETTE.map((c) => c.value)).toContain(projectAccent(id));
    }
    expect(projectAccent("A")).toBe(projectAccent("A"));
  });
  it("separates ids that differ by one character", () => {
    // Sequential uids are the norm, and neighbouring hues would defeat the whole point.
    const a = projectHue("p1");
    const b = projectHue("p2");
    const gap = Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    expect(gap).toBeGreaterThan(20);
  });
  it("accent_matches_desktop: pins the fixture the phone ports (mobile/src/logic/accent.test.ts)", () => {
    // The phone re-implements projectAccent so an uncoloured project wears the same colour on
    // both. Change these values only together with the phone's copy of the same table.
    expect(projectAccent("p1")).toBe("#c47f88");
    expect(projectAccent("A")).toBe("#75a898");
    expect(projectAccent("ooozzy")).toBe("#93ad7c");
    expect(projectAccent("Samle")).toBe("#c9a86b");
    expect(projectAccent("9f3c1e")).toBe("#b8b072");
  });
});

describe("resolveProjectColor", () => {
  it("an explicitly chosen colour wins even with auto off", () => {
    expect(resolveProjectColor("A", "#c4906c", false)).toBe("#c4906c");
    expect(resolveProjectColor("A", "#c4906c", true)).toBe("#c4906c");
  });
  it("falls back to the derived accent only while auto is on", () => {
    expect(resolveProjectColor("A", null, true)).toBe(projectAccent("A"));
    expect(resolveProjectColor("A", undefined, true)).toBe(projectAccent("A"));
    expect(resolveProjectColor("A", null, false)).toBeNull();
    expect(resolveProjectColor("A", "", false)).toBeNull();
  });
});

describe("repairLayout", () => {
  it("keeps a borrowed tab whose own project still has the session", () => {
    // The regression that would collapse the feature instantly: a repair runs on EVERY
    // layout write, so validating a foreign tab against the HOST would drop it at once.
    const r = repairLayout(MIXED(), "A", PROJECTS, "new");
    expect(r.groups).toHaveLength(2);
    expect(r.groups[1].tabs[0].ref).toBe("s2");
    expect(r.groups[1].tabs[0].projectId).toBe("B");
  });

  it("drops a borrowed tab when its session is gone", () => {
    const r = repairLayout(MIXED(), "A", [{ id: "A", sessions: [{ id: "s1" }] }, { id: "B", sessions: [] }], "new");
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].id).toBe("g1");
    expect(r.weights).toEqual([1]);
  });

  it("drops a borrowed tab when its whole project is gone", () => {
    const r = repairLayout(MIXED(), "A", [{ id: "A", sessions: [{ id: "s1" }] }], "new");
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["s1"]);
  });

  it("does not let a borrowed id validate against the host by accident", () => {
    // s2 exists under A here, but the tab claims B — which no longer has it. Matching on
    // ref alone would keep a tab pointing at a session that is not the one it names.
    const r = repairLayout(MIXED(), "A", [{ id: "A", sessions: [{ id: "s1" }, { id: "s2" }] }, { id: "B", sessions: [] }], "new");
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["s1"]);
  });

  it("keeps file tabs, which belong to no session", () => {
    const r = repairLayout(L(), "A", PROJECTS, "new");
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/b"]);
  });

  it("normalizes weights and returns an empty group when nothing survives", () => {
    const r = repairLayout(MIXED(), "A", [], "new");
    expect(r.groups).toEqual([{ id: "new", tabs: [], activeRef: null }]);
    expect(r.activeGroupId).toBe("new");
    expect(r.weights).toEqual([1]);
  });

  it("re-points a dangling activeRef at the last surviving tab", () => {
    const l: ProjectLayout = {
      groups: [
        {
          id: "g1",
          tabs: [{ kind: "session", ref: "s1" }, { kind: "session", ref: "gone" }],
          activeRef: "gone",
        },
      ],
      activeGroupId: "g1",
      weights: [1],
    };
    const r = repairLayout(l, "A", PROJECTS, "new");
    expect(r.groups[0].activeRef).toBe("s1");
  });
});


// ---- dragging a sidebar session into a pane ----

const dt = (entries: Record<string, string>) => ({
  types: Object.keys(entries),
  getData: (t: string) => entries[t] ?? "",
});

describe("session drag payload", () => {
  it("is recognisable from `types` alone, which is all dragover can see", () => {
    // The whole reason for a custom MIME type: `getData` is blocked during dragover, so
    // without this the pane overlay could never know to appear before the drop.
    const d = dt({ "text/plain": "s2", [SESSION_DRAG_MIME]: "{}" });
    expect(hasSessionDrag(d)).toBe(true);
    expect(hasSessionDrag(dt({ "text/plain": "s2" }))).toBe(false);
    expect(hasSessionDrag(null)).toBe(false);
  });

  it("round-trips the session and its owning project", () => {
    const d = dt({
      [SESSION_DRAG_MIME]: JSON.stringify({ sessionId: "s2", projectId: "B" }),
    });
    expect(readSessionDrag(d)).toEqual({ sessionId: "s2", projectId: "B" });
  });

  it("refuses a malformed or foreign payload instead of trusting it", () => {
    // Anything on the desktop can advertise a MIME type; a bad payload must not become a
    // tab pointing at nothing.
    expect(readSessionDrag(dt({ [SESSION_DRAG_MIME]: "not json" }))).toBeNull();
    expect(readSessionDrag(dt({ [SESSION_DRAG_MIME]: '{"sessionId":"s2"}' }))).toBeNull();
    expect(readSessionDrag(dt({ "text/plain": "s2" }))).toBeNull();
  });
});

describe("insertTabAt", () => {
  it("places a foreign session in the target group and activates it", () => {
    const r = insertTabAt(L(), "g2", 0, { kind: "session", ref: "s9", projectId: "B" });
    expect(r.groups[1].tabs.map((t) => t.ref)).toEqual(["s9", "s1"]);
    expect(r.groups[1].activeRef).toBe("s9");
    expect(r.activeGroupId).toBe("g2");
  });

  it("moves rather than duplicates a session already open elsewhere", () => {
    // A ref twice in one layout is not cosmetic: the terminal is placed by the FIRST group
    // holding it, so the second pane would sit permanently blank.
    const r = insertTabAt(L(), "g1", 0, { kind: "session", ref: "s1" });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["s1", "/a", "/b"]);
    expect(r.groups[1].tabs).toEqual([]);
    expect(r.groups[1].activeRef).toBeNull();
  });

  it("clamps an out-of-range index instead of leaving a hole", () => {
    const r = insertTabAt(L(), "g1", 99, { kind: "session", ref: "s9" });
    expect(r.groups[0].tabs.map((t) => t.ref)).toEqual(["/a", "/b", "s9"]);
  });

  it("falls back to the first group when the target is gone", () => {
    const r = insertTabAt(L(), "nope", 0, { kind: "session", ref: "s9" });
    expect(r.groups[0].tabs[0].ref).toBe("s9");
  });
});

describe("the shared palette file", () => {
  it("the palette file Rust reads is the palette the UI draws", () => {
    expect(sharedPalette).toEqual(PROJECT_PALETTE);
  });
});

describe("the pane grid in layout operations", () => {
  const f = (ref: string) => ({ kind: "file" as const, ref });
  const two: ProjectLayout = {
    groups: [
      { id: "g1", tabs: [f("a"), f("b")], activeRef: "a" },
      { id: "g2", tabs: [f("c")], activeRef: "c" },
    ],
    activeGroupId: "g1",
    weights: [0.5, 0.5],
  };
  const all = [{ id: "p", sessions: [] }];

  it("splits a tab down into a new pane under its own", () => {
    const l = splitTab(two, "b", "g1", "bottom", "n");
    expect(l.groups.map((g) => g.id)).toEqual(["g1", "n", "g2"]);
    expect(l.activeGroupId).toBe("n");
    expect(l.grid).toEqual({
      dir: "row",
      children: [
        { dir: "col", children: [{ group: "g1" }, { group: "n" }], weights: [0.5, 0.5] },
        { group: "g2" },
      ],
      weights: [0.5, 0.5],
    });
  });

  it("splits up and left as well, with the new pane first", () => {
    expect(splitTab(two, "b", "g1", "top", "n").groups.map((g) => g.id)).toEqual(["n", "g1", "g2"]);
    expect(splitTab(two, "b", "g2", "left", "n").groups.map((g) => g.id)).toEqual(["g1", "n", "g2"]);
  });

  it("still writes no grid for a sideways split", () => {
    const l = splitTab(two, "b", "g1", "right", "n");
    expect("grid" in l).toBe(false);
    expect(l.weights).toEqual([0.25, 0.25, 0.5]);
  });

  it("keeps the grid through a tab move", () => {
    const stacked = splitTab(two, "b", "g1", "bottom", "n");
    const moved = moveTab(stacked, "g2", "c", "g1", 0);
    expect(moved.grid).toEqual(stacked.grid);
  });

  it("collapses the split when a pane's last tab leaves, and drops the grid once flat", () => {
    const stacked = splitTab(two, "b", "g1", "bottom", "n");
    const emptied = moveTab(stacked, "n", "b", "g1", 0);
    const fixed = repairLayout(emptied, "p", all, "e");
    expect(fixed.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect("grid" in fixed).toBe(false);
    expect(fixed.weights).toEqual([0.5, 0.5]);
  });

  it("splitting a pane's only tab off leaves the new pane where the old one was", () => {
    const fixed = repairLayout(splitTab(two, "c", "g2", "bottom", "n"), "p", all, "e");
    expect(fixed.groups.map((g) => g.id)).toEqual(["g1", "n"]);
    expect("grid" in fixed).toBe(false);
  });

  it("throws a grid that is not a tree away and keeps every tab", () => {
    const fixed = repairLayout({ ...two, grid: 7 as never }, "p", all, "e");
    expect(fixed.groups.map((g) => g.tabs.length)).toEqual([2, 1]);
    expect("grid" in fixed).toBe(false);
  });

  it("is stable: repairing a repaired grid layout changes nothing", () => {
    const once = repairLayout(splitTab(two, "b", "g1", "bottom", "n"), "p", all, "e");
    expect(repairLayout(once, "p", all, "e")).toEqual(once);
  });
});

describe("joinGroup", () => {
  const f = (ref: string) => ({ kind: "file" as const, ref });
  const two: ProjectLayout = {
    groups: [
      { id: "g1", tabs: [f("a")], activeRef: "a" },
      { id: "g2", tabs: [f("b"), f("c")], activeRef: "c" },
    ],
    activeGroupId: "g2",
    weights: [0.5, 0.5],
  };
  it("moves every tab across, shows the one that was in front, and the repair drops the pane", () => {
    const joined = repairLayout(joinGroup(two, "g2", "g1"), "p", [{ id: "p", sessions: [] }], "e");
    expect(joined.groups).toEqual([{ id: "g1", tabs: [f("a"), f("b"), f("c")], activeRef: "c" }]);
    expect(joined.activeGroupId).toBe("g1");
    expect(joined.weights).toEqual([1]);
  });
  it("undoes a split down, leaving no grid behind", () => {
    const split = splitTab(two, "c", "g2", "bottom", "n");
    const back = repairLayout(joinGroup(split, "n", "g2"), "p", [{ id: "p", sessions: [] }], "e");
    expect(back.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect("grid" in back).toBe(false);
  });
  it("changes nothing for an unknown pane or the same pane", () => {
    expect(joinGroup(two, "zz", "g1")).toBe(two);
    expect(joinGroup(two, "g1", "g1")).toBe(two);
  });
});

describe("openBeside in a grid", () => {
  const f = (ref: string) => ({ kind: "file" as const, ref });
  const s = (ref: string) => ({ kind: "session" as const, ref });
  // A terminal on top, a file pane below it, in one column; a second column of sessions.
  const stacked: ProjectLayout = {
    groups: [
      { id: "top", tabs: [s("t1")], activeRef: "t1" },
      { id: "below", tabs: [f("old.ts")], activeRef: "old.ts" },
      { id: "side", tabs: [s("t2")], activeRef: "t2" },
    ],
    activeGroupId: "top",
    weights: [0.5, 0.5, 0.5],
    grid: {
      dir: "row",
      weights: [0.5, 0.5],
      children: [
        { dir: "col", weights: [0.5, 0.5], children: [{ group: "top" }, { group: "below" }] },
        { group: "side" },
      ],
    },
  };
  it("does not take the pane BELOW for the pane to the right", () => {
    const next = openBeside(stacked, f("new.ts"), "t1", "n");
    // The file pane is below the terminal, not right of it, and the pane to the right
    // holds only a session: a new pane is made.
    expect(next.groups.find((g) => g.id === "below")?.tabs).toHaveLength(1);
    expect(next.groups.find((g) => g.id === "n")?.tabs).toEqual([f("new.ts")]);
    expect(next.activeGroupId).toBe("n");
  });
  it("puts the new pane right of the source inside its own split", () => {
    const next = repairLayout(openBeside(stacked, f("new.ts"), "t1", "n"), "p", [
      { id: "p", sessions: [{ id: "t1" }, { id: "t2" }] as never },
    ], "e");
    const all = rects(treeOf(next)!);
    const box = { n: all.get("n")!, top: all.get("top")!, side: all.get("side")!, below: all.get("below")! };
    expect(box.n.top).toBeCloseTo(box.top.top);
    expect(box.n.left).toBeCloseTo(box.top.left + box.top.width);
    expect(box.n.left + box.n.width).toBeLessThanOrEqual(box.side.left + 1e-6);
    expect(box.below.width).toBeCloseTo(box.top.width + box.n.width);
  });
});

describe("addTabInBackground", () => {
  it("adds the tab to the active pane and keeps what was in front", () => {
    const before = L();
    const r = addTabInBackground(before, { kind: "session", ref: "w1" });
    const active = r.groups.find((g) => g.id === r.activeGroupId)!;
    const was = before.groups.find((g) => g.id === before.activeGroupId)!;
    expect(active.tabs.map((t) => t.ref)).toContain("w1");
    expect(active.activeRef).toBe(was.activeRef);
    expect(r.activeGroupId).toBe(before.activeGroupId);
    // The input is not mutated.
    expect(was.tabs.map((t) => t.ref)).not.toContain("w1");
  });
  it("leaves a tab that is already open exactly where it is", () => {
    const before = L();
    expect(addTabInBackground(before, { kind: "session", ref: "s1" })).toBe(before);
  });
  it("makes the tab active in a pane that shows nothing", () => {
    const empty: ProjectLayout = {
      groups: [{ id: "g1", tabs: [], activeRef: null }],
      activeGroupId: "g1",
      weights: [1],
    };
    const r = addTabInBackground(empty, { kind: "session", ref: "w1" });
    expect(r.groups[0].activeRef).toBe("w1");
  });
  it("returns the layout unchanged when there is no pane", () => {
    const none: ProjectLayout = { groups: [], activeGroupId: "", weights: [] };
    expect(addTabInBackground(none, { kind: "session", ref: "w1" })).toBe(none);
  });
});
