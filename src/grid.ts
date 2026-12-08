// src/grid.ts — the pane grid: a tree of splits whose leaves are editor groups.
// Pure: type-only import from the store, so vitest runs it in a node env.
//
// A layout used to be one row of columns (`groups` + `weights`). It may now carry `grid`,
// a tree that can split a pane in either direction to any depth. Three rules hold it up:
//
//   1. ABSENT `grid` MEANS ONE ROW of every group, in order, with `weights`. That is what
//      every layout written before the grid means, so nothing old needs migrating. Read a
//      layout's tree through `treeOf`, never off the object.
//   2. `groups` IS ALWAYS IN LEAF ORDER and `weights` is always each group's share of the
//      width. A build from before the grid ignores `grid`, reads those two, and shows
//      every pane as a column: it loses the vertical arrangement and nothing else.
//   3. A FLAT layout (a single pane, or one row of panes) STORES NO `grid`, so a layout
//      that never used a vertical split is byte-for-byte what an older build writes.
//
// `withTree` is the only place that writes the three fields, which is what keeps them in
// step. `normalizeGrid` is the repair, and it runs on every layout write.
import type { EditorGroup, ProjectLayout } from "./store";

export type GridLeaf = { group: string };
export type GridSplit = { dir: "row" | "col"; children: GridNode[]; weights: number[] };
export type GridNode = GridLeaf | GridSplit;

/** A side of a pane. `left`/`right` split into a row, `top`/`bottom` into a column. */
export type Side = "left" | "right" | "top" | "bottom";
/** Where a dragged tab would land in a pane: beside it, or into it as a tab. */
export type DropZone = Side | "center";

/** A box in PERCENT of the workspace. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const isLeaf = (n: GridNode): n is GridLeaf => "group" in n;

/** Deep enough for any layout a person could build, shallow enough that a hostile or
 *  corrupt tree cannot recurse without bound. */
const MAX_DEPTH = 32;

/** Is this value shaped like a tree at all? A stored `grid` is untyped JSON on the Rust
 *  side, so it is checked here before anything walks it. Weights are NOT checked: a
 *  wrong-length or non-numeric list is repaired by `normalizeGrid`, not rejected. */
export function wellFormed(v: unknown, depth = 0): v is GridNode {
  if (!v || typeof v !== "object" || depth > MAX_DEPTH) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.group === "string") return true;
  return (
    (o.dir === "row" || o.dir === "col") &&
    Array.isArray(o.children) &&
    o.children.length > 0 &&
    o.children.every((c) => wellFormed(c, depth + 1))
  );
}

const usable = (w: unknown): number => (typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0);

function normalized(weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  return sum > 0 ? weights.map((w) => w / sum) : weights.map(() => 1 / weights.length);
}

/** One row of these groups. A single group is a leaf, not a one-child row. */
export function flatRow(ids: string[], weights: readonly unknown[] = []): GridNode | null {
  if (ids.length === 0) return null;
  if (ids.length === 1) return { group: ids[0] };
  const ws = ids.map((_, i) => usable(weights[i]));
  // A missing or unusable weight takes the average of the usable ones (1 when none are).
  const good = ws.filter((w) => w > 0);
  const avg = good.length ? good.reduce((a, b) => a + b, 0) / good.length : 1;
  return {
    dir: "row",
    children: ids.map((group) => ({ group })),
    weights: normalized(ws.map((w) => w || avg)),
  };
}

/**
 * Repair a tree against the groups that exist.
 *
 *  - a leaf whose group is gone, or that names a group already placed, is dropped;
 *  - a split left with one child becomes that child;
 *  - a split inside a split of the same direction is absorbed (no row inside a row);
 *  - a group in no leaf is appended to the root row, so a pane can never be lost;
 *  - weights are padded, cleaned and normalized per split.
 *
 * `ids` is every live group. Returns null only when there are none.
 */
