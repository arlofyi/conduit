import { describe, expect, it } from "vitest";
import { fitWidthScale, pageAt, pageTop, pagesToDraw } from "./pdf";

describe("pdf", () => {
  const heights = [800, 800, 800, 800, 800];

  it("draws the pages on screen and one either side", () => {
    expect(pagesToDraw(0, 600, heights, 16)).toEqual([0, 1]);
    expect(pagesToDraw(1700, 600, heights, 16)).toEqual([1, 2, 3]);
    expect(pagesToDraw(4000, 600, heights, 16)).toEqual([3, 4]);
    expect(pagesToDraw(0, 600, [], 16)).toEqual([]);
  });

  it("finds a page's top, for a #page=N link", () => {
    expect(pageTop(0, heights, 16)).toBe(0);
    expect(pageTop(2, heights, 16)).toBe(1632);
    expect(pageTop(99, heights, 16)).toBe(pageTop(4, heights, 16));
  });

  it("knows which page is at the top of the view", () => {
    expect(pageAt(0, heights, 16)).toBe(0);
    expect(pageAt(1700, heights, 16)).toBe(2);
    expect(pageAt(99999, heights, 16)).toBe(4);
  });

  it("fits the page to the pane's width, within bounds", () => {
    expect(fitWidthScale(612, 1224)).toBeCloseTo(2 * (1224 - 32) / 1224);
    expect(fitWidthScale(612, 100)).toBe(0.25);
    expect(fitWidthScale(0, 800)).toBe(1);
  });
});
