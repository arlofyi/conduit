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
  return {
    doc: d,
    nodes: nodes as CanvasNode[],
    edges: (edges as CanvasEdge[]).filter((e) => e && typeof e.fromNode === "string" && typeof e.toNode === "string"),
    indent: detectIndent(text),
    trailingEol: text.endsWith("\n"),
  };
}

export function serializeCanvasFile(c: CanvasFile): string {
  return JSON.stringify(c.doc, null, c.indent) + (c.trailingEol ? "\n" : "");
}

export function canEdit(text: string): boolean {
  const c = parseCanvasFile(text);
  return c !== null && serializeCanvasFile(c) === text;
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
