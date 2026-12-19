// Word and Excel, read-only: what a viewer shows, made safe. Browser only for `docxHtml`
// (the sanitizer needs a DOM).

import { ALLOWED, sanitizeHtml, type AllowList } from "../../markdown";

/** The reader's tags plus what a Word document needs: underline, raised and lowered text,
 *  and merged table cells. */
const WORD_POLICY: AllowList = {
  ...ALLOWED,
  u: [],
  sup: [],
  sub: [],
  td: ["align", "colspan", "rowspan"],
  th: ["align", "colspan", "rowspan"],
};

const HEADING = /^docx_(?:heading([1-6])|title)$/i;
const LIST = /^docx-num-(\d+)-(\d+)$/;

/** docx-preview draws structure with classes, inline styles and a generated stylesheet, all
 *  of which the sanitizer removes; turn the ones that carry meaning into tags first. */
function semantic(body: Element, styleText: string): void {
  const doc = body.ownerDocument;
  for (const p of Array.from(body.querySelectorAll("p"))) {
    const level = Array.from(p.classList).map((c) => HEADING.exec(c)).find(Boolean);
    if (!level) continue;
    const h = doc.createElement(`h${level[1] ?? "1"}`);
    h.append(...Array.from(p.childNodes));
    p.replaceWith(h);
  }
  for (const span of Array.from(body.querySelectorAll<HTMLElement>("span[style]"))) {
    const st = span.style;
    const wraps: string[] = [];
    if (st.fontWeight === "bold" || Number(st.fontWeight) >= 600) wraps.push("strong");
    if (st.fontStyle === "italic") wraps.push("em");
    if (/underline/.test(st.textDecoration)) wraps.push("u");
    if (/line-through/.test(st.textDecoration)) wraps.push("del");
    for (const tag of wraps) {
      const el = doc.createElement(tag);
      el.append(...Array.from(span.childNodes));
      span.append(el);
    }
  }
  const numbered = (cls: string) =>
    new RegExp(`p\\.${cls}:before\\s*\\{[^}]*counter\\(`).test(styleText);
  const listClass = (el: Element) => (el.tagName === "P" ? Array.from(el.classList).find((c) => LIST.test(c)) : undefined);
  for (const parent of Array.from(new Set(Array.from(body.querySelectorAll("p")).map((p) => p.parentElement)))) {
    if (!parent) continue;
    let list: Element | null = null;
    let current: string | undefined;
    for (const child of Array.from(parent.children)) {
      const cls = listClass(child);
      if (!cls) {
        list = null;
        current = undefined;
        continue;
      }
      if (!list || cls !== current) {
        list = doc.createElement(numbered(cls) ? "ol" : "ul");
        child.before(list);
        current = cls;
      }
      const li = doc.createElement("li");
      li.append(...Array.from(child.childNodes));
      child.remove();
      list.append(li);
    }
  }
}

/** A Word file's rendered HTML, its structure kept as tags (headings, emphasis, lists,
 *  merged cells), then through the app's sanitizer: scripts and handlers go, and a remote
 *  image is parked (stage 0) so opening the file contacts no server. `styleText` is the
 *  stylesheet docx-preview generated, read only to tell numbered lists from bulleted ones. */
export function docxHtml(raw: string, styleText = ""): string {
  const doc = new DOMParser().parseFromString(`<body>${raw}</body>`, "text/html");
  semantic(doc.body, styleText);
  return sanitizeHtml(doc.body.innerHTML, WORD_POLICY);
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.replace(".000Z", "Z");
  }
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

/** A sheet's cells as text, capped at `maxRows` by `maxCols`. Numbers are shown as
 *  JavaScript writes them: the file's display format is not in the data. */
export function sheetRows(rows: unknown[][], maxRows = 2000, maxCols = 100): string[][] {
  return rows.slice(0, maxRows).map((r) => r.slice(0, maxCols).map(cellText));
}
