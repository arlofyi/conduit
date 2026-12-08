// The local graph: one note's neighbourhood. Pure.

import { EMPTY_GRAPH, keep, type Graph } from "./build";

export interface LocalOptions {
  /** 1 to 5 steps from the note. */
  depth: number;
  /** Follow links that point AT a node. */
  incoming: boolean;
  /** Follow links a node makes. */
  outgoing: boolean;
  /** Also draw links between two nodes at the same distance from the note. */
  neighbourLinks: boolean;
}

export function neighbourhood(graph: Graph, centreId: string, opts: LocalOptions): Graph {
  const centre = graph.nodes.findIndex((n) => n.id === centreId);
  if (centre < 0) return EMPTY_GRAPH;
  const depth = Math.max(1, Math.min(5, Math.round(opts.depth)));
  const next: number[][] = graph.nodes.map(() => []);
  for (const e of graph.edges) {
    // From `source`, the link goes out; from `target`, it comes in. `both` is each way.
    if (opts.outgoing || (opts.incoming && e.both)) next[e.source].push(e.target);
    if (opts.incoming || (opts.outgoing && e.both)) next[e.target].push(e.source);
  }
  const dist = new Map<number, number>([[centre, 0]]);
  let frontier = [centre];
  for (let d = 1; d <= depth && frontier.length > 0; d++) {
    const reached: number[] = [];
    for (const i of frontier) {
      for (const j of next[i]) {
        if (dist.has(j)) continue;
        dist.set(j, d);
        reached.push(j);
      }
    }
    frontier = reached;
  }
  const near = keep(graph, (_, i) => dist.has(i));
  if (opts.neighbourLinks) return near;
  // Positions in `near` follow the order of `graph`, so distances can be carried over.
  const kept: number[] = [];
  graph.nodes.forEach((_, i) => dist.has(i) && kept.push(dist.get(i) as number));
  const edges = near.edges.filter((e) => kept[e.source] !== kept[e.target]);
  const nodes = near.nodes.map((n) => ({ ...n, degree: 0 }));
  for (const e of edges) {
    nodes[e.source].degree++;
    nodes[e.target].degree++;
  }
  return { nodes, edges };
}
