// Live Preview as CodeMirror decorations. The decisions are in preview.ts (pure, tested);
// this file only turns them into decorations and widgets and answers clicks.

import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { toggleTask } from "./commands";
import { allTables, previewMarks, tableRowLine, tablesToDraw, type Mark, type TableBlock } from "./preview";

/** What the preview needs from the note it is drawing. Read fresh on every use. */
export interface PreviewContext {
  resolve(target: string): string | null;
  /** A data: URL for a vault image. */
  loadImage(path: string): Promise<string>;
  openNote(target: string, heading: string | null, unresolved: boolean, newTab: boolean): void;
  openExternal(url: string): void;
  openTag(tag: string): void;
  /** A table's markdown as safe HTML: the Reading view's own renderer, so the two agree. */
  renderTable(source: string): string;
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-docs-checkbox";
    box.checked = this.checked;
    // The click changes the TEXT ("[ ]" <-> "[x]"); the box redraws from it.
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const change = toggleTask(view.state.doc.toString(), view.posAtDOM(box));
      if (change) view.dispatch({ changes: change, userEvent: "input" });
    });
    return box;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const dot = document.createElement("span");
    dot.className = "cm-docs-bullet";
    dot.textContent = "•";
    return dot;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly path: string,
    readonly width: number | null,
    readonly ctx: () => PreviewContext,
  ) {
    super();
  }
  eq(other: ImageWidget): boolean {
    return other.path === this.path && other.width === this.width;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-docs-image";
    const img = document.createElement("img");
    img.alt = this.path;
    if (this.width) img.width = this.width;
    wrap.appendChild(img);
    this.ctx()
      .loadImage(this.path)
      .then((src) => {
        img.src = src;
      })
      .catch(() => {
        wrap.textContent = `${this.path} can't be shown`;
        wrap.classList.add("cm-docs-image-missing");
      });
    return wrap;
  }
}

function toDecorations(marks: Mark[], selection: { from: number; to: number }[]): Range<Decoration>[] {
  const out: Range<Decoration>[] = [];
  // Hidden ranges may not overlap each other or a widget that replaces text.
  const replaced: { from: number; to: number }[] = [];
  const free = (from: number, to: number) => replaced.every((r) => to <= r.from || from >= r.to);
  for (const m of marks) {
    if (m.kind === "checkbox" && free(m.from, m.to)) {
      replaced.push(m);
      out.push(Decoration.replace({ widget: new CheckboxWidget(m.checked) }).range(m.from, m.to));
    } else if (m.kind === "bullet" && free(m.from, m.to)) {
      replaced.push(m);
      out.push(Decoration.replace({ widget: new BulletWidget() }).range(m.from, m.to));
    }
  }
  for (const m of marks) {
    switch (m.kind) {
      case "hide":
        if (m.to > m.from && free(m.from, m.to)) {
          replaced.push(m);
          out.push(Decoration.replace({}).range(m.from, m.to));
        }
        break;
      case "style":
        if (m.to > m.from) out.push(Decoration.mark({ class: m.cls }).range(m.from, m.to));
        break;
      case "line":
        out.push(Decoration.line({ class: m.cls }).range(m.at));
        break;
      case "link": {
        if (m.to <= m.from) break;
        const touched = selection.some((s) => s.from <= m.to && s.to >= m.from);
        const attributes: Record<string, string> = { "data-unresolved": String(m.unresolved) };
        if (m.external !== null) attributes["data-external"] = m.external;
        else attributes["data-target"] = m.target;
        if (m.heading !== null) attributes["data-heading"] = m.heading;
        const cls = `cm-docs-link${m.unresolved ? " cm-docs-unresolved" : ""}${touched ? " cm-docs-link-source" : ""}`;
        out.push(Decoration.mark({ class: cls, attributes }).range(m.from, m.to));
        break;
      }
      case "tag":
        out.push(Decoration.mark({ class: "cm-docs-tag", attributes: { "data-tag": m.tag } }).range(m.from, m.to));
        break;
      default:
        break;
    }
  }
  return out;
}

function selectionOf(state: EditorState): { from: number; to: number }[] {
  return state.selection.ranges.map((r) => ({ from: r.from, to: r.to }));
}

/** Everything but images: recomputed for the visible ranges only. */
function inlinePlugin(ctx: () => PreviewContext) {
  const build = (view: EditorView): DecorationSet => {
    const doc = view.state.doc.toString();
    const tree = syntaxTree(view.state);
    const selection = selectionOf(view.state);
    const ranges: Range<Decoration>[] = [];
    for (const visible of view.visibleRanges) {
      const marks = previewMarks({
        doc,
        tree,
        from: visible.from,
        to: visible.to,
        selection,
        resolve: (t) => ctx().resolve(t),
      });
      ranges.push(...toDecorations(marks, selection));
    }
    return Decoration.set(ranges, true);
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          this.decorations = build(u.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(e: MouseEvent, view: EditorView) {
          const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(".cm-docs-link, .cm-docs-tag");
          if (!el || e.button !== 0 || !view.dom.contains(el)) return false;
          const modifier = e.metaKey || e.ctrlKey;
          // A link shown as its source is being edited: a plain click places the cursor.
          if (el.classList.contains("cm-docs-link-source") && !modifier) return false;
          e.preventDefault();
          const c = ctx();
          const tag = el.getAttribute("data-tag");
          const external = el.getAttribute("data-external");
          if (tag !== null) c.openTag(tag);
          else if (external !== null) c.openExternal(external);
          else {
            c.openNote(
              el.getAttribute("data-target") ?? "",
              el.getAttribute("data-heading"),
              el.getAttribute("data-unresolved") === "true",
              modifier,
            );
          }
          return true;
        },
      },
    },
  );
}

