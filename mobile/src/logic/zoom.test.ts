import { clampPan, MAX_ZOOM, pinchAround } from "./zoom";

describe("zoom", () => {
  it("keeps the pinch point under the fingers", () => {
    const v = pinchAround({ s: 1, x: 0, y: 0 }, 2, 100, -50);
    expect(v).toEqual({ s: 2, x: -100, y: 50 });
    // the point at (100,-50) in the picture's own frame stays at (100,-50) on screen
    expect(v.x + v.s * 100).toBe(100);
  });
  it("bounds the scale", () => {
    expect(pinchAround({ s: 4, x: 0, y: 0 }, 10, 0, 0).s).toBe(MAX_ZOOM);
    expect(pinchAround({ s: 1, x: 0, y: 0 }, 0.1, 0, 0).s).toBe(0.6);
  });
  it("rests at 1x or inside the picture", () => {
    expect(clampPan({ s: 0.7, x: 30, y: 30 }, { w: 100, h: 100 })).toEqual({ s: 1, x: 0, y: 0 });
    expect(clampPan({ s: 3, x: 500, y: -500 }, { w: 100, h: 200 })).toEqual({ s: 3, x: 100, y: -200 });
  });
});
