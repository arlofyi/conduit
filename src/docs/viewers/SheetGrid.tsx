import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  COLUMN_MIN,
  at,
  blockName,
  blockOf,
  columnName,
  fit,
  fromTsv,
  inBlock,
  inView,
  indexAt,
  moveBy,
  offsets,
  toTsv,
  totals,
  widthFor,
  type Block,
  type Cell,
  type Selection,
} from "./gridModel";

const HEAD_H = 24;
const HEAD_W = 46;
/** How far text runs over empty cells beside it. */
const SPILL_MOST = 20;

export interface GridCell {
  text: string;
  align?: "left" | "center" | "right";
  wrap?: boolean;
  /** It has a background, so text beside it stops there. */
  filled?: boolean;
  style?: CSSProperties;
}

export interface GridData {
  rows: number;
  cols: number;
  cell: (r: number, c: number) => GridCell | undefined;
  /** What the cell holds: the formula, or the text as it is in the file. */
  raw: (r: number, c: number) => string;
  /** What a block holds, for the totals. */
  values: (b: Block) => Iterable<string | number>;
  width: (c: number) => number;
  height: (r: number) => number;
  merges?: readonly Block[];
  frozenRows?: number;
  frozenCols?: number;
  gridlines?: boolean;
}

export interface GridEditing {
  set: (row: number, col: number, block: string[][]) => void;
  undo: () => void;
  redo: () => void;
  insertRows: (at: number, count: number) => void;
  deleteRows: (at: number, count: number) => void;
  insertColumns: (at: number, count: number) => void;
  deleteColumns: (at: number, count: number) => void;
}

interface Draft extends Cell {
  text: string;
  /** Typed over the cell: an arrow then moves on. Opened with Enter, F2 or a click, it moves
   *  the caret. */
  over: boolean;
}

const mac = /Mac/.test(navigator.platform);
const overlap = (a: Block, b: Block) => a.r0 <= b.r1 && a.r1 >= b.r0 && a.c0 <= b.c1 && a.c1 >= b.c0;
const shown = new Intl.NumberFormat(undefined, { maximumFractionDigits: 10 });

/** One part of the sheet: the scrolling body, or rows or columns that stay put. Everything in
 *  it is placed from the sheet's own corner, and what does not fit is cut off. */
function Pane({
  data,
  xs,
  ys,
  rows,
  cols,
  selection,
  active,
  style,
}: {
  data: GridData;
  xs: readonly number[];
  ys: readonly number[];
  rows: [number, number];
  cols: [number, number];
  selection: Block;
  active: Block;
  style: CSSProperties;
}) {
  const range: Block = { r0: rows[0], r1: rows[1], c0: cols[0], c1: cols[1] };
  const merges = (data.merges ?? []).filter((m) => overlap(m, range));
  const box = (b: Block): CSSProperties => ({ left: xs[b.c0], top: ys[b.r0], width: xs[b.c1 + 1] - xs[b.c0], height: ys[b.r1 + 1] - ys[b.r0] });
  const draw = (b: Block) => {
    const { r0: r, c0: c } = b;
    const cell = data.cell(r, c);
    const place = box(b);
    if (!place.width || !place.height) return null;
    let spill = 0;
    if (cell && cell.text && !cell.wrap && !cell.filled && b.c0 === b.c1 && (cell.align ?? "left") === "left" && cell.text.length * 6 > (place.width as number)) {
      for (let k = c + 1; k < data.cols && k <= c + SPILL_MOST; k++) {
        const next = data.cell(r, k);
        if (next?.text || next?.filled || merges.some((m) => inBlock(m, r, k))) break;
        spill = xs[k + 1] - xs[c + 1];
        if (cell.text.length * 9 < (place.width as number) + spill) break;
      }
    }
    return (
      <div
        key={`${r}:${c}`}
        className={`docs-sheet-cell${cell?.align ? ` ${cell.align}` : ""}${cell?.wrap ? " wrap" : ""}${spill ? " spill" : ""}`}
        style={{ ...place, ...cell?.style, ...(spill ? { width: (place.width as number) + spill } : {}) }}
      >
        {cell?.text && <span>{cell.text}</span>}
      </div>
    );
  };
  const cells: ReactNode[] = [];
  for (let r = rows[0]; r <= rows[1]; r++) {
    for (let c = cols[0]; c <= cols[1]; c++) {
      if (!merges.some((m) => inBlock(m, r, c))) cells.push(draw({ r0: r, r1: r, c0: c, c1: c }));
    }
  }
  return (
    <div className={`docs-sheet-pane${data.gridlines === false ? " bare" : ""}`} style={style}>
      {cells}
      {merges.map(draw)}
      {overlap(selection, range) && <div className="docs-sheet-range" style={box(selection)} />}
      {overlap(active, range) && <div className="docs-sheet-active" style={box(active)} />}
    </div>
  );
}

