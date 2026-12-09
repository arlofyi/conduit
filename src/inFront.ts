// src/inFront.ts -- which session the person is looking at. Pure: type-only imports, so
// vitest runs it in a node env (store.ts touches localStorage at module scope).
import type { ProjectLayout } from "./store";
import type { Route } from "./router/routes";

/**
 * The ONE answer to "which session is in front of the person", or null.
 *
 * Only a project page in panes mode shows an agent terminal as the thing in front, and then
 * it is the session of the layout's active tab (the URL's own session id is an intent the
 * page applies on entry; the layout is the truth once it has). Everything else shows no
 * session in front: the task board and the Continuity view cover the panes, the canvas shows
 * many at once, and home, a room and Now/Work/Docs show none. An unfocused window has none
 * either.
 *
 * Used by the question hand-off, the permission dock's filter, "done" becoming seen, the
 * focus-return "needs you" clear and the sidebar's highlighted row, so a card and a dot
 * cannot disagree about what is being watched.
 *
 * `layout` is the route's project's layout (the caller looks it up).
 */
export function sessionInFront(
  route: Route,
  layout: ProjectLayout | undefined,
  windowFocused: boolean,
): string | null {
  if (!windowFocused) return null;
  if (route.name !== "project" || route.mode !== "panes") return null;
  if (!layout) return null;
  const g = layout.groups.find((x) => x.id === layout.activeGroupId) ?? layout.groups[0];
  if (!g || !g.activeRef) return null;
  const tab = g.tabs.find((t) => t.ref === g.activeRef);
  return tab?.kind === "session" ? tab.ref : null;
}

/**
 * Whether the Continuity view is on screen: it is mounted exactly on a project page in
 * Continuity mode. Decided from the ROUTE, never from `centerMode[selectedProjectId]`: on a
 * room, Now/Work/Docs, the canvas or home that mirror is only "the last project", and a
 * project left in Continuity mode would keep the question gate open and the ask dock
 * filtered while no graph is drawn anywhere.
 *
 * Read by the question gate (`set_ask_gate`) and the ask dock.
 */
export function continuityViewOpen(route: Route): boolean {
  return route.name === "project" && route.mode === "continuity";
}

/**
 * Every session whose terminal is drawn right now: the active tab of each pane on a project
 * page in panes mode, or every card on the canvas. None anywhere else.
 *
 * From the ROUTE, like the two rules above. Idle auto-stop spares a session that is on
 * screen, and it used to ask `selectedProjectId`, which on a cover (Now, Work, Docs, an
 * agent's chat, a Lead, home) and on the task board is only "the last project": that
 * project's active tabs then counted as watched for as long as the cover stayed up, and
 * were never stopped.
 */
export function sessionsOnScreen(
  route: Route,
  layouts: Record<string, ProjectLayout | undefined>,
  canvasRefs: readonly string[],
): Set<string> {
  if (route.name === "canvas") return new Set(canvasRefs);
  const out = new Set<string>();
  if (route.name !== "project" || route.mode !== "panes") return out;
  for (const g of layouts[route.projectId]?.groups ?? []) {
    const tab = g.tabs.find((t) => t.ref === g.activeRef);
    if (tab?.kind === "session") out.add(tab.ref);
  }
  return out;
}
