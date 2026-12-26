// An Excel workbook, read for showing. Browser only (`DOMParser`).
//
// Read here rather than by a package because what makes a sheet look like itself is not the
// values: it is number formats, widths, merged cells, fonts, fills and borders. Nothing is
// ever written back, and nothing outside the file is read (no external links, no macros).

import { unzipSync } from "fflate";
import { builtInFormat, formatNumber, formatText, localDate, type Shown } from "./numFmt";
import type { Block } from "./gridModel";

/** The most a workbook may unpack to. A small zip can hold gigabytes. */
export const XLSX_MAX_UNPACKED = 60 * 1024 * 1024;
export const XLSX_MAX_ROWS = 50_000;
export const XLSX_MAX_COLS = 1_000;

export interface CellLook {
  format: string;
  formatId: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** Points. Absent when it is the workbook's ordinary size. */
  size?: number;
  color?: string;
  fill?: string;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  wrap: boolean;
  /** Top, right, bottom, left: a colour where there is a line. */
  border?: (string | undefined)[];
}

export interface XlsxCell {
  text: string;
  /** The number behind the text, for totals. */
  value?: number;
  formula?: string;
  /** Where the cell goes when nothing says: numbers right, truth and errors centred. */
  kind: "text" | "number" | "center";
  color?: string;
  look?: CellLook;
}

export interface Sheet {
  rows: number;
  cols: number;
  cells: Map<number, XlsxCell>;
  /** Pixels, for the ones that are not ordinary. 0 is hidden. */
  widths: Map<number, number>;
  heights: Map<number, number>;
  defaultWidth: number;
  defaultHeight: number;
  merges: Block[];
  frozenRows: number;
  frozenCols: number;
  gridlines: boolean;
  /** The sheet has more than is shown. */
  cut: boolean;
}

export interface Workbook {
  sheets: string[];
  read: (index: number) => Sheet;
}

export const cellKey = (r: number, c: number) => r * 16_384 + c;

const kids = (el: Element | undefined | null, name: string): Element[] =>
  el ? Array.from(el.children).filter((k) => k.localName === name) : [];
const kid = (el: Element | undefined | null, name: string): Element | undefined => kids(el, name)[0];
const val = (el: Element | undefined | null, name: string) => kid(el, name)?.getAttribute("val") ?? null;
const yes = (v: string | null) => v === "1" || v === "true";
/** `<b/>` is on; `<b val="0"/>` is off. */
const flag = (el: Element | undefined, name: string) => {
  const k = kid(el, name);
  return !!k && k.getAttribute("val") !== "0" && k.getAttribute("val") !== "false";
};

/** "BC12" as a cell, or null. */
export function parseRef(ref: string): { r: number; c: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(ref);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
  return { r: Number(m[2]) - 1, c: c - 1 };
}

function parseRange(ref: string): Block | null {
  const [a, b = a] = ref.split(":").map(parseRef);
  if (!a || !b) return null;
  return { r0: Math.min(a.r, b.r), c0: Math.min(a.c, b.c), r1: Math.max(a.r, b.r), c1: Math.max(a.c, b.c) };
}

const INDEXED = (
  "000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff " +
  "800000 008000 000080 808000 800080 008080 c0c0c0 808080 9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff " +
  "000080 ff00ff ffff00 00ffff 800080 800000 008080 0000ff 00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99 " +
  "3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333"
).split(" ");

/** Lighter or darker by a part, as the format has it (on lightness; on each channel is the
 *  same for greys and near enough for the rest). */
function tinted(hex: string, tint: number): string {
  const mix = (v: number) => Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint);
  return [0, 2, 4].map((i) => mix(parseInt(hex.slice(i, i + 2), 16)).toString(16).padStart(2, "0")).join("");
}

