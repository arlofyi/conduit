import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { reportError } from "../../reportError";
import { darkFill } from "./canvas";
import { inBlock, type Block } from "./gridModel";
import { Failure, useFileBytes } from "./fileBytes";
import { OpenInApp } from "./OpenInApp";
import { SheetGrid, type GridCell, type GridData } from "./SheetGrid";
import type { CellLook, Sheet, Workbook, XlsxCell } from "./xlsx";

/** Excel's ordinary 11 points, at the size the grid is drawn in. */
const PX = 13 / 11;

function styleOf(look: CellLook | undefined, own?: string): CSSProperties | undefined {
  const color = own ?? look?.color;
  if (!look) return color ? { color } : undefined;
  const [top, right, bottom, left] = look.border ?? [];
  const inset = [top && `inset 0 1px 0 ${top}`, left && `inset 1px 0 0 ${left}`].filter(Boolean).join(", ");
  return {
    fontWeight: look.bold ? 700 : undefined,
    fontStyle: look.italic ? "italic" : undefined,
    textDecoration: [look.underline && "underline", look.strike && "line-through"].filter(Boolean).join(" ") || undefined,
    fontSize: look.size ? look.size * PX : undefined,
    alignItems: look.valign === "top" ? "flex-start" : look.valign === "middle" ? "center" : undefined,
    background: look.fill,
    // Ink on a filled cell is the file's. Without a fill the paper is the theme's, so a dark
    // colour is moved toward the theme's own ink to stay readable.
    color: look.fill ? (color ?? (darkFill(look.fill) ? "#fff" : "#1e1e1e")) : color && `color-mix(in srgb, ${color} 65%, var(--text-bright))`,
    borderRightColor: right,
    borderBottomColor: bottom,
    boxShadow: inset || undefined,
  };
}

function gridOf(sheet: Sheet, key: (r: number, c: number) => number): GridData {
  const drawn = new Map<XlsxCell, GridCell>();
  const at = (r: number, c: number) => sheet.cells.get(key(r, c));
  return {
    // Some empty cells around a small sheet, as in Excel.
    rows: Math.max(sheet.rows + 5, 50),
    cols: Math.max(sheet.cols + 2, 26),
    cell: (r, c) => {
      const cell = at(r, c);
      if (!cell) return undefined;
      let out = drawn.get(cell);
      if (!out) {
        const { look } = cell;
        const align = look?.align ?? (cell.kind === "number" ? "right" : cell.kind === "center" ? "center" : "left");
        out = { text: cell.text, align, wrap: look?.wrap, filled: !!look?.fill, style: styleOf(look, cell.color) };
        drawn.set(cell, out);
      }
      return out;
    },
    raw: (r, c) => {
      const cell = at(r, c);
      return cell ? (cell.formula ?? cell.text) : "";
    },
    values: function* (b: Block) {
      // Over the cells there are: "all of it" is mostly empty.
      for (const [k, cell] of sheet.cells) {
        if (inBlock(b, Math.floor(k / 16_384), k % 16_384)) yield cell.value ?? cell.text;
      }
    },
    width: (c) => sheet.widths.get(c) ?? sheet.defaultWidth,
    height: (r) => sheet.heights.get(r) ?? sheet.defaultHeight,
    merges: sheet.merges,
    frozenRows: sheet.frozenRows,
    frozenCols: sheet.frozenCols,
    gridlines: sheet.gridlines,
  };
}

/** An Excel file, read-only, with its sheets as tabs at the bottom. */
export function XlsxView({ path }: { path: string }) {
  const { bytes, error } = useFileBytes(path);
  const [book, setBook] = useState<{ book: Workbook; key: (r: number, c: number) => number } | null>(null);
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!bytes) return;
    let live = true;
    setBook(null);
    setIndex(0);
    setFailed(false);
    void import("./xlsx")
      .then((m) => live && setBook({ book: m.openWorkbook(bytes), key: m.cellKey }))
      .catch((e) => {
        if (!live) return;
        reportError("error", e, "docs:xlsx");
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [bytes]);

  const sheet = useMemo(() => {
    if (!book) return null;
    try {
      const s = book.book.read(index);
      return { data: gridOf(s, book.key), cut: s.cut };
    } catch (e) {
      reportError("error", e, "docs:xlsx");
      return "broken" as const;
    }
  }, [book, index]);

  if (error) return <Failure path={path} text={error} />;
  if (failed) return <Failure path={path} text="This Excel file could not be read." />;
  const tabs = book && (
    <div className="docs-sheet-tabs" role="tablist" aria-label="Sheets">
      {book.book.sheets.map((name, i) => (
        <button key={i} role="tab" aria-selected={i === index} onClick={() => setIndex(i)}>
          {name}
        </button>
      ))}
    </div>
  );
  return (
    <div className="docs-office">
      <div className="docs-pdf-head">
        <span className="docs-change-meta">Excel workbook, read-only{sheet && sheet !== "broken" && sheet.cut ? ". Only the first part of this sheet is shown" : ""}</span>
        <span className="docs-head-gap" />
        <OpenInApp path={path} />
      </div>
      {sheet === null ? (
        <p className="docs-notice">Opening…</p>
      ) : sheet === "broken" ? (
        <>
          <p className="docs-notice">This sheet could not be read.</p>
          {tabs}
        </>
      ) : (
        <SheetGrid key={index} data={sheet.data} label="Excel sheet" footer={tabs} />
      )}
    </div>
  );
}
