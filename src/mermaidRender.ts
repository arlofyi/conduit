// Mermaid fences (```mermaid) drawn as diagrams, in the markdown preview and the chat view.
//
// Loaded lazily: mermaid is a few MB, and most sessions never draw one. Vite splits the
// dynamic import into its own same-origin chunk, which the CSP's `script-src 'self'` admits.
//
// - `securityLevel: "strict"`: mermaid sanitizes labels itself and disables click handlers,
//   because the diagram text is whatever an agent (or a repo) wrote.
// - `htmlLabels: false`: labels as SVG <text>, never <foreignObject>. WebKit (macOS's
//   WKWebView, Linux's WebKitGTK) taints a canvas that draws a foreignObject, so "Save as
//   PNG" would throw a SecurityError on two of the three desktops.

import { remoteImageInDiagram } from "./mermaidGuard";
import { THEMES, currentThemeId } from "./themes";

type Mermaid = typeof import("mermaid").default;

let loading: Promise<Mermaid> | null = null;
let themed: string | null = null;
let seq = 0;

async function mermaid(): Promise<Mermaid> {
  loading ??= import("mermaid").then((m) => m.default);
  const m = await loading;
  const theme = THEMES[currentThemeId()].appearance === "dark" ? "dark" : "default";
  if (themed !== theme) {
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme,
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Ubuntu, sans-serif",
    });
    themed = theme;
  }
  return m;
}

const cache = new Map<string, string>();
const CACHE_MAX = 64;

/** Render one diagram to SVG markup (cached per theme + source). Throws mermaid's parse
 *  error for bad source. */
export async function renderMermaid(source: string): Promise<string> {
  const m = await mermaid();
  const key = `${themed}\n${source}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const id = `conduit-mermaid-${++seq}`;
  try {
    const { svg } = await m.render(id, source);
    cache.set(key, svg);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    return svg;
  } finally {
    // A failed render leaves its scratch element in <body>.
    document.getElementById(`d${id}`)?.remove();
    document.getElementById(id)?.remove();
  }
}

/** Replace every `pre > code.language-mermaid` under `root` with its diagram. Each block
 *  is done once (marked `data-mermaid`), so calling again after a re-render is cheap. A
 *  block that does not parse keeps its source and gains a one-line error under it. */
export async function renderMermaidIn(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("pre > code.language-mermaid"));
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre || pre.dataset.mermaid) continue;
    pre.dataset.mermaid = "pending";
    const source = code.textContent ?? "";
    // An image node is fetched while Mermaid draws, so such a diagram stays as source.
    const host = remoteImageInDiagram(source);
    if (host !== null) {
      pre.dataset.mermaid = "error";
      const note = document.createElement("div");
      note.className = "mermaid-error";
      note.textContent = `Diagram not drawn: it loads an image from ${host}, and images from other sites are not fetched on their own.`;
      pre.after(note);
      continue;
    }
    try {
      const svg = await renderMermaid(source);
      if (!pre.isConnected) continue;
      const fig = document.createElement("figure");
      fig.className = "mermaid-diagram";
      fig.title = "Click to open";
      fig.dataset.mermaidSource = source;
      fig.innerHTML = svg;
      pre.replaceWith(fig);
    } catch (e) {
      pre.dataset.mermaid = "error";
      const note = document.createElement("div");
      note.className = "mermaid-error";
      note.textContent = `Diagram not drawn: ${String((e as Error)?.message ?? e).split("\n")[0]}`;
      pre.after(note);
    }
  }
}