/**
 * A spreadsheet: letters and numbers at the edges, a formula bar, a selection moved with the
 * keyboard, and only the cells in view in the page. With `editing` it can be typed in.
 *
 * The keyboard belongs to one textarea that is always there. While nothing is being edited it
 * is invisible and holds the active cell's text, selected: that is what lets the system's own
 * Copy and Paste, and typing in any script, work on a cell.
 */
export function SheetGrid({
  data,
  label,
  editing,
  pendingRef,
  footer,
}: {
  data: GridData;
  label: string;
  editing?: GridEditing;
  /** Set to "keep what is typed in the open cell", which the editor calls before a save. */
  pendingRef?: MutableRefObject<(() => void) | null>;
  footer?: ReactNode;
}) {
  const [picked, setPicked] = useState<Selection>(at(0, 0));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, w: 900, h: 600 });
  const [widths, setWidths] = useState<ReadonlyMap<number, number>>(new Map());
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);

  const selection = fit(picked, data);
  const xs = useMemo(() => offsets(data.cols, (c) => widths.get(c) ?? data.width(c)), [data, widths]);
  const ys = useMemo(() => offsets(data.rows, data.height), [data]);

  /** The merged cell a place belongs to, or the place itself. */
  const whole = (cell: Cell): Block => data.merges?.find((m) => inBlock(m, cell.r, cell.c)) ?? { r0: cell.r, r1: cell.r, c0: cell.c, c1: cell.c };
  const active = whole(selection.anchor);
  const cell: Cell = { r: active.r0, c: active.c0 };
  const block = blockOf(selection);
  const far = whole(selection.focus);
  const range: Block = {
    r0: Math.min(block.r0, active.r0, far.r0),
    c0: Math.min(block.c0, active.c0, far.c0),
    r1: Math.max(block.r1, active.r1, far.r1),
    c1: Math.max(block.c1, active.c1, far.c1),
  };

  // Frozen rows and columns that would leave no room to scroll are not frozen.
  const fr = data.frozenRows && ys[data.frozenRows] < view.h * 0.6 ? data.frozenRows : 0;
  const fc = data.frozenCols && xs[data.frozenCols] < view.w * 0.6 ? data.frozenCols : 0;
  const rows = inView(ys, view.y + ys[fr], Math.max(0, view.h - HEAD_H - ys[fr]));
  const cols = inView(xs, view.x + xs[fc], Math.max(0, view.w - HEAD_W - xs[fc]));

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const read = () => setView({ x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth, h: el.clientHeight });
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const reveal = ({ r, c }: Cell) => {
    const el = scroller.current;
    if (!el) return;
    const show = (starts: readonly number[], i: number, frozen: number, from: number, size: number) => {
      if (i < frozen) return from;
      if (starts[i] - starts[frozen] < from) return starts[i] - starts[frozen];
      return Math.max(from, Math.min(starts[i + 1] - size, starts[i] - starts[frozen]));
    };
    el.scrollTop = show(ys, r, fr, el.scrollTop, el.clientHeight - HEAD_H);
    el.scrollLeft = show(xs, c, fc, el.scrollLeft, el.clientWidth - HEAD_W);
  };
  const select = (next: Selection) => {
    const fits = fit(next, data);
    setPicked(fits);
    reveal(fits.focus);
  };

  // ---- editing ----
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const rawAt = (c: Cell) => data.raw(c.r, c.c);
  /** Put what is typed into the file. A cell left as it was is not written. */
  const keep = () => {
    const d = draftRef.current;
    if (!d || !editing) return;
    // A textarea has only one kind of line break: compare as it holds them.
    if (d.text !== rawAt(d).replace(/\r\n?/g, "\n")) editing.set(d.r, d.c, [[d.text]]);
  };
  const close = (save: boolean) => {
    if (save) keep();
    draftRef.current = null;
    setDraft(null);
  };
  const open = (text = rawAt(cell).replace(/\r\n?/g, "\n"), over = false) => {
    if (!editing) return;
    reveal(cell);
    setDraft({ ...cell, text, over });
  };
  useEffect(() => {
    if (!pendingRef) return;
    pendingRef.current = keep;
    return () => {
      if (pendingRef.current === keep) pendingRef.current = null;
    };
  });
  const type = (text: string) => {
    if (!editing) return;
    setDraft(draft ? { ...draft, text } : { ...cell, text, over: true });
  };
  const focus = () => keys.current?.focus({ preventScroll: true });

  // Idle, the textarea holds the active cell, selected. A lone space stands for an empty cell:
  // with nothing selected the system would offer no Copy.
  const idle = rawAt(cell) || " ";
  useLayoutEffect(() => {
    if (!draft && document.activeElement === keys.current) keys.current?.select();
  }, [draft, idle, cell.r, cell.c]);
  // Opened on what is there, the caret goes to its end.
  const opened = draft !== null && !draft.over;
  useLayoutEffect(() => {
    const el = keys.current;
    if (opened && el && document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
  }, [opened]);

  const leave = (e: { relatedTarget: EventTarget | null }) => {
    if (e.relatedTarget === keys.current || e.relatedTarget === bar.current) return;
    if (draftRef.current) close(true);
  };

  const inUse = (b: Block): Block => ({ ...b, r1: Math.min(b.r1, data.rows - 1), c1: Math.min(b.c1, data.cols - 1) });
  const clear = () => {
    const b = inUse(range);
    editing?.set(b.r0, b.c0, Array.from({ length: b.r1 - b.r0 + 1 }, () => Array<string>(b.c1 - b.c0 + 1).fill("")));
  };
  const step = (dr: number, dc: number) => {
    const from = { r: dr > 0 ? active.r1 : active.r0, c: dc > 0 ? active.c1 : active.c0 };
    select(at(from.r + dr, from.c + dc));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || e.nativeEvent.isComposing) return;
    const mod = mac ? e.metaKey : e.ctrlKey;
    const inBar = e.currentTarget === bar.current;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (draft || inBar) {
      if (e.key === "Escape") {
        done();
        close(false);
        focus();
      } else if ((e.key === "Enter" && !e.altKey) || e.key === "Tab") {
        done();
        close(true);
        focus();
        if (e.key === "Tab") step(0, e.shiftKey ? -1 : 1);
        else step(e.shiftKey ? -1 : 1, 0);
      } else if (e.key === "Enter" && draft) {
        done();
        const el = e.currentTarget;
        const from = el.selectionStart;
        setDraft({ ...draft, text: `${draft.text.slice(0, from)}\n${draft.text.slice(el.selectionEnd)}` });
        requestAnimationFrame(() => el.setSelectionRange(from + 1, from + 1));
      } else if (draft?.over && !inBar && !mod && /^Arrow/.test(e.key)) {
        done();
        close(true);
        step(e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0, e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0);
      }
      return;
    }
    const key = e.key.toLowerCase();
    if (mod && key === "a") {
      done();
      setPicked({ anchor: { r: 0, c: 0 }, focus: { r: data.rows - 1, c: data.cols - 1 } });
    } else if (mod && editing && (key === "z" || (!mac && key === "y"))) {
      done();
      if (key === "y" || e.shiftKey) editing.redo();
      else editing.undo();
    } else if (e.key === "Tab") {
      // Out of the grid at its first and last column, so the keyboard is never shut in.
      if (e.shiftKey ? cell.c === 0 : active.c1 === data.cols - 1) return;
      done();
      step(0, e.shiftKey ? -1 : 1);
    } else if (e.key === "Enter" || e.key === "F2") {
      done();
      if (editing) open();
      else step(e.shiftKey ? -1 : 1, 0);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      done();
      clear();
    } else {
      // From a merged cell, on past its far edge.
      const merged = active.r0 !== active.r1 || active.c0 !== active.c1;
      const from =
        merged && !e.shiftKey ? at(e.key === "ArrowDown" ? active.r1 : cell.r, e.key === "ArrowRight" ? active.c1 : cell.c) : selection;
      const page = Math.max(1, Math.floor((view.h - HEAD_H - ys[fr]) / data.height(cell.r)) - 1);
      const next = moveBy(from, { key: e.key, shift: e.shiftKey, mod }, data, page, (r, c) => !!data.cell(r, c)?.text);
      if (!next) return;
      done();
      select(next);
    }
  };

  const onCopy = (e: ClipboardEvent) => {
    if (draft) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", toTsv(inUse(range), (r, c) => data.cell(r, c)?.text ?? ""));
    if (e.type === "cut" && editing) clear();
  };
  const onPaste = (e: ClipboardEvent) => {
    if (draft) return;
    e.preventDefault();
    if (!editing) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    let cells = fromTsv(text);
    // One cell pasted over many fills them all.
    if (cells.length === 1 && cells[0].length === 1) {
      const b = inUse(range);
      cells = Array.from({ length: b.r1 - b.r0 + 1 }, () => Array<string>(b.c1 - b.c0 + 1).fill(cells[0][0]));
    }
    editing.set(range.r0, range.c0, cells);
    const most = Math.max(...cells.map((r) => r.length));
    setPicked({ anchor: { r: range.r0, c: range.c0 }, focus: { r: range.r0 + cells.length - 1, c: range.c0 + most - 1 } });
  };

  // ---- the pointer ----
  /** What is under the pointer: a cell, or an edge (-1). */
  const under = (e: { clientX: number; clientY: number }) => {
    const box = scroller.current!.getBoundingClientRect();
    const x = e.clientX - box.left - HEAD_W;
    const y = e.clientY - box.top - HEAD_H;
    return {
      r: y < 0 ? -1 : indexAt(ys, y < ys[fr] ? y : y + view.y),
      c: x < 0 ? -1 : indexAt(xs, x < xs[fc] ? x : x + view.x),
      outside: x + view.x > xs[data.cols] || y + view.y > ys[data.rows],
    };
  };
  const drag = useRef<{ kind: "cells" | "rows" | "cols" } | { kind: "size"; c: number; from: number; width: number } | null>(null);
  const pick = (kind: "cells" | "rows" | "cols", from: Cell, to: Cell) => {
    const lastRow = data.rows - 1;
    const lastCol = data.cols - 1;
    if (kind === "rows") setPicked({ anchor: { r: from.r, c: 0 }, focus: { r: Math.max(0, to.r), c: lastCol } });
    else if (kind === "cols") setPicked({ anchor: { r: 0, c: from.c }, focus: { r: lastRow, c: Math.max(0, to.c) } });
    else setPicked({ anchor: from, focus: { r: Math.max(0, to.r), c: Math.max(0, to.c) } });
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.target === keys.current) return;
    const el = scroller.current!;
    const box = el.getBoundingClientRect();
    // The scrollbars are the browser's.
    if (e.clientX - box.left >= el.clientWidth || e.clientY - box.top >= el.clientHeight) return;
    e.preventDefault();
    if (draftRef.current) close(true);
    focus();
    const sized = (e.target as HTMLElement).dataset.size;
    const hit = under(e);
    if (sized !== undefined) {
      const c = Number(sized);
      drag.current = { kind: "size", c, from: e.clientX, width: xs[c + 1] - xs[c] };
    } else {
      const kind = hit.r < 0 && hit.c < 0 ? null : hit.r < 0 ? "cols" : hit.c < 0 ? "rows" : "cells";
      if (kind === null) return setPicked({ anchor: { r: 0, c: 0 }, focus: { r: data.rows - 1, c: data.cols - 1 } });
      if (hit.outside) return;
      // A right click inside the selection is about the selection.
      if (e.button === 2 && inBlock(range, Math.max(0, hit.r), Math.max(0, hit.c)) && (kind === "cells" || (kind === "rows" ? block.c1 === data.cols - 1 : block.r1 === data.rows - 1))) return;
      const from = { r: Math.max(0, hit.r), c: Math.max(0, hit.c) };
      pick(kind, e.shiftKey ? selection.anchor : from, from);
      if (e.button !== 0) return;
      drag.current = { kind };
    }
    el.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "size") {
      const width = Math.max(COLUMN_MIN, d.width + e.clientX - d.from);
      setWidths((w) => new Map(w).set(d.c, width));
      return;
    }
    const to = under(e);
    setPicked((s) => {
      const from = fit(s, data).anchor;
      if (d.kind === "rows") return { anchor: from, focus: { r: Math.max(0, to.r), c: data.cols - 1 } };
      if (d.kind === "cols") return { anchor: from, focus: { r: data.rows - 1, c: Math.max(0, to.c) } };
      return { anchor: from, focus: { r: Math.max(0, to.r), c: Math.max(0, to.c) } };
    });
    if (d.kind === "cells") reveal(fit(at(to.r, to.c), data).focus);
  };
  const onDoubleClick = (e: MouseEvent) => {
    const sized = (e.target as HTMLElement).dataset.size;
    if (sized !== undefined) {
      const c = Number(sized);
      const texts = Array.from({ length: Math.min(data.rows, 5000) }, (_, r) => data.cell(r, c)?.text ?? "");
      setWidths((w) => new Map(w).set(c, widthFor(texts, 40, 600)));
      return;
    }
    const hit = under(e);
    if (e.target !== keys.current && hit.r >= 0 && hit.c >= 0 && !hit.outside) open();
  };

  useEffect(() => {
    if (!menu) return;
    const shut = () => setMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && shut();
    window.addEventListener("mousedown", shut);
    window.addEventListener("blur", shut);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", shut);
      window.removeEventListener("blur", shut);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const many = range.r0 !== range.r1 || range.c0 !== range.c1;
  const sums = useMemo(
    () => (many ? totals(data.values({ r0: range.r0, c0: range.c0, r1: range.r1, c1: range.c1 })) : null),
    [data, many, range.r0, range.c0, range.r1, range.c1],
  );

  // ---- drawing ----
  const paneProps = { data, xs, ys, selection: range, active };
  const colHead = (c: number) =>
    xs[c + 1] > xs[c] && (
      <div key={c} className={`docs-sheet-col${c >= range.c0 && c <= range.c1 ? " on" : ""}`} style={{ left: HEAD_W + xs[c], width: xs[c + 1] - xs[c] }}>
        {columnName(c)}
        <i data-size={c} />
      </div>
    );
  const rowHead = (r: number) =>
    ys[r + 1] > ys[r] && (
      <div key={r} className={`docs-sheet-row${r >= range.r0 && r <= range.r1 ? " on" : ""}`} style={{ top: HEAD_H + ys[r], height: ys[r + 1] - ys[r] }}>
        {r + 1}
      </div>
    );
  const span = ([from, to]: [number, number], draw: (i: number) => ReactNode) =>
    Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => draw(from + i));
  const lines = draft ? draft.text.split("\n") : [];
  const boxWidth = xs[active.c1 + 1] - xs[active.c0];
  const boxHeight = ys[active.r1 + 1] - ys[active.r0];
  const height = xs.length && ys[data.rows];
  const nRows = range.r1 - range.r0 + 1;
  const nCols = range.c1 - range.c0 + 1;
  // The menu of a picked row (or column) speaks of rows (or columns) only.
  const wholeRows = nCols >= data.cols;
  const wholeColumns = !wholeRows && nRows >= data.rows;
  const rowsWord = nRows === 1 ? "row" : `${nRows} rows`;
  const colsWord = nCols === 1 ? "column" : `${nCols} columns`;
  const act = (run: () => void) => () => {
    setMenu(null);
    run();
    focus();
  };

  return (
    <div className="docs-sheet">
      <div className="docs-sheet-bar">
        <span className="docs-sheet-name" aria-label="Selected cells">
          {blockName(range)}
        </span>
        <textarea
          ref={bar}
          rows={1}
          aria-label="Cell contents"
          readOnly={!editing}
          spellCheck={false}
          value={draft?.text ?? rawAt(cell)}
          onFocus={() => editing && !draft && open()}
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={leave}
        />
      </div>
      <div
        ref={scroller}
        className="docs-sheet-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          setView({ x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth, h: el.clientHeight });
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => {
          if (!editing || e.target === keys.current) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div className="docs-sheet-inner" style={{ width: HEAD_W + xs[data.cols], height: HEAD_H + height }}>
          <div className="docs-sheet-stick corner">
            <div className="docs-sheet-corner" />
            {span([0, fc - 1], colHead)}
            {span([0, fr - 1], rowHead)}
            {fr > 0 && fc > 0 && (
              <Pane {...paneProps} rows={[0, fr - 1]} cols={[0, fc - 1]} style={{ left: HEAD_W, top: HEAD_H, width: xs[fc], height: ys[fr] }} />
            )}
            {fr > 0 && <div className="docs-sheet-frozen row" style={{ top: HEAD_H + ys[fr], width: Math.min(view.w, HEAD_W + xs[data.cols]) }} />}
            {fc > 0 && <div className="docs-sheet-frozen col" style={{ left: HEAD_W + xs[fc], height: Math.min(view.h, HEAD_H + height) }} />}
          </div>
          <div className="docs-sheet-stick top">
            {span(cols, colHead)}
            {fr > 0 && <Pane {...paneProps} rows={[0, fr - 1]} cols={cols} style={{ left: HEAD_W, top: HEAD_H, width: xs[data.cols], height: ys[fr] }} />}
          </div>
          <div className="docs-sheet-stick left">
            {span(rows, rowHead)}
            {fc > 0 && <Pane {...paneProps} rows={rows} cols={[0, fc - 1]} style={{ left: HEAD_W, top: HEAD_H, width: xs[fc], height }} />}
          </div>
          <Pane {...paneProps} rows={rows} cols={cols} style={{ left: HEAD_W, top: HEAD_H, width: xs[data.cols], height }} />
          <textarea
            ref={keys}
            className={`docs-sheet-keys${draft ? " open" : ""}`}
            aria-label={`${label}, cell ${blockName(active)}`}
            readOnly={!editing}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={draft?.text ?? idle}
            style={{
              left: HEAD_W + xs[cell.c] + (cell.c < fc ? view.x : 0),
              top: HEAD_H + ys[cell.r] + (cell.r < fr ? view.y : 0),
              width: draft ? Math.max(boxWidth, widthFor(lines, 0, 480)) : boxWidth,
              height: draft ? Math.max(boxHeight, Math.min(12, lines.length) * 19 + 5) : boxHeight,
            }}
            onChange={(e) => type(e.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => (composing.current = false)}
            onFocus={(e) => !draft && e.currentTarget.select()}
            onBlur={leave}
            onCopy={onCopy}
            onCut={onCopy}
            onPaste={onPaste}
          />
        </div>
      </div>
      <div className="docs-sheet-foot">
        {footer}
        <span className="docs-sheet-sums">
          {sums && sums.numbers > 0 && (
            <>
              <span>Average {shown.format(Number((sums.sum / sums.numbers).toPrecision(12)))}</span>
              <span>Sum {shown.format(sums.sum)}</span>
            </>
          )}
          {sums && sums.count > 0 && <span>Count {shown.format(sums.count)}</span>}
        </span>
      </div>
      {menu && editing && (
        <div
          className="docs-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 210) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {!wholeColumns && (
            <>
              <button onClick={act(() => editing.insertRows(range.r0, nRows))}>Insert {rowsWord} above</button>
              <button onClick={act(() => editing.insertRows(range.r1 + 1, nRows))}>Insert {rowsWord} below</button>
              <button className="danger" onClick={act(() => editing.deleteRows(range.r0, nRows))}>Delete {rowsWord}</button>
            </>
          )}
          {!wholeRows && !wholeColumns && <div className="docs-menu-sep" />}
          {!wholeRows && (
            <>
              <button onClick={act(() => editing.insertColumns(range.c0, nCols))}>Insert {colsWord} left</button>
              <button onClick={act(() => editing.insertColumns(range.c1 + 1, nCols))}>Insert {colsWord} right</button>
              <button className="danger" onClick={act(() => editing.deleteColumns(range.c0, nCols))}>Delete {colsWord}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