export function normalizeGrid(tree: GridNode | null, ids: string[]): GridNode | null {
  if (ids.length === 0) return null;
  const live = new Set(ids);
  const seen = new Set<string>();

  const prune = (n: GridNode, depth: number): GridNode | null => {
    if (isLeaf(n)) {
      if (!live.has(n.group) || seen.has(n.group)) return null;
      seen.add(n.group);
      return { group: n.group };
    }
    if (depth > MAX_DEPTH) return null;
    const kids: GridNode[] = [];
    const ws: number[] = [];
    const given = n.children.map((_, i) => usable(n.weights?.[i]));
    const good = given.filter((w) => w > 0);
    const avg = good.length ? good.reduce((a, b) => a + b, 0) / good.length : 1;
    n.children.forEach((c, i) => {
      const kid = prune(c, depth + 1);
      if (!kid) return;
      const w = given[i] || avg;
      if (!isLeaf(kid) && kid.dir === n.dir) {
        // Absorb: the child's children take its share, in its own proportions.
        kid.children.forEach((gc, j) => {
          kids.push(gc);
          ws.push(w * kid.weights[j]);
        });
      } else {
        kids.push(kid);
        ws.push(w);
      }
    });
    if (kids.length === 0) return null;
    if (kids.length === 1) return kids[0];
    return { dir: n.dir, children: kids, weights: normalized(ws) };
  };

  let root = tree && wellFormed(tree) ? prune(tree, 0) : null;
  const missing = ids.filter((id) => !seen.has(id));
  if (missing.length) {
    const added: GridNode[] = missing.map((group) => ({ group }));
    if (!root) {
      root = flatRow(missing);
    } else if (!isLeaf(root) && root.dir === "row") {
      // Each newcomer takes an average share, as "open to the side" always has.
      const avg = 1 / root.children.length;
      root = {
        dir: "row",
        children: [...root.children, ...added],
        weights: normalized([...root.weights, ...added.map(() => avg)]),
      };
    } else {
      root = {
        dir: "row",
        children: [root, ...added],
        weights: normalized([1, ...added.map(() => 1)]),
      };
    }
  }
  return root;
}

/** The layout's tree, repaired. Null only for a layout with no groups. */
export function treeOf(layout: Pick<ProjectLayout, "groups" | "weights" | "grid">): GridNode | null {
  const ids = layout.groups.map((g) => g.id);
  const stored = wellFormed(layout.grid) ? layout.grid : flatRow(ids, layout.weights);
  return normalizeGrid(stored, ids);
}

/** Group ids, in the order the tree lays them out. */
export function leaves(n: GridNode | null): string[] {
  if (!n) return [];
  return isLeaf(n) ? [n.group] : n.children.flatMap(leaves);
}

/** A single pane, or one row of panes: what a layout could always express. */
export function isFlat(n: GridNode | null): boolean {
  return !n || isLeaf(n) || (n.dir === "row" && n.children.every(isLeaf));
}

/** Every group's box, in percent of the workspace. */
export function rects(n: GridNode | null): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const walk = (node: GridNode, box: Rect) => {
    if (isLeaf(node)) {
      out.set(node.group, box);
      return;
    }
    let acc = 0;
    node.children.forEach((c, i) => {
      const w = node.weights[i];
      walk(
        c,
        node.dir === "row"
          ? { left: box.left + acc * box.width, top: box.top, width: w * box.width, height: box.height }
          : { left: box.left, top: box.top + acc * box.height, width: box.width, height: w * box.height },
      );
      acc += w;
    });
  };
  if (n) walk(n, { left: 0, top: 0, width: 100, height: 100 });
  return out;
}

/**
 * Write a tree into a layout: `groups` in leaf order, `weights` as each group's share of
 * the width, and `grid` only when the tree is not flat. The ONE writer of those fields.
 * `groups` not in the tree keep their relative order at the end (the next repair places
 * them); a leaf naming no group is ignored.
 */
