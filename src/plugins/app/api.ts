// The `app` object an app-runtime plugin is handed, one per plugin, and the modules its
// `require` can reach. App plugins are trusted code running in the window: this is a
// convenience surface, not a security boundary.
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as JsxRuntime from "react/jsx-runtime";
import * as Zustand from "zustand";
import * as TauriCore from "@tauri-apps/api/core";
import * as TauriEvent from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useStore, type ToastKind } from "../../store";
import { router, type Router } from "../../router/history";
import { formatRoute, parseRoute, type Route } from "../../router/routes";
import { AppEvents } from "./events";
import { reportPluginError } from "./host";
import { Plugin, type PluginApp } from "./plugin";
import { HOST_MODULES, makeRequire } from "./requireShim";

/** The one event bus app plugins listen on. Re-exported from `src/plugins/index.ts`. */
export const appEvents = new AppEvents();

export interface ConduitApp extends PluginApp {
  store: typeof useStore;
  invoke: typeof invoke;
  router: Router;
  events: AppEvents;
  toast(body: string, kind?: ToastKind): void;
  notify(title: string, body?: string): Promise<void>;
  log(message: string): void;
  window: { readonly isMain: boolean };
  /** The host's React, for plugins that do not `require("react")`. */
  React: typeof React;
}

/** Every module a plugin may `require`. React and friends are the app's OWN instances, so
 *  a plugin's components and hooks share the app's React. */
export function hostModules(): Record<string, unknown> {
  // Typed by HOST_MODULES, so a name added to that list without a module here (or a module
  // here missing from it) fails `tsc`, and the map is built from the list itself.
  const lookup: Record<(typeof HOST_MODULES)[number], unknown> = {
    conduit: { Plugin },
    react: React,
    "react-dom": ReactDOM,
    "react/jsx-runtime": JsxRuntime,
    zustand: Zustand,
    "@tauri-apps/api/core": TauriCore,
    "@tauri-apps/api/event": TauriEvent,
  };
  const out: Record<string, unknown> = {};
  for (const name of HOST_MODULES) out[name] = lookup[name];
  return out;
}

export function pluginRequire(): (name: string) => unknown {
  return makeRequire(hostModules());
}

/**
 * A route from untyped plugin code, rebuilt through its own URL so the router only ever sees
 * a route it could have parsed. An object that is not a route (`{ name: "bogus" }` formats
 * to nothing; one with a bad id parses back as home) is an error, never a navigation.
 */
function normaliseRoute(route: unknown): { route: Route } | { error: unknown } {
  try {
    const path: unknown = formatRoute(route as Route);
    if (typeof path !== "string") return { error: new Error("not a route") };
    const r = parseRoute(path);
    if (r.name === "home" && path !== "/") return { error: new Error("not a route") };
    return { route: r };
  } catch (e) {
    return { error: e };
  }
}

/** A plugin's data is its own: a call naming another plugin's id is refused. */
function ownId(own: string, asked: string): string {
  if (asked !== own) throw new Error(`plugin ${own} cannot reach the data of ${asked}`);
  return own;
}

export function buildApp(id: string): ConduitApp {
  return {
    store: useStore,
    invoke,
    router,
    // `unknown` for plugin authors; a plugin's own page is `Plugin.openPage`.
    navigate: (route) => {
      const r = normaliseRoute(route);
      if ("error" in r) reportPluginError(id, "navigate", r.error);
      else router.navigate(r.route);
    },
    React,
    events: appEvents,
    toast: (body, kind) => useStore.getState().pushToast(body, kind),
    notify: async (title, body = "") => {
      await invoke("notify_user", { title, subtitle: null, body });
    },
    log: (message) => console.info(`[plugin ${id}]`, message),
    window: {
      get isMain() {
        return useStore.getState().windowProfile.isMain;
      },
    },
    loadData: async (asked) => {
      const text = await invoke<string | null>("plugin_load_data", { id: ownId(id, asked) });
      if (text === null || text === undefined || text === "") return null;
      return JSON.parse(text) as unknown;
    },
    saveData: async (asked, value) => {
      await invoke("plugin_save_data", { id: ownId(id, asked), json: JSON.stringify(value ?? null) });
    },
  };
}
