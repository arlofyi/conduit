/**
 * The store's selection fields as a mirror of the route.
 *
 * The route (`src/router/`) is the truth for which page is showing. Five store fields that
 * about 170 places read -- `selectedProjectId`, `selectedRootChatId`, `globalView`,
 * `canvasOpen`, `centerMode` -- are kept, but only as a mirror: ONE subscriber in
 * `store.ts` writes them, from `mirrorOf`. Every decision about what a route means for
 * those fields, and which route an action should go to, lives here, because `store.ts`
 * cannot be imported under the node-env vitest and this can.
 *
 * Store-free and router-free apart from the pure `routes.ts` types.
 */
import type { CenterMode } from "./centerViews";
import { leadProjectOf, leadView } from "./leadClick";
import { resolveRoute, type Exists, type ProjectMode, type Route } from "./router/routes";

/** Now, Work, Docs, one hired agent's chat (`agent:<id>`; see src/agents), or one
 *  project's Lead (`lead:<project id>`; spelled and read by src/leadClick.ts). The store
 *  re-exports it as `GlobalView`: it is the mirrored spelling of the cover routes, which
 *  the sidebar, the agents provider and the Lead read. */
export type GlobalView = "now" | "work" | "docs" | `agent:${string}` | `lead:${string}`;

const AGENT_PREFIX = "agent:";

/** The route a global view value names (what `openGlobalView` navigates to). */
export function routeOfGlobalView(view: GlobalView): Route {
  if (view === "now" || view === "work" || view === "docs") return { name: view };
  // An empty id names nothing (and has no URL: `/agents/` parses as home): go home.
  if (view.startsWith(AGENT_PREFIX)) {
    const agentId = view.slice(AGENT_PREFIX.length);
    return agentId ? { name: "agent", agentId } : { name: "home" };
  }
  const pid = leadProjectOf(view);
  return pid !== null ? { name: "lead", projectId: pid } : { name: "home" };
}

/**
 * What `applyRoute` resolves the current route against. `reapply` is true when the store
 * changed under a route that was already applied (not a navigation): a plugin page then
 * counts as existing, because the registry is not watched and an unrelated store change must
 * not send the person home from a page whose plugin just unloaded (`PluginPage` says so
 * instead). A navigation, and every other kind of route, is resolved against `exists` as is.
 */
export function existsForApply(route: Route, exists: Exists, reapply: boolean): Exists {
  return reapply && route.name === "plugin" ? { ...exists, pluginPage: () => true } : exists;
}

export type Mirror = {
  selectedProjectId: string | null;
  selectedRootChatId: string | null;
  globalView: GlobalView | null;
  canvasOpen: boolean;
  centerMode: Record<string, CenterMode>;
};

export function centerModeOf(mode: ProjectMode): CenterMode {
  return mode === "panes" ? "terminals" : mode;
}

export function projectModeOf(mode: CenterMode): ProjectMode {
  return mode === "terminals" ? "panes" : mode;
}

/**
 * The five fields for `route`, given what they were.
 *
 * - `home`: no project, no cover.
 * - `project`: that project, its `centerMode` entry from the route's mode (other projects'
 *   entries untouched -- each project remembers its own), every cover cleared.
 * - `canvas`, `room`, `now`/`work`/`docs`, `agent`: their own field set, the other covers
 *   cleared, `selectedProjectId` KEPT. It is the "last project": the sidebar, the
 *   cover-exit route and several helpers read it while a cover is up. No `centerMode`
 *   entry changes. `globalView` is the spelling main's readers expect (`agent:<id>`).
 * - `plugin`: a cover with no field of its own: every cover cleared, `selectedProjectId` KEPT.
 * - `lead`: as a cover, `globalView` = `lead:<project id>`, but `selectedProjectId` is the
 *   Lead's project (when the profile shows it), as `openLead` did before routes.
 *
 * `keep`, when given, is the list of projects a kept selection may still point at (the
 * ones that exist and the sidebar shows). A kept project outside it moves to the first one
 * in it, else null -- what `removeProject` and a profile switch did to the selection under
 * a cover before the route existed, and only the mirror may write the field now.
 */
