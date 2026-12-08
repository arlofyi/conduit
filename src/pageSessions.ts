// src/pageSessions.ts — which sessions a page mounts a terminal for. Pure: type-only imports,
// so vitest runs it in a node env (store.ts touches localStorage at module scope).
//
// A page mounts only its own terminals (design: 2026-12-08-routing-design.md, section 4).
// Both lists are in stable id ORDER, never tab or node order: the terminal stack renders
// them as keyed siblings, and a list that followed a drag-reorder would make React move
// live terminal nodes, which blurs the focused xterm and drops selections.
import type { ProjectLayout } from "./store";
import type { CanvasNode } from "./canvas";

const byId = (a: string, b: string) => a.localeCompare(b);

/** Every session with a tab in this layout, borrowed ones included, once each, by id. */
export function workspaceSessionIds(layout: ProjectLayout | undefined): string[] {
  if (!layout) return [];
  const ids = new Set<string>();
  for (const g of layout.groups) {
    for (const t of g.tabs) if (t.kind === "session") ids.add(t.ref);
  }
  return [...ids].sort(byId);
}

/** Every session with a node on the board, once each, by id. */
export function canvasSessionIds(nodes: CanvasNode[]): string[] {
  return [...new Set(nodes.map((n) => n.ref))].sort(byId);
}