/**
 * Embedded images. Block widgets must come from a state field, which has no viewport, so
 * this looks at the whole note; it does so only when an edit touches a line with `![`.
 */
function imageField(ctx: () => PreviewContext) {
  const compute = (state: EditorState): DecorationSet => {
    const doc = state.doc.toString();
    if (!doc.includes("![")) return Decoration.none;
    const marks = previewMarks({
      doc,
      tree: syntaxTree(state),
      from: 0,
      to: doc.length,
      selection: [],
      resolve: (t) => ctx().resolve(t),
    });
    const ranges: Range<Decoration>[] = [];
    for (const m of marks) {
      if (m.kind === "image") {
        ranges.push(Decoration.widget({ widget: new ImageWidget(m.path, m.width, ctx), block: true, side: 1 }).range(m.at));
      }
    }
    return Decoration.set(ranges, true);
  };
  return StateField.define<DecorationSet>({
    create: compute,
    update(value, tr) {
      if (!tr.docChanged) return value;
      let touched = false;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const before = tr.startState.doc;
        const after = tr.state.doc;
        if (
          before.sliceString(before.lineAt(fromA).from, before.lineAt(toA).to).includes("![") ||
          after.sliceString(after.lineAt(fromB).from, after.lineAt(toB).to).includes("![")
        ) {
          touched = true;
        }
      });
      return touched ? compute(tr.state) : value.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

/** A table, drawn. Clicking a cell puts the cursor on that row's source, which shows it. */
class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
    readonly ctx: () => PreviewContext,
  ) {
    super();
  }
  eq(other: TableWidget): boolean {
    return other.source === this.source && other.from === this.from;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("div");
    box.className = "cm-docs-table docs-note";
    // Sanitized by the renderer (reading.ts): a note may have been written by an agent.
    box.innerHTML = this.ctx().renderTable(this.source);
    box.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement;
      const link = target.closest("a");
      e.preventDefault();
      if (link) {
        const c = this.ctx();
        if (link.classList.contains("docs-tag")) c.openTag(link.getAttribute("data-tag") ?? "");
        else if (link.classList.contains("docs-link")) {
          c.openNote(
            link.getAttribute("data-vault-target") ?? "",
            link.getAttribute("data-heading"),
            link.getAttribute("data-unresolved") === "true",
            e.metaKey || e.ctrlKey,
          );
        } else {
          const href = link.getAttribute("href");
          if (href && /^https?:\/\//i.test(href)) c.openExternal(href);
        }
        return;
      }
      // Anywhere else: edit the table, with the cursor on the row that was clicked.
      const row = target.closest("tr");
      const rows = row ? Array.from(box.querySelectorAll("tr")) : [];
      const first = view.state.doc.lineAt(Math.min(this.from, view.state.doc.length));
      const line = view.state.doc.line(Math.min(first.number + tableRowLine(Math.max(0, rows.indexOf(row as HTMLTableRowElement))), view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      view.focus();
    });
    return box;
  }
  get estimatedHeight(): number {
    return 34 * Math.max(2, this.source.split("\n").length - 1);
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Tables. A block that replaces lines must come from a state field, which has no
 * viewport, so finding the tables means walking the whole note. That is done only when
 * it can matter: on an edit that touches a `|` (or when the note already has tables),
 * and when the parser gets further. Moving the cursor only re-checks which of the tables
 * already found it is in, so it costs the number of tables, not the length of the note.
 */
function tableField(ctx: () => PreviewContext) {
  interface Value {
    tables: TableBlock[];
    deco: DecorationSet;
  }
  const draw = (state: EditorState, tables: TableBlock[]): Value => {
    const selection = state.selection.ranges.map((r) => ({ from: r.from, to: r.to }));
    const deco = Decoration.set(
      tablesToDraw(tables, selection).map((b) =>
        Decoration.replace({ widget: new TableWidget(b.source, b.from, ctx), block: true }).range(b.from, b.to),
      ),
      true,
    );
    return { tables, deco };
  };
  const find = (state: EditorState): Value => draw(state, allTables(state.doc.toString(), syntaxTree(state)));
  return StateField.define<Value>({
    create: find,
    update(value, tr) {
      if (tr.docChanged) {
        let pipes = value.tables.length > 0;
        if (!pipes) {
          tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
            const doc = tr.state.doc;
            if (doc.sliceString(doc.lineAt(fromB).from, doc.lineAt(toB).to).includes("|")) pipes = true;
          });
        }
        return pipes ? find(tr.state) : value;
      }
      if (syntaxTree(tr.state) !== syntaxTree(tr.startState)) return find(tr.state);
      return tr.selection ? draw(tr.state, value.tables) : value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
}

/** The Live Preview extension. `ctx` is called at use, so it may change between renders. */
export function livePreview(ctx: () => PreviewContext): Extension {
  return [inlinePlugin(ctx), imageField(ctx), tableField(ctx)];
}
