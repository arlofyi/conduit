// The graph, built from the vault index. Pure: the same index and filters always give the
// same nodes in the same order, which is what lets the layout keep positions by id.

import type { VaultIndex } from "../types";
import { displayName } from "../vaultTree";
import { matches, parseQuery, type Term } from "./query";

export type NodeKind = "note" | "unresolved" | "tag" | "attachment";

export interface GNode {
  /** A vault path; `?name` for a note that does not exist yet; `#tag` for a tag. */
  id: string;
  kind: NodeKind;
  label: string;
  /** The vault path, for a node that is a file. */
  path: string | null;
  /** For an unresolved node: the link target as it was first written. */
  target: string | null;
  tags: string[];
  /** Edges touching this node. */
  degree: number;
  /** For the replay; 0 for a node that is not a file. */
  createdMs: number;
}

export interface GEdge {
  /** Indexes into `nodes`. The link was written in `source`, pointing at `target`. */
  source: number;
  target: number;
  /** True when the target also links back. */
  both: boolean;
}

export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
}

export interface GraphFilters {
  query: string;
  showTags: boolean;
  showAttachments: boolean;
  /** Hide notes that are linked to but do not exist. */
  existingOnly: boolean;
  showOrphans: boolean;
}

export interface Group {
  query: string;
  /** `#rrggbb`. */
  colour: string;
}

export const EMPTY_GRAPH: Graph = { nodes: [], edges: [] };

export function buildGraph(index: VaultIndex, filters: GraphFilters): Graph {
  const terms = parseQuery(filters.query);
  const nodes: GNode[] = [];
  const at = new Map<string, number>();
  const add = (n: Omit<GNode, "degree">): number => {
    const known = at.get(n.id);
    if (known !== undefined) return known;
    at.set(n.id, nodes.length);
    nodes.push({ ...n, degree: 0 });
    return nodes.length - 1;
  };
  const wanted = (n: Omit<GNode, "degree">) => matches(terms, { path: n.path, label: n.label, tags: n.tags });

  const noteNode = (path: string, tags: string[], createdMs: number): Omit<GNode, "degree"> => ({
    id: path,
    kind: "note",
    label: displayName(path),
    path,
    target: null,
    tags,
    createdMs,
  });
  for (const n of index.notes) {
    const node = noteNode(n.path, n.tags, n.createdMs);
    if (wanted(node)) add(node);
  }
  const files = new Map(index.files.map((f) => [f.path, f]));
  if (filters.showAttachments) {
    for (const f of index.files) {
      const node = { id: f.path, kind: "attachment" as const, label: displayName(f.path), path: f.path, target: null, tags: [], createdMs: 0 };
      if (wanted(node)) add(node);
    }
  }

  // One edge per pair, whatever the number of links between them.
  const pairs = new Map<string, GEdge>();
  const link = (source: number, target: number) => {
    if (source === target) return;
    const back = pairs.get(`${target}>${source}`);
    if (back) {
      back.both = true;
      return;
    }
    const key = `${source}>${target}`;
    if (!pairs.has(key)) pairs.set(key, { source, target, both: false });
  };

  for (const n of index.notes) {
    const from = at.get(n.path);
    if (from === undefined) continue;
    for (const l of n.links) {
      if (l.target === "") continue; // a link to a heading of the same note
      if (l.resolved !== null) {
        if (files.has(l.resolved) && !filters.showAttachments) continue;
        const to = at.get(l.resolved);
        if (to !== undefined) link(from, to);
        continue;
      }
      if (filters.existingOnly) continue;
      const name = l.target.replace(/\.md$/i, "");
      const node = {
        id: `?${name.toLowerCase()}`,
        kind: "unresolved" as const,
        label: name.slice(name.lastIndexOf("/") + 1),
        path: null,
        target: name,
        tags: [],
        createdMs: 0,
      };
      if (at.has(node.id) || wanted(node)) link(from, add(node));
    }
    if (filters.showTags) {
      for (const tag of n.tags) {
        const node = { id: `#${tag.toLowerCase()}`, kind: "tag" as const, label: `#${tag}`, path: null, target: null, tags: [tag], createdMs: 0 };
        if (at.has(node.id) || wanted(node)) link(from, add(node));
      }
    }
  }

  const edges = Array.from(pairs.values());
  for (const e of edges) {
    nodes[e.source].degree++;
    nodes[e.target].degree++;
  }
  if (filters.showOrphans) return { nodes, edges };
  return keep({ nodes, edges }, (n) => n.degree > 0);
}

/** The graph with only the nodes `want` accepts, and the edges between them. */
export function keep(graph: Graph, want: (n: GNode, i: number) => boolean): Graph {
  const moved = new Map<number, number>();
  const nodes: GNode[] = [];
  graph.nodes.forEach((n, i) => {
    if (!want(n, i)) return;
    moved.set(i, nodes.length);
    nodes.push({ ...n, degree: 0 });
  });
  const edges: GEdge[] = [];
  for (const e of graph.edges) {
    const source = moved.get(e.source);
    const target = moved.get(e.target);
    if (source === undefined || target === undefined) continue;
    edges.push({ source, target, both: e.both });
    nodes[source].degree++;
    nodes[target].degree++;
  }
  return { nodes, edges };
}

/** Group queries parsed once, not once per node. */
export function compileGroups(groups: Group[]): { terms: Term[]; colour: string }[] {
  return groups
    .map((g) => ({ terms: parseQuery(g.query), colour: g.colour }))
    .filter((g) => g.terms.length > 0);
}

/** The first group whose query the node matches gives its colour. */
export function colourFor(node: GNode, groups: { terms: Term[]; colour: string }[]): string | null {
  for (const g of groups) {
    if (matches(g.terms, { path: node.path, label: node.label, tags: node.tags })) return g.colour;
  }
  return null;
}

/**
 * The graph as it stood at a moment: the notes made by then, and whatever they link to
 * that is not a file (a tag, a note not yet written). For the replay.
 */
export function asOf(graph: Graph, cutoffMs: number): Graph {
  const then = keep(graph, (n) => n.path === null || n.kind === "attachment" || n.createdMs <= cutoffMs);
  return keep(then, (n) => n.kind === "note" || n.degree > 0);
}

/** The moments a replay steps through: each note's creation time, oldest first. */
export function replayTimes(graph: Graph): number[] {
  return graph.nodes
    .filter((n) => n.kind === "note")
    .map((n) => n.createdMs)
    .sort((a, b) => a - b);
}
