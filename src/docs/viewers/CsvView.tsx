import { useMemo, useRef, useState, type MutableRefObject } from "react";
import { deleteColumns, deleteRows, insertColumns, insertRows, parseCsv, serializeCsv, setCells, width, type Csv } from "./csv";
import { record, redo, startHistory, undo, type History } from "./canvasFlow";
import { SheetGrid, type GridData, type GridEditing } from "./SheetGrid";
import { numberIn, widthFor, type Block } from "./gridModel";

/** The most a grid edits; past these it is shown read-only (decision 9). */
export const CSV_EDIT_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_SHOW_MAX_ROWS = 100_000;
const ROW = 24;

/**
 * A CSV or TSV file as a spreadsheet. `text` is the file as the tab's buffer holds it (line
 * breaks as `\n`, no BOM: the buffer puts the file's own shape back on save). An edit goes up
 * through `onEdit` as the whole new text; opening the file never calls it, so a file nobody
 * edited is never written.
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
  /** Set to "keep what is typed in the open cell", which the editor calls before a save. */
  pendingRef?: MutableRefObject<(() => void) | null>;
}) {
  const [history, setHistory] = useState<History<Csv>>(() => startHistory(parseCsv(text, tsv ? "\t" : undefined)));
  // The text as the parent gave it. It does not come back with this grid's own edits, so a
  // different one came from disk, and replaces the grid.
  const given = useRef(text);
  const ref = useRef(history);
  ref.current = history;
  const loads = useRef(0);
  if (text !== given.current) {
    given.current = text;
    loads.current++;
    ref.current = startHistory(parseCsv(text, tsv ? "\t" : undefined));
    setHistory(ref.current);
  }

  const show = (next: History<Csv>) => {
    if (next.now === ref.current.now) return;
    ref.current = next;
    setHistory(next);
    onEdit(serializeCsv(next.now));
  };
  const commit = (next: Csv) => {
    if (next !== ref.current.now) show(record(ref.current, next));
  };

  const csv = history.now;
  const wide = width(csv);
  const load = loads.current;
  const widths = useMemo(
    () => Array.from({ length: wide }, (_, c) => widthFor(ref.current.now.rows.slice(0, 500).map((r) => (r[c] ?? "").split("\n", 1)[0]))),
    // From the file as it was read: a column must not change width under someone typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wide, load],
  );

  const data = useMemo((): GridData => {
    const header = csv.rows.length > 1 && csv.rows[0].every((c) => c.trim() !== "" && numberIn(c) === null);
    // One empty row and column past the end, to type the next ones in.
    const extra = readOnly ? 0 : 1;
    return {
      rows: Math.max(1, Math.min(csv.rows.length, CSV_SHOW_MAX_ROWS) + extra),
      cols: Math.max(1, wide + extra),
      cell: (r, c) => {
        const value = csv.rows[r]?.[c];
        if (!value) return undefined;
        if (header && r === 0) return { text: value, style: { fontWeight: 600 } };
        return { text: value, align: numberIn(value) === null ? "left" : "right" };
      },
      raw: (r, c) => csv.rows[r]?.[c] ?? "",
      values: function* (b: Block) {
        for (let r = b.r0; r <= b.r1; r++) yield* csv.rows[r]?.slice(b.c0, b.c1 + 1) ?? [];
      },
      width: (c) => widths[c] ?? 96,
      height: () => ROW,
      frozenRows: header ? 1 : 0,
    };
  }, [csv, wide, widths, readOnly]);

  // Rows and columns past the end are only drawn: there is nothing there to put in or take out.
  const within = (at: number, count: number, size: number) => Math.max(0, Math.min(count, size - at));
  const now = () => ref.current.now;
  const editing: GridEditing | undefined = readOnly
    ? undefined
    : {
        set: (r, c, block) => commit(setCells(now(), r, c, block)),
        undo: () => show(undo(ref.current)),
        redo: () => show(redo(ref.current)),
        insertRows: (at, n) => at <= now().rows.length && commit(insertRows(now(), at, n)),
        deleteRows: (at, n) => {
          const count = within(at, n, now().rows.length);
          if (count) commit(deleteRows(now(), at, count));
        },
        insertColumns: (at, n) => at <= width(now()) && commit(insertColumns(now(), at, n)),
        deleteColumns: (at, n) => {
          const count = within(at, n, width(now()));
          if (count) commit(deleteColumns(now(), at, count));
        },
      };

  const count = csv.rows.length;
  return (
    <div className="docs-office">
      {readOnly && <p className="docs-notice">{readOnlyReason ?? "Conduit can show this file but not edit it without changing its layout."}</p>}
      <SheetGrid
        data={data}
        label={tsv ? "TSV file" : "CSV file"}
        editing={editing}
        pendingRef={pendingRef}
        footer={
          <span className="docs-change-meta">
            {count > CSV_SHOW_MAX_ROWS
              ? `The first ${CSV_SHOW_MAX_ROWS.toLocaleString()} of ${count.toLocaleString()} rows`
              : `${count.toLocaleString()} ${count === 1 ? "row" : "rows"}, ${wide} ${wide === 1 ? "column" : "columns"}`}
          </span>
        }
      />
    </div>
  );
}
