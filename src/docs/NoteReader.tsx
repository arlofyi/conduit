import { OpenInApp } from "./viewers/OpenInApp";
import { MediaView } from "./viewers/MediaView";
import { DocxView } from "./viewers/DocxView";
import { XlsxView } from "./viewers/XlsxView";
import { timeOf } from "./viewers/audio";
import { fileKind, readerView } from "./fileKind";
import { clickTarget } from "./readerClick";
import { renderMermaidIn } from "../mermaidRender";
import { svgDataUrl, useLightbox } from "../lightbox";
import { explain, tellError } from "../tell";
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

// PDF.js is large and runs polyfills when loaded: only when a PDF is opened.
const PdfView = lazy(() => import("./viewers/PdfView").then((m) => ({ default: m.PdfView })));
import { invoke } from "@tauri-apps/api/core";
import { desktopOs, revealLabel } from "../platform";
import { useDocsStore } from "./docsStore";
import { renderNote, type ReadingContext } from "./reading";
import { revealClicked } from "../remoteImage";
import { drawnText, headingAbove, needleOf, pickBlock } from "./lineTarget";
import { sectionOf } from "./section";
import type { NoteRead, VaultAsset, VaultIndex } from "./types";
import { displayName } from "./vaultTree";

/** How deep a note embedded in a note embedded in a note goes. */
const EMBED_DEPTH = 3;
const DOWNLOAD_POLL_MS = 1000;
const DOWNLOAD_TRIES = 60;
/** What a line of a note is drawn as. */
const BLOCKS = "p,li,td,th,pre,blockquote,h1,h2,h3,h4,h5,h6";

/** A block's own words, without those of the blocks inside it (a list item's nested items,
 *  a quote's paragraphs), so a hit is found in the innermost block that holds it. */
function ownText(el: Element): string {
  let out = "";
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3) out += node.textContent ?? "";
    else if (node.nodeType === 1 && !(node as Element).matches(NESTED)) out += ownText(node as Element);
    else out += " ";
  }
  return out;
}
const NESTED = `${BLOCKS},ul,ol,table`;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

function fail(e: unknown): void {
  tellError(explain("finish that in your vault", e, "docs"));
}

// The file list and aliases are the same for every note of one index. Building them once
// per index (not per note, per embed, per render) is also what lets reading.ts keep one
// link resolver per index.
const shared = new WeakMap<VaultIndex, { files: string[]; aliases: Record<string, string[]> }>();

export function contextFor(index: VaultIndex, path: string): ReadingContext {
  let base = shared.get(index);
  if (!base) {
    const aliases: Record<string, string[]> = {};
    for (const n of index.notes) if (n.aliases.length > 0) aliases[n.path] = n.aliases;
    base = { files: [...index.notes.map((n) => n.path), ...index.files.map((f) => f.path)], aliases };
    shared.set(index, base);
  }
  return { path, files: base.files, aliases: base.aliases };
}

/** Draw vault images into the `img[data-vault-asset]` slots the renderer left. */
export function fillImages(root: HTMLElement, alive: () => boolean): void {
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[data-vault-asset]:not([src])"))) {
    const path = img.getAttribute("data-vault-asset") ?? "";
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) => {
        if (alive() && img.isConnected) img.src = `data:${a.mime};base64,${a.base64}`;
      })
      .catch(() => {
        if (alive() && img.isConnected) img.alt = `${displayName(path)} (can't be shown)`;
      });
  }
}

/** Fill the `div.docs-embed-note` slots with the notes they name, a few levels deep. */
function fillEmbeds(root: HTMLElement, index: VaultIndex, depth: number, seen: Set<string>, alive: () => boolean): void {
  for (const slot of Array.from(root.querySelectorAll<HTMLElement>("div.docs-embed-note[data-vault-embed]:not([data-filled])"))) {
    slot.setAttribute("data-filled", "true");
    const path = slot.getAttribute("data-vault-embed") ?? "";
    const heading = slot.getAttribute("data-heading");
    const block = slot.getAttribute("data-block");
    const title = document.createElement("a");
    title.className = "docs-link docs-embed-title";
    title.setAttribute("data-vault-target", path);
    title.setAttribute("data-unresolved", "false");
    if (heading) title.setAttribute("data-heading", heading);
    title.textContent = displayName(path) + (heading ? ` > ${heading}` : "");
    slot.appendChild(title);
    if (depth >= EMBED_DEPTH || seen.has(path)) continue;
    invoke<NoteRead>("vault_read", { path })
      .then((read) => {
        if (!alive() || !slot.isConnected || read.kind !== "text") return;
        const meta = index.notes.find((n) => n.path === path);
        const part = sectionOf(read.text, meta?.headings ?? [], heading, block);
        if (part === null) return;
        const body = document.createElement("div");
        body.className = "docs-embed-body";
        // renderNote sanitizes; the embedded note gets the same boundary as the open one.
        body.innerHTML = renderNote(part, contextFor(index, path));
        void renderMermaidIn(body);
        slot.appendChild(body);
        fillImages(body, alive);
        fillEmbeds(body, index, depth + 1, new Set([...seen, path]), alive);
      })
      .catch(() => {});
  }
}

