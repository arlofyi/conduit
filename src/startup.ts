/**
 * What is open when Conduit starts.
 *
 * Conduit used to land on `projects[0]` unconditionally, which meant the topmost project in
 * the sidebar got opened -- and, with restore-on-open, every one of its sessions spawned --
 * regardless of what you were actually working on last. Reordering the sidebar changed which
 * project launched. That is the behaviour this module replaces.
 *
 * Pure on purpose: the store cannot be imported under the node-env vitest (it touches
 * `localStorage` and the Tauri bridge at module scope), so the decision lives here where it
 * can be tested directly, and `store.ts` only supplies the inputs.
 */
import { formatRoute, parseRoute, resolveRoute, type Exists, type Route } from "./router/routes";

/** How Conduit chooses what to open at launch. */
export type OpenBehavior =
  /** Reopen whatever was last showing. Default. */
  | "last"
  /** Open nothing; land on the empty state and wait to be told. */
  | "none";

/**
 * The route to open at launch.
 *
 * `"none"` is home. Otherwise the remembered PROJECT route, if it still parses to something
 * that exists (`resolveRoute` degrades a gone session or a switched-off view to its project,
 * and anything else gone to home). A stale or absent memory resolves to HOME, never to the
 * first project. Falling back to `projects[0]` is exactly the behaviour this replaced: on
 * the first launch after a change nothing is remembered yet, so a first-project fallback
 * would reproduce the bug once for every user and then hide it. Home is also the cheap
 * answer -- no project selected means no session is eagerly spawned -- and the empty state
 * already says which button to press.
 *
 * `current` is whatever the address bar already holds. A non-home route there that still
 * exists (a dev reload of the webview) wins over the memory, whatever `behavior` says:
 * reloading is not launching.
 */
export function initialRoute(
  saved: string | null,
  behavior: OpenBehavior,
  e: Exists,
  current?: Route,
): Route {
  if (current && current.name !== "home") {
    const here = resolveRoute(current, e);
    if (here.name !== "home") return here;
  }
  if (behavior === "none") return { name: "home" };
  // Only a project is ever restored: rooms, Now/Work/Docs and the canvas are runtime-only,
  // as they always were. Anything else saved reads as no memory.
  const route = parseRoute(saved ?? "");
  if (route.name !== "project") return { name: "home" };
  return resolveRoute(route, e);
}

/**
 * What the launch memory should do when the route becomes `r`: a path to store (a project
 * route), null to forget (home -- closing the last project forgets it, rather than leaving
 * the next launch pointed at a project the user deliberately closed), or undefined to leave
 * it alone (a cover: the project under it stays the one to come back to).
 */
export function lastRouteWrite(r: Route): string | null | undefined {
  if (r.name === "project") return formatRoute(r);
  if (r.name === "home") return null;
  return undefined;
}

/**
 * The remembered path to hand `initialRoute`: `conduit.lastRoute` when present, else the
 * pre-router `conduit.lastProject` id read once as a migration (the next route change
 * writes `conduit.lastRoute`, after which this branch is never taken again).
 */
export function savedRoutePath(lastRoute: string | null, lastProject: string | null): string | null {
  if (lastRoute !== null) return lastRoute;
  if (!lastProject) return null;
  return formatRoute({ name: "project", projectId: lastProject, mode: "panes" });
}
