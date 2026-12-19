// Word and Excel, read-only: what a viewer shows, made safe. Browser only for `docxHtml`
// (the sanitizer needs a DOM).

import { sanitizeHtml } from "../../markdown";

/** A Word file's rendered HTML through the app's sanitizer: scripts and handlers go, and a
 *  remote image is parked (stage 0) so opening the file contacts no server. */
export function docxHtml(raw: string): string {
  return sanitizeHtml(raw);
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
