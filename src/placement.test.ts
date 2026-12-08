import { describe, expect, it } from "vitest";
import type { ProjectLayout } from "./store";
import { canvasStackStyle, geometry, placeCanvasSession, placePaneSession } from "./placement";
import { LIVE_ZOOM_MIN } from "./canvas";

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
  geom: maxIdx === -1 ? geometry(layout.weights) : [{ left: 0, width: 100 }, { left: 50, width: 50 }],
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
  it("moves the stack by translate only", () => {
    expect(canvasStackStyle({ x: 3, y: 4 }).transform).toBe("translate(3px, 4px)");
  });
});
