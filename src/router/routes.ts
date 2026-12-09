// Typed routes over a path string. Pure: imports nothing from the app.
// Paths carry no leading "#"; history.ts adds and strips it.
// Trailing slash policy: strict. "/" is home; "/now/" is NOT a route, so it is home.

export type ProjectMode = "panes" | "board" | "continuity";
export type Route =
  | { name: "home" }
  | { name: "project"; projectId: string; mode: ProjectMode; sessionId?: string }
  | { name: "canvas" }
  | { name: "room"; chatId: string }
  | { name: "now" }
  /** The task tracker. `taskId` is the task open in front of the board (`/work/t/<taskId>`).
   *  Whether that task exists is the page's to say: the list arrives from the agents engine. */
  | { name: "work"; taskId?: string }
  | { name: "docs" }
  | { name: "agent"; agentId: string }
  | { name: "lead"; projectId: string }
  | { name: "plugin"; pluginId: string; viewId: string };

const HOME: Route = { name: "home" };

/** A plugin id or a plugin's page id, as it may appear in `/plugin/<pluginId>/<viewId>`.
 *  `Plugin.addPage` checks a page id against it, so Back/Forward can parse the page's URL. */
export const PLUGIN_ID = /^[a-z0-9][a-z0-9._-]*$/i;

export function parseRoute(path: string): Route {
  try {
    if (!path.startsWith("/") || path === "/") return HOME;
    const raw = path.slice(1).split("/");
    if (raw.some((s) => s === "")) return HOME;
    const seg = raw.map(decodeURIComponent);
    const [head, a, b, c] = seg;
    switch (head) {
      case "canvas": case "now": case "docs":
        return seg.length === 1 ? { name: head } : HOME;
      case "work":
        if (seg.length === 1) return { name: "work" };
        return seg.length === 3 && a === "t" ? { name: "work", taskId: b } : HOME;
      case "rooms":
        return seg.length === 2 ? { name: "room", chatId: a } : HOME;
      case "agents":
        return seg.length === 2 ? { name: "agent", agentId: a } : HOME;
      case "lead":
        return seg.length === 2 ? { name: "lead", projectId: a } : HOME;
      case "plugin":
        return seg.length === 3 && PLUGIN_ID.test(a) && PLUGIN_ID.test(b)
          ? { name: "plugin", pluginId: a, viewId: b }
          : HOME;
      case "project":
        if (seg.length === 2) return { name: "project", projectId: a, mode: "panes" };
        if (seg.length === 3 && (b === "board" || b === "continuity"))
          return { name: "project", projectId: a, mode: b };
        if (seg.length === 4 && b === "s")
          return { name: "project", projectId: a, mode: "panes", sessionId: c };
        return HOME;
      default:
        return HOME;
    }
  } catch {
    return HOME;
  }
}

export function formatRoute(r: Route): string {
  const e = encodeURIComponent;
  switch (r.name) {
    case "home": return "/";
    case "canvas": case "now": case "docs": return "/" + r.name;
    case "work": return r.taskId ? `/work/t/${e(r.taskId)}` : "/work";
    case "room": return `/rooms/${e(r.chatId)}`;
    case "agent": return `/agents/${e(r.agentId)}`;
    case "lead": return `/lead/${e(r.projectId)}`;
    case "plugin": return `/plugin/${e(r.pluginId)}/${e(r.viewId)}`;
    case "project": {
      const base = `/project/${e(r.projectId)}`;
      if (r.mode === "board" || r.mode === "continuity") return `${base}/${r.mode}`;
      return r.sessionId ? `${base}/s/${e(r.sessionId)}` : base;
    }
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  if (a.name !== b.name) return false;
  if (a.name === "project" && b.name === "project")
    return a.projectId === b.projectId && a.mode === b.mode
      && (a.mode === "panes" ? a.sessionId : undefined) === (b.mode === "panes" ? b.sessionId : undefined);
  if (a.name === "room" && b.name === "room") return a.chatId === b.chatId;
  if (a.name === "work" && b.name === "work") return a.taskId === b.taskId;
  if (a.name === "agent" && b.name === "agent") return a.agentId === b.agentId;
  if (a.name === "lead" && b.name === "lead") return a.projectId === b.projectId;
  if (a.name === "plugin" && b.name === "plugin")
    return a.pluginId === b.pluginId && a.viewId === b.viewId;
  return true;
}

export type Exists = {
  project(id: string): boolean;
  session(projectId: string, id: string): boolean;
  room(id: string): boolean;
  boardEnabled: boolean;
  continuityEnabled: boolean;
  canvasEnabled: boolean;
  /** The hired-agents engine is switched on. Which agents exist is not knowable here (the
   *  list arrives asynchronously from the engine), so an agent route only needs the engine:
   *  an unknown id is the page's to handle, as `AgentView` already does. */
  agentsEnabled: boolean;
  /** A plugin that is running has registered this page (`<pluginId>:<viewId>` in the
   *  registry's `pages`). The store answers it; this module never reads the registry. */
  pluginPage(pluginId: string, viewId: string): boolean;
};

/** Returns `r` itself when nothing needs to change, a new object otherwise. */
export function resolveRoute(r: Route, e: Exists): Route {
  switch (r.name) {
    case "canvas": return e.canvasEnabled ? r : HOME;
    case "room": return e.room(r.chatId) ? r : HOME;
    case "agent": return e.agentsEnabled ? r : HOME;
    case "lead": return e.agentsEnabled && e.project(r.projectId) ? r : HOME;
    case "plugin": return e.pluginPage(r.pluginId, r.viewId) ? r : HOME;
    case "project": {
      if (!e.project(r.projectId)) return HOME;
      if ((r.mode === "board" && !e.boardEnabled) || (r.mode === "continuity" && !e.continuityEnabled))
        return { name: "project", projectId: r.projectId, mode: "panes" };
      if (r.sessionId !== undefined && !e.session(r.projectId, r.sessionId))
        return { name: "project", projectId: r.projectId, mode: r.mode };
      return r;
    }
    default: return r;
  }
}