export function withTree(layout: ProjectLayout, tree: GridNode | null): ProjectLayout {
  const byId = new Map(layout.groups.map((g) => [g.id, g] as const));
  const order = leaves(tree).filter((id) => byId.has(id));
  const placed = new Set(order);
  const groups: EditorGroup[] = [
    ...order.map((id) => byId.get(id)!),
    ...layout.groups.filter((g) => !placed.has(g.id)),
  ];
  const next: ProjectLayout = { groups, activeGroupId: layout.activeGroupId, weights: [] };
  if (!tree || isLeaf(tree)) {
    next.weights = groups.map(() => 1 / (groups.length || 1));
  } else if (isFlat(tree)) {
    next.weights = [...(tree as GridSplit).weights];
  } else {
    const rs = rects(tree);
    next.weights = normalized(groups.map((g) => rs.get(g.id)?.width ?? 0));
    next.grid = tree;
  }
  // A group the tree does not hold yet still needs a weight to stay index-aligned.
  while (next.weights.length < groups.length) next.weights.push(1 / groups.length);
  return next;
}

/**
 * Put `newGroup` beside `target`. Where the target's parent already runs that way the new
 * pane is a sibling taking half the target's share; otherwise the target becomes a
 * two-pane split. An unknown target changes nothing.
 */
export function splitLeaf(tree: GridNode, target: string, side: Side, newGroup: string): GridNode {
  const dir = side === "left" || side === "right" ? "row" : "col";
  const before = side === "left" || side === "top";
  const fresh: GridLeaf = { group: newGroup };
  const walk = (n: GridNode): GridNode => {
    if (isLeaf(n)) {
      if (n.group !== target) return n;
      return { dir, children: before ? [fresh, n] : [n, fresh], weights: [0.5, 0.5] };
    }
    const i = n.children.findIndex((c) => isLeaf(c) && c.group === target);
    if (i !== -1 && n.dir === dir) {
      const half = n.weights[i] / 2;
      const children = [...n.children];
      const weights = [...n.weights];
      weights[i] = half;
      children.splice(before ? i : i + 1, 0, fresh);
      weights.splice(before ? i : i + 1, 0, half);
      return { dir: n.dir, children, weights };
    }
    return { dir: n.dir, children: n.children.map(walk), weights: [...n.weights] };
  };
  return walk(tree);
}

/** The split at `path` (child indexes from the root), or null. */
export function splitAt(tree: GridNode | null, path: readonly number[]): GridSplit | null {
  let n: GridNode | null = tree;
  for (const i of path) {
    if (!n || isLeaf(n)) return null;
    n = n.children[i] ?? null;
  }
  return n && !isLeaf(n) ? n : null;
}

/** The tree with the split at `path` given these weights. Wrong path or length: unchanged. */
export function setWeightsAt(tree: GridNode, path: readonly number[], weights: number[]): GridNode {
  const walk = (n: GridNode, depth: number): GridNode => {
    if (isLeaf(n)) return n;
    if (depth === path.length) {
      if (weights.length !== n.children.length || weights.some((w) => !(usable(w) > 0))) return n;
      return { dir: n.dir, children: n.children, weights: normalized(weights) };
    }
    return {
      dir: n.dir,
      children: n.children.map((c, i) => (i === path[depth] ? walk(c, depth + 1) : c)),
      weights: n.weights,
    };
  };
  return walk(tree, 0);
}

/** Every split with equal shares. */
export function evened(n: GridNode): GridNode {
  if (isLeaf(n)) return n;
  return {
    dir: n.dir,
    children: n.children.map(evened),
    weights: n.children.map(() => 1 / n.children.length),
  };
}

/**
 * Move the boundary after child `index` of a split by `delta` (a fraction of that split's
 * own length), keeping both neighbours at least `min`. The other children do not move.
 * `min` is capped at half the pair, so two panes too small for it still share evenly.
 */
export function movedBoundary(
  weights: readonly number[],
  index: number,
  delta: number,
  min: number,
): number[] {
  const w = [...weights];
  if (index < 0 || index + 1 >= w.length) return w;
  const pair = w[index] + w[index + 1];
  const floor = Math.min(min, pair / 2);
  const a = Math.max(floor, Math.min(pair - floor, w[index] + delta));
  w[index] = a;
  w[index + 1] = pair - a;
  return w;
}

