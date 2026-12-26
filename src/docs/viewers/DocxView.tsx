import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { revealRemoteImage } from "../../remoteImage";
import { reportError } from "../../reportError";
import { tellCouldNot } from "../../tell";
import { docxPages } from "./docxPages";
import { Failure, useFileBytes } from "./fileBytes";
import { OpenInApp } from "./OpenInApp";

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
/** Room at each side of a page. */
const MARGIN = 24;

/** Paper is white and ink is black in every theme. Only the desk under it is the theme's. */
const DESK = `
.docx-wrapper { background: none; padding: ${MARGIN}px; padding-bottom: 0; color: #000; }
.docx-wrapper > section.docx { margin-bottom: ${MARGIN}px; box-shadow: 0 1px 10px rgba(0, 0, 0, 0.35); }
a[href] { cursor: pointer; }
img.remote-image { padding: 4px 8px; border: 1px dashed #999; color: #555; font-size: 12px; cursor: pointer; }
`;

/** A Word file, read-only, as its pages. They are drawn in a shadow root, so the stylesheet
 *  the file brings cannot reach the app. */
export function DocxView({ path }: { path: string }) {
  const { bytes, error } = useFileBytes(path);
  const [pages, setPages] = useState<{ html: string; css: string } | null>(null);
  const [failed, setFailed] = useState(false);
  /** Null fits the page to the view. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [fits, setFits] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const scale = zoom ?? fits;

  useEffect(() => {
    if (!bytes) return;
    let live = true;
    setPages(null);
    setFailed(false);
    void import("docx-preview")
      .then(async ({ renderAsync }) => {
        const body = document.createElement("div");
        const styles = document.createElement("div");
        await renderAsync(new Blob([bytes]), body, styles, {
          inWrapper: true,
          // A font inside the file cannot be used in a shadow root.
          ignoreFonts: true,
          useBase64URL: true,
          // Whole documents inside the file, which it would draw in frames.
          renderAltChunks: false,
          experimental: false,
        });
        if (live) setPages(docxPages(body.innerHTML, styles.textContent ?? ""));
      })
      .catch((e) => {
        if (!live) return;
        reportError("error", e, "docs:docx");
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [bytes]);

  useLayoutEffect(() => {
    const el = host.current;
    const desk = scroller.current;
    if (!el || !desk || !pages) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${pages.css.replace(/<\//g, "<\\/")}\n${DESK}</style>${pages.html}`;
    const click = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "IMG" && revealRemoteImage(target)) return;
      // A link in a viewed document never navigates the window (decision 11).
      const href = target.closest("a")?.getAttribute("href");
      if (href === undefined || href === null) return;
      e.preventDefault();
      if (href.startsWith("#")) root.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
      else if (/^https?:\/\//i.test(href)) invoke("open_external", { url: href }).catch((err) => tellCouldNot("open that link", err));
    };
    root.addEventListener("click", click);
    const measure = () => {
      const page = root.querySelector<HTMLElement>("section.docx");
      if (!page) return;
      const wide = parseFloat(getComputedStyle(page).width) || page.offsetWidth;
      if (wide) setFits(Math.min(1, Math.max(ZOOM_MIN, (desk.clientWidth - MARGIN * 2) / wide)));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(desk);
    return () => {
      root.removeEventListener("click", click);
      watch.disconnect();
    };
  }, [pages]);

  if (error) return <Failure path={path} text={error} />;
  if (failed) return <Failure path={path} text="This Word file could not be read." />;
  const by = (f: number) => setZoom(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, scale * f)));
  return (
    <div className="docs-office">
      <div className="docs-pdf-head">
        <span className="docs-change-meta">Word document, read-only</span>
        <span className="docs-head-gap" />
        <button className="docs-btn" onClick={() => by(1 / 1.2)} aria-label="Zoom out">
          −
        </button>
        <button className="docs-btn docs-zoom" onClick={() => setZoom(1)} title="Actual size">
          {Math.round(scale * 100)}%
        </button>
        <button className="docs-btn" onClick={() => by(1.2)} aria-label="Zoom in">
          +
        </button>
        <button className="docs-btn" onClick={() => setZoom(null)} aria-pressed={zoom === null}>
          Fit width
        </button>
        <OpenInApp path={path} />
      </div>
      <div className="docs-desk" ref={scroller} tabIndex={0} aria-label="Word document">
        {pages === null ? <p className="docs-notice">Opening…</p> : <div ref={host} className="docs-pages" style={{ zoom: scale }} />}
      </div>
    </div>
  );
}
