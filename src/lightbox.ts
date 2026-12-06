// The image/diagram viewer's state, and the pure bits of its export. A tiny store of its
// own (not the app store): it is window-local, never persisted, and any view can open it.

import { create } from "zustand";

export interface LightboxItem {
  /** What the <img> shows: a data: URL (raster) or an SVG data: URL (diagram). */
  src: string;
  /** Suggested file name, without extension. */
  name: string;
  /** The diagram's SVG markup, when it is one: offered as "Save as SVG" too. */
  svg?: string;
  /** Background to flatten a transparent diagram onto when it is saved as PNG. */
  background?: string;
}

export const useLightbox = create<{
  item: LightboxItem | null;
  open: (item: LightboxItem) => void;
  close: () => void;
}>((set) => ({
  item: null,
  open: (item) => set({ item }),
  close: () => set({ item: null }),
}));

/** A diagram's SVG as an <img>-safe data URL (script-inert in an img context). */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Natural size of an SVG from its viewBox (mermaid writes width="100%"). */
export function svgSize(svg: string): { w: number; h: number } | null {
  const vb = /viewBox\s*=\s*"\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/i.exec(svg);
  if (vb) return { w: Number(vb[1]), h: Number(vb[2]) };
  const w = /\swidth\s*=\s*"([\d.]+)(?:px)?"/i.exec(svg);
  const h = /\sheight\s*=\s*"([\d.]+)(?:px)?"/i.exec(svg);
  return w && h ? { w: Number(w[1]), h: Number(h[1]) } : null;
}

/** Give an SVG explicit pixel dimensions so it rasterizes at a known size. */
export function svgWithSize(svg: string, w: number, h: number): string {
  return svg.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const rest = attrs
      .replace(/\s(width|height)\s*=\s*"[^"]*"/gi, "")
      .replace(/\sstyle\s*=\s*"[^"]*"/i, "");
    return `<svg${rest} width="${w}" height="${h}">`;
  });
}

/** Scale for exporting a diagram as PNG: crisp (3x) but never past `maxSide` pixels. */
export function exportScale(w: number, h: number, maxSide = 8192, want = 3): number {
  if (w <= 0 || h <= 0) return 1;
  return Math.max(0.1, Math.min(want, maxSide / Math.max(w, h)));
}

/** The next zoom step (1.25x per notch), clamped to 5%..3200%. */
export function zoomStep(zoom: number, dir: 1 | -1): number {
  return Math.min(32, Math.max(0.05, dir > 0 ? zoom * 1.25 : zoom / 1.25));
}

/** A safe default file name from a path or label: its base name, no extension. */
export function exportName(label: string): string {
  const base = label.split(/[\\/]/).pop() ?? label;
  const stem = base.replace(/\.[^.]+$/, "").replace(/[^\w.\- ]+/g, "_").trim();
  return stem || "image";
}

/** Extension for a data: URL's MIME type. */
export function extOfDataUrl(src: string): string {
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(src);
  const t = (m?.[1] ?? "png").toLowerCase();
  return t === "jpeg" ? "jpg" : t === "svg+xml" ? "svg" : t === "x-icon" ? "ico" : t;
}
