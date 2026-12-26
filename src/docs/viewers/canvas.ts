// JSON Canvas files (jsoncanvas.org 1.0, what Obsidian writes): read, edit, write back.
// Every edit is a function from one CanvasFile to the next. Pure.
//
// The document is kept as parsed JSON, so fields Conduit does not know (a plugin's, a later
// spec's) are written back untouched, in their order. Writing uses the file's own
// indentation (Obsidian uses tabs) and final line break, so an unedited canvas writes back
// byte for byte; one that would not (`canEdit` false, e.g. a number written `1.0`) is shown
// read-only.

import { isForm, type Form } from "./canvasForms";
import type { Line } from "./canvasRoute";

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
  /** A file card's heading or block, starting with `#`. */
  subpath?: string;
  /** A section's picture (a vault path) and how it is laid out. */
  background?: string;
  backgroundStyle?: string;
  /** Conduit's own: a text card's outline. Other programs draw a rectangle. */
  conduitShape?: string;
}

export type Side = "top" | "right" | "bottom" | "left";
export type EdgeEnd = "none" | "arrow";

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: string;
  toSide?: string;
  fromEnd?: string;
  toEnd?: string;
  label?: string;
  color?: string;
  /** Conduit's own: how the line runs. Without it, curved, as Obsidian draws them. */
  conduitLine?: string;
  conduitDashed?: boolean;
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
    edges: readEdges(edges),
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

type Raw = Record<string, unknown>;

const rawNodes = (c: CanvasFile): Raw[] => (Array.isArray(c.doc.nodes) ? (c.doc.nodes as Raw[]) : []);
const rawEdges = (c: CanvasFile): Raw[] => (Array.isArray(c.doc.edges) ? (c.doc.edges as Raw[]) : []);

const readEdges = (edges: unknown[]): CanvasEdge[] =>
  (edges as CanvasEdge[]).filter((e) => e && typeof e.fromNode === "string" && typeof e.toNode === "string");

/** The canvas a changed document is. Every edit goes through here. */
function withDoc(c: CanvasFile, doc: Raw): CanvasFile {
  const next = { ...c, doc };
  return { ...next, nodes: rawNodes(next) as unknown as CanvasNode[], edges: readEdges(rawEdges(next)) };
}

function mapNodes(c: CanvasFile, change: (n: Raw) => Raw): CanvasFile {
  return withDoc(c, { ...c.doc, nodes: rawNodes(c).map(change) });
}

function withNode(c: CanvasFile, id: string, change: (n: Raw) => Raw): CanvasFile {
  return mapNodes(c, (n) => (n.id === id ? change(n) : n));
}

export function moveNode(c: CanvasFile, id: string, x: number, y: number): CanvasFile {
  return moveNodes(c, new Map([[id, { x, y }]]));
}

/** Move several cards at once (a selection, or a section with what it holds): one edit. */
export function moveNodes(c: CanvasFile, to: ReadonlyMap<string, { x: number; y: number }>): CanvasFile {
  return mapNodes(c, (n) => {
    const p = to.get(n.id as string);
    return p ? { ...n, x: Math.round(p.x), y: Math.round(p.y) } : n;
  });
}

export function resizeNode(c: CanvasFile, id: string, r: { x: number; y: number; width: number; height: number }): CanvasFile {
  return withNode(c, id, (n) => ({
    ...n,
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  }));
}

export function setText(c: CanvasFile, id: string, text: string): CanvasFile {
  return withNode(c, id, (n) => (n.type === "text" ? { ...n, text } : n));
}

/** Set a field, or take it out of the file when there is nothing to say. */
function put(o: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...o };
  if (value === null || value === undefined || value === "") delete next[key];
  else next[key] = value;
  return next;
}

export function setLabel(c: CanvasFile, id: string, label: string): CanvasFile {
  return withNode(c, id, (n) => (n.type === "group" ? put(n, "label", label) : n));
}

export function setNodeColor(c: CanvasFile, ids: ReadonlySet<string>, color: string | null): CanvasFile {
  return mapNodes(c, (n) => (ids.has(n.id as string) ? put(n, "color", color) : n));
}

export function setShape(c: CanvasFile, ids: ReadonlySet<string>, shape: Form | null): CanvasFile {
  return mapNodes(c, (n) => (ids.has(n.id as string) && n.type === "text" ? put(n, "conduitShape", shape) : n));
}

export function shapeOf(n: CanvasNode): Form | null {
  return n.type === "text" && isForm(n.conduitShape) ? n.conduitShape : null;
}

/** How a connector runs. A file that does not say gets Obsidian's look. */
export function lineOf(e: CanvasEdge): Line {
  return e.conduitLine === "elbow" || e.conduitLine === "straight" ? e.conduitLine : "curved";
}

/** An id in the form Obsidian writes: 16 hex digits. */
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A canvas that held nothing says nothing about its layout, so it gets Obsidian's. */
function layoutFor(c: CanvasFile): CanvasFile["layout"] {
  return rawNodes(c).length === 0 && rawEdges(c).length === 0 ? "obsidian" : c.layout;
}

