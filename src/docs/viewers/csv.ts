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

function width(csv: Csv): number {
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

/** An `<input>` drops line breaks from its value, so a cell holding one is edited in a
 *  textarea, which keeps it. */
export function cellEditor(value: string): "input" | "textarea" {
  return /[\r\n]/.test(value) ? "textarea" : "input";
}
