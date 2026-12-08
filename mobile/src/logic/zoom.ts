/** Zoom/pan arithmetic for ZoomableImage. A view is `{s, x, y}`: scale about the box's
 * centre, then a translation in screen points. Pure. */
export type ZoomView = { s: number; x: number; y: number };

export const MAX_ZOOM = 8;

/** Scale `start` by `factor` keeping the point (fx, fy) -- relative to the box centre --
 * under the fingers. Clamped to 1..MAX_ZOOM (a little under 1 while pinching feels
 * elastic; `clampPan` snaps it back). */
export function pinchAround(start: ZoomView, factor: number, fx: number, fy: number): ZoomView {
  const s = Math.min(MAX_ZOOM, Math.max(0.6, start.s * factor));
  const k = s / start.s;
  return { s, x: fx - (fx - start.x) * k, y: fy - (fy - start.y) * k };
}

/** Where a gesture comes to rest: at least 1x, and never panned past the picture's edge. */
export function clampPan(v: ZoomView, box: { w: number; h: number }): ZoomView {
  if (v.s <= 1) return { s: 1, x: 0, y: 0 };
  const s = Math.min(MAX_ZOOM, v.s);
  const mx = (box.w * (s - 1)) / 2;
  const my = (box.h * (s - 1)) / 2;
  return { s, x: Math.max(-mx, Math.min(mx, v.x)), y: Math.max(-my, Math.min(my, v.y)) };
}
