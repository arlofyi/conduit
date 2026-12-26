import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { VaultAsset } from "../types";
import { OpenInApp } from "./OpenInApp";
import { fitWidthScale, pageAt, pageTop, pagesToDraw } from "./pdf";
import { openSidecar } from "../sidecarOpen";
import { sidecarPath } from "../sidecar";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const GAP = 16;

type Doc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;

function bytesOf(a: VaultAsset): Uint8Array {
  const bin = atob(a.base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * A PDF, read-only: pages drawn to canvases as they scroll into view, with a text layer for
 * selection. Nothing is fetched from the network (fonts and character maps come from the
 * app), no eval, no WebAssembly; the file is never written. `page` (from a `#page=N` link)
 * scrolls there.
 */
export function PdfView({ path, page, header }: { path: string; page: number | null; header?: React.ReactNode }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [scale, setScale] = useState(1);
  const [shown, setShown] = useState<number[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    let loaded: Doc | null = null;
    setDoc(null);
    setError(null);
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) =>
        pdfjs.getDocument({
          data: bytesOf(a),
          isEvalSupported: false,
          useSystemFonts: true,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdfjs/standard_fonts/",
        }).promise,
      )
      .then(async (d) => {
        if (!live) return void d.destroy();
        loaded = d;
        const out: { w: number; h: number }[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const vp = (await d.getPage(i)).getViewport({ scale: 1 });
          out.push({ w: vp.width, h: vp.height });
        }
        if (!live) return;
        setSizes(out);
        setDoc(d);
        const pane = scrollRef.current?.clientWidth ?? 800;
        setScale(fitWidthScale(out[0]?.w ?? 0, pane));
      })
      .catch((e: unknown) => {
        if (!live) return;
        const name = (e as { name?: string })?.name;
        setError(
          name === "PasswordException"
            ? "This PDF is protected by a password."
            : String(e).includes("too large")
              ? "This PDF is too large to show here."
              : "This PDF could not be read.",
        );
      });
    return () => {
      live = false;
      void loaded?.destroy();
    };
  }, [path]);

  const heights = sizes.map((s) => s.h * scale);
  const update = () => {
    const el = scrollRef.current;
    if (el) setShown(pagesToDraw(el.scrollTop, el.clientHeight, heights, GAP));
  };
  useEffect(update, [doc, scale, sizes.length]);
  useEffect(() => {
    if (!doc || page === null || !scrollRef.current) return;
    scrollRef.current.scrollTop = pageTop(page - 1, heights, GAP);
    update();
    // Only when the page asked for, or the document, changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, page]);

  if (error) {
    return (
      <div className="docs-notice">
        <p>{error}</p>
        <OpenInApp path={path} />
      </div>
    );
  }
  return (
    <div className="docs-pdf">
      <div className="docs-pdf-head">
        {header}
        <span className="docs-change-meta">{doc ? `${doc.numPages} ${doc.numPages === 1 ? "page" : "pages"}` : "Opening…"}</span>
        <button className="docs-btn" onClick={() => setScale((s) => Math.max(0.25, s / 1.2))} aria-label="Zoom out">
          −
        </button>
        <button className="docs-btn" onClick={() => setScale((s) => Math.min(4, s * 1.2))} aria-label="Zoom in">
          +
        </button>
        {sidecarPath(path) && !/^_conduit\//i.test(path) && (
          <button
            className="docs-btn"
            onClick={() => void openSidecar(path, { page: pageAt(scrollRef.current?.scrollTop ?? 0, heights, GAP) + 1 })}
          >
            Add a note for this page
          </button>
        )}
        <OpenInApp path={path} />
      </div>
      <div className="docs-pdf-scroll" ref={scrollRef} onScroll={update}>
        {doc &&
          sizes.map((s, i) => (
            <div key={i} className="docs-pdf-page" style={{ width: s.w * scale, height: s.h * scale, marginBottom: GAP }}>
              {shown.includes(i) && <PdfPage doc={doc} number={i + 1} scale={scale} />}
            </div>
          ))}
      </div>
    </div>
  );
}

function PdfPage({ doc, number, scale }: { doc: Doc; number: number; scale: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    void doc.getPage(number).then(async (p) => {
      if (cancelled || !canvasRef.current) return;
      const vp = p.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
      const canvas = canvasRef.current;
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const render = p.render({ canvasContext: ctx, viewport: vp });
      task = render;
      await render.promise.catch(() => undefined);
      if (cancelled || !textRef.current) return;
      textRef.current.replaceChildren();
      const layer = new pdfjs.TextLayer({
        textContentSource: p.streamTextContent(),
        container: textRef.current,
        viewport: p.getViewport({ scale }),
      });
      await layer.render().catch(() => undefined);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, number, scale]);
  return (
    <>
      <canvas ref={canvasRef} className="docs-pdf-canvas" />
      <div ref={textRef} className="docs-pdf-text" style={{ ["--scale-factor" as string]: String(scale) }} />
    </>
  );
}
