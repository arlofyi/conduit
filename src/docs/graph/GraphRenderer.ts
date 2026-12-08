// Draws the graph on a canvas. No React and no layout: it is handed a graph, positions
// and a view, and paints them.

import type { Graph } from "./build";
import type { View } from "./hit";
import { labelAlpha, nodeRadius } from "./settings";

export interface Palette {
  node: string;
  unresolved: string;
  tag: string;
  attachment: string;
  edge: string;
  text: string;
  /** Behind a label, so it reads over links and nodes. */
  halo: string;
  accent: string;
}

export interface DrawOptions {
  arrows: boolean;
  nodeSize: number;
  linkThickness: number;
  textFade: number;
  /** The node the graph is about (a local graph's own note), or -1. */
  centre: number;
}

const LABEL_PX = 11;
/** A longer name is cut: a label is a hint, and the full name is one hover away. */
const LABEL_CHARS = 26;
/** The grid the label overlap check sorts boxes into, in screen pixels. */
const CELL = 96;

export class GraphRenderer {
  private ctx: CanvasRenderingContext2D;
  private graph: Graph = { nodes: [], edges: [] };
  private colours: (string | null)[] = [];
  private positions = new Float32Array();
  private neighbours: Set<number>[] = [];
  /** Node indexes, most linked first: the order labels are given room in. */
  private byDegree: number[] = [];
  private widths: number[] = [];
  private w = 0;
  private h = 0;
  private dpr = 1;
  view: View = { x: 0, y: 0, k: 1 };
  hover = -1;
  palette: Palette;
  options: DrawOptions = { arrows: false, nodeSize: 1, linkThickness: 1, textFade: 0, centre: -1 };

  constructor(
    private canvas: HTMLCanvasElement,
    palette: Palette,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d canvas");
    this.ctx = ctx;
    this.palette = palette;
  }

  resize(w: number, h: number, dpr: number): void {
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
  }

  /** `colours[i]` is a group colour for node i, or null for its kind's own colour. */
  setGraph(graph: Graph, colours: (string | null)[]): void {
    this.graph = graph;
    this.colours = colours;
    this.neighbours = graph.nodes.map(() => new Set<number>());
    for (const e of graph.edges) {
      this.neighbours[e.source].add(e.target);
      this.neighbours[e.target].add(e.source);
    }
    this.byDegree = graph.nodes.map((_, i) => i).sort((a, b) => graph.nodes[b].degree - graph.nodes[a].degree || a - b);
    this.widths = new Array(graph.nodes.length).fill(-1);
    if (this.hover >= graph.nodes.length) this.hover = -1;
  }

  /** Positions for the graph last given to `setGraph`; ignored when they are for another. */
  setPositions(positions: Float32Array): boolean {
    if (positions.length !== this.graph.nodes.length * 2) return false;
    this.positions = positions;
    return true;
  }

  get current(): Float32Array {
    return this.positions;
  }

  radius = (i: number): number => nodeRadius(this.graph.nodes[i]?.degree ?? 0, this.options.nodeSize);

  private colourOf(i: number): string {
    const own = this.colours[i];
    if (own) return own;
    const p = this.palette;
    switch (this.graph.nodes[i].kind) {
      case "unresolved":
        return p.unresolved;
      case "tag":
        return p.tag;
      case "attachment":
        return p.attachment;
      default:
        return p.node;
    }
  }

  draw(): void {
    const { ctx, graph, positions: pos, view, hover, palette, options } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    if (pos.length !== graph.nodes.length * 2 || graph.nodes.length === 0) return;
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);

    const near = hover >= 0 ? this.neighbours[hover] : null;
    const lit = (i: number) => near === null || i === hover || near.has(i);
    // What is off screen is not drawn.
    const pad = 40 / view.k;
    const x0 = -view.x / view.k - pad;
    const y0 = -view.y / view.k - pad;
    const x1 = (this.w - view.x) / view.k + pad;
    const y1 = (this.h - view.y) / view.k + pad;
    const seen = (i: number) => {
      const x = pos[i * 2];
      const y = pos[i * 2 + 1];
      return x >= x0 && x <= x1 && y >= y0 && y <= y1;
    };

