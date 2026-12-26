// The way a connector takes between two cards. Pure. The bent way is ported from Midnight's
// boards (`crates/core/src/board.rs`, `elbows`): it runs only across and down, keeps clear of
// both cards and turns as little as it can.

import type { Side } from "./canvas";
import type { Rect } from "./canvasFlow";
import { formEdge, type Form } from "./canvasForms";

export type Line = "elbow" | "curved" | "straight";
type P = [number, number];

/** How far from a card a connector goes before it turns. */
const CLEAR = 20;
const CORNER = 8;

interface Tip {
  at: P;
  /** Which way the connector leaves, along one axis. */
  way: P;
  around: [P, P];
}

export interface End {
  box: Rect;
  side: Side;
  form: Form | null;
}

const WAY: Record<Side, P> = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };

/** Where the way from one point to another first meets an outline. */
function firstHit(edge: readonly (readonly [number, number])[], from: P, to: P): P | null {
  const d = [to[0] - from[0], to[1] - from[1]];
  let best = Infinity;
  edge.forEach((a, i) => {
    const b = edge[(i + 1) % edge.length];
    const s = [b[0] - a[0], b[1] - a[1]];
    const cross = d[0] * s[1] - d[1] * s[0];
    if (cross === 0) return;
    const gap = [a[0] - from[0], a[1] - from[1]];
    const t = (gap[0] * s[1] - gap[1] * s[0]) / cross;
    const u = (gap[0] * d[1] - gap[1] * d[0]) / cross;
    if (t >= -1e-4 && t <= 1.0001 && u >= -1e-4 && u <= 1.0001) best = Math.min(best, t);
  });
  return best === Infinity ? null : [from[0] + d[0] * best, from[1] + d[1] * best];
}

const middle = (r: Rect): P => [r.x + r.width / 2, r.y + r.height / 2];

function edgeOf(e: End): (readonly [number, number])[] {
  return formEdge(e.form ?? "square", e.box.width, e.box.height).map(([x, y]) => [x + e.box.x, y + e.box.y]);
}

/** The middle of a card's side, on its outline. */
function tipAt(e: End): Tip {
  const center = middle(e.box);
  const way = WAY[e.side];
  const from: P = [center[0] + (way[0] * e.box.width) / 2, center[1] + (way[1] * e.box.height) / 2];
  return {
    at: e.form ? (firstHit(edgeOf(e), from, center) ?? from) : from,
    way,
    around: [[e.box.x, e.box.y], [e.box.x + e.box.width, e.box.y + e.box.height]],
  };
}

/** Where a straight connector toward `other` leaves the outline. */
function tipToward(e: End, other: P): P {
  const center = middle(e.box);
  const dx = other[0] - center[0];
  const dy = other[1] - center[1];
  const far = (e.box.width + e.box.height) / Math.max(Math.hypot(dx, dy), 1e-3);
  // From outside, so that it is the outermost edge of a star and such.
  return firstHit(edgeOf(e), [center[0] + dx * far, center[1] + dy * far], center) ?? center;
}