/** A vault image, drawn from Rust. Cached for the life of the window. */
const imageCache = new Map<string, Promise<string>>();
export function loadVaultImage(path: string): Promise<string> {
  let known = imageCache.get(path);
  if (!known) {
    known = invoke<VaultAsset>("vault_asset", { path }).then((a) => `data:${a.mime};base64,${a.base64}`);
    known.catch(() => imageCache.delete(path));
    imageCache.set(path, known);
  }
  return known;
}

/** Follow a link the reader or the editor was asked to open; a missing note is created. */
export async function followLink(target: string, heading: string | null, unresolved: boolean, newTab: boolean): Promise<void> {
  const docs = useDocsStore.getState();
  try {
    const path = unresolved
      ? await invoke<string>("vault_create_named", { name: target, activeNote: docs.openPath })
      : target;
    docs.open(path, heading, { newTab });
  } catch (e) {
    fail(e);
  }
}

/**
 * A note drawn as Obsidian's Reading view, or a file Docs cannot edit (an image, a note
 * still in iCloud, something too large). With `text`, it draws that text (an editor's
 * unsaved buffer) instead of reading the file.
 */
export function NoteReader({ path, text }: { path: string; text?: string }) {
  const index = useDocsStore((s) => s.index);
  const heading = useDocsStore((s) => (s.openPath === path ? s.openHeading : null));
  const hitLine = useDocsStore((s) => (s.openPath === path ? s.openLine : null));
  const openTick = useDocsStore((s) => s.openTick);
  const lastDiff = useDocsStore((s) => s.lastDiff);
  const search = useDocsStore((s) => s.search);

  const [read, setRead] = useState<NoteRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isNote = /\.md$/i.test(path);
  const isImage = IMAGE_EXT.test(path);
  const given = text !== undefined;

  // (Re)read when the note changes, or when the vault says this file moved under us.
  const touched = lastDiff !== null && (lastDiff.changed.includes(path) || lastDiff.added.includes(path));
  const reloadKey = touched ? lastDiff : null;
  useEffect(() => {
    if (given) return;
    let stale = false;
    setError(null);
    setImage(null);
    if (!isNote) {
      setRead(null);
      if (isImage) {
        loadVaultImage(path)
          .then((src) => !stale && setImage(src))
          .catch((e) => !stale && setError(explain("open that note", e, "docs-read")));
      }
      return () => {
        stale = true;
      };
    }
    invoke<NoteRead>("vault_read", { path })
      .then((r) => !stale && setRead(r))
      .catch((e) => {
        if (!stale) {
          setRead(null);
          setError(explain("open that note", e, "docs-read"));
        }
      });
    return () => {
      stale = true;
    };
  }, [path, isNote, isImage, reloadKey, given]);

  useEffect(() => setDownloading(false), [path]);

  const source = given ? text : read?.kind === "text" ? read.text : null;
  const html = useMemo(() => {
    if (!index || source === null) return null;
    return renderNote(source, contextFor(index, path));
    // The file list changes which links resolve, so the index is a dependency.
  }, [source, index, path]);

  // After the HTML is in the DOM: images, embedded notes, and the place to scroll to.
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || html === null || !index) return;
    let live = true;
    const alive = () => live;
    fillImages(root, alive);
    fillEmbeds(root, index, 1, new Set([path]), alive);
    // Diagrams draw in Reading mode too (stage 0's guard leaves one with a remote image node
    // as text).
    void renderMermaidIn(root);
    return () => {
      live = false;
    };
  }, [html, index, path]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || html === null) return;
    if (!heading) return;
    const want = heading.trim().toLowerCase();
    const target = Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6")).find(
      (h) => (h.textContent ?? "").trim().toLowerCase() === want,
    );
    target?.scrollIntoView({ block: "start" });
  }, [html, heading, openTick]);

  // A matched line in search. The drawn page has no line numbers, so find the block that
  // holds the line's words (lineTarget.ts), else the heading above it.
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || html === null || hitLine === null || source === null) return;
    const all = Array.from(root.querySelectorAll<HTMLElement>(BLOCKS));
    const headings = index?.notes.find((n) => n.path === path)?.headings ?? [];
    const above = headingAbove(headings, hitLine);
    const want = above ? drawnText(above.text) : null;
    const headingAt = want === null ? -1 : all.findIndex((el) => /^H[1-6]$/.test(el.tagName) && drawnText(el.textContent ?? "") === want);
    const at = pickBlock(
      all.map((el) => drawnText(ownText(el))),
      needleOf(source.split("\n")[hitLine] ?? ""),
      headingAt,
    );
    const target = at >= 0 ? all[at] : null;
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    target.classList.add("docs-hit-flash");
    const timer = setTimeout(() => target.classList.remove("docs-hit-flash"), 1600);
    return () => {
      clearTimeout(timer);
      target.classList.remove("docs-hit-flash");
    };
    // `source` and `index` are read as they are when the page is drawn; `html` follows both.
  }, [html, hitLine, openTick]);

  const view = readerView(path);
  const onClick = (e: MouseEvent) => {
    // A remote image waits for a click, and that click only loads it.
    if (revealClicked(e.target)) {
      e.preventDefault();
      return;
    }
    const fig = clickTarget(e.target) === "diagram" ? (e.target as HTMLElement).closest<HTMLElement>(".mermaid-diagram") : null;
    if (fig) {
      const svg = fig.querySelector("svg")?.outerHTML;
      if (svg) useLightbox.getState().open({ src: svgDataUrl(svg), svg, name: `${displayName(path)} diagram` });
      return;
    }
    const el = (e.target as HTMLElement).closest("a");
    if (!el) return;
    e.preventDefault();
    if (el.classList.contains("docs-tag")) {
      search(`#${el.getAttribute("data-tag") ?? ""}`);
      return;
    }
    if (el.classList.contains("docs-link")) {
      void followLink(
        el.getAttribute("data-vault-target") ?? "",
        el.getAttribute("data-heading"),
        el.getAttribute("data-unresolved") === "true",
        e.metaKey || e.ctrlKey,
      );
      return;
    }
    const href = el.getAttribute("href");
    if (href && /^https?:\/\//i.test(href)) invoke("open_external", { url: href }).catch(fail);
  };

  const download = async () => {
    setDownloading(true);
    try {
      await invoke("vault_download", { path });
      for (let i = 0; i < DOWNLOAD_TRIES; i++) {
        await new Promise((r) => setTimeout(r, DOWNLOAD_POLL_MS));
        if (useDocsStore.getState().openPath !== path) return;
        const r = await invoke<NoteRead>("vault_read", { path });
        if (r.kind !== "notDownloaded") {
          setRead(r);
          void invoke("vault_refresh");
          return;
        }
      }
      fail("iCloud hasn't delivered this note yet. Try again in a moment.");
    } catch (e) {
      fail(e);
    } finally {
      setDownloading(false);
    }
  };

  const reveal = async () => {
    try {
      const abs = await invoke<string>("vault_absolute_path", { path });
      await invoke("reveal_path", { path: abs });
    } catch (e) {
      fail(e);
    }
  };
  const revealText = revealLabel(desktopOs(navigator.userAgent));

  return (
    <div className={`docs-reader-scroll${["pdf", "docx", "xlsx"].includes(view) ? " docs-reader-fill" : ""}`} ref={scrollRef}>
      {error && <p className="docs-notice">{error}</p>}

      {!isNote && isImage && image && <img className="docs-image-view" src={image} alt={displayName(path)} />}
      {view === "pdf" && (
        <Suspense fallback={<p className="docs-notice">Opening…</p>}>
          <PdfView path={path} page={pageOf(heading)} />
        </Suspense>
      )}
      {view === "docx" && <DocxView path={path} />}
      {view === "xlsx" && <XlsxView path={path} />}
      {view === "media" && <MediaView path={path} kind={fileKind(path) === "audio" ? "audio" : "video"} start={timeOf(heading)} />}
      {view === "other" && (
        <OtherFile path={path} reveal={() => void reveal()} revealText={revealText} />
      )}

      {!given && read?.kind === "notDownloaded" && (
        <div className="docs-notice">
          <p>This note is in iCloud and not on this computer yet.</p>
          <button className="docs-btn primary" disabled={downloading} onClick={() => void download()}>
            {downloading ? "Downloading from iCloud…" : "Download"}
          </button>
        </div>
      )}
      {!given && read?.kind === "tooLarge" && (
        <div className="docs-notice">
          <p>This note is too large to show here ({(read.size / (1024 * 1024)).toFixed(1)} MB).</p>
          <button className="docs-btn" onClick={() => void reveal()}>
            {revealText}
          </button>
        </div>
      )}
      {!given && read?.kind === "notText" && (
        <div className="docs-notice">
          <p>This file is named like a note but isn't text.</p>
          <button className="docs-btn" onClick={() => void reveal()}>
            {revealText}
          </button>
        </div>
      )}

      {html !== null && (
        <>
          <h1 className="docs-title">{displayName(path)}</h1>
          <div
            ref={bodyRef}
            className="docs-note"
            onClick={onClick}
            // Sanitized by renderNote (whitelist over the parsed DOM); see reading.ts.
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </>
      )}
    </div>
  );
}

/** A file no viewer draws (yet): say so, and offer the system's app when it is allowed. */
function OtherFile({ path, reveal, revealText }: { path: string; reveal: () => void; revealText: string }) {
  return (
    <div className="docs-notice">
      <p>Docs can't show this kind of file.</p>
      <div className="docs-change-actions">
        <OpenInApp path={path} />
        <button className="docs-btn" onClick={reveal}>
          {revealText}
        </button>
      </div>
    </div>
  );
}

/** The page a `[[file.pdf#page=N]]` link asks for. */
function pageOf(heading: string | null): number | null {
  const m = /^page=(\d+)$/.exec(heading ?? "");
  return m ? Number(m[1]) : null;
}
