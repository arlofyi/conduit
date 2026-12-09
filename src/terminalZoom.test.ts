import { describe, expect, it } from "vitest";
import { CARD_H, CARD_W, LIVE_ZOOM_MIN, MAX_ZOOM, addNodeAt, emptyCanvas } from "./canvas";
import { FONT_LADDER, fitSnapped, fontForZoom, resetZoom, rungsFor, snapZoom } from "./terminalZoom";

describe("FONT_LADDER", () => {
  it("is strictly ascending integers", () => {
    for (let i = 1; i < FONT_LADDER.length; i++) {
      expect(FONT_LADDER[i]).toBeGreaterThan(FONT_LADDER[i - 1]);
      expect(Number.isInteger(FONT_LADDER[i])).toBe(true);
    }
  });
});

describe("rungsFor", () => {
  it("keeps only rungs whose zoom is legible and within range", () => {
    const rungs = rungsFor(13);
    for (const font of rungs) {
      const zoom = font / 13;
      expect(zoom).toBeGreaterThanOrEqual(LIVE_ZOOM_MIN);
      expect(zoom).toBeLessThanOrEqual(MAX_ZOOM);
    }
    // 13 itself is 1.0 and must always survive: it is the unzoomed state.
    expect(rungs).toContain(13);
  });

  it("never returns an empty ladder, whatever the base", () => {
    for (const base of [8, 10, 13, 16, 20]) {
      expect(rungsFor(base).length).toBeGreaterThan(0);
    }
  });
});

describe("snapZoom", () => {
  it("leaves 1.0 exactly alone", () => {
    expect(snapZoom(1, 13)).toBe(1);
  });

  it("snaps to the nearest rung", () => {
    // 9/13 = 0.6923, 10/13 = 0.7692. 0.70 is nearer the first.
    expect(snapZoom(0.7, 13)).toBeCloseTo(9 / 13, 6);
    expect(snapZoom(0.75, 13)).toBeCloseTo(10 / 13, 6);
  });

  it("does not snap below the legibility floor, where no terminal renders", () => {
    expect(snapZoom(0.3, 13)).toBe(0.3);
  });

  it("clamps rather than snapping past the top of the range", () => {
    expect(snapZoom(5, 13)).toBe(MAX_ZOOM);
  });
});

describe("fontForZoom", () => {
  it("returns the base at zoom 1", () => {
    expect(fontForZoom(1, 13)).toBe(13);
  });

  it("returns an integer at every rung", () => {
    for (const font of rungsFor(13)) {
      expect(fontForZoom(font / 13, 13)).toBe(font);
    }
  });

  it("returns the smallest rung below the legibility floor", () => {
    expect(fontForZoom(0.1, 13)).toBe(rungsFor(13)[0]);
  });
});

describe("fitSnapped", () => {
  // Two cards far from the board's origin: where the old Fit went wrong.
  const far = addNodeAt(addNodeAt(emptyCanvas(), "a", "p", 5000, 4000), "b", "p", 6400, 4900);
  const W = 1400;
  const H = 900;

  it("lands on a rung", () => {
    const f = fitSnapped(far, W, H, 13);
    expect(f.zoom).toBe(snapZoom(f.zoom, 13));
  });

  it("keeps the middle of the content in the middle of the view", () => {
    const f = fitSnapped(far, W, H, 13);
    const midX = (5000 + 6400 + CARD_W) / 2;
    const midY = (4000 + 4900 + CARD_H) / 2;
    expect(midX * f.zoom + f.pan.x).toBeCloseTo(W / 2, 6);
    expect(midY * f.zoom + f.pan.y).toBeCloseTo(H / 2, 6);
  });

  it("leaves every card inside the view", () => {
    const f = fitSnapped(far, W, H, 13);
    for (const n of f.nodes) {
      expect(n.x * f.zoom + f.pan.x).toBeGreaterThanOrEqual(0);
      expect((n.x + CARD_W) * f.zoom + f.pan.x).toBeLessThanOrEqual(W);
      expect(n.y * f.zoom + f.pan.y).toBeGreaterThanOrEqual(0);
      expect((n.y + CARD_H) * f.zoom + f.pan.y).toBeLessThanOrEqual(H);
    }
  });
});

describe("resetZoom", () => {
  it("goes to 100% about the middle of the view", () => {
    const s = { ...emptyCanvas(), zoom: 0.5, pan: { x: -1500, y: -1100 } };
    // The board point in the middle of an 1000 x 600 view before the reset.
    const cx = (500 - s.pan.x) / s.zoom;
    const cy = (300 - s.pan.y) / s.zoom;
    const out = resetZoom(s, 1000, 600);
    expect(out.zoom).toBe(1);
    expect(cx * out.zoom + out.pan.x).toBeCloseTo(500, 6);
    expect(cy * out.zoom + out.pan.y).toBeCloseTo(300, 6);
  });

  it("changes nothing at 100%", () => {
    const s = { ...emptyCanvas(), pan: { x: 3, y: 4 } };
    expect(resetZoom(s, 1000, 600)).toBe(s);
  });
});
