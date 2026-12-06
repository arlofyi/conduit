import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import {
  exportName,
  exportScale,
  extOfDataUrl,
  svgSize,
  svgWithSize,
  useLightbox,
  zoomStep,
  type LightboxItem,
} from "../lightbox";
import { useStore } from "../store";

/** base64 of a data: URL's payload (raster images arrive base64 already). */
function dataUrlBase64(src: string): string | null {
  const m = /^data:[^,]*;base64,(.*)$/s.exec(src);
  return m ? m[1] : null;
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** A diagram rasterized to PNG (base64), flattened onto `background`. */
async function diagramPng(item: LightboxItem): Promise<string> {
  const svg = item.svg ?? "";
  const size = svgSize(svg) ?? { w: 800, h: 600 };
  const scale = exportScale(size.w, size.h);
  const w = Math.max(1, Math.round(size.w * scale));
  const h = Math.max(1, Math.round(size.h * scale));
  const img = new Image();
  img.src = `data:image/svg+xml;base64,${utf8Base64(svgWithSize(svg, w, h))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  if (item.background) {
    ctx.fillStyle = item.background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/png").split(",")[1];
}

async function saveAs(item: LightboxItem, kind: "png" | "svg" | "original"): Promise<void> {
  const toast = useStore.getState().pushToast;
  const ext = kind === "original" ? extOfDataUrl(item.src) : kind;
  const path = await save({
    defaultPath: `${exportName(item.name)}.${ext}`,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (!path) return;
  try {
    const data =
      kind === "svg"
        ? utf8Base64(item.svg ?? "")
        : kind === "png" && item.svg
          ? await diagramPng(item)
          : dataUrlBase64(item.src);
    if (!data) throw new Error("this image cannot be saved");
    await invoke("write_file_base64", { path, data });
    toast(`Saved ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast(`Could not save the image: ${String((e as Error)?.message ?? e)}`, "error");
  }
}

/**
 * Full-window viewer for an image or a diagram: wheel / trackpad pinch to zoom around the
 * pointer, drag to pan, double-click to toggle fit and 2x, Esc to close, and Save.
 * Mounted once in App, opened from anywhere through `useLightbox`.
 */
export function Lightbox() {
  const item = useLightbox((s) => s.item);
  const close = useLightbox((s) => s.close);
  if (!item) return null;
  return <LightboxView key={item.src} item={item} onClose={close} />;
}

function LightboxView({ item, onClose }: { item: LightboxItem; onClose: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [fitZoom, setFitZoom] = useState(1);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  const fit = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !natural) return;
    const r = stage.getBoundingClientRect();
    const z = Math.min((r.width - 48) / natural.w, (r.height - 48) / natural.h, 4);
    setFitZoom(z);
    setView({ zoom: z, x: 0, y: 0 });
  }, [natural]);

  useLayoutEffect(fit, [fit]);

  // Zoom keeping the point under (cx, cy) -- stage coordinates from its centre -- fixed.
  const zoomAt = useCallback((next: number, cx = 0, cy = 0) => {
    setView((v) => {
      const k = next / v.zoom;
      return { zoom: next, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "+" || e.key === "=") setView((v) => ({ ...v, zoom: zoomStep(v.zoom, 1) }));
      else if (e.key === "-") setView((v) => ({ ...v, zoom: zoomStep(v.zoom, -1) }));
      else if (e.key === "0") fit();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, fit]);

  // Non-passive, so the page never scrolls or zooms underneath.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      const cx = e.clientX - r.left - r.width / 2;
      const cy = e.clientY - r.top - r.height / 2;
      // Trackpad pinch arrives as ctrl+wheel with small deltas; a mouse wheel as big ones.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
      setView((v) => {
        const next = Math.min(32, Math.max(0.05, v.zoom * factor));
        const k = next / v.zoom;
        return { zoom: next, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    const r = stageRef.current!.getBoundingClientRect();
    const cx = e.clientX - r.left - r.width / 2;
    const cy = e.clientY - r.top - r.height / 2;
    if (Math.abs(view.zoom - fitZoom) < 0.01) zoomAt(Math.max(fitZoom * 2, 1), cx, cy);
    else fit();
  };

  return (
    <div className="lightbox" role="dialog" aria-label={item.name} aria-modal="true">
      <div className="lightbox-bar">
        <span className="lightbox-name" title={item.name}>
          {item.name}
          {natural ? ` · ${Math.round(natural.w)}×${Math.round(natural.h)}` : ""}
        </span>
        <button type="button" onClick={() => setView((v) => ({ ...v, zoom: zoomStep(v.zoom, -1) }))} title="Zoom out (−)">
          −
        </button>
        <span className="lightbox-zoom">{Math.round(view.zoom * 100)}%</span>
        <button type="button" onClick={() => setView((v) => ({ ...v, zoom: zoomStep(v.zoom, 1) }))} title="Zoom in (+)">
          +
        </button>
        <button type="button" onClick={fit} title="Fit (0)">
          Fit
        </button>
        <button type="button" onClick={() => zoomAt(1)} title="Actual size">
          1:1
        </button>
        <span className="lightbox-sep" />
        {item.svg ? (
          <>
            <button type="button" onClick={() => void saveAs(item, "png")}>
              Save PNG…
            </button>
            <button type="button" onClick={() => void saveAs(item, "svg")}>
              Save SVG…
            </button>
          </>
        ) : (
          <button type="button" onClick={() => void saveAs(item, "original")}>
            Save image…
          </button>
        )}
        <button type="button" className="lightbox-close" onClick={onClose} title="Close (Esc)" aria-label="Close">
          ✕
        </button>
      </div>
      <div
        ref={stageRef}
        className="lightbox-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        style={item.background ? { background: item.background } : undefined}
      >
        <img
          src={item.src}
          alt={item.name}
          draggable={false}
          onLoad={(e) => {
            const el = e.currentTarget;
            const s = item.svg ? svgSize(item.svg) : null;
            setNatural(s ?? { w: el.naturalWidth || 800, h: el.naturalHeight || 600 });
          }}
          style={{
            width: natural ? natural.w : undefined,
            height: natural ? natural.h : undefined,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
          }}
        />
      </div>
    </div>
  );
}