/** A colour, or undefined for "automatic", which is the reader's own ink or paper. */
function colorOf(el: Element | undefined, theme: readonly string[]): string | undefined {
  if (!el) return undefined;
  const tint = Number(el.getAttribute("tint") ?? 0) || 0;
  let hex: string | undefined;
  const rgb = el.getAttribute("rgb");
  const index = el.getAttribute("theme");
  const old = el.getAttribute("indexed");
  if (rgb && /^[0-9a-f]{6,8}$/i.test(rgb)) hex = rgb.slice(-6);
  else if (index !== null) {
    // The first two are paper and ink. Untinted they mean "ordinary", not a colour.
    if (Number(index) < 2 && tint === 0) return undefined;
    hex = theme[Number(index)];
  } else if (old !== null) hex = INDEXED[Number(old)];
  return hex ? `#${tinted(hex.toLowerCase(), tint)}` : undefined;
}

function themeColors(doc: Document | null): string[] {
  const scheme = doc?.getElementsByTagNameNS("*", "clrScheme")[0];
  const hex = (name: string, fallback: string) => {
    const own = kid(scheme, name)?.firstElementChild;
    const v = own?.getAttribute("lastClr") ?? own?.getAttribute("val") ?? "";
    return /^[0-9a-f]{6}$/i.test(v) ? v : fallback;
  };
  return [
    hex("lt1", "ffffff"), hex("dk1", "000000"), hex("lt2", "e7e6e6"), hex("dk2", "44546a"),
    hex("accent1", "4472c4"), hex("accent2", "ed7d31"), hex("accent3", "a5a5a5"),
    hex("accent4", "ffc000"), hex("accent5", "5b9bd5"), hex("accent6", "70ad47"),
    hex("hlink", "0563c1"), hex("folHlink", "954f72"),
  ];
}

function readLooks(doc: Document | null, theme: string[]): CellLook[] {
  const root = doc?.documentElement;
  const formats = new Map(kids(kid(root, "numFmts"), "numFmt").map((f) => [Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? ""]));
  const fonts = kids(kid(root, "fonts"), "font");
  const usual = Number(val(fonts[0], "sz")) || 11;
  const fills = kids(kid(root, "fills"), "fill").map((f) => {
    const p = kid(f, "patternFill");
    const type = p?.getAttribute("patternType");
    if (!p || !type || type === "none") return undefined;
    return colorOf(kid(p, type === "solid" ? "fgColor" : "bgColor"), theme);
  });
  const borders = kids(kid(root, "borders"), "border").map((b) => {
    const sides = ["top", "right", "bottom", "left"].map((s) => {
      const side = kid(b, s);
      const style = side?.getAttribute("style");
      return style && style !== "none" ? (colorOf(kid(side, "color"), theme) ?? "currentColor") : undefined;
    });
    return sides.some(Boolean) ? sides : undefined;
  });
  return kids(kid(root, "cellXfs"), "xf").map((x) => {
    const id = Number(x.getAttribute("numFmtId") ?? 0);
    const font = fonts[Number(x.getAttribute("fontId") ?? 0)];
    const size = Number(val(font, "sz")) || usual;
    const u = kid(font, "u");
    const align = kid(x, "alignment");
    const h = align?.getAttribute("horizontal");
    const v = align?.getAttribute("vertical");
    return {
      format: formats.get(id) ?? builtInFormat(id),
      formatId: id,
      bold: flag(font, "b"),
      italic: flag(font, "i"),
      underline: !!u && u.getAttribute("val") !== "none",
      strike: flag(font, "strike"),
      size: size === usual ? undefined : size,
      color: colorOf(kid(font, "color"), theme),
      fill: fills[Number(x.getAttribute("fillId") ?? 0)],
      align: h === "left" || h === "right" ? h : h === "center" || h === "centerContinuous" ? "center" : undefined,
      valign: v === "top" ? "top" : v === "center" ? "middle" : undefined,
      wrap: yes(align?.getAttribute("wrapText") ?? null),
      border: borders[Number(x.getAttribute("borderId") ?? 0)],
    };
  });
}

/** Text that may be in styled runs. The reading aid over Japanese text is not part of it. */
function richText(el: Element | undefined): string {
  if (!el) return "";
  return Array.from(el.children)
    .map((k) => (k.localName === "t" ? (k.textContent ?? "") : k.localName === "r" ? kids(k, "t").map((t) => t.textContent ?? "").join("") : ""))
    .join("");
}

