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

/** Past this many nodes, labels are drawn only for the hovered node and its neighbours. */
const LABELS_MAX = 1500;

export class GraphRenderer {
  private ctx: CanvasRenderingContext2D;
  private graph: Graph = { nodes: [], edges: [] };
  private colours: (string | null)[] = [];
  private positions = new Float32Array();
  private neighbours: Set<number>[] = [];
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

    // Labels keep one size on screen whatever the zoom.
    const base = labelAlpha(view.k, options.textFade);
    const many = graph.nodes.length > LABELS_MAX;
    if (base > 0 || near !== null) {
      ctx.font = `${11 / view.k}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = palette.text;
      for (let i = 0; i < graph.nodes.length; i++) {
        if (!seen(i)) continue;
        const focus = near !== null && (i === hover || near.has(i));
        const alpha = focus ? 1 : near !== null ? base * 0.2 : many ? 0 : base;
        if (alpha <= 0.02) continue;
        ctx.globalAlpha = alpha;
        ctx.fillText(graph.nodes[i].label, pos[i * 2], pos[i * 2 + 1] + this.radius(i) + 3 / view.k);
      }
    }
    ctx.globalAlpha = 1;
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
