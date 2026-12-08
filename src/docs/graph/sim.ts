// The layout: d3-force, stepped by hand so it can run in a worker and under a test.
//
// Positions are kept by node id. That is what lets the graph follow a vault change without
// starting over: a `set` moves nothing that was already placed.

import {
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { ForceParams } from "./settings";

export interface SimInput {
  ids: string[];
  /** Pairs of indexes into `ids`: source, target, source, target… */
  links: number[];
}

interface P extends SimulationNodeDatum {
  id: string;
}

/** Below this the layout has settled and stops asking to be drawn. */
export const ALPHA_IDLE = 0.004;
/** A change to the graph warms the layout this much: enough to settle, not to explode. */
const ALPHA_ON_CHANGE = 0.5;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export class Sim {
  private sim: Simulation<P, SimulationLinkDatum<P>>;
  private points: P[] = [];
  private known = new Map<string, P>();

  constructor() {
    this.sim = forceSimulation<P>([]).stop().alphaMin(ALPHA_IDLE).velocityDecay(0.35);
  }

  /** Replace the graph. Known ids keep their place; a new one starts beside a neighbour. */
  set(input: SimInput, params: ForceParams): void {
    const first = this.known.size === 0;
    const neighbour = new Map<number, number>();
    for (let i = 0; i + 1 < input.links.length; i += 2) {
      const a = input.links[i];
      const b = input.links[i + 1];
      if (!neighbour.has(a)) neighbour.set(a, b);
      if (!neighbour.has(b)) neighbour.set(b, a);
    }
    const next = new Map<string, P>();
    const points: P[] = [];
    const fresh: number[] = [];
    input.ids.forEach((id, i) => {
      const old = this.known.get(id);
      const p: P = old ?? { id };
      if (!old) fresh.push(i);
      points.push(p);
      next.set(id, p);
    });
    for (const i of fresh) {
      const p = points[i];
      const near = neighbour.get(i);
      const by = near !== undefined ? points[near] : undefined;
      if (!first && by && by.x !== undefined && by.y !== undefined) {
        // Beside a neighbour that is already placed, at an angle of its own.
        p.x = by.x + Math.cos(i * GOLDEN_ANGLE) * 18;
        p.y = by.y + Math.sin(i * GOLDEN_ANGLE) * 18;
      } else {
        // A sunflower: even, and the same every time (no random start to jump from).
        const r = 12 * Math.sqrt(i + 0.5);
        p.x = Math.cos(i * GOLDEN_ANGLE) * r;
        p.y = Math.sin(i * GOLDEN_ANGLE) * r;
      }
    }
    this.points = points;
    this.known = next;
    const links: SimulationLinkDatum<P>[] = [];
    for (let i = 0; i + 1 < input.links.length; i += 2) {
      links.push({ source: points[input.links[i]], target: points[input.links[i + 1]] });
    }
    this.sim.nodes(points);
    this.sim.force("link", forceLink<P, SimulationLinkDatum<P>>(links));
    this.params(params);
    if (first || fresh.length > 0) this.reheat(first ? 1 : ALPHA_ON_CHANGE);
  }

  params(p: ForceParams): void {
    this.sim
      .force("charge", forceManyBody<P>().strength(p.charge).distanceMax(900))
      .force("x", forceX<P>(0).strength(p.centre))
      .force("y", forceY<P>(0).strength(p.centre));
    const link = this.sim.force("link") as ReturnType<typeof forceLink<P, SimulationLinkDatum<P>>> | undefined;
    link?.distance(p.distance).strength(p.link);
  }

  reheat(alpha = ALPHA_ON_CHANGE): void {
    this.sim.alpha(Math.max(this.sim.alpha(), alpha));
  }

  /** Hold a node where the pointer has it. */
  pin(i: number, x: number, y: number): void {
    const p = this.points[i];
    if (!p) return;
    p.fx = x;
    p.fy = y;
    this.reheat(0.3);
  }

  release(i: number): void {
    const p = this.points[i];
    if (!p) return;
    p.fx = null;
    p.fy = null;
  }

  get idle(): boolean {
    return this.sim.alpha() < ALPHA_IDLE;
  }

  get size(): number {
    return this.points.length;
  }

  /** Advance `steps` ticks (fewer if it settles first). */
  tick(steps = 1): void {
    for (let s = 0; s < steps && !this.idle; s++) this.sim.tick();
  }

  /** x, y per node, in the order of the last `set`. */
  positions(): Float32Array {
    const out = new Float32Array(this.points.length * 2);
    this.points.forEach((p, i) => {
      out[i * 2] = p.x ?? 0;
      out[i * 2 + 1] = p.y ?? 0;
    });
    return out;
  }
}
