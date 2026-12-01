/**
 * The window's half of app control: an agent operating Conduit through the `conduit-app`
 * MCP server (`src-tauri/src/app_mcp.rs`). Rust does the store writes; what the window
 * owns (terminal mounting, layouts, the board) it changes itself, off three events.
 *
 * Pure and standalone because `store.ts` cannot be imported under the node-env vitest.
 */

/** A session moved to another project, as Rust reports it (`session-moved`). */
export type SessionMoved = { sessionId: string; fromProjectId: string; toProjectId: string };

/**
 * Board cards carry their session's project (`CanvasNode.projectId` is required, unlike a
 * tab's). A moved session's card has to follow it, or the card keeps pointing at a project
 * the session is no longer in. Returns the SAME array when nothing changed, so a caller
 * can skip the write.
 */
export function moveCanvasNodes<N extends { ref: string; projectId: string }>(
  nodes: N[],
  sessionId: string,
  toProjectId: string,
): N[] {
  if (!nodes.some((n) => n.ref === sessionId && n.projectId !== toProjectId)) return nodes;
  return nodes.map((n) =>
    n.ref === sessionId && n.projectId !== toProjectId ? { ...n, projectId: toProjectId } : n,
  );
}
