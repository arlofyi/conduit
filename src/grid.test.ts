import { describe, expect, it } from "vitest";
import type { ProjectLayout } from "./store";
import {
  dividers,
  dropZoneAt,
  evened,
  flatRow,
  isFlat,
  leaves,
  movedBoundary,
  neighbour,
  normalizeGrid,
  rects,
  setWeightsAt,
  splitLeaf,
  treeOf,
  wellFormed,
  withTree,
  zonePreview,
  type GridNode,
} from "./grid";

const leaf = (group: string): GridNode => ({ group });
const row = (children: GridNode[], weights?: number[]): GridNode => ({
  dir: "row",
  children,
  weights: weights ?? children.map(() => 1 / children.length),
});
const col = (children: GridNode[], weights?: number[]): GridNode => ({
  dir: "col",
  children,
  weights: weights ?? children.map(() => 1 / children.length),
});
const group = (id: string) => ({ id, tabs: [{ kind: "file" as const, ref: id + ".ts" }], activeRef: id + ".ts" });
const layoutOf = (ids: string[], weights: number[], grid?: unknown): ProjectLayout => ({
  groups: ids.map(group),
  activeGroupId: ids[0] ?? null,
  weights,
  ...(grid === undefined ? {} : { grid: grid as GridNode }),
});

