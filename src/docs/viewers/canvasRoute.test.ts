import { describe, expect, it } from "vitest";
import { FORMS, formEdge, formPaths, marginsOf } from "./canvasForms";
import { route, type End } from "./canvasRoute";

const end = (x: number, y: number, side: End["side"], form: End["form"] = null): End => ({ box: { x, y, width: 100, height: 100 }, side, form });

describe("shapes", () => {
  it("every shape draws inside its box and leaves room to write", () => {
    for (const [form] of FORMS) {
      expect(formPaths(form, 160, 120).edge).toMatch(/^M[^N]*Z$/);
      for (const [x, y] of formEdge(form, 160, 120)) {
        expect(x).toBeGreaterThanOrEqual(-0.01);
        expect(x).toBeLessThanOrEqual(160.01);
        expect(y).toBeGreaterThanOrEqual(-0.01);
        expect(y).toBeLessThanOrEqual(123);
      }
      const [l, t, r, b] = marginsOf(form);
      expect(l + r).toBeLessThan(0.6);
      expect(t + b).toBeLessThan(0.7);
    }
  });
});

describe("connector ways", () => {
  const numbers = (path: string) => (path.match(/-?[\d.]+/g) ?? []).map(Number);

  it("runs straight between cards that face each other", () => {
    expect(route(end(0, 0, "right"), end(300, 0, "left"), "elbow")).toEqual({ path: "M100 50L300 50", middle: [200, 50] });
  });
  it("turns halfway between cards that are not level", () => {
    const r = route(end(0, 0, "right"), end(300, 200, "left"), "elbow");
    expect(r.middle[0]).toBe(200);
    expect(r.path).toContain("Q200 50");
    expect(r.path).toContain("Q200 250");
  });
  it("goes around the cards rather than through them", () => {
    const r = route(end(0, 0, "left"), end(300, 0, "right"), "elbow");
    const ys = numbers(r.path).filter((_, i) => i % 2 === 1);
    expect(Math.min(...ys) <= -20 || Math.max(...ys) >= 120).toBe(true);
  });
  it("still draws when one card lies on the other", () => {
    expect(route(end(0, 0, "right"), end(10, 10, "left"), "elbow").path).not.toMatch(/NaN|Infinity/);
  });
  it("ends on the outline of a shape, not on its box", () => {
    // Halfway up the right side of a triangle.
    expect(route(end(0, 0, "right", "triangle"), end(300, 0, "left"), "curved").path).toMatch(/^M75 50C/);
    expect(route(end(0, 0, "right", "ellipse"), end(0, 300, "left"), "straight").path).toBe("M50 100L50 300");
  });
});