/** A draggable boundary between two children of a split. All figures in percent of the
 *  workspace. `dir` is the SPLIT's: a `row` split has vertical bars. */
export interface Divider {
  path: number[];
  /** The boundary is after this child. */
  index: number;
  dir: "row" | "col";
  /** Where the bar is along the split's direction. */
  at: number;
  /** The bar's extent across it. */
  from: number;
  length: number;
  /** The split's own length along its direction: what a drag distance is measured against. */
  span: number;
}

export function dividers(tree: GridNode | null): Divider[] {
  const out: Divider[] = [];
  const walk = (n: GridNode, box: Rect, path: number[]) => {
    if (isLeaf(n)) return;
    const row = n.dir === "row";
    let acc = 0;
    n.children.forEach((c, i) => {
      const w = n.weights[i];
      const child: Rect = row
        ? { left: box.left + acc * box.width, top: box.top, width: w * box.width, height: box.height }
        : { left: box.left, top: box.top + acc * box.height, width: box.width, height: w * box.height };
      if (i > 0) {
        out.push({
          path,
          index: i - 1,
          dir: n.dir,
          at: row ? child.left : child.top,
          from: row ? box.top : box.left,
          length: row ? box.height : box.width,
          span: row ? box.width : box.height,
        });
      }
      walk(c, child, [...path, i]);
      acc += w;
    });
  };
  if (tree) walk(tree, { left: 0, top: 0, width: 100, height: 100 }, []);
  return out;
}

const EPS = 0.01;

/**
 * The pane to move focus to from `from`, in a direction: one that lies wholly on that side
 * and overlaps `from` across it; the nearest such, then the one sharing most of the edge.
 * Null at the edge of the workspace.
 */
export function neighbour(rs: Map<string, Rect>, from: string, side: Side): string | null {
  const a = rs.get(from);
  if (!a) return null;
  const horizontal = side === "left" || side === "right";
  let best: { id: string; gap: number; overlap: number } | null = null;
  for (const [id, b] of rs) {
    if (id === from) continue;
    const gap =
      side === "left"
        ? a.left - (b.left + b.width)
        : side === "right"
          ? b.left - (a.left + a.width)
          : side === "top"
            ? a.top - (b.top + b.height)
            : b.top - (a.top + a.height);
    if (gap < -EPS) continue;
    const overlap = horizontal
      ? Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
      : Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
    if (overlap <= EPS) continue;
    if (!best || gap < best.gap - EPS || (Math.abs(gap - best.gap) <= EPS && overlap > best.overlap)) {
      best = { id, gap, overlap };
    }
  }
  return best?.id ?? null;
}

/** How much of a pane, from each edge, splits instead of adding a tab. */
export const EDGE_ZONE = 0.25;

/**
 * Which zone of a pane a point is in. The outer quarter on each side splits that way; the
 * middle adds the tab to the pane. In a corner the nearer edge wins, measured as a share
 * of the pane so a wide pane's corners are not all "left" or "right".
 */
export function dropZoneAt(x: number, y: number, width: number, height: number): DropZone {
  if (!(width > 0) || !(height > 0)) return "center";
  const fx = Math.max(0, Math.min(1, x / width));
  const fy = Math.max(0, Math.min(1, y / height));
  const near: [Side, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ];
  const [side, d] = near.reduce((m, c) => (c[1] < m[1] ? c : m));
  return d <= EDGE_ZONE ? side : "center";
}

/** The part of a pane a drop in this zone will occupy, as fractions of the pane. This is
 *  what the drag preview draws, so it must agree with `splitLeaf`'s even halves. */
export function zonePreview(zone: DropZone): Rect {
  switch (zone) {
    case "left":
      return { left: 0, top: 0, width: 0.5, height: 1 };
    case "right":
      return { left: 0.5, top: 0, width: 0.5, height: 1 };
    case "top":
      return { left: 0, top: 0, width: 1, height: 0.5 };
    case "bottom":
      return { left: 0, top: 0.5, width: 1, height: 0.5 };
    default:
      return { left: 0, top: 0, width: 1, height: 1 };
  }
}
