// How a canvas file is laid out on the board: sides, sections, snapping. Pure; the file
// itself is `canvas.ts`, the drawing `CanvasFileView.tsx`.

import type { CanvasEdge, CanvasNode, Side } from "./canvas";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SIDES: readonly string[] = ["top", "right", "bottom", "left"];

export function isSide(v: unknown): v is Side {
  return typeof v === "string" && SIDES.includes(v);
}

/** The sides a connector between two cards leaves and arrives by, when the file names none. */
export function facingSides(a: Rect, b: Rect): { from: Side; to: Side } {
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  // The gap between the cards on each axis, not the distance between centres: a wide card
  // above another is joined top to bottom however far apart their centres are.
  const gapX = Math.abs(dx) - (a.width + b.width) / 2;
  const gapY = Math.abs(dy) - (a.height + b.height) / 2;
  if (gapX >= gapY) return dx >= 0 ? { from: "right", to: "left" } : { from: "left", to: "right" };
  return dy >= 0 ? { from: "bottom", to: "top" } : { from: "top", to: "bottom" };
}

/** The sides an edge is drawn at: the file's where it says, else the facing ones. */
export function edgeSides(e: CanvasEdge, a: Rect, b: Rect): { from: Side; to: Side } {
  const facing = facingSides(a, b);
  return { from: isSide(e.fromSide) ? e.fromSide : facing.from, to: isSide(e.toSide) ? e.toSide : facing.to };
}

function inside(outer: Rect, r: Rect): boolean {
  return r.x >= outer.x && r.y >= outer.y && r.x + r.width <= outer.x + outer.width && r.y + r.height <= outer.y + outer.height;
}

/** What moves when `ids` are dragged: them, and everything lying wholly inside a section
 *  among them. Asked once, as a drag starts, so a section never picks up or drops a card on
 *  the way. */
export function movingWith(ids: Iterable<string>, nodes: readonly CanvasNode[]): Set<string> {
  const out = new Set(ids);
  for (const g of nodes) {
    if (g.type !== "group" || !out.has(g.id)) continue;
    for (const n of nodes) if (n.id !== g.id && inside(g, n)) out.add(n.id);
  }
  return out;
}

/** The box around some rectangles, or null for none. */
export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

/** Between a note and the next one, and between a shape and the next, which a connector
 *  joins (Midnight's `NOTE_GAP` and `BLOCK_GAP`). */
export const NOTE_GAP = 24;
export const SHAPE_GAP = 96;

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/** The first free place beside a card, in the direction of one of its sides. */
export function nextSpot(of: Rect, side: Side, others: readonly Rect[], gap: number): { x: number; y: number } {
  const dx = side === "right" ? 1 : side === "left" ? -1 : 0;
  const dy = side === "bottom" ? 1 : side === "top" ? -1 : 0;
  const place = (i: number) => ({ x: of.x + dx * (of.width + gap) * i, y: of.y + dy * (of.height + gap) * i });
  for (let i = 1; i < 60; i++) {
    const at = place(i);
    if (!others.some((o) => overlaps({ ...of, ...at }, o))) return at;
  }
  return place(1);
}

/** Cards put in a grid where they are, in the order they are read: as many columns as the
 *  first row they make now, every column as wide and row as high as its largest card. */
export function tidy(cards: readonly (Rect & { id: string })[]): Map<string, { x: number; y: number }> {
  const box = boundsOf(cards);
  if (!box) return new Map();
  const left = [...cards].sort((a, b) => a.y - b.y);
  const rows: (typeof left)[] = [];
  for (const c of left) {
    const row = rows[rows.length - 1];
    // In the same row while its middle is above the bottom of the row's first card.
    if (row && c.y + c.height / 2 < row[0].y + row[0].height) row.push(c);
    else rows.push([c]);
  }
  rows.forEach((r) => r.sort((a, b) => a.x - b.x));
  const columns = Math.max(...rows.map((r) => r.length));
  const all = rows.flat();
  const col = (i: number) => i % columns;
  const row = (i: number) => Math.floor(i / columns);
  const most = (of: (i: number) => number, size: "width" | "height", n: number) =>
    Array.from({ length: n }, (_, k) => Math.max(...all.filter((_, i) => of(i) === k).map((c) => c[size])));
  const starts = (sizes: number[], from: number) => sizes.map((_, i) => sizes.slice(0, i).reduce((at, size) => at + size + NOTE_GAP, from));
  const xs = starts(most(col, "width", columns), box.x);
  const ys = starts(most(row, "height", Math.ceil(all.length / columns)), box.y);
  return new Map(all.map((c, i) => [c.id, { x: xs[col(i)], y: ys[row(i)] }]));
}

/** Where to look from to see all of `b` in a view this size, never larger than life. The
 *  tools along the bottom are left clear. */
export function lookAt(b: Rect, width: number, height: number): { x: number; y: number; zoom: number } {
  const room = { width: width - 48, height: height - 130 };
  const zoom = Math.max(0.1, Math.min(1, room.width / Math.max(1, b.width), room.height / Math.max(1, b.height)));
  return { zoom, x: width / 2 - (b.x + b.width / 2) * zoom, y: 45 + room.height / 2 - (b.y + b.height / 2) * zoom };
}

