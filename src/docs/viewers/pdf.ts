// Which PDF pages to draw and at what size. Pure.

/** Pixels from the top of the page column to the top of page `i` (clamped to the last). */
export function pageTop(i: number, heights: number[], gap: number): number {
  let top = 0;
  for (let k = 0; k < Math.min(i, heights.length - 1); k++) top += heights[k] + gap;
  return top;
}

/** The pages on screen, and one either side, so scrolling never shows a blank page. */
export function pagesToDraw(scrollTop: number, viewport: number, heights: number[], gap: number): number[] {
  const out: number[] = [];
  let top = 0;
  for (let i = 0; i < heights.length; i++) {
    const bottom = top + heights[i];
    if (bottom >= scrollTop && top <= scrollTop + viewport) out.push(i);
    top = bottom + gap;
  }
  if (out.length === 0) return out;
  const first = out[0];
  const last = out[out.length - 1];
  return [...(first > 0 ? [first - 1] : []), ...out, ...(last < heights.length - 1 ? [last + 1] : [])];
}

/** The scale that fits a page to the pane (16 px margin each side), between 0.25 and 4. */
export function fitWidthScale(pageWidth: number, paneWidth: number): number {
  if (pageWidth <= 0) return 1;
  return Math.min(4, Math.max(0.25, (paneWidth - 32) / pageWidth));
}

/** The page (0-based) at the top of the view: the last whose top is at or above it. */
export function pageAt(scrollTop: number, heights: number[], gap: number): number {
  let top = 0;
  let at = 0;
  for (let i = 0; i < heights.length; i++) {
    if (top > scrollTop) break;
    at = i;
    top += heights[i] + gap;
  }
  return at;
}