/** A character width of the ordinary font in pixels, and the room Excel adds beside it. */
const CHAR = 7;
const pixels = (chars: number) => Math.round(chars * CHAR + 5);
const POINT = 4 / 3;

interface Shared {
  strings: string[];
  looks: CellLook[];
  from1904: boolean;
}

function readCell(c: Element, shared: Shared): XlsxCell | null {
  const look = shared.looks[Number(c.getAttribute("s") ?? 0)];
  const type = c.getAttribute("t") ?? "n";
  const raw = kid(c, "v")?.textContent ?? "";
  const own = kid(c, "f")?.textContent;
  const formula = own ? `=${own}` : undefined;
  const format = look?.format ?? "General";
  const plain = (text: string, kind: XlsxCell["kind"]): XlsxCell => ({ text, kind, formula, look });
  if (type === "s") return plain(formatText(shared.strings[Number(raw)] ?? "", format), "text");
  if (type === "inlineStr") return plain(formatText(richText(kid(c, "is")), format), "text");
  if (type === "str") return plain(formatText(raw, format), "text");
  if (type === "b") return plain(raw === "1" ? "TRUE" : "FALSE", "center");
  if (type === "e") return plain(raw, "center");
  if (type === "d") return plain(raw.replace("T00:00:00", ""), "number");
  if (raw === "") return look?.fill || look?.border || formula ? plain("", "text") : null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return plain(raw, "text");
  const shown: Shown =
    look && (look.formatId === 14 || look.formatId === 22) && value >= 0
      ? { text: localDate(value, look.formatId === 22, shared.from1904) }
      : formatNumber(value, format, shared.from1904);
  return { text: shown.text, color: shown.color, value, formula, kind: "number", look };
}

function readSheet(doc: Document, shared: Shared): Sheet {
  const root = doc.documentElement;
  const usual = kid(root, "sheetFormatPr");
  const cells = new Map<number, XlsxCell>();
  const heights = new Map<number, number>();
  const widths = new Map<number, number>();
  let rows = 0;
  let cols = 0;
  let cut = false;
  const reach = (r: number, c: number) => {
    rows = Math.max(rows, r + 1);
    cols = Math.max(cols, c + 1);
  };
  let r = -1;
  for (const row of kids(kid(root, "sheetData"), "row")) {
    // Rows and cells may leave their place out: it is then the next one.
    r = Number(row.getAttribute("r") ?? r + 2) - 1;
    if (r >= XLSX_MAX_ROWS) {
      cut = true;
      break;
    }
    const ht = Number(row.getAttribute("ht"));
    if (yes(row.getAttribute("hidden"))) heights.set(r, 0);
    else if (ht > 0) heights.set(r, Math.round(ht * POINT));
    let c = -1;
    for (const el of kids(row, "c")) {
      const ref = el.getAttribute("r");
      c = (ref && parseRef(ref)?.c) || (ref ? 0 : c + 1);
      if (c >= XLSX_MAX_COLS) {
        cut = true;
        break;
      }
      const cell = readCell(el, shared);
      if (!cell) continue;
      cells.set(cellKey(r, c), cell);
      reach(r, c);
    }
  }
  for (const col of kids(kid(root, "cols"), "col")) {
    const w = yes(col.getAttribute("hidden")) ? 0 : pixels(Number(col.getAttribute("width")) || 9);
    // "Every column to the end" is one entry; only what may be drawn is kept.
    const last = Math.min(Number(col.getAttribute("max")), XLSX_MAX_COLS);
    for (let c = Number(col.getAttribute("min")) - 1; c < last; c++) widths.set(c, w);
  }
  const merges: Block[] = [];
  for (const m of kids(kid(root, "mergeCells"), "mergeCell")) {
    const b = parseRange(m.getAttribute("ref") ?? "");
    if (!b || b.r0 >= XLSX_MAX_ROWS || b.c0 >= XLSX_MAX_COLS) continue;
    const kept = { ...b, r1: Math.min(b.r1, XLSX_MAX_ROWS - 1), c1: Math.min(b.c1, XLSX_MAX_COLS - 1) };
    merges.push(kept);
    reach(kept.r1, kept.c1);
  }
  const view = kid(kid(root, "sheetViews"), "sheetView");
  const pane = kid(view, "pane");
  const frozen = /^frozen/.test(pane?.getAttribute("state") ?? "");
  const split = (name: string) => (frozen ? Math.max(0, Math.floor(Number(pane?.getAttribute(name)) || 0)) : 0);
  const wide = Number(usual?.getAttribute("defaultColWidth"));
  const high = Number(usual?.getAttribute("defaultRowHeight"));
  return {
    rows, cols, cells, widths, heights, merges, cut,
    defaultWidth: wide > 0 ? pixels(wide) : 64,
    defaultHeight: Math.max(20, high > 0 ? Math.round(high * POINT) : 20),
    frozenRows: Math.min(split("ySplit"), rows),
    frozenCols: Math.min(split("xSplit"), cols),
    gridlines: view?.getAttribute("showGridLines") !== "0" && view?.getAttribute("showGridLines") !== "false",
  };
}

