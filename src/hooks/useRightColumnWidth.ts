import { useRef, useState } from "react";

const MIN_W = 260;
const MAX_W = 720;
const KEY = "conduit.rightWidth";

/**
 * The right column's width and its drag-to-resize, persisted (`conduit.rightWidth`), so each
 * page's column (`PageRightColumn`) opens at the width the user last set. Read once per
 * mount; only one page, and so one column, is mounted at a time.
 */
export function useRightColumnWidth() {
  const [width, setWidth] = useState<number>(() => {
    let saved = NaN;
    try {
      saved = Number(localStorage.getItem(KEY));
    } catch {
      /* storage unavailable: default width */
    }
    return saved >= MIN_W && saved <= MAX_W ? saved : 340;
  });
  const widthRef = useRef(width);
  const [dragging, setDragging] = useState(false);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(true);
    const onMove = (ev: MouseEvent) => {
      const w = Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - ev.clientX));
      widthRef.current = w;
      setWidth(w);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setDragging(false);
      try {
        localStorage.setItem(KEY, String(widthRef.current));
      } catch {
        /* storage unavailable: width lasts this visit */
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  return { width, dragging, startResize };
}
