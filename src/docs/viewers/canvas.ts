// JSON Canvas files (jsoncanvas.org 1.0, what Obsidian writes): read, move a node, edit a
// text node, write back. Pure.
//
// The document is kept as parsed JSON, so fields Conduit does not know (a plugin's, a later
// spec's) are written back untouched, in their order. Writing uses the file's own
// indentation (Obsidian uses tabs) and final line break, so an unedited canvas writes back
// byte for byte; one that would not (`canEdit` false, e.g. a number written `1.0`) is shown
// read-only.

export interface CanvasNode {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
  color?: string;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: string;
  toSide?: string;
  label?: string;
  color?: string;
}

export interface CanvasFile {
  doc: Record<string, unknown>;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  indent: string | number | undefined;
  /** Which of the two layouts the file was in; an edit writes the same one. */
  layout: "obsidian" | "indented";
  trailingEol: boolean;
}

function detectIndent(text: string): string | number | undefined {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return undefined;
  return m[1].startsWith("\t") ? "\t" : m[1].length;
}

function isNode(v: unknown): v is CanvasNode {
  const n = v as Record<string, unknown>;
  return !!n && typeof n === "object" && typeof n.id === "string" && typeof n.type === "string" &&
    ["x", "y", "width", "height"].every((k) => typeof n[k] === "number");
}

export function parseCanvasFile(text: string): CanvasFile | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const d = doc as Record<string, unknown>;
  const nodes = d.nodes === undefined ? [] : d.nodes;
  const edges = d.edges === undefined ? [] : d.edges;
  if (!Array.isArray(nodes) || !Array.isArray(edges) || !nodes.every(isNode)) return null;
  const trailingEol = text.endsWith("\n");
  const body = trailingEol ? text.slice(0, -1) : text;
  return {
    doc: d,
    nodes: nodes as CanvasNode[],
    edges: (edges as CanvasEdge[]).filter((e) => e && typeof e.fromNode === "string" && typeof e.toNode === "string"),
    indent: detectIndent(text),
    layout: body === obsidianLayout(d) ? "obsidian" : "indented",
    trailingEol,
  };
}

/** The layout Obsidian writes: top-level keys one per line, each array of objects one
 *  object per line, everything else without spaces. */
function obsidianLayout(doc: Record<string, unknown>): string {
  const keys = Object.keys(doc);
  const lines = keys.map((k, i) => {
    const v = doc[k];
    const comma = i < keys.length - 1 ? "," : "";
    if (Array.isArray(v) && v.length > 0) {
      const items = v.map((x, j) => `\t\t${JSON.stringify(x)}${j < v.length - 1 ? "," : ""}`);
      return `\t${JSON.stringify(k)}:[\n${items.join("\n")}\n\t]${comma}`;
    }
    return `\t${JSON.stringify(k)}:${JSON.stringify(v)}${comma}`;
  });
  return `{\n${lines.join("\n")}\n}`;
}

export function serializeCanvasFile(c: CanvasFile): string {
  const body = c.layout === "obsidian" ? obsidianLayout(c.doc) : JSON.stringify(c.doc, null, c.indent);
  return body + (c.trailingEol ? "\n" : "");
}

export function canEdit(text: string): boolean {
  const c = parseCanvasFile(text);
  return c !== null && serializeCanvasFile(c) === text;
}

/** A field as text to draw: a string as it is, a number as written, anything else nothing.
 *  The file may have been written by an agent, and a wrong type must not break the page. */
export function shownText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

/** A press on a control inside a node (a file or link button, a link, the text box) is a
 *  click on that control, not the start of a drag. */
export function pressStartsDrag(target: { closest(sel: string): unknown } | null): boolean {
  if (!target || typeof target.closest !== "function") return true;
  return !target.closest("button, a, textarea, input");
}

function withNode(c: CanvasFile, id: string, change: (n: Record<string, unknown>) => Record<string, unknown>): CanvasFile {
  const nodes = (c.doc.nodes as Record<string, unknown>[] | undefined) ?? [];
  const next = nodes.map((n) => (n.id === id ? change({ ...n }) : n));
  const doc = { ...c.doc, nodes: next };
  return { ...c, doc, nodes: next as unknown as CanvasNode[] };
}

export function moveNode(c: CanvasFile, id: string, x: number, y: number): CanvasFile {
  return withNode(c, id, (n) => ({ ...n, x: Math.round(x), y: Math.round(y) }));
}

export function setText(c: CanvasFile, id: string, text: string): CanvasFile {
  return withNode(c, id, (n) => (n.type === "text" ? { ...n, text } : n));
}

const PRESETS = ["var(--red)", "var(--amber)", "var(--amber)", "var(--green)", "var(--accent)", "var(--text-mid)"];

/** A node or edge colour as CSS: a preset `1`–`6`, or a `#hex`; anything else is null. */
export function colorOf(color: string | undefined): string | null {
  if (!color) return null;
  if (/^[1-6]$/.test(color)) return PRESETS[Number(color) - 1];
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : null;
}
