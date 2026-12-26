// A Word file's drawn pages, made safe. Browser only (needs a DOM).
//
// docx-preview draws pages with classes, inline styles and a stylesheet it writes from the
// file, so the file chooses what is in all three. They are kept, because they are what makes
// a page look like a page, but only inside a shadow root and only after this: nothing that
// loads from elsewhere, nothing that leaves the page, no script.

import { ALLOWED, sanitizeHtml, type AllowList } from "../../markdown";

const LOOK = ["class", "style", "id"];
const PAGE_TAGS = ["div", "span", "section", "article", "header", "footer", "u", "sup", "sub", "colgroup", "col"];

const POLICY: AllowList = Object.fromEntries([
  ...Object.entries(ALLOWED).map(([tag, attrs]) => [tag, [...attrs, ...LOOK]] as const),
  ...PAGE_TAGS.map((tag) => [tag, LOOK] as const),
  ...["td", "th"].map((tag) => [tag, [...LOOK, "align", "colspan", "rowspan"]] as const),
]);

/** Whether a CSS value may be used: it names no address but inline data. */
export function safeValue(value: string): boolean {
  // An escape could spell any of these another way; a page needs none outside `content`.
  if (/\\/.test(value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ""))) return false;
  if (/(?:image-set|image|src|element|expression|attr)\s*\(/i.test(value)) return false;
  return (value.match(/url\s*\(\s*["']?[^)]*/gi) ?? []).every((u) => /^url\s*\(\s*["']?data:image\//i.test(u));
}

function filterStyle(style: CSSStyleDeclaration): void {
  for (const name of Array.from(style)) {
    const value = style.getPropertyValue(name);
    if (!safeValue(value) || (name === "position" && !/^(?:static|relative|absolute)$/.test(value))) style.removeProperty(name);
  }
}

/** The stylesheet with only plain rules left in it. `@import`, `@font-face` and the rest go. */
function pageCss(text: string): string {
  // In a document that is never shown, so reading the sheet loads nothing.
  const doc = document.implementation.createHTMLDocument("");
  const el = doc.createElement("style");
  el.textContent = text.replace(/@import[^;]*;?/gi, "");
  doc.head.append(el);
  const out: string[] = [];
  for (const rule of Array.from(el.sheet?.cssRules ?? [])) {
    if (!("selectorText" in rule)) continue;
    const plain = rule as CSSStyleRule;
    filterStyle(plain.style);
    if (plain.style.length) out.push(`${plain.selectorText} { ${plain.style.cssText} }`);
  }
  return out.join("\n");
}

/** Drawn pages and their stylesheet, both safe to put in a shadow root. */
export function docxPages(html: string, css: string): { html: string; css: string } {
  const doc = new DOMParser().parseFromString(sanitizeHtml(html, POLICY), "text/html");
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>("[style]"))) {
    filterStyle(el.style);
    if (!el.style.length) el.removeAttribute("style");
  }
  return { html: doc.body.innerHTML, css: pageCss(css) };
}