export function mirrorOf(route: Route, prev: Mirror, keep?: readonly string[]): Mirror {
  const kept = (): string | null => {
    const id = prev.selectedProjectId;
    if (!keep || id === null || keep.includes(id)) return id;
    return keep[0] ?? null;
  };
  switch (route.name) {
    case "home":
      return {
        selectedProjectId: null,
        selectedRootChatId: null,
        globalView: null,
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
    case "project": {
      const mode = centerModeOf(route.mode);
      const centerMode =
        prev.centerMode[route.projectId] === mode
          ? prev.centerMode
          : { ...prev.centerMode, [route.projectId]: mode };
      return {
        selectedProjectId: route.projectId,
        selectedRootChatId: null,
        globalView: null,
        canvasOpen: false,
        centerMode,
      };
    }
    case "canvas":
      return {
        selectedProjectId: kept(),
        selectedRootChatId: null,
        globalView: null,
        canvasOpen: true,
        centerMode: prev.centerMode,
      };
    case "room":
      return {
        selectedProjectId: kept(),
        selectedRootChatId: route.chatId,
        globalView: null,
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
    case "now":
    case "work":
    case "docs":
      return {
        selectedProjectId: kept(),
        selectedRootChatId: null,
        globalView: route.name,
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
    case "agent":
      return {
        selectedProjectId: kept(),
        selectedRootChatId: null,
        globalView: `${AGENT_PREFIX}${route.agentId}`,
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
    case "plugin":
      // A plugin's page is a cover like Now: the last project is kept for the way back.
      return {
        selectedProjectId: kept(),
        selectedRootChatId: null,
        globalView: null,
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
    case "lead":
      // A Lead selects its project, as `openLead` always did: the "last project" (what the
      // sidebar, the usage bar and the palettes read) is the one the Lead talks about.
      // Unless the profile hides it (`keep`), which only a stale history entry can do.
      return {
        selectedProjectId:
          !keep || keep.includes(route.projectId) ? route.projectId : kept(),
        selectedRootChatId: null,
        globalView: leadView(route.projectId),
        canvasOpen: false,
        centerMode: prev.centerMode,
      };
  }
}

export function sameMirror(a: Mirror, b: Mirror): boolean {
  if (
    a.selectedProjectId !== b.selectedProjectId ||
    a.selectedRootChatId !== b.selectedRootChatId ||
    a.globalView !== b.globalView ||
    a.canvasOpen !== b.canvasOpen
  )
    return false;
  if (a.centerMode === b.centerMode) return true;
  const ka = Object.keys(a.centerMode);
  if (ka.length !== Object.keys(b.centerMode).length) return false;
  return ka.every((k) => a.centerMode[k] === b.centerMode[k]);
}

export type ModePrefs = { boardEnabled: boolean; continuityViewEnabled: boolean };

/**
 * The route for "go to project P".
 *
 * With no `mode`, P comes back in the mode it was left in (`stored`, its `centerMode`
 * entry), dropped to panes when that view has since been switched off. An action whose
 * purpose is to show something in the panes passes `mode: "panes"`. A panes route carries
 * the layout's active session (`activeSessionId`); a board or Continuity route never does.
 */
export function projectRoute(
  projectId: string,
  o: {
    stored?: CenterMode;
    prefs: ModePrefs;
    activeSessionId?: string | null;
    mode?: ProjectMode;
  },
): Route {
  let mode: ProjectMode = o.mode ?? projectModeOf(o.stored ?? "terminals");
  if (mode === "board" && !o.prefs.boardEnabled) mode = "panes";
  if (mode === "continuity" && !o.prefs.continuityViewEnabled) mode = "panes";
  if (mode === "panes" && o.activeSessionId)
    return { name: "project", projectId, mode, sessionId: o.activeSessionId };
  return { name: "project", projectId, mode };
}

/**
 * Where "close the canvas" / "close the room" / "leave this global view" goes: the last
 * project in the mode it was left in, or home when there is none (`last` null: never
 * selected, or gone). The store passes null for a project that no longer exists.
 */
export function coverExitRoute(
  last: { projectId: string; stored: CenterMode | undefined; activeSessionId: string | null } | null,
  prefs: ModePrefs,
): Route {
  if (!last) return { name: "home" };
  return projectRoute(last.projectId, {
    stored: last.stored,
    prefs,
    activeSessionId: last.activeSessionId,
  });
}

/** A WORKSPACE route: what a room or Now/Work/Docs covers. The store remembers the last
 *  one it was on (`lastWorkspace`), so leaving a cover goes back to it. */
export function isWorkspaceRoute(r: Route): boolean {
  return r.name === "project" || r.name === "canvas" || r.name === "home";
}

/**
 * Where leaving a room or Now/Work/Docs goes: back to the workspace route that was under
 * it (`lastWorkspace`: the canvas, a project in its mode, or home), as it did when those
 * were CSS layers over a still-showing workspace. A panes route comes back with the
 * layout's CURRENT active session (`activeSessionOf`), which may have moved meanwhile.
 *
 * If that route no longer resolves to itself (its project removed, the canvas or the board
 * switched off), or names a project this window's profile hides (`visible`: the same
 * predicate as the mirror's `keep` list), the mirrored last project in its remembered mode
 * (already repaired to a visible one by the mirror), else home. Never a hidden project.
 */
export function coverExit(
  lastWorkspace: Route | null,
  mirror: Mirror,
  exists: Exists,
  activeSessionOf: (projectId: string) => string | null,
  visible: (projectId: string) => boolean,
): Route {
  const shown =
    lastWorkspace !== null &&
    (lastWorkspace.name !== "project" || visible(lastWorkspace.projectId));
  if (lastWorkspace && shown && resolveRoute(lastWorkspace, exists) === lastWorkspace) {
    if (lastWorkspace.name === "project" && lastWorkspace.mode === "panes") {
      const sid = activeSessionOf(lastWorkspace.projectId);
      return sid
        ? { name: "project", projectId: lastWorkspace.projectId, mode: "panes", sessionId: sid }
        : { name: "project", projectId: lastWorkspace.projectId, mode: "panes" };
    }
    return lastWorkspace;
  }
  const pid = mirror.selectedProjectId;
  if (pid && exists.project(pid) && visible(pid))
    return projectRoute(pid, {
      stored: mirror.centerMode[pid],
      prefs: { boardEnabled: exists.boardEnabled, continuityViewEnabled: exists.continuityEnabled },
      activeSessionId: activeSessionOf(pid),
    });
  return { name: "home" };
}

/**
 * The URL's session id follows the pane layout's active tab, by REPLACE.
 *
 * Called by `applyLayout` AFTER it has committed a layout change to `projectId`, with that
 * layout's active session (null when a file tab, or nothing, is active). Returns the route
 * to replace the current one with, or null when the URL already agrees or is not showing
 * that project's panes (another project's layout, the board, a cover, home).
 *
 * Why this cannot rewrite the wrong history entry: an action that NAVIGATES (selectSession,
 * openToSide, openTab, openFile, ...) pushes its route BEFORE it changes the layout, so by
 * the time this runs the new entry is already current, and a replace lands on it. And it
 * runs only after the layout is updated, never on a route change, so a push is never
 * "corrected" back to the old active tab in between.
 */
export function followActiveTab(
  route: Route,
  projectId: string,
  activeSessionId: string | null,
): Route | null {
  if (route.name !== "project" || route.projectId !== projectId || route.mode !== "panes")
    return null;
  const want = activeSessionId ?? undefined;
  if (route.sessionId === want) return null;
  return want
    ? { name: "project", projectId, mode: "panes", sessionId: want }
    : { name: "project", projectId, mode: "panes" };
}
