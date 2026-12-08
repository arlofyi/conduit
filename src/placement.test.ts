import { describe, expect, it } from "vitest";
import type { ProjectLayout } from "./store";
import { bodyStyle, canvasStackStyle, chromeStyle, paneRects, placeCanvasSession, placePaneSession } from "./placement";
import { CARD_H, CARD_W, FOOTER_H, HEADER_H, LIVE_ZOOM_MIN } from "./canvas";

const layout: ProjectLayout = {
  groups: [
    { id: "g1", activeRef: "a", tabs: [{ kind: "session", ref: "a" }, { kind: "session", ref: "b" }] },
    { id: "g2", activeRef: "x", tabs: [{ kind: "session", ref: "x", projectId: "other" }] },
  ],
  activeGroupId: "g2",
  weights: [0.5, 0.5],
};
const pane = (maxIdx = -1) => ({
  layout,
  activeGroupId: "g2",
  maxIdx,
  geom: paneRects(layout, maxIdx),
});

describe("paneRects", () => {
  const stacked: ProjectLayout = {
    ...layout,
    grid: { dir: "col", children: [{ group: "g1" }, { group: "g2" }], weights: [0.25, 0.75] },
  };
  it("is one row of columns for a layout with no grid", () => {
    expect(paneRects(layout)).toEqual([
      { left: 0, top: 0, width: 50, height: 100 },
      { left: 50, top: 0, width: 50, height: 100 },
    ]);
  });
  it("follows the grid, parallel to the groups", () => {
    expect(paneRects(stacked)).toEqual([
      { left: 0, top: 0, width: 100, height: 25 },
      { left: 0, top: 25, width: 100, height: 75 },
    ]);
  });
  it("gives a maximized group the whole workspace and leaves the others where they were", () => {
    expect(paneRects(stacked, 1)).toEqual([
      { left: 0, top: 0, width: 100, height: 25 },
      { left: 0, top: 0, width: 100, height: 100 },
    ]);
  });
  it("puts the header at the top of the box and the body under it", () => {
    const r = paneRects(stacked)[1];
    expect(chromeStyle(r)).toEqual({ left: "0%", width: "100%", top: "25%" });
    expect(bodyStyle(r)).toEqual({
      left: "0%",
      width: "100%",
      top: "calc(25% + var(--tabstrip-h))",
      height: "calc(75% - var(--tabstrip-h))",
      right: "auto",
      bottom: "auto",
    });
  });
});

describe("placePaneSession", () => {
  it("shows each group's own active tab, borrowed included, in its slot", () => {
    expect(placePaneSession("a", pane())).toMatchObject({ visible: true, inActiveGroup: false, style: { left: "0%", width: "50%" } });
    expect(placePaneSession("x", pane())).toMatchObject({ visible: true, inActiveGroup: true, style: { left: "50%" } });
    expect(placePaneSession("b", pane()).visible).toBe(false);
  });
  it("hides a session with no tab, and everything with no layout", () => {
    expect(placePaneSession("zz", pane()).style).toEqual({ display: "none" });
    expect(placePaneSession("a", { ...pane(), layout: undefined }).visible).toBe(false);
  });
  it("hides the other groups while one is maximized", () => {
    expect(placePaneSession("a", pane(0)).visible).toBe(true);
    expect(placePaneSession("x", pane(0)).visible).toBe(false);
  });
});

describe("placeCanvasSession", () => {
  const base = { nodes: [{ ref: "a", projectId: "p", x: 10, y: 20 }], zoom: 1, pan: { x: 0, y: 0 }, viewport: null, zooming: false };
  it("places a node in screen pixels and never claims focus", () => {
    const p = placeCanvasSession("a", base);
    expect(p.visible).toBe(true);
    expect(p.inActiveGroup).toBe(false);
    expect(p.style).toMatchObject({ left: 10, right: "auto", bottom: "auto" });
  });
  it("hides below the live zoom, mid-gesture, off-screen, and for a session with no node", () => {
    expect(placeCanvasSession("a", { ...base, zoom: LIVE_ZOOM_MIN / 2 }).visible).toBe(false);
    expect(placeCanvasSession("a", { ...base, zooming: true }).visible).toBe(false);
    expect(placeCanvasSession("a", { ...base, pan: { x: 5000, y: 0 }, viewport: { clientWidth: 800, clientHeight: 600 } }).visible).toBe(false);
    expect(placeCanvasSession("b", base).style).toEqual({ display: "none" });
  });
  it("with no viewport yet, culls against the window instead of mounting every node", () => {
    // The page's first render has no viewport element; every node counting as on-screen
    // mounted (and re-attached) every board terminal on every canvas visit.
    const far = { ...base, nodes: [{ ref: "a", projectId: "p", x: 20000, y: 20000 }] };
    expect(placeCanvasSession("a", far).visible).toBe(false);
    const origin = { ...base, nodes: [{ ref: "a", projectId: "p", x: 0, y: 0 }] };
    expect(placeCanvasSession("a", origin).visible).toBe(true);
  });
  it("scales position, size and padding by the zoom and leaves the pan to the stack", () => {
    const z = 1.5;
    const p = placeCanvasSession("a", { ...base, zoom: z, pan: { x: 120, y: -40 } });
    expect(p.visible).toBe(true);
    expect(p.style).toEqual({
      left: 10 * z, // node.x * zoom: the pan is NOT added here, the stack's translate carries it
      top: (20 + HEADER_H) * z,
      width: CARD_W * z,
      height: (CARD_H - HEADER_H - FOOTER_H) * z,
      right: "auto",
      bottom: "auto",
      padding: `${6 * z}px ${8 * z}px`,
    });
  });
  it("moves the stack by translate only", () => {
    expect(canvasStackStyle({ x: 3, y: 4 }).transform).toBe("translate(3px, 4px)");
  });
});
