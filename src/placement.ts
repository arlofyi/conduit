// src/placement.ts — where a terminal sits in the stack, for panes and for the canvas.
// Pure: type-only imports from store/React/TerminalStack, so vitest runs it in a node env.
//
// Moved out of WorkspaceCenter's `placeSession` unchanged, as two functions instead of one
// that branched on canvas mode, so the live WorkspaceCenter and the routed pages place
// terminals by the same arithmetic. WorkspaceCenter still checks canvas mode FIRST: the
// canvas is global and must place nodes with no project (and so no layout) selected.
import type { CSSProperties } from "react";
import type { ProjectLayout } from "./store";
import type { CanvasNode } from "./canvas";
import type { TerminalPlacement } from "./components/TerminalStack";
import { FOOTER_H, HEADER_H, LIVE_ZOOM_MIN, nodeH, nodeW } from "./canvas";

/** How far outside the viewport a node still counts as live, in screen pixels. Generous, so
 *  scrolling a node into frame does not flash a card first. */
export const CULL_MARGIN = 400;

const hidden = (): TerminalPlacement => ({
  visible: false,
  inActiveGroup: false,
  style: { display: "none" } as CSSProperties,
});

/** Left/width percentages per group, derived from weights — no DOM measurement. */
export function geometry(weights: number[]): { left: number; width: number }[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return weights.map((w) => {
    const width = (w / sum) * 100;
    const left = acc;
    acc += width;
    return { left, width };
  });
}

/** The group holding a tab with this ref, by ref alone (borrowed tabs included), or -1. */
export function groupIndexOfRef(layout: ProjectLayout | undefined, ref: string): number {
  return layout ? layout.groups.findIndex((g) => g.tabs.some((t) => t.ref === ref)) : -1;
}

export interface PaneGeometry {
  layout: ProjectLayout | undefined;
  /** `activeGroup(layout)?.id`. */
  activeGroupId: string | undefined;
  /** Index of the maximized group, or -1. */
  maxIdx: number;
  /** Per-group slots, with the maximized group (if any) already widened to 100%. */
  geom: { left: number; width: number }[];
}

/** Pane placement: a session shows in the group whose ACTIVE tab it is. */
export function placePaneSession(sessionId: string, p: PaneGeometry): TerminalPlacement {
  // Pane mode deliberately does NOT check ownership: a layout may borrow another
  // project's session (WsTab.projectId), and `groupIndexOfRef` already hides anything
  // the layout does not hold.
  if (!p.layout) return hidden();
  const gi = groupIndexOfRef(p.layout, sessionId);
  if (gi === -1) return hidden();
  const g = p.layout.groups[gi];
  const isMax = p.maxIdx !== -1;
  // Each group always shows ITS OWN active tab — not gated on the focused group.
  // While a group is maximized, every other group's pane is hidden (kept mounted).
  const visible = g.activeRef === sessionId && (!isMax || gi === p.maxIdx);
  return {
    visible,
    // Only the active group's terminal may grab focus on reveal — restoring from
    // maximize reveals several panes at once and they must not steal the keyboard.
    inActiveGroup: p.activeGroupId === g.id,
    style: { left: `${p.geom[gi].left}%`, width: `${p.geom[gi].width}%` } as CSSProperties,
  };
}

export interface CanvasGeometry {
  nodes: CanvasNode[];
  zoom: number;
  pan: { x: number; y: number };
  /** The canvas viewport element, read at call time; null before first paint. */
  viewport: { clientWidth: number; clientHeight: number } | null;
  /** A pinch/wheel zoom is in flight. */
  zooming: boolean;
}

/**
 * Canvas placement. Membership is the node list, which spans every project: that IS the
 * global board.
 *
 * The coordinates are SCREEN pixels, not canvas units. The stack carries only
 * translate(pan) -- no scale() -- because scaling a terminal scales a rasterized glyph
 * atlas, which is the blur. Each host is therefore sized `logical x zoom` and its glyphs
 * are rasterized at `base x zoom` by TerminalView's canvasScale.
 *
 * `right`/`bottom` are cleared explicitly because .term-host is `inset: 0`, and leaving
 * them at 0 would fight the width/height set here.
 */
export function placeCanvasSession(sessionId: string, c: CanvasGeometry): TerminalPlacement {
  const node = c.nodes.find((n) => n.ref === sessionId);
  if (!node) return hidden();
  const z = c.zoom;
  // The stack carries translate(pan), so a node's screen position is its scaled
  // coordinate plus the pan. No viewport yet (first paint) counts as on-screen -- a
  // terminal that never went live would never spawn its PTY.
  const vp = c.viewport;
  const sx = node.x * z + c.pan.x;
  const sy = node.y * z + c.pan.y;
  const onScreen =
    !vp ||
    (sx + nodeW(node) * z > -CULL_MARGIN &&
      sx < vp.clientWidth + CULL_MARGIN &&
      sy + nodeH(node) * z > -CULL_MARGIN &&
      sy < vp.clientHeight + CULL_MARGIN);
  return {
    // Hidden below the legibility threshold, during a zoom gesture, or far enough
    // off-screen to be culled -- the card renders instead in every case. Hidden is
    // CSS-only, so the PTY and the xterm are untouched.
    visible: z >= LIVE_ZOOM_MIN && !c.zooming && onScreen,
    inActiveGroup: false, // never steal the keyboard just because a node scrolled by
    style: {
      left: node.x * z,
      top: (node.y + HEADER_H) * z,
      width: nodeW(node) * z,
      // Stops above the footer strip so the resize grip stays reachable -- the
      // terminal paints above the card frame and would otherwise cover it.
      height: (nodeH(node) - HEADER_H - FOOTER_H) * z,
      right: "auto",
      bottom: "auto",
      padding: `${6 * z}px ${8 * z}px`,
    } as CSSProperties,
  };
}

/** The canvas stack's transform: translate ONLY. The children are already sized and placed
 *  in screen pixels; a scale() here is what resampled the glyph atlas and made zoomed text
 *  soft. The underlay keeps its scale(), being vector content a transform renders crisply. */
export function canvasStackStyle(pan: { x: number; y: number }): CSSProperties {
  return { transform: `translate(${pan.x}px, ${pan.y}px)`, transformOrigin: "0 0" };
}
