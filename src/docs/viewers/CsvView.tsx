import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { addColumn, addRow, parseCsv, serializeCsv, setCell, type Csv } from "./csv";

/** The most a grid edits; past these it is shown read-only (decision 9). */
export const CSV_EDIT_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_EDIT_MAX_ROWS = 5000;

/**
 * A CSV or TSV file as a grid. `text` is the file as the tab's buffer holds it (line breaks
 * as `\n`, no BOM: the buffer puts the file's own shape back on save). An edit commits on
 * blur or Enter and goes up through `onEdit` as the whole new text; opening the file never
 * calls it, so a file nobody edited is never written.
 */
export function CsvView({
  text,
  tsv,
  readOnly,
  readOnlyReason,
  onEdit,
}: {
  text: string;
  tsv: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  onEdit: (next: string) => void;
}) {
  const [csv, setCsv] = useState<Csv>(() => parseCsv(text, tsv ? "\t" : undefined));
  // A new text from disk (a reload) replaces the grid.
  useEffect(() => setCsv(parseCsv(text, tsv ? "\t" : undefined)), [text, tsv]);

  const commit = (next: Csv) => {
    setCsv(next);
    onEdit(serializeCsv(next));
  };
  const header = useMemo(() => csv.rows.length > 1 && csv.rows[0].every((c) => c.trim() !== ""), [csv]);
  const width = csv.rows.reduce((m, r) => Math.max(m, r.length), 0);
  const shown = csv.rows.slice(0, CSV_EDIT_MAX_ROWS);

  const cellKeys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
    if (e.key === "Escape") {
      const input = e.target as HTMLInputElement;
      input.value = input.defaultValue;
      input.blur();
    }
  };

  return (
    <div className="docs-csv">
      {readOnly && <p className="docs-notice">{readOnlyReason ?? "Conduit can show this file but not edit it without changing its layout."}</p>}
      <table className="docs-csv-grid">
        <tbody>
          {shown.map((row, r) => (
            <tr key={r} className={header && r === 0 ? "docs-csv-head" : undefined}>
              {Array.from({ length: width }, (_, c) => (
                <td key={c}>
                  {readOnly ? (
                    row[c] ?? ""
                  ) : (
                    <input
                      // Keyed by the cell's text, so a reload or another edit redraws it.
                      key={`${r}:${c}:${row[c] ?? ""}`}
                      defaultValue={row[c] ?? ""}
                      aria-label={`Row ${r + 1}, column ${c + 1}`}
                      onKeyDown={cellKeys}
                      onBlur={(e) => {
                        if (e.target.value !== (row[c] ?? "")) commit(setCell(csv, r, c, e.target.value));
                      }}
                    />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {csv.rows.length > CSV_EDIT_MAX_ROWS && <p className="docs-notice">Showing the first {CSV_EDIT_MAX_ROWS} rows.</p>}
      {!readOnly && (
        <div className="docs-change-actions">
          <button className="docs-btn" onClick={() => commit(addRow(csv))}>
            Add row
          </button>
          <button className="docs-btn" onClick={() => commit(addColumn(csv))}>
            Add column
          </button>
        </div>
      )}
    </div>
  );
}
