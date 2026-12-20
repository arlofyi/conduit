import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { addColumn, addRow, cellEditor, parseCsv, serializeCsv, setCell, type Csv } from "./csv";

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
  pendingRef,
}: {
  text: string;
  tsv: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  onEdit: (next: string) => void;
  /** Set to "commit what is typed in the focused cell", which the editor calls before a save. */
  pendingRef?: MutableRefObject<(() => void) | null>;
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

  // The focused cell and its text when focus arrived: a commit compares against that, never
  // against the stored cell, which an <input> cannot hold exactly.
  const focused = useRef<{ el: HTMLInputElement | HTMLTextAreaElement; r: number; c: number; at: string } | null>(null);
  const csvRef = useRef(csv);
  csvRef.current = csv;
  const commitFocused = () => {
    const f = focused.current;
    if (!f || f.el.value === f.at) return;
    const next = setCell(csvRef.current, f.r, f.c, f.el.value);
    f.at = f.el.value;
    commit(next);
  };
  useEffect(() => {
    if (!pendingRef) return;
    pendingRef.current = commitFocused;
    return () => {
      if (pendingRef.current === commitFocused) pendingRef.current = null;
    };
  });

  const cellKeys = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = e.target as HTMLInputElement | HTMLTextAreaElement;
    // A textarea keeps Enter for a line break; ⌘/Ctrl+Enter commits it.
    if (e.key === "Enter" && (el.tagName === "INPUT" || e.metaKey || e.ctrlKey)) el.blur();
    if (e.key === "Escape") {
      if (focused.current?.el === el) el.value = focused.current.at;
      el.blur();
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
                    (() => {
                      const props = {
                        defaultValue: row[c] ?? "",
                        "aria-label": `Row ${r + 1}, column ${c + 1}`,
                        onKeyDown: cellKeys,
                        onFocus: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
                          focused.current = { el: e.currentTarget, r, c, at: e.currentTarget.value };
                        },
                        onBlur: () => {
                          commitFocused();
                          focused.current = null;
                        },
                      };
                      return cellEditor(row[c] ?? "") === "textarea" ? (
                        <textarea rows={Math.min(6, (row[c] ?? "").split(/\r\n?|\n/).length)} {...props} />
                      ) : (
                        <input {...props} />
                      );
                    })()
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
