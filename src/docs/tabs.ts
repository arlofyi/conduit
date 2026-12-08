// The Docs view's tabs. Pure: every function returns the next state.

export type Mode = "live" | "source" | "reading";

export interface Tab {
  id: string;
  /** Notes visited in this tab; `at` is the one showing. */
  history: string[];
  at: number;
  mode: Mode;
}

export interface TabsState {
  tabs: Tab[];
  active: string | null;
}

export const EMPTY_TABS: TabsState = { tabs: [], active: null };

/**
 * A tab can show the graph instead of a file. Its "path" is a name no vault file can
 * have: every vault path is relative, and none starts with this.
 */
export const GRAPH_TAB = "conduit:graph";
const LOCAL_GRAPH = "conduit:graph:";

export const localGraphTab = (note: string): string => LOCAL_GRAPH + note;

/** What a tab's path means when it is a graph; null for a file. */
export function graphOf(path: string): { note: string | null } | null {
  if (path === GRAPH_TAB) return { note: null };
  return path.startsWith(LOCAL_GRAPH) ? { note: path.slice(LOCAL_GRAPH.length) } : null;
}

/** Whether a tab's path is still worth keeping, given which vault files exist. */
export function tabPathExists(path: string, fileExists: (path: string) => boolean): boolean {
  const graph = graphOf(path);
  if (!graph) return fileExists(path);
  return graph.note === null || fileExists(graph.note);
}
const HISTORY_MAX = 100;

export function pathOf(tab: Tab): string {
  return tab.history[tab.at];
}

export function activeTab(s: TabsState): Tab | null {
  return s.tabs.find((t) => t.id === s.active) ?? null;
}

export function activePath(s: TabsState): string | null {
  const t = activeTab(s);
  return t ? pathOf(t) : null;
}

/**
 * Show a note. A tab already showing it is focused rather than duplicated (two editors
 * on one file would each think the other's save came from outside). Otherwise it opens
 * in the active tab, or in a new one beside it when asked or when there is no tab.
 */
export function openInTab(s: TabsState, path: string, opts: { newTab: boolean; id: () => string }): TabsState {
  const showing = s.tabs.find((t) => pathOf(t) === path);
  if (showing) return showing.id === s.active ? s : { ...s, active: showing.id };
  const current = activeTab(s);
  if (!current || opts.newTab) {
    const tab: Tab = { id: opts.id(), history: [path], at: 0, mode: "live" };
    const after = current ? s.tabs.indexOf(current) + 1 : s.tabs.length;
    return { tabs: [...s.tabs.slice(0, after), tab, ...s.tabs.slice(after)], active: tab.id };
  }
  const trail = [...current.history.slice(0, current.at + 1), path];
  const cut = Math.max(0, trail.length - HISTORY_MAX);
  const next: Tab = { ...current, history: trail.slice(cut), at: trail.length - cut - 1 };
  return { ...s, tabs: s.tabs.map((t) => (t.id === current.id ? next : t)) };
}

export function closeTab(s: TabsState, id: string): TabsState {
  const at = s.tabs.findIndex((t) => t.id === id);
  if (at < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  if (s.active !== id) return { ...s, tabs };
  const neighbour = tabs[Math.min(at, tabs.length - 1)] ?? null;
  return { tabs, active: neighbour ? neighbour.id : null };
}

function step(s: TabsState, by: number): TabsState {
  const t = activeTab(s);
  if (!t) return s;
  const at = t.at + by;
  if (at < 0 || at >= t.history.length) return s;
  return { ...s, tabs: s.tabs.map((x) => (x.id === t.id ? { ...t, at } : x)) };
}

export const back = (s: TabsState): TabsState => step(s, -1);
export const forward = (s: TabsState): TabsState => step(s, 1);

export function setMode(s: TabsState, id: string, mode: Mode): TabsState {
  return { ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, mode } : t)) };
}

/** A note or folder moved: every tab that has it (or something under it) follows. */
export function followMove(s: TabsState, from: string, to: string): TabsState {
  const file = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  // A note's local graph follows the note.
  const follow = (p: string) => {
    const note = graphOf(p)?.note;
    return note == null ? (graphOf(p) ? p : file(p)) : localGraphTab(file(note));
  };
  return { ...s, tabs: s.tabs.map((t) => ({ ...t, history: t.history.map(follow) })) };
}

/** Forget notes that are gone. A tab whose history empties is closed. Same object back when nothing changed. */
export function dropMissing(s: TabsState, exists: (path: string) => boolean): TabsState {
  let changed = false;
  let out = s;
  const tabs: Tab[] = [];
  for (const t of s.tabs) {
    if (t.history.every(exists)) {
      tabs.push(t);
      continue;
    }
    changed = true;
    const showing = pathOf(t);
    const history = t.history.filter(exists);
    if (history.length === 0) continue;
    // Stay on the note that was showing if it survives; else the nearest earlier one.
    let at = history.lastIndexOf(showing);
    if (at < 0) at = Math.min(t.at, history.length - 1);
    tabs.push({ ...t, history, at });
  }
  if (!changed) return s;
  out = { tabs, active: s.active };
  if (!tabs.some((t) => t.id === s.active)) {
    const was = s.tabs.findIndex((t) => t.id === s.active);
    const neighbour = tabs[Math.min(Math.max(was, 0), tabs.length - 1)] ?? null;
    out = { tabs, active: neighbour ? neighbour.id : null };
  }
  return out;
}
