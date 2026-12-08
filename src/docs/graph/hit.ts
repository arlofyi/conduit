// The graph's view: where the world is on the screen, and what is under the pointer. Pure.

/** screen = world * k + (x, y). */
export interface View {
  x: number;
  y: number;
  k: number;
}

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 8;

export function toWorld(v: View, sx: number, sy: number): [number, number] {
  return [(sx - v.x) / v.k, (sy - v.y) / v.k];
}

export function toScreen(v: View, wx: number, wy: number): [number, number] {
  return [wx * v.k + v.x, wy * v.k + v.y];
}

/** Zoom by `factor`, keeping the world point under (sx, sy) where it is. */
export function zoomAbout(v: View, sx: number, sy: number, factor: number): View {
  const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.k * factor));
  const [wx, wy] = toWorld(v, sx, sy);
  return { k, x: sx - wx * k, y: sy - wy * k };
}

/**
 * The node under a world point: the nearest one whose circle (plus `slack`, so a small
 * node is not a hard target) holds the point. `positions` is x, y per node.
 */
export function nodeAt(
  positions: Float32Array,
  radius: (i: number) => number,
  wx: number,
  wy: number,
  slack: number,
): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i * 2 < positions.length; i++) {
    const dx = positions[i * 2] - wx;
    const dy = positions[i * 2 + 1] - wy;
    const d = Math.hypot(dx, dy);
    if (d <= radius(i) + slack && d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

/** A view that shows every node, with a margin, in a `w` by `h` canvas. */
export function fit(positions: Float32Array, w: number, h: number): View {
  if (positions.length === 0 || w <= 0 || h <= 0) return { x: w / 2, y: h / 2, k: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < positions.length; i += 2) {
    minX = Math.min(minX, positions[i]);
    maxX = Math.max(maxX, positions[i]);
    minY = Math.min(minY, positions[i + 1]);
    maxY = Math.max(maxY, positions[i + 1]);
  }
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const k = Math.min(1.5, Math.max(ZOOM_MIN, Math.min((w * 0.86) / spanX, (h * 0.86) / spanY)));
  return { k, x: w / 2 - ((minX + maxX) / 2) * k, y: h / 2 - ((minY + maxY) / 2) * k };
}