    // Edges: one path for the faded ones, one for the lit ones, so a large graph is two
    // strokes rather than one per link.
    const width = (0.6 * options.linkThickness) / Math.sqrt(view.k);
    const stroke = (wantLit: boolean, alpha: number, colour: string) => {
      ctx.beginPath();
      for (const e of graph.edges) {
        const isLit = near !== null && (e.source === hover || e.target === hover);
        if (isLit !== wantLit) continue;
        if (!seen(e.source) && !seen(e.target)) continue;
        ctx.moveTo(pos[e.source * 2], pos[e.source * 2 + 1]);
        ctx.lineTo(pos[e.target * 2], pos[e.target * 2 + 1]);
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    stroke(false, near === null ? 0.55 : 0.12, palette.edge);
    if (near !== null) stroke(true, 0.95, palette.accent);

    if (options.arrows && view.k > 0.5) {
      ctx.fillStyle = near === null ? palette.edge : palette.accent;
      const size = 4.5 * Math.sqrt(options.linkThickness);
      for (const e of graph.edges) {
        const isLit = near !== null && (e.source === hover || e.target === hover);
        if (near !== null && !isLit) continue;
        if (!seen(e.target) && !seen(e.source)) continue;
        ctx.globalAlpha = near === null ? 0.7 : 0.95;
        this.arrow(e.source, e.target, size);
        if (e.both) this.arrow(e.target, e.source, size);
      }
    }

    for (let i = 0; i < graph.nodes.length; i++) {
      if (!seen(i)) continue;
      ctx.globalAlpha = lit(i) ? 1 : 0.18;
      ctx.fillStyle = i === hover || i === options.centre ? palette.accent : this.colourOf(i);
      ctx.beginPath();
      ctx.arc(pos[i * 2], pos[i * 2 + 1], this.radius(i), 0, Math.PI * 2);
      ctx.fill();
    }

    this.labels(near, seen);
    ctx.globalAlpha = 1;
  }

  /**
   * Names, drawn in screen pixels so they keep one size at any zoom. A name is drawn only
   * where it covers no other: the most linked notes are placed first, and the rest appear
   * as zooming in makes room. The hovered note, its neighbours and a local graph's own
   * note are placed before everything else.
   */
  private labels(near: Set<number> | null, seen: (i: number) => boolean): void {
    const { ctx, positions: pos, view, hover, palette, options } = this;
    const base = labelAlpha(view.k, options.textFade);
    if (base <= 0.02 && near === null && options.centre < 0) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = `${LABEL_PX}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = palette.halo;
    ctx.fillStyle = palette.text;

    const taken = new Map<number, number[]>(); // grid cell -> boxes (x0, y0, x1, y1, …)
    const cells = (x0: number, y0: number, x1: number, y1: number, each: (key: number) => boolean): boolean => {
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
          if (each(cx * 4096 + cy)) return true;
        }
      }
      return false;
    };
    const place = (i: number, alpha: number, force: boolean): void => {
      if (alpha <= 0.02 || !seen(i)) return;
      const text = this.labelOf(i);
      const sx = pos[i * 2] * view.k + view.x;
      const sy = pos[i * 2 + 1] * view.k + view.y + this.radius(i) * view.k + 3;
      const half = this.widthOf(i, text) / 2 + 3;
      const x0 = sx - half;
      const x1 = sx + half;
      const y1 = sy + LABEL_PX + 3;
      if (x1 < 0 || x0 > this.w || y1 < 0 || sy > this.h) return;
      const hit = cells(x0, sy, x1, y1, (key) => {
        const boxes = taken.get(key);
        if (!boxes) return false;
        for (let b = 0; b < boxes.length; b += 4) {
          if (x0 < boxes[b + 2] && x1 > boxes[b] && sy < boxes[b + 3] && y1 > boxes[b + 1]) return true;
        }
        return false;
      });
      if (hit && !force) return;
      cells(x0, sy, x1, y1, (key) => {
        const boxes = taken.get(key);
        if (boxes) boxes.push(x0, sy, x1, y1);
        else taken.set(key, [x0, sy, x1, y1]);
        return false;
      });
      ctx.globalAlpha = alpha;
      ctx.strokeText(text, sx, sy);
      ctx.fillText(text, sx, sy);
    };

    if (hover >= 0) place(hover, 1, true);
    if (options.centre >= 0 && options.centre !== hover) place(options.centre, 1, true);
    if (near !== null) for (const i of this.byDegree) if (near.has(i)) place(i, 1, false);
    const rest = near !== null ? base * 0.25 : base;
    for (const i of this.byDegree) {
      if (i === hover || i === options.centre || (near !== null && near.has(i))) continue;
      place(i, rest, false);
    }
  }

  private labelOf(i: number): string {
    const label = this.graph.nodes[i].label;
    return label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1).trimEnd()}…` : label;
  }

  private widthOf(i: number, text: string): number {
    let w = this.widths[i];
    if (w === undefined || w < 0) {
      w = this.ctx.measureText(text).width;
      this.widths[i] = w;
    }
    return w;
  }


  /** An arrowhead on the edge from a to b, at b's rim. */
  private arrow(a: number, b: number, size: number): void {
    const { ctx, positions: pos } = this;
    const dx = pos[b * 2] - pos[a * 2];
    const dy = pos[b * 2 + 1] - pos[a * 2 + 1];
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len;
    const uy = dy / len;
    const tipX = pos[b * 2] - ux * this.radius(b);
    const tipY = pos[b * 2 + 1] - uy * this.radius(b);
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * size - uy * size * 0.5, tipY - uy * size + ux * size * 0.5);
    ctx.lineTo(tipX - ux * size + uy * size * 0.5, tipY - uy * size - ux * size * 0.5);
    ctx.closePath();
    ctx.fill();
  }
}