/** The corners of the bent way, ends included. */
function elbows(a: Tip, b: Tip): P[] {
  const along = (b.at[0] - a.at[0]) * a.way[0] + (b.at[1] - a.at[1]) * a.way[1];
  const facing = a.way[0] === -b.way[0] && a.way[1] === -b.way[1] && along > 0;
  const clear = facing ? Math.min(CLEAR, along / 2) : CLEAR;
  const out = (t: Tip): P => [t.at[0] + t.way[0] * clear, t.at[1] + t.way[1] * clear];
  const from = out(a);
  const to = out(b);
  const half: P = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const around = [a.around, b.around];
  const lanes = (i: 0 | 1) => {
    const all = [...around.flatMap((r) => [r[0][i] - clear, r[1][i] + clear]), from[i], to[i], half[i]];
    return [...new Set(all)].sort((p, q) => p - q);
  };
  const xs = lanes(0);
  const ys = lanes(1);
  const blocked = (p: P, q: P) =>
    around.some((r) => ([0, 1] as const).every((i) => Math.min(p[i], q[i]) < r[1][i] - 0.01 && Math.max(p[i], q[i]) > r[0][i] + 0.01));
  const ways: P[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const wayOf = (x: number, y: number) => Math.max(0, ways.findIndex((w) => w[0] === x && w[1] === y));
  const index = (x: number, y: number, way: number) => (y * xs.length + x) * 4 + way;
  const start = index(xs.indexOf(from[0]), ys.indexOf(from[1]), wayOf(a.way[0], a.way[1]));
  // It arrives against the way the other end leaves (`+ 0` turns -0 into 0).
  const end = index(xs.indexOf(to[0]), ys.indexOf(to[1]), wayOf(-b.way[0] + 0, -b.way[1] + 0));
  const count = xs.length * ys.length * 4;
  const cost = new Array<number>(count).fill(Infinity);
  const back = new Array<number>(count).fill(-1);
  const done = new Array<boolean>(count).fill(false);
  cost[start] = 0;
  for (;;) {
    // At most 9 by 9 lanes, so looking for the nearest each time is quick enough.
    let i = -1;
    for (let k = 0; k < count; k++) if (!done[k] && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k;
    if (i < 0 || i === end) break;
    done[i] = true;
    const way = i % 4;
    const x = Math.floor(i / 4) % xs.length;
    const y = Math.floor(i / 4 / xs.length);
    const offer = (next: number, c: number) => {
      if (c < cost[next]) {
        cost[next] = c;
        back[next] = i;
      }
    };
    // Turning halfway looks best where it makes no other difference.
    const turning = xs[x] === half[0] || ys[y] === half[1] ? 60 : 64;
    offer(index(x, y, (way + 1) % 4), cost[i] + turning);
    offer(index(x, y, (way + 3) % 4), cost[i] + turning);
    const nx = x + ways[way][0];
    const ny = y + ways[way][1];
    if (nx < 0 || ny < 0 || nx >= xs.length || ny >= ys.length) continue;
    const p: P = [xs[x], ys[y]];
    const q: P = [xs[nx], ys[ny]];
    if (!blocked(p, q)) offer(index(nx, ny, way), cost[i] + Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]));
  }
  const points: P[] = [b.at];
  if (cost[end] < Infinity) {
    for (let i = end; i !== -1; i = back[i]) points.push([xs[Math.floor(i / 4) % xs.length], ys[Math.floor(i / 4 / xs.length)]]);
  } else {
    // One is on top of the other.
    points.push(to, a.way[0] !== 0 ? [to[0], from[1]] : [from[0], to[1]], from);
  }
  points.push(a.at);
  // Only where it turns.
  const corners: P[] = [];
  for (const p of points.reverse()) {
    const last = corners[corners.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    while (corners.length > 1) {
      const [q, r] = corners.slice(-2);
      if (!([0, 1] as const).some((i) => q[i] === r[i] && r[i] === p[i])) break;
      corners.pop();
    }
    corners.push(p);
  }
  return corners;
}

function halfway(points: readonly P[]): P {
  const long = (i: number) => Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
  let left = points.slice(1).reduce((s, _, i) => s + long(i), 0) / 2;
  for (let i = 0; i + 1 < points.length; i++) {
    const l = long(i);
    if (l >= left && l > 0) return [points[i][0] + ((points[i + 1][0] - points[i][0]) * left) / l, points[i][1] + ((points[i + 1][1] - points[i][1]) * left) / l];
    left -= l;
  }
  return points[0];
}

const s = (p: readonly number[]) => p.map((v) => Math.round(v * 100) / 100).join(" ");

/** A connector's SVG path and the point halfway along it, where its label goes. */
export function route(a: End, b: End, line: Line): { path: string; middle: P } {
  if (line === "straight") {
    const from = tipToward(a, middle(b.box));
    const to = tipToward(b, middle(a.box));
    return { path: `M${s(from)}L${s(to)}`, middle: halfway([from, to]) };
  }
  const from = tipAt(a);
  const to = tipAt(b);
  if (line === "curved") {
    const reach = Math.max(CLEAR * 2, Math.hypot(to.at[0] - from.at[0], to.at[1] - from.at[1]) / 2.5);
    const c1 = [from.at[0] + from.way[0] * reach, from.at[1] + from.way[1] * reach];
    const c2 = [to.at[0] + to.way[0] * reach, to.at[1] + to.way[1] * reach];
    const mid = ([0, 1] as const).map((i) => (from.at[i] + 3 * c1[i] + 3 * c2[i] + to.at[i]) / 8) as P;
    return { path: `M${s(from.at)}C${s(c1)} ${s(c2)} ${s(to.at)}`, middle: mid };
  }
  const points = elbows(from, to);
  let d = `M${s(points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const near = (q: P): P => {
      const l = Math.max(Math.hypot(q[0] - p[0], q[1] - p[1]), 1e-6);
      const r = Math.min(CORNER, l / 2) / l;
      return [p[0] + (q[0] - p[0]) * r, p[1] + (q[1] - p[1]) * r];
    };
    d += `L${s(near(points[i - 1]))}Q${s(p)} ${s(near(points[i + 1]))}`;
  }
  return { path: `${d}L${s(points[points.length - 1])}`, middle: halfway(points) };
}
