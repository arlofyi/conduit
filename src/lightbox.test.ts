import { describe, expect, it } from "vitest";
import { exportName, exportScale, extOfDataUrl, svgSize, svgWithSize, zoomStep } from "./lightbox";

describe("lightbox helpers", () => {
  it("reads an SVG's size from its viewBox, else width/height", () => {
    expect(svgSize('<svg width="100%" viewBox="0 0 640.5 200">')).toEqual({ w: 640.5, h: 200 });
    expect(svgSize('<svg width="30" height="20px">')).toEqual({ w: 30, h: 20 });
    expect(svgSize("<svg>")).toBeNull();
  });

  it("pins an SVG to pixel dimensions, dropping mermaid's max-width style", () => {
    const out = svgWithSize('<svg id="a" width="100%" style="max-width: 640px;" viewBox="0 0 1 1"><g/></svg>', 6, 3);
    expect(out).toBe('<svg id="a" viewBox="0 0 1 1" width="6" height="3"><g/></svg>');
  });

  it("exports crisp but bounded", () => {
    expect(exportScale(100, 50)).toBe(3);
    expect(exportScale(8192, 100)).toBe(1);
    expect(exportScale(20000, 100)).toBeCloseTo(0.4096);
    expect(exportScale(0, 0)).toBe(1);
  });

  it("zooms in notches within bounds", () => {
    expect(zoomStep(1, 1)).toBe(1.25);
    expect(zoomStep(1, -1)).toBe(0.8);
    expect(zoomStep(32, 1)).toBe(32);
    expect(zoomStep(0.05, -1)).toBe(0.05);
  });

  it("names exports after the file", () => {
    expect(exportName("/a/b/diagram.final.png")).toBe("diagram.final");
    expect(exportName("C:\\x\\Shot 1.jpg")).toBe("Shot 1");
    expect(exportName("a<b>:c")).toBe("a_b_c");
    expect(exportName("")).toBe("image");
  });

  it("maps data URL types to extensions", () => {
    expect(extOfDataUrl("data:image/jpeg;base64,x")).toBe("jpg");
    expect(extOfDataUrl("data:image/svg+xml;charset=utf-8,x")).toBe("svg");
    expect(extOfDataUrl("data:image/webp;base64,x")).toBe("webp");
    expect(extOfDataUrl("blob:x")).toBe("png");
  });
});