/** The array order is what is on top: a new section goes under everything, a card over it. */
export function addNode(c: CanvasFile, node: CanvasNode): CanvasFile {
  const n = { ...node, x: Math.round(node.x), y: Math.round(node.y) } as unknown as Record<string, unknown>;
  const nodes = node.type === "group" ? [n, ...rawNodes(c)] : [...rawNodes(c), n];
  return withDoc({ ...c, layout: layoutFor(c) }, { ...c.doc, nodes });
}

export function addEdge(c: CanvasFile, edge: CanvasEdge): CanvasFile {
  return withDoc(c, { ...c.doc, edges: [...rawEdges(c), edge as unknown as Record<string, unknown>] });
}

/** Take out cards and connectors, and every connector that would hang from a card taken out. */
export function removeElements(c: CanvasFile, nodeIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): CanvasFile {
  const gone = (id: unknown) => nodeIds.has(id as string);
  const doc = { ...c.doc };
  if (Array.isArray(doc.nodes)) doc.nodes = rawNodes(c).filter((n) => !gone(n.id));
  if (Array.isArray(doc.edges)) {
    doc.edges = rawEdges(c).filter((e) => !edgeIds.has(e?.id as string) && !gone(e?.fromNode) && !gone(e?.toNode));
  }
  return withDoc(c, doc);
}

export interface EdgePatch {
  label?: string | null;
  color?: string | null;
  fromEnd?: EdgeEnd;
  toEnd?: EdgeEnd;
  line?: Line;
  dashed?: boolean;
}

export function setEdge(c: CanvasFile, id: string, patch: EdgePatch): CanvasFile {
  const edges = rawEdges(c).map((e) => {
    if (e?.id !== id) return e;
    let next = e;
    if (patch.label !== undefined) next = put(next, "label", patch.label);
    if (patch.color !== undefined) next = put(next, "color", patch.color);
    // An end that is the standard's default is said by leaving it out.
    if (patch.fromEnd !== undefined) next = put(next, "fromEnd", patch.fromEnd === "none" ? null : patch.fromEnd);
    if (patch.toEnd !== undefined) next = put(next, "toEnd", patch.toEnd === "arrow" ? null : patch.toEnd);
    if (patch.line !== undefined) next = put(next, "conduitLine", patch.line === "curved" ? null : patch.line);
    if (patch.dashed !== undefined) next = put(next, "conduitDashed", patch.dashed || null);
    return next;
  });
  return withDoc(c, { ...c.doc, edges });
}

/** Move a connector's ends to other cards or sides. */
export function reconnectEdge(c: CanvasFile, id: string, to: { fromNode: string; fromSide: Side; toNode: string; toSide: Side }): CanvasFile {
  return withDoc(c, { ...c.doc, edges: rawEdges(c).map((e) => (e?.id === id ? { ...e, ...to } : e)) });
}

/** Which ends carry an arrow: the standard says none at the start, one at the end. */
export function edgeEnds(e: CanvasEdge): { from: EdgeEnd; to: EdgeEnd } {
  return { from: e.fromEnd === "arrow" ? "arrow" : "none", to: e.toEnd === "none" ? "none" : "arrow" };
}

/** Copies of cards and of the connectors between them, moved by `by`. Unknown fields come too. */
export function copyInto(
  c: CanvasFile,
  from: { nodes: readonly CanvasNode[]; edges: readonly CanvasEdge[] },
  by: { x: number; y: number },
  makeId: () => string = newId,
): { canvas: CanvasFile; ids: string[] } {
  const ids = new Map(from.nodes.map((n) => [n.id, makeId()]));
  let canvas = c;
  // Sections are put first one by one, so walk them backwards to keep their order.
  const groups = from.nodes.filter((n) => n.type === "group").reverse();
  for (const n of [...groups, ...from.nodes.filter((n) => n.type !== "group")]) {
    canvas = addNode(canvas, { ...n, id: ids.get(n.id)!, x: n.x + by.x, y: n.y + by.y });
  }
  for (const e of from.edges) {
    const a = ids.get(e.fromNode);
    const b = ids.get(e.toNode);
    if (a && b) canvas = addEdge(canvas, { ...e, id: makeId(), fromNode: a, toNode: b });
  }
  return { canvas, ids: [...ids.values()] };
}

/** The standard's six presets, in its order: red, orange, yellow, green, cyan, purple. The
 *  colours themselves are Conduit's, per theme (`docs.css`). */
export const PRESET_COLORS = [
  { id: "1", name: "Red" },
  { id: "2", name: "Orange" },
  { id: "3", name: "Yellow" },
  { id: "4", name: "Green" },
  { id: "5", name: "Cyan" },
  { id: "6", name: "Purple" },
] as const;

/** What a sticky note or shape is filled with: paper colours, the same in every theme. */
export function fillOf(color: string | undefined): string | null {
  const c = colorOf(color);
  return c && /^[1-6]$/.test(color ?? "") ? `var(--docs-canvas-fill-${color})` : c;
}

/** Whether text on a fill must be light. The presets are all light paper. */
export function darkFill(color: string | undefined): boolean {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color ?? "");
  if (!m) return false;
  const hex = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 299 + g * 587 + b * 114 < 110_000;
}

/** A node or edge colour as CSS: a preset `1`–`6`, or a `#hex`; anything else is null. */
export function colorOf(color: string | undefined): string | null {
  if (typeof color !== "string") return null;
  if (/^[1-6]$/.test(color)) return `var(--docs-canvas-${color})`;
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : null;
}
