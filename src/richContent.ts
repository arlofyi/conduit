// What rendered markdown can DO, shared by the markdown preview and the rich chat view:
// file paths become links, ```mermaid becomes a diagram, relative images load from disk,
// and a click on any of them opens the right thing. Every href in this markup was already
// limited by markdown.ts's sanitizer to http(s), mailto or scheme-less.

import { invoke } from "@tauri-apps/api/core";
import { findFileRefs, imageMime, joinDocPath, wholeFileRef } from "./fileLinks";
import { openFileToken } from "./fileOpen";
import { schemeOf } from "./markdown";
import { revealClicked } from "./remoteImage";
import { renderMermaidIn } from "./mermaidRender";
import { svgDataUrl, useLightbox } from "./lightbox";
import { useStore } from "./store";
import { mailAddress } from "./plainError";
import { copyText, openExternal } from "./tell";

const LINK_CLASS = "file-link";

/** Turn file paths in `root`'s text into `<a class="file-link" data-file>` (no href: a
 *  click is handled by {@link handleRichClick}, never by navigation). Inline code that is
 *  wholly a path becomes a link itself; code blocks, existing links and diagrams are left
 *  alone. Idempotent. */
export function linkifyFileRefs(root: HTMLElement): void {
  for (const code of Array.from(root.querySelectorAll<HTMLElement>("code"))) {
    if (code.closest("pre, a") || code.dataset.file) continue;
    const ref = wholeFileRef(code.textContent ?? "");
    if (ref) {
      code.dataset.file = ref.token;
      code.classList.add(LINK_CLASS);
      code.title = `Open ${ref.path}`;
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      (n.parentElement?.closest("a, pre, code, .mermaid-diagram, .file-link") ?? null)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  for (const t of texts) {
    const text = t.data;
    const refs = findFileRefs(text);
    if (refs.length === 0) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const r of refs) {
      if (r.start > at) frag.append(text.slice(at, r.start));
      const a = document.createElement("a");
      a.className = LINK_CLASS;
      a.dataset.file = r.token;
      a.title = `Open ${r.path}`;
      a.textContent = text.slice(r.start, r.end);
      frag.append(a);
      at = r.end;
    }
    if (at < text.length) frag.append(text.slice(at));
    t.replaceWith(frag);
  }
}

/** Load `<img data-local-src>` (a markdown file's own pictures) from disk as data: URLs.
 *  Image types only; an SVG goes in as an image, where it cannot run script. */
export async function loadLocalImages(
  root: HTMLElement,
  docDir: string,
  cache: Map<string, string>,
): Promise<void> {
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[data-local-src]"))) {
    if (img.getAttribute("src")) continue;
    const path = joinDocPath(docDir, img.dataset.localSrc ?? "");
    const mime = imageMime(path);
    if (!mime) continue;
    let url = cache.get(path);
    if (!url) {
      const r = await invoke<{ base64: string }>("read_file_base64", { path }).catch(() => null);
      if (!r) {
        img.alt = `${img.alt || "image"} (not found: ${img.dataset.localSrc})`;
        img.classList.add("img-missing");
        continue;
      }
      url = `data:${mime};base64,${r.base64}`;
      cache.set(path, url);
    }
    if (img.isConnected) {
      img.src = url;
      img.dataset.path = path;
    }
  }
}

/** Everything a freshly rendered block needs. Safe to call after every re-render. */
export async function enhanceRichContent(
  root: HTMLElement,
  opts: { fileLinks?: boolean; docDir?: string; imageCache?: Map<string, string> },
): Promise<void> {
  if (opts.fileLinks) linkifyFileRefs(root);
  if (opts.docDir) await loadLocalImages(root, opts.docDir, opts.imageCache ?? new Map());
  await renderMermaidIn(root);
}

function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function panelBackground(el: Element): string {
  const bg = getComputedStyle(el).getPropertyValue("--panel-bg").trim();
  return bg || "#ffffff";
}

/**
 * One click handler for rendered markdown. Returns true when it handled the click.
 *  - a file link: open the file (resolved against `bases`);
 *  - a relative link in a document: open that file, or scroll to `#heading`;
 *  - http(s)/mailto: the system browser -- never navigate the app's own webview;
 *  - a remote image still waiting for a click (`remoteImage.ts`): load it, nothing else;
 *  - an image or a diagram: the lightbox.
 */
export function handleRichClick(
  e: React.MouseEvent,
  ctx: { projectId?: string; bases?: string[]; docDir?: string; docName?: string },
): boolean {
  const target = e.target as Element;
  if (revealClicked(target)) {
    e.preventDefault();
    return true;
  }
  const fileEl = target.closest<HTMLElement>("[data-file]");
  if (fileEl && ctx.projectId && ctx.bases) {
    e.preventDefault();
    void openFileToken(ctx.projectId, fileEl.dataset.file ?? "", ctx.bases);
    return true;
  }
  const a = target.closest("a");
  if (a) {
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    const scheme = schemeOf(href);
    if (scheme === "http" || scheme === "https") {
      openExternal(href);
    } else if (scheme === "mailto") {
      // `open_external` takes http(s) only, so this click used to do nothing at all. The
      // address is what the person wanted from it.
      const address = mailAddress(href);
      if (address) {
        void copyText(address, "the address").then(
          (ok) => ok && useStore.getState().pushToast("Mail address copied."),
        );
      }
    } else if (href.startsWith("#")) {
      const want = decodeURIComponent(href.slice(1)).toLowerCase();
      const root = a.closest(".md-preview, .hq-scroll") ?? document;
      const h = Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6")).find(
        (el) => headingSlug(el.textContent ?? "") === want,
      );
      h?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (href && ctx.docDir && ctx.projectId) {
      const path = joinDocPath(ctx.docDir, href);
      const line = /#L(\d+)/.exec(href)?.[1];
      void openFileToken(ctx.projectId, line ? `${path}:${line}` : path, [ctx.docDir]);
    } else if (href && ctx.projectId && ctx.bases) {
      void openFileToken(ctx.projectId, href, ctx.bases);
    }
    return true;
  }
  const fig = target.closest<HTMLElement>(".mermaid-diagram");
  if (fig) {
    const svg = fig.querySelector("svg")?.outerHTML;
    if (svg) {
      useLightbox.getState().open({
        src: svgDataUrl(svg),
        svg,
        name: `${ctx.docName ?? "diagram"} diagram`,
        background: panelBackground(fig),
      });
    }
    return true;
  }
  const img = target.closest<HTMLImageElement>("img");
  if (img?.src && /^data:image\//.test(img.src)) {
    useLightbox.getState().open({
      src: img.src,
      name: img.dataset.path ?? (img.alt || ctx.docName || "image"),
    });
    return true;
  }
  return false;
}

/** Convenience for a view that only knows its project. */
export function projectBases(projectId: string): string[] {
  const p = useStore.getState().projects.find((x) => x.id === projectId);
  return p ? [p.path] : [];
}