/** Where the bar over a selection goes, so that all of it can be reached: how far to push it
 *  sideways, and whether it has to sit under the cards. `box` and `room` are in pixels. */
export function barAt(box: Rect, bar: { width: number; height: number }, room: { width: number }): { shift: number; below: boolean } {
  const left = box.x + box.width / 2 - bar.width / 2;
  const wanted = Math.max(8, Math.min(left, room.width - 8 - bar.width));
  return { shift: Math.round(wanted - left), below: box.y < bar.height + 22 };
}

export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

/** The nudge that lines a moving box up with a still one (edges and centres), at most
 *  `within`, and the lines to draw for it. */
export function snap(moving: Rect, still: readonly Rect[], within: number): { dx: number; dy: number; guides: Guide[] } {
  const axis = (pos: "x" | "y", size: "width" | "height") => {
    let best: { d: number; at: number; other: Rect } | null = null;
    for (const mine of [0, 0.5, 1]) {
      const a = moving[pos] + moving[size] * mine;
      for (const other of still) {
        for (const theirs of [0, 0.5, 1]) {
          const at = other[pos] + other[size] * theirs;
          const d = at - a;
          if (Math.abs(d) <= within && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at, other };
        }
      }
    }
    return best;
  };
  const bx = axis("x", "width");
  const by = axis("y", "height");
  const dx = bx?.d ?? 0;
  const dy = by?.d ?? 0;
  const guides: Guide[] = [];
  const at = { ...moving, x: moving.x + dx, y: moving.y + dy };
  if (bx) {
    const box = boundsOf([at, bx.other])!;
    guides.push({ axis: "x", at: bx.at, from: box.y, to: box.y + box.height });
  }
  if (by) {
    const box = boundsOf([at, by.other])!;
    guides.push({ axis: "y", at: by.at, from: box.x, to: box.x + box.width });
  }
  return { dx, dy, guides };
}

export type Tool = "select" | "hand" | "sticky" | "text" | "shape" | "section" | "connector";

export type BoardAction =
  | { kind: "tool"; tool: Tool }
  | { kind: "nudge"; dx: number; dy: number }
  | { kind: "file" | "undo" | "redo" | "duplicate" | "copy" | "paste" | "delete" | "all" | "escape" | "edit" | "fit" | "actual" };

/** What a key does on the board. Bare letters pick a tool; null leaves the key alone. */
export function boardKey(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): BoardAction | null {
  const key = e.key.toLowerCase();
  if (e.altKey) return null;
  if (e.metaKey || e.ctrlKey) {
    if (key === "z") return { kind: e.shiftKey ? "redo" : "undo" };
    if (e.shiftKey) return null;
    if (key === "y" && e.ctrlKey) return { kind: "redo" };
    if (key === "d") return { kind: "duplicate" };
    if (key === "c") return { kind: "copy" };
    if (key === "v") return { kind: "paste" };
    if (key === "a") return { kind: "all" };
    return null;
  }
  const step = e.shiftKey ? 10 : 1;
  if (key === "arrowleft") return { kind: "nudge", dx: -step, dy: 0 };
  if (key === "arrowright") return { kind: "nudge", dx: step, dy: 0 };
  if (key === "arrowup") return { kind: "nudge", dx: 0, dy: -step };
  if (key === "arrowdown") return { kind: "nudge", dx: 0, dy: step };
  // The digit's key, not its character: Shift+1 types another character on every layout.
  if (e.shiftKey) return e.code === "Digit1" ? { kind: "fit" } : e.code === "Digit0" ? { kind: "actual" } : null;
  if (key === "delete" || key === "backspace") return { kind: "delete" };
  if (key === "escape") return { kind: "escape" };
  if (key === "enter") return { kind: "edit" };
  if (key === "i") return { kind: "file" };
  const tools: Record<string, Tool> = { v: "select", h: "hand", s: "sticky", t: "text", r: "shape", f: "section", c: "connector" };
  return tools[key] ? { kind: "tool", tool: tools[key] } : null;
}

/** Undo and redo over whole values: an edit forgets what was undone. */
export interface History<T> {
  past: T[];
  now: T;
  future: T[];
}
export const HISTORY_MAX = 100;

export const startHistory = <T,>(now: T): History<T> => ({ past: [], now, future: [] });
export const record = <T,>(h: History<T>, next: T): History<T> => ({ past: [...h.past, h.now].slice(-HISTORY_MAX), now: next, future: [] });
/** Change what is there now without a step of its own: a new note and what is first typed in
 *  it are undone together. */
export const amend = <T,>(h: History<T>, next: T): History<T> => ({ past: h.past, now: next, future: [] });
export const undo = <T,>(h: History<T>): History<T> =>
  h.past.length === 0 ? h : { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] };
export const redo = <T,>(h: History<T>): History<T> =>
  h.future.length === 0 ? h : { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) };
