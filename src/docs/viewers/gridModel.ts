// The rules of the spreadsheet grid that CSV and Excel files are shown in: names, the
// selection, what is on screen, and text to and from the clipboard. Pure.

export interface Cell {
  r: number;
  c: number;
}

/** A selection: `anchor` is the active cell, `focus` the corner that moves with Shift. */
export interface Selection {
  anchor: Cell;
  focus: Cell;
}

/** Rows and columns, both ends included. */
export interface Block {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface Bounds {
  rows: number;
  cols: number;
}

/** 0 is A, 25 is Z, 26 is AA. */
export function columnName(c: number): string {
  let name = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function blockName(b: Block): string {
  const from = `${columnName(b.c0)}${b.r0 + 1}`;
  return b.r0 === b.r1 && b.c0 === b.c1 ? from : `${from}:${columnName(b.c1)}${b.r1 + 1}`;
}

export const at = (r: number, c: number): Selection => ({ anchor: { r, c }, focus: { r, c } });

export function blockOf(s: Selection): Block {
  return {
    r0: Math.min(s.anchor.r, s.focus.r),
    c0: Math.min(s.anchor.c, s.focus.c),
    r1: Math.max(s.anchor.r, s.focus.r),
    c1: Math.max(s.anchor.c, s.focus.c),
  };
}

export const inBlock = (b: Block, r: number, c: number) => r >= b.r0 && r <= b.r1 && c >= b.c0 && c <= b.c1;

const clamp = (v: number, most: number) => Math.max(0, Math.min(most, v));

/** A selection that fits: the grid may have shrunk under it. */
export function fit(s: Selection, b: Bounds): Selection {
  const cell = (x: Cell): Cell => ({ r: clamp(x.r, b.rows - 1), c: clamp(x.c, b.cols - 1) });
  return { anchor: cell(s.anchor), focus: cell(s.focus) };
}

/** Cmd/Ctrl+arrow: to the edge of the run of filled cells, or to the next filled one. */
function jump(from: Cell, dr: number, dc: number, b: Bounds, filled: (r: number, c: number) => boolean): Cell {
  const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < b.rows && c < b.cols;
  let { r, c } = from;
  if (!inside(r + dr, c + dc)) return from;
  const run = filled(r, c) && filled(r + dr, c + dc);
  do {
    r += dr;
    c += dc;
  } while (inside(r + dr, c + dc) && (run ? filled(r + dr, c + dc) : !filled(r, c)));
  return { r, c };
}

export interface KeyPress {
  key: string;
  shift: boolean;
  /** Cmd on macOS, Ctrl elsewhere. */
  mod: boolean;
}

/** Where a key takes the selection, or null when the key does not move it. */
export function moveBy(s: Selection, k: KeyPress, b: Bounds, page: number, filled: (r: number, c: number) => boolean): Selection | null {
  const from = k.shift ? s.focus : s.anchor;
  const to = (cell: Cell): Selection => fit(k.shift ? { anchor: s.anchor, focus: cell } : { anchor: cell, focus: cell }, b);
  const step = (dr: number, dc: number) => to(k.mod ? jump(from, dr, dc, b, filled) : { r: from.r + dr, c: from.c + dc });
  switch (k.key) {
    case "ArrowUp":
      return step(-1, 0);
    case "ArrowDown":
      return step(1, 0);
    case "ArrowLeft":
      return step(0, -1);
    case "ArrowRight":
      return step(0, 1);
    case "PageUp":
      return to({ r: from.r - page, c: from.c });
    case "PageDown":
      return to({ r: from.r + page, c: from.c });
    case "Home":
      return to({ r: k.mod ? 0 : from.r, c: 0 });
    case "End":
      return to({ r: k.mod ? b.rows - 1 : from.r, c: b.cols - 1 });
    default:
      return null;
  }
}

/** Where each row or column starts, and at the end where the last one stops. */
export function offsets(count: number, size: (i: number) => number): number[] {
  const out = new Array<number>(count + 1);
  out[0] = 0;
  for (let i = 0; i < count; i++) out[i + 1] = out[i] + size(i);
  return out;
}

/** The row or column at a distance. */
export function indexAt(starts: readonly number[], v: number): number {
  let lo = 0;
  let hi = Math.max(0, starts.length - 2);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The first and last row or column in view, `extra` more at each end. */
export function inView(starts: readonly number[], from: number, size: number, extra = 3): [number, number] {
  return [Math.max(0, indexAt(starts, from) - extra), Math.min(starts.length - 2, indexAt(starts, from + size) + extra)];
}

/** Cells as the text every spreadsheet reads from the clipboard. */
export function toTsv(b: Block, text: (r: number, c: number) => string): string {
  const cell = (v: string) => (/["\t\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines: string[] = [];
  for (let r = b.r0; r <= b.r1; r++) {
    const line: string[] = [];
    for (let c = b.c0; c <= b.c1; c++) line.push(cell(text(r, c)));
    lines.push(line.join("\t"));
  }
  return lines.join("\n");
}

/** Pasted text as cells. A quote only means something at the start of a cell. */
export function fromTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  const s = text.replace(/\r\n?/g, "\n");
  let i = 0;
  while (i <= s.length) {
    let value = "";
    const close = s[i] === '"' ? /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(s.slice(i)) : null;
    if (close) {
      value = close[1].replace(/""/g, '"');
      i += close[0].length;
    } else {
      while (i < s.length && s[i] !== "\t" && s[i] !== "\n") value += s[i++];
    }
    rows[rows.length - 1].push(value);
    if (i >= s.length) break;
    if (s[i] === "\n") {
      // A line break at the very end closes the last row; it does not start one.
      if (i === s.length - 1) break;
      rows.push([]);
    }
    i++;
  }
  return rows;
}

const NUMBER = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** The number a cell of plain text holds. "007" is a code, not 7. */
export function numberIn(text: string): number | null {
  const t = text.trim();
  if (!NUMBER.test(t) || /^-?0\d/.test(t)) return null;
  return Number(t.replace(/,/g, ""));
}

export interface Totals {
  count: number;
  numbers: number;
  sum: number;
}

export function totals(values: Iterable<string | number>): Totals {
  const t: Totals = { count: 0, numbers: 0, sum: 0 };
  for (const v of values) {
    if (v === "") continue;
    t.count++;
    const n = typeof v === "number" ? v : numberIn(v);
    if (n === null) continue;
    t.numbers++;
    t.sum += n;
  }
  // 0.1 + 0.2 reads as 0.3.
  t.sum = Number(t.sum.toPrecision(14));
  return t;
}

export const COLUMN_MIN = 28;

/** A width that shows these texts, from how long they are. */
export function widthFor(texts: Iterable<string>, least = 72, most = 340): number {
  let longest = 0;
  for (const t of texts) longest = Math.max(longest, t.length);
  return Math.round(Math.max(least, Math.min(most, longest * 7.2 + 18)));
}
