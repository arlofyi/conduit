// CSV and TSV: parse, edit, write back. Pure.
//
// The rule that matters is the never-write one (memory spec 7, stage 5): `serializeCsv`
// gives back the file's own bytes when nothing was edited (BOM, line endings, which cells
// were quoted, a missing final line break), and changes only the cell that was edited. A
// file that would not come back byte for byte (`canEdit` false: mixed line endings, a stray
// or unterminated quote) is shown read-only, never rewritten.

export type Delimiter = "," | "\t" | ";";

export interface Csv {
  rows: string[][];
  /** Whether each cell was written in quotes (kept, so an unedited cell writes back as it was). */
  quoted: boolean[][];
  delimiter: Delimiter;
  eol: "\n" | "\r\n";
  bom: boolean;
  trailingEol: boolean;
  /** False when parsing met something `serializeCsv` cannot reproduce. */
  faithful: boolean;
}

function sniff(text: string): Delimiter {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (const ch of first) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ",") commas++;
    else if (!inQuotes && ch === ";") semis++;
  }
  return semis > commas ? ";" : ",";
}

export function parseCsv(input: string, delimiterHint?: string): Csv {
  const bom = input.startsWith("\uFEFF");
  const text = bom ? input.slice(1) : input;
  const delimiter: Delimiter = delimiterHint === "\t" ? "\t" : delimiterHint === ";" || delimiterHint === "," ? delimiterHint : sniff(text);
  const rows: string[][] = [];
  const quoted: boolean[][] = [];
  let row: string[] = [];
  let rowQ: boolean[] = [];
  let faithful = true;
  let eol: "\n" | "\r\n" | null = null;
  let i = 0;
  let trailingEol = false;
  const n = text.length;
  if (n === 0) return { rows, quoted, delimiter, eol: "\n", bom, trailingEol: false, faithful };
  while (i <= n) {
    // One field.
    let value = "";
    let isQuoted = false;
    if (text[i] === '"') {
      isQuoted = true;
      i++;
      let closed = false;
      while (i < n) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          value += text[i];
          i++;
        }
      }
      if (!closed) faithful = false;
      // Anything between the closing quote and the delimiter cannot be written back.
      if (i < n && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") faithful = false;
      while (i < n && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    } else {
      while (i < n && text[i] !== delimiter && text[i] !== "\n" && !(text[i] === "\r" && text[i + 1] === "\n")) {
        if (text[i] === '"') faithful = false;
        value += text[i++];
      }
    }
    row.push(value);
    rowQ.push(isQuoted);
    if (i >= n) {
      rows.push(row);
      quoted.push(rowQ);
      break;
    }
    if (text[i] === delimiter) {
      i++;
      continue;
    }
    // A line break.
    const here: "\n" | "\r\n" = text[i] === "\r" ? "\r\n" : "\n";
    if (eol === null) eol = here;
    else if (eol !== here) faithful = false;
    i += here.length;
    rows.push(row);
    quoted.push(rowQ);
    row = [];
    rowQ = [];
    if (i >= n) {
      trailingEol = true;
      break;
    }
  }
  return { rows, quoted, delimiter, eol: eol ?? "\n", bom, trailingEol, faithful };
}

function needsQuotes(value: string, delimiter: Delimiter): boolean {
  return value.includes(delimiter) || value.includes('"') || value.includes("\n") || value.includes("\r");
}

export function serializeCsv(csv: Csv): string {
  const lines = csv.rows.map((row, r) =>
    row
      .map((cell, c) => (csv.quoted[r]?.[c] || needsQuotes(cell, csv.delimiter) ? `"${cell.replace(/"/g, '""')}"` : cell))
      .join(csv.delimiter),
  );
  return (csv.bom ? "\uFEFF" : "") + lines.join(csv.eol) + (csv.trailingEol && lines.length > 0 ? csv.eol : "");
}

/** Whether the file can be edited without changing anything but what is edited. */
export function canEdit(text: string, delimiterHint?: string): boolean {
  const csv = parseCsv(text, delimiterHint);
  return csv.faithful && serializeCsv(csv) === text;
}