describe("treeOf", () => {
  it("reads a layout with no grid as one row with its weights", () => {
    expect(treeOf(layoutOf(["a", "b"], [0.3, 0.7]))).toEqual(row([leaf("a"), leaf("b")], [0.3, 0.7]));
  });
  it("reads a single group as a leaf, and no groups as nothing", () => {
    expect(treeOf(layoutOf(["a"], [1]))).toEqual(leaf("a"));
    expect(treeOf(layoutOf([], []))).toBeNull();
  });
  it("falls back to one row when the stored grid is not a tree", () => {
    for (const bad of [7, "x", [1], { dir: "diagonal", children: [] }, { dir: "row", children: [] }, null]) {
      expect(treeOf(layoutOf(["a", "b"], [0.5, 0.5], bad))).toEqual(row([leaf("a"), leaf("b")]));
    }
  });
  it("gives a missing or unusable weight the average of the rest", () => {
    const t = treeOf(layoutOf(["a", "b", "c"], [0.2, Number.NaN])) as { weights: number[] };
    expect(t.weights[0]).toBeCloseTo(1 / 3);
    expect(t.weights.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
  });
});

describe("wellFormed", () => {
  it("refuses a tree deeper than any person could build", () => {
    let n: GridNode = leaf("a");
    for (let i = 0; i < 40; i++) n = { dir: i % 2 ? "row" : "col", children: [n, leaf("x" + i)], weights: [0.5, 0.5] };
    expect(wellFormed(n)).toBe(false);
  });
});

describe("normalizeGrid", () => {
  it("drops a leaf whose group is gone and collapses the split it leaves", () => {
    const t = row([leaf("a"), col([leaf("b"), leaf("c")])]);
    expect(normalizeGrid(t, ["a", "b"])).toEqual(row([leaf("a"), leaf("b")]));
    expect(normalizeGrid(t, ["b", "c"])).toEqual(col([leaf("b"), leaf("c")]));
    expect(normalizeGrid(t, ["c"])).toEqual(leaf("c"));
  });
  it("keeps the survivors' proportions when one goes", () => {
    const t = row([leaf("a"), leaf("b"), leaf("c")], [0.5, 0.25, 0.25]);
    const n = normalizeGrid(t, ["a", "c"]) as { weights: number[] };
    expect(n.weights[0]).toBeCloseTo(2 / 3);
    expect(n.weights[1]).toBeCloseTo(1 / 3);
  });
  it("absorbs a row inside a row, keeping every pane's size", () => {
    const t = row([leaf("a"), row([leaf("b"), leaf("c")], [0.25, 0.75])], [0.6, 0.4]);
    const n = normalizeGrid(t, ["a", "b", "c"])!;
    expect(leaves(n)).toEqual(["a", "b", "c"]);
    expect(isFlat(n)).toBe(true);
    const w = (n as { weights: number[] }).weights;
    expect(w[0]).toBeCloseTo(0.6);
    expect(w[1]).toBeCloseTo(0.1);
    expect(w[2]).toBeCloseTo(0.3);
  });
  it("appends a group in no leaf, so a pane is never lost", () => {
    expect(leaves(normalizeGrid(row([leaf("a"), leaf("b")]), ["a", "b", "new"]))).toEqual(["a", "b", "new"]);
    // A column at the root is wrapped, not extended: a new pane arrives beside, not under.
    const n = normalizeGrid(col([leaf("a"), leaf("b")]), ["a", "b", "new"])!;
    expect(n).toMatchObject({ dir: "row" });
    expect(leaves(n)).toEqual(["a", "b", "new"]);
  });
  it("drops a group named twice", () => {
    expect(normalizeGrid(row([leaf("a"), leaf("a"), leaf("b")]), ["a", "b"])).toEqual(row([leaf("a"), leaf("b")]));
  });
  it("is stable: repairing a repaired tree changes nothing", () => {
    const once = normalizeGrid(row([leaf("a"), col([leaf("b"), row([leaf("c"), leaf("d")])])]), ["a", "b", "c", "d"]);
    expect(normalizeGrid(once, ["a", "b", "c", "d"])).toEqual(once);
  });
});

describe("rects", () => {
  it("lays a nested tree out in percent of the workspace", () => {
    const t = row([leaf("a"), col([leaf("b"), row([leaf("c"), leaf("d")])], [0.4, 0.6])], [0.5, 0.5]);
    const r = rects(t);
    expect(r.get("a")).toEqual({ left: 0, top: 0, width: 50, height: 100 });
    expect(r.get("b")).toEqual({ left: 50, top: 0, width: 50, height: 40 });
    expect(r.get("c")).toEqual({ left: 50, top: 40, width: 25, height: 60 });
    expect(r.get("d")).toEqual({ left: 75, top: 40, width: 25, height: 60 });
  });
});

describe("withTree", () => {
  it("stores no grid for a row, so a flat layout is what it always was", () => {
    const l = withTree(layoutOf(["a", "b"], [0.5, 0.5]), row([leaf("a"), leaf("b")], [0.3, 0.7]));
    expect("grid" in l).toBe(false);
    expect(l.weights).toEqual([0.3, 0.7]);
  });
  it("keeps groups in leaf order and weights as each group's share of the width", () => {
    const t = row([col([leaf("c"), leaf("a")]), leaf("b")], [0.25, 0.75]);
    const l = withTree(layoutOf(["a", "b", "c"], []), t);
    expect(l.groups.map((g) => g.id)).toEqual(["c", "a", "b"]);
    expect(l.grid).toEqual(t);
    // What an older build draws: three columns, the stacked pair as wide as each was.
    expect(l.weights[0]).toBeCloseTo(0.2);
    expect(l.weights[1]).toBeCloseTo(0.2);
    expect(l.weights[2]).toBeCloseTo(0.6);
    expect(l.weights).toHaveLength(3);
  });
  it("round-trips through treeOf", () => {
    const t = col([leaf("a"), row([leaf("b"), leaf("c")])], [0.3, 0.7]);
    expect(treeOf(withTree(layoutOf(["a", "b", "c"], []), t))).toEqual(t);
  });
});

describe("splitLeaf", () => {
  it("halves a lone pane on any side", () => {
    expect(splitLeaf(leaf("a"), "a", "right", "n")).toEqual(row([leaf("a"), leaf("n")]));
    expect(splitLeaf(leaf("a"), "a", "left", "n")).toEqual(row([leaf("n"), leaf("a")]));
    expect(splitLeaf(leaf("a"), "a", "bottom", "n")).toEqual(col([leaf("a"), leaf("n")]));
    expect(splitLeaf(leaf("a"), "a", "top", "n")).toEqual(col([leaf("n"), leaf("a")]));
  });
  it("adds a sibling where the parent already runs that way, from the target's share only", () => {
    const t = splitLeaf(row([leaf("a"), leaf("b")], [0.4, 0.6]), "b", "left", "n");
    expect(t).toEqual(row([leaf("a"), leaf("n"), leaf("b")], [0.4, 0.3, 0.3]));
  });
  it("nests where the parent runs the other way", () => {
    const t = splitLeaf(row([leaf("a"), leaf("b")], [0.4, 0.6]), "b", "bottom", "n");
    expect(t).toEqual(row([leaf("a"), col([leaf("b"), leaf("n")])], [0.4, 0.6]));
  });
  it("changes nothing for an unknown target", () => {
    const t = row([leaf("a"), leaf("b")]);
    expect(splitLeaf(t, "zz", "right", "n")).toEqual(t);
  });
});

describe("weights", () => {
  it("sets a nested split's shares by path and ignores a wrong path or length", () => {
    const t = row([leaf("a"), col([leaf("b"), leaf("c")])]);
    expect(setWeightsAt(t, [1], [1, 3])).toEqual(row([leaf("a"), col([leaf("b"), leaf("c")], [0.25, 0.75])]));
    expect(setWeightsAt(t, [0], [1, 3])).toEqual(t);
    expect(setWeightsAt(t, [1], [1, 2, 3])).toEqual(t);
    expect(setWeightsAt(t, [1], [1, 0])).toEqual(t);
  });
  it("moves one boundary and leaves the other panes alone", () => {
    expect(movedBoundary([0.25, 0.25, 0.5], 0, 0.1, 0.05)).toEqual([0.35, 0.15000000000000002, 0.5]);
  });
  it("stops at the minimum on either side", () => {
    expect(movedBoundary([0.5, 0.5], 0, 0.9, 0.2)).toEqual([0.8, 0.19999999999999996]);
    expect(movedBoundary([0.5, 0.5], 0, -0.9, 0.2)).toEqual([0.2, 0.8]);
  });
  it("shares evenly when the pair is too small for the minimum", () => {
    expect(movedBoundary([0.1, 0.1, 0.8], 0, 0.5, 0.3)).toEqual([0.1, 0.1, 0.8]);
  });
  it("evens every split", () => {
    expect(evened(row([leaf("a"), col([leaf("b"), leaf("c")], [0.9, 0.1])], [0.8, 0.2]))).toEqual(
      row([leaf("a"), col([leaf("b"), leaf("c")])]),
    );
  });
});

describe("dividers", () => {
  it("draws one bar per boundary, bounded by its own split", () => {
    const t = row([leaf("a"), col([leaf("b"), leaf("c")], [0.4, 0.6])], [0.5, 0.5]);
    expect(dividers(t)).toEqual([
      { path: [], index: 0, dir: "row", at: 50, from: 0, length: 100, span: 100 },
      { path: [1], index: 0, dir: "col", at: 40, from: 50, length: 50, span: 100 },
    ]);
  });
  it("has none for a single pane", () => {
    expect(dividers(leaf("a"))).toEqual([]);
    expect(dividers(null)).toEqual([]);
  });
});

describe("neighbour", () => {
  //  a | b
  //    |---
  //  a | c | d
  const r = rects(row([leaf("a"), col([leaf("b"), row([leaf("c"), leaf("d")])])]));
  it("finds the pane on each side", () => {
    expect(neighbour(r, "a", "right")).toBe("b");
    expect(neighbour(r, "b", "left")).toBe("a");
    expect(neighbour(r, "b", "bottom")).toBe("c");
    expect(neighbour(r, "d", "top")).toBe("b");
    expect(neighbour(r, "d", "left")).toBe("c");
    expect(neighbour(r, "c", "left")).toBe("a");
  });
  it("is null at the edge of the workspace", () => {
    expect(neighbour(r, "a", "left")).toBeNull();
    expect(neighbour(r, "a", "top")).toBeNull();
    expect(neighbour(r, "d", "right")).toBeNull();
    expect(neighbour(r, "zz", "right")).toBeNull();
  });
  it("skips a pane that is on that side but shares no edge", () => {
    // c is below b, and to the right of a; d is right of c but not beside b's row.
    expect(neighbour(r, "b", "right")).toBeNull();
  });
});

describe("dropZoneAt", () => {
  it("splits from the outer quarter and adds a tab from the middle", () => {
    expect(dropZoneAt(10, 300, 800, 600)).toBe("left");
    expect(dropZoneAt(790, 300, 800, 600)).toBe("right");
    expect(dropZoneAt(400, 10, 800, 600)).toBe("top");
    expect(dropZoneAt(400, 590, 800, 600)).toBe("bottom");
    expect(dropZoneAt(400, 300, 800, 600)).toBe("center");
    expect(dropZoneAt(210, 160, 800, 600)).toBe("center");
  });
  it("gives a corner to the nearer edge, as a share of the pane", () => {
    expect(dropZoneAt(40, 60, 800, 600)).toBe("left"); // 5% from the left, 10% from the top
    expect(dropZoneAt(120, 30, 800, 600)).toBe("top"); // 15% from the left, 5% from the top
  });
  it("is the middle for a pane with no size", () => {
    expect(dropZoneAt(0, 0, 0, 0)).toBe("center");
  });
  it("previews the half a split will take", () => {
    expect(zonePreview("left")).toEqual({ left: 0, top: 0, width: 0.5, height: 1 });
    expect(zonePreview("bottom")).toEqual({ left: 0, top: 0.5, width: 1, height: 0.5 });
    expect(zonePreview("center")).toEqual({ left: 0, top: 0, width: 1, height: 1 });
  });
});

describe("flatRow", () => {
  it("is null for nothing and a leaf for one", () => {
    expect(flatRow([])).toBeNull();
    expect(flatRow(["a"])).toEqual(leaf("a"));
  });
});
