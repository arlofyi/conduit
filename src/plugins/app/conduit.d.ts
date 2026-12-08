// Types for authors of full-access (`"runtime": "app"`) plugins. A plugin gets them with
// `/// <reference path=".../conduit.d.ts" />` or by copying this file next to its source.
// Mirrors `api.ts` and `plugin.ts`; keep them in step.
declare module "conduit" {
  export type AppEventName =
    | "session.start" | "session.stop" | "session.rename" | "session.status"
    | "hook" | "fleet.spawn" | "project.change" | "layout.change" | "route.change";

  export interface PluginCommand {
    /** Unique within the plugin. */
    id: string;
    /** What the command palette shows. */
    label: string;
    section?: string;
    /** For example "Mod+Shift+H". */
    hotkey?: string;
    run: () => void;
  }

  export type MenuTarget =
    | { kind: "session"; projectId: string; sessionId: string }
    | { kind: "project"; projectId: string }
    | { kind: "file"; projectId: string; rootDir: string; path: string; isDir: boolean };

  export interface RightTabProps {
    projectId: string;
    sessionId: string | null;
    dir: string | null;
  }

  export type ToastKind = "info" | "error";

  export interface AppEvents {
    /** Returns the function that removes the listener. */
    on(name: AppEventName, fn: (payload: unknown) => void): () => void;
    emit(name: AppEventName, payload: unknown, onError?: (e: unknown) => void): void;
  }

  export interface App {
    /** UNSTABLE: the app's Zustand store. Its shape changes between releases. */
    store: unknown;
    /** UNSTABLE: Tauri's `invoke`. Command names and arguments change between releases. */
    invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
    /** UNSTABLE: the app's router. */
    router: unknown;
    /** UNSTABLE: go to a route, for example `{ name: "plugin", pluginId, viewId }`. Prefer `Plugin.openPage`. */
    navigate(route: unknown): void;
    /** The app's own React, for plugins that do not `require("react")`. */
    React: typeof import("react");
    events: AppEvents;
    toast(body: string, kind?: ToastKind): void;
    notify(title: string, body?: string): Promise<void>;
    log(message: string): void;
    window: { readonly isMain: boolean };
    /** Prefer `Plugin.loadData`. A plugin may only name its own id. */
    loadData(id: string): Promise<unknown>;
    saveData(id: string, value: unknown): Promise<void>;
  }

  export interface PluginManifestInfo { id: string; name: string; version: string }

  export class Plugin {
    readonly app: App;
    readonly manifest: PluginManifestInfo;
    constructor(app: App, manifest: PluginManifestInfo);
    onload(): void | Promise<void>;
    onunload(): void | Promise<void>;
    /** Run `dispose` when the plugin stops. */
    register(dispose: () => void): void;
    registerEvent(off: () => void): void;
    addCommand(command: PluginCommand): void;
    /** A full page, opened with `openPage`. Ids are namespaced by the plugin id. */
    addPage(page: { id: string; title: string; component: import("react").ComponentType }): void;
    /** A sidebar row. Give exactly one of `page` (opens that page) or `run`. */
    addSidebarItem(item: {
      id: string; label: string; icon?: import("react").ReactNode;
      page?: string; run?: () => void; order?: number;
    }): void;
    addRightTab(tab: {
      id: string; label: string; zone: "top" | "bottom";
      component: import("react").ComponentType<RightTabProps>;
    }): void;
    addSettingsPage(page: {
      id: string; label: string; keywords?: string; component: import("react").ComponentType;
    }): void;
    addStatusItem(item: { id: string; component: import("react").ComponentType; order?: number }): void;
    addContextMenuItem(item: {
      id: string; target: "session" | "project" | "file"; label: string; danger?: boolean;
      when?: (t: MenuTarget) => boolean; run: (t: MenuTarget) => void;
    }): void;
    /** `base` defaults to "warm-near-black" (dark) or "warm-light" (light). */
    addTheme(theme: {
      id: string; label: string; appearance: "dark" | "light"; base?: string;
      cssVars: Record<string, string>;
    }): void;
    /** Open one of this plugin's pages. */
    openPage(id: string): void;
    /** This plugin's data.json, or null before the first save. */
    loadData(): Promise<unknown>;
    saveData(value: unknown): Promise<void>;
  }
}