export function setCell(csv: Csv, row: number, col: number, value: string): Csv {
  const rows = csv.rows.map((r) => [...r]);
  const quoted = csv.quoted.map((q) => [...q]);
  while (rows.length <= row) {
    rows.push([]);
    quoted.push([]);
  }
  while (rows[row].length <= col) {
    rows[row].push("");
    quoted[row].push(false);
  }
  rows[row][col] = value;
  return { ...csv, rows, quoted, trailingEol: csv.trailingEol || csv.rows.length === 0 };
}

export function width(csv: Csv): number {
  return csv.rows.reduce((m, r) => Math.max(m, r.length), 0);
}

export function addRow(csv: Csv): Csv {
  const w = Math.max(1, width(csv));
  return {
    ...csv,
    rows: [...csv.rows, Array(w).fill("")],
    quoted: [...csv.quoted, Array(w).fill(false)],
    trailingEol: csv.trailingEol || csv.rows.length === 0,
  };
}

export function addColumn(csv: Csv): Csv {
  const w = width(csv) + 1;
  const pad = <T,>(r: T[], fill: T) => [...r, ...Array(w - r.length).fill(fill)];
  return { ...csv, rows: csv.rows.map((r) => pad(r, "")), quoted: csv.quoted.map((q) => pad(q, false)) };
}

/** Write a block of cells with its top left corner at a place. The file grows to hold it,
 *  every row to the same width; cells already as asked for keep how they were written. */
export function setCells(csv: Csv, row: number, col: number, block: readonly (readonly string[])[]): Csv {
  let out = csv;
  const right = col + Math.max(0, ...block.map((b) => b.length));
  // Nothing past the end: a file does not grow to hold empty cells.
  const adds = (r: number, c: number) => r >= csv.rows.length || c >= width(csv);
  const filled = block.some((b, i) => b.some((v, j) => v !== "" && adds(row + i, col + j)));
  if (filled) {
    while (width(out) < right) out = out.rows.length ? addColumn(out) : addRow(out);
    while (out.rows.length < row + block.length) out = addRow(out);
  }
  const rows = [...out.rows];
  const quoted = [...out.quoted];
  let changed = filled;
  block.forEach((b, i) => {
    const r = row + i;
    if (!rows[r]) return;
    b.forEach((v, j) => {
      const c = col + j;
      if ((rows[r][c] ?? "") === v || (!filled && c >= width(csv))) return;
      if (rows[r] === out.rows[r]) {
        rows[r] = [...rows[r]];
        quoted[r] = [...quoted[r]];
      }
      while (rows[r].length <= c) {
        rows[r].push("");
        quoted[r].push(false);
      }
      rows[r][c] = v;
      changed = true;
    });
  });
  return changed ? { ...out, rows, quoted } : csv;
}

/** `Array.toSpliced`, which older system webviews do not have. */
function splice<T>(list: readonly T[], at: number, remove: number, ...add: T[]): T[] {
  return [...list.slice(0, at), ...add, ...list.slice(at + remove)];
}

export function insertRows(csv: Csv, at: number, count: number): Csv {
  const w = Math.max(1, width(csv));
  const make = <T,>(fill: T) => Array.from({ length: count }, () => Array<T>(w).fill(fill));
  return { ...csv, rows: splice(csv.rows, at, 0, ...make("")), quoted: splice(csv.quoted, at, 0, ...make(false)) };
}

export function deleteRows(csv: Csv, at: number, count: number): Csv {
  return { ...csv, rows: splice(csv.rows, at, count), quoted: splice(csv.quoted, at, count) };
}

/** A row too short to reach the new columns stays as short as it is. */
export function insertColumns(csv: Csv, at: number, count: number): Csv {
  const put = <T,>(row: T[], fill: T) => (row.length >= at ? splice(row, at, 0, ...Array<T>(count).fill(fill)) : row);
  return { ...csv, rows: csv.rows.map((r) => put(r, "")), quoted: csv.quoted.map((q) => put(q, false)) };
}

export function deleteColumns(csv: Csv, at: number, count: number): Csv {
  return { ...csv, rows: csv.rows.map((r) => splice(r, at, count)), quoted: csv.quoted.map((q) => splice(q, at, count)) };
}