/** Read a workbook. Throws when the file is not one, or unpacks to too much. */
export function openWorkbook(bytes: Uint8Array): Workbook {
  let total = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (!/\.(xml|rels)$/i.test(f.name)) return false;
      total += f.originalSize;
      if (total > XLSX_MAX_UNPACKED) throw new Error("the workbook unpacks to too much");
      return true;
    },
  });
  const names = new Map(Object.keys(files).map((n) => [n.toLowerCase(), n]));
  const decoder = new TextDecoder();
  const xml = (path: string): Document | null => {
    const name = names.get(path.toLowerCase());
    if (!name) return null;
    const doc = new DOMParser().parseFromString(decoder.decode(files[name]), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("a part of the workbook is broken");
    return doc;
  };
  const relations = (path: string): Element[] => {
    const cut = path.lastIndexOf("/") + 1;
    return kids(xml(`${path.slice(0, cut)}_rels/${path.slice(cut)}.rels`)?.documentElement, "Relationship");
  };
  const target = (base: string, to: string): string => {
    if (to.startsWith("/")) return to.slice(1);
    const parts = base.split("/").slice(0, -1);
    for (const p of to.split("/")) {
      if (p === "..") parts.pop();
      else if (p !== ".") parts.push(p);
    }
    return parts.join("/");
  };
  const ofType = (all: Element[], type: string) => all.find((e) => e.getAttribute("Type")?.endsWith(`/${type}`));

  const main = target("", ofType(relations(""), "officeDocument")?.getAttribute("Target") ?? "xl/workbook.xml");
  const book = xml(main)?.documentElement;
  if (!book) throw new Error("not a workbook");
  const rels = relations(main);
  const part = (type: string) => {
    const to = ofType(rels, type)?.getAttribute("Target");
    return to ? xml(target(main, to)) : null;
  };
  const shared: Shared = {
    strings: kids(part("sharedStrings")?.documentElement, "si").map(richText),
    looks: readLooks(part("styles"), themeColors(part("theme"))),
    from1904: yes(kid(book, "workbookPr")?.getAttribute("date1904") ?? null),
  };
  const sheets = kids(kid(book, "sheets"), "sheet")
    .filter((s) => (s.getAttribute("state") ?? "visible") === "visible")
    .map((s) => {
      const id = Array.from(s.attributes).find((a) => a.name === "id" || a.name.endsWith(":id"))?.value;
      const rel = rels.find((e) => e.getAttribute("Id") === id);
      return { name: s.getAttribute("name") ?? "Sheet", rel };
    })
    // A chart sheet has no cells to show.
    .filter((s) => s.rel?.getAttribute("Type")?.endsWith("/worksheet"));
  if (!sheets.length) throw new Error("the workbook has no sheets");
  const read = new Map<number, Sheet>();
  return {
    sheets: sheets.map((s) => s.name),
    read: (i) => {
      const had = read.get(i);
      if (had) return had;
      const doc = xml(target(main, sheets[i].rel!.getAttribute("Target") ?? ""));
      if (!doc) throw new Error("the sheet is missing");
      const sheet = readSheet(doc, shared);
      read.set(i, sheet);
      return sheet;
    },
  };
}
