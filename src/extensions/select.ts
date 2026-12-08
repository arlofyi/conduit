// Pure decisions for plugin-contributed UI. Must not import the store or Tauri.

import type { Route } from "../router/routes";
import type { ContextMenuItemEntry, MenuTarget, PageEntry, SidebarItemEntry } from "./points";

const PLUGIN_TAB_PREFIX = "plugin:";

/** `active` when it is a built-in or a registered plugin tab (`plugin:<id>`), else `fallback`. */
export function activeTabOr<T extends string>(
  active: string,
  builtIn: readonly T[],
  plugin: readonly { id: string }[],
  fallback: T,
): string {
  if ((builtIn as readonly string[]).includes(active)) return active;
  if (active.startsWith(PLUGIN_TAB_PREFIX)) {
    const id = active.slice(PLUGIN_TAB_PREFIX.length);
    if (plugin.some((p) => p.id === id)) return active;
  }
  return fallback;
}

/** Entries for this target's kind whose `when` is absent or true; a throwing `when` is false. */
export function menuItemsFor(entries: readonly ContextMenuItemEntry[], t: MenuTarget): ContextMenuItemEntry[] {
  return entries.filter((e) => {
    if (e.target !== t.kind) return false;
    if (!e.when) return true;
    try {
      return e.when(t) === true;
    } catch {
      return false;
    }
  });
}

export function pluginPageState(
  entries: readonly PageEntry[],
  pluginId: string,
  viewId: string,
): { entry: PageEntry } | { missing: true } {
  const entry = entries.find((e) => e.pluginId === pluginId && e.viewId === viewId);
  return entry ? { entry } : { missing: true };
}

/** One key per plugin surface, so a failing slot is reported once. */
export function slotErrorKey(pluginId: string, what: string): string {
  return `${pluginId}:${what}`;
}

// The slot keys already reported, for the life of the page -- until the plugin is stopped.
const reportedSlots = new Set<string>();

/** True the first time a key is seen (report it), false after that (stay quiet). */
export function firstSlotReport(key: string): boolean {
  if (reportedSlots.has(key)) return false;
  reportedSlots.add(key);
  return true;
}

/** Forget every key of one plugin, so a fixed and restarted plugin is reported again. Only
 *  keys of THIS plugin: `a` does not clear `ab:…`. */
export function clearSlotReports(pluginId: string): void {
  const prefix = `${pluginId}:`;
  for (const k of [...reportedSlots]) if (k.startsWith(prefix)) reportedSlots.delete(k);
}

/** A plugin sidebar row is selected only on the plugin page it points at. */
export function sidebarItemSelected(entry: SidebarItemEntry, route: Route): boolean {
  return (
    entry.pageViewId !== undefined &&
    route.name === "plugin" &&
    route.pluginId === entry.pluginId &&
    route.viewId === entry.pageViewId
  );
}
