// src/placement.ts — where a terminal sits in the stack, for panes and for the canvas.
// Pure: type-only imports from store/React/TerminalStack, so vitest runs it in a node env.
//
// Moved out of the old WorkspaceCenter's `placeSession` unchanged, as two functions instead
// of one that branched on canvas mode: `WorkspacePage` places panes, `CanvasPage` places
// nodes. The canvas is global and must place nodes with no project (and so no layout)
// selected, which is why `placeCanvasSession` takes no layout.
import type { CSSProperties } from "react";
import type { ProjectLayout } from "./store";
import type { CanvasNode } from "./canvas";
import type { TerminalPlacement } from "./components/TerminalStack";
import { FOOTER_H, HEADER_H, LIVE_ZOOM_MIN, nodeH, nodeW } from "./canvas";
import { rects, treeOf, type Rect } from "./grid";

/** How far outside the viewport a node still counts as live, in screen pixels. Generous, so
 *  scrolling a node into frame does not flash a card first. */
export const CULL_MARGIN = 400;

const hidden = (): TerminalPlacement => ({
  visible: false,
  inActiveGroup: false,
  style: { display: "none" } as CSSProperties,
});

const FULL: Rect = { left: 0, top: 0, width: 100, height: 100 };

/** Each group's box in percent of the workspace, parallel to `layout.groups`, from the
 *  pane grid. No DOM measurement. A maximized group takes the whole workspace; the others
 *  keep their boxes (they are hidden, not moved, so nothing refits). */
export function paneRects(layout: ProjectLayout | undefined, maxIdx = -1): Rect[] {
  if (!layout) return [];
  const rs = rects(treeOf(layout));
  return layout.groups.map((g, i) => (i === maxIdx ? FULL : (rs.get(g.id) ?? FULL)));
}

/** Where a pane's HEADER sits: the top of its box. Its height is the stylesheet's
 *  (`--tabstrip-h`). */
export function chromeStyle(r: Rect): CSSProperties {
  return { left: `${r.left}%`, width: `${r.width}%`, top: `${r.top}%` };
}

/**
 * Where a pane's BODY sits (its terminal, editor or placeholder): its box less the header.
 * The stack these are children of covers the whole workspace, so the header's height is
 * taken off here, per pane, in CSS. `right`/`bottom` are cleared because the hosts are
 * `inset: 0` and a leftover 0 would fight the height set here.
 */
export function bodyStyle(r: Rect): CSSProperties {
  return {
    left: `${r.left}%`,
    width: `${r.width}%`,
    top: `calc(${r.top}% + var(--tabstrip-h))`,
    height: `calc(${r.height}% - var(--tabstrip-h))`,
    right: "auto",
    bottom: "auto",
  };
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
  /** Per-group boxes (`paneRects`), the maximized group (if any) already the whole area. */
  geom: Rect[];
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
    style: bodyStyle(p.geom[gi]),
  };
}

/** The window's size, as the viewport before the canvas element exists. A fixed typical
 *  window where there is no `window` (the node-env tests). */
function windowViewport(): { clientWidth: number; clientHeight: number } {
  const w = globalThis as { innerWidth?: number; innerHeight?: number };
  return {
    clientWidth: typeof w.innerWidth === "number" ? w.innerWidth : 1280,
    clientHeight: typeof w.innerHeight === "number" ? w.innerHeight : 800,
  };
}

export interface CanvasGeometry {
  nodes: CanvasNode[];
  zoom: number;
  pan: { x: number; y: number };
  /** The canvas viewport element, read at call time; null before first paint (the window
   *  stands in). */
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
  // coordinate plus the pan. With no viewport element yet (the page's first render) the
  // window stands in for it: the stack fills most of the window. This used to count every
  // node as on-screen so that a terminal which never went live would still spawn its PTY;
  // sessions now start headless (`useSessionStarter`), so that is no longer needed, and
  // since a canvas visit remounts its terminals it cost an xterm and a re-attach per node
  // on every visit.
  const vp = c.viewport ?? windowViewport();
  const sx = node.x * z + c.pan.x;
  const sy = node.y * z + c.pan.y;
  const onScreen =
    sx + nodeW(node) * z > -CULL_MARGIN &&
    sx < vp.clientWidth + CULL_MARGIN &&
    sy + nodeH(node) * z > -CULL_MARGIN &&
    sy < vp.clientHeight + CULL_MARGIN;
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
