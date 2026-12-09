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
import { NO_SERVICE, OFF_STATUS, checkLine, serviceRouter, type ServiceApi, type ServiceStatus } from "./service";
import { toolMirror, type ToolSpec } from "./tools";
import { HOST_MODULES, makeRequire } from "./requireShim";
import {
  ProcRouter, ProcSink, argsOf, bytesArg, fromBase64, httpRequest, nonEmpty, quietKill, removeRecursive, runOpts, spawnOpts, text, toBase64,
} from "./native";

/** Output of the processes THIS window started, routed to their spawn handles. */
export const procRouter = new ProcRouter();

/** `plugin-service` events fan out to the plugins' listeners through this one router. */
export const serviceEvents = serviceRouter((id, e) => reportPluginError(id, "service handler failed", e));

/** The one event bus app plugins listen on. Re-exported from `src/plugins/index.ts`. */
export const appEvents = new AppEvents();

export interface ConduitApp extends PluginApp {
  /** Host only: withdraws this plugin's tools once nothing is in flight. */
  closeTools(): Promise<void>;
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
  paths(): Promise<{ plugin: string; home: string; temp: string }>;
  fs: {
    readText(path: string): Promise<string>;
    readBytes(path: string): Promise<Uint8Array>;
    writeText(path: string, text: string): Promise<void>;
    writeBytes(path: string, bytes: Uint8Array): Promise<void>;
    list(path: string): Promise<{ name: string; isDir: boolean; isFile: boolean; isSymlink: boolean }[]>;
    stat(path: string): Promise<{ isDir: boolean; isFile: boolean; isSymlink: boolean; size: number; modifiedMs: number | null } | null>;
    mkdir(path: string): Promise<void>;
    remove(path: string, opts?: { recursive?: boolean }): Promise<void>;
  };
  exec(command: string, args?: string[], opts?: unknown): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }>;
  spawn(command: string, args?: string[], opts?: unknown): Promise<SpawnHandle>;
  http: {
    fetch(url: string, init?: unknown): Promise<{ status: number; headers: Record<string, string>; body: string; base64: boolean }>;
  };
  secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
  service: ServiceApi;
}

export interface SpawnHandle {
  id: string;
  onStdout(fn: (chunk: string) => void): void;
  onStderr(fn: (chunk: string) => void): void;
  onExit(fn: (code: number | null) => void): void;
  write(data: string): Promise<void>;
  end(): Promise<void>;
  kill(): Promise<void>;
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

/** One running copy (instance) of a plugin in this window. The host sets `stopped` when it
 *  stops or fails that copy; a restart gets a new object, so an old copy's late results
 *  are still seen as stopped. */
export interface PluginLife { stopped: boolean }

function buildService(id: string, life: PluginLife, hasService: boolean): ServiceApi {
  const stopped = () => new Error("the plugin was stopped");
  const none = () => Promise.reject(new Error(NO_SERVICE));
  return {
    status: async () => {
      if (life.stopped) throw stopped();
      return hasService ? invoke<ServiceStatus>("plugin_service_status", { id }) : { ...OFF_STATUS };
    },
    recent: async () => {
      if (life.stopped) throw stopped();
      return hasService ? invoke<string[]>("plugin_service_recent", { id }) : [];
    },
    send: async (line) => {
      const l = checkLine(line);
      if (life.stopped) throw stopped();
      if (!hasService) return none();
      await invoke("plugin_service_send", { id, line: l });
    },
    restart: async () => {
      if (life.stopped) throw stopped();
      if (!hasService) return none();
      await invoke("plugin_service_restart", { id });
    },
    onMessage: (cb) => {
      if (typeof cb !== "function") throw new TypeError("service.onMessage: callback must be a function");
      return life.stopped ? () => {} : serviceEvents.onLine(id, cb);
    },
    onStatus: (cb) => {
      if (typeof cb !== "function") throw new TypeError("service.onStatus: callback must be a function");
      return life.stopped ? () => {} : serviceEvents.onStatus(id, cb);
    },
  };
}

export function buildApp(id: string, life: PluginLife = { stopped: false }, hasService = false): ConduitApp {
  // Only the main window serves tools; the others run the plugin but register none.
  const mirror = useStore.getState().windowProfile.isMain
    ? toolMirror(
        async (tools) => { await invoke("plugin_tools_set", { id, tools }); },
        async () => { await invoke("plugin_tools_clear", { id }); },
        (what, e) => reportPluginError(id, what, e),
      )
    : { set: () => {}, close: async () => {} };
  // Every native call passes this plugin's OWN id; the API has no way to name another.
  return {
    paths: () => invoke("plugin_paths", { id }),
    fs: {
      readText: (path) => invoke("plugin_fs_read_text", { id, path: nonEmpty("fs.readText", "path", path) }),
      readBytes: async (path) =>
        fromBase64(await invoke<string>("plugin_fs_read_bytes", { id, path: nonEmpty("fs.readBytes", "path", path) })),
      writeText: async (path, body) => {
        await invoke("plugin_fs_write_text", {
          id, path: nonEmpty("fs.writeText", "path", path), text: text("fs.writeText", "text", body),
        });
      },
      writeBytes: async (path, bytes) => {
        const p = nonEmpty("fs.writeBytes", "path", path);
        const b = bytesArg("fs.writeBytes", "bytes", bytes);
        await invoke("plugin_fs_write_bytes", { id, path: p, base64: toBase64(b) });
      },
      list: (path) => invoke("plugin_fs_list", { id, path: nonEmpty("fs.list", "path", path) }),
      stat: (path) => invoke("plugin_fs_stat", { id, path: nonEmpty("fs.stat", "path", path) }),
      mkdir: async (path) => {
        await invoke("plugin_fs_mkdir", { id, path: nonEmpty("fs.mkdir", "path", path) });
      },
      remove: async (path, opts) => {
        const p = nonEmpty("fs.remove", "path", path);
        await invoke("plugin_fs_remove", { id, path: p, recursive: removeRecursive(opts) });
      },
    },
    exec: (command, args, opts) =>
      invoke("plugin_exec", {
        id,
        command: nonEmpty("exec", "command", command),
        args: argsOf("exec", args),
        opts: runOpts(opts, "exec"),
      }),
    spawn: async (command, args, opts) => {
      const cmd = nonEmpty("spawn", "command", command);
      const argv = argsOf("spawn", args);
      const o = spawnOpts(opts);
      const proc = await invoke<string>("plugin_spawn", { id, command: cmd, args: argv, opts: o });
      if (life.stopped) {
        // Stopped while the spawn was in flight: its kill already ran, so this one would
        // never be ended. End it now and tell the (stopped) plugin so.
        try {
          await quietKill(() => invoke("plugin_proc_kill", { id, proc }));
        } catch (e) {
          reportPluginError(id, "could not kill a process", e);
        }
        throw new Error("the plugin was stopped");
      }
      const sink = new ProcSink((e) => reportPluginError(id, `process ${proc} handler`, e));
      procRouter.add(id, proc, sink.routes(), (_p, e) => reportPluginError(id, `process ${proc} handler`, e));
      return {
        id: proc,
        onStdout: (fn) => sink.onStdout(fn),
        onStderr: (fn) => sink.onStderr(fn),
        onExit: (fn) => sink.onExit(fn),
        write: async (data) => {
          await invoke("plugin_proc_write", { id, proc, data: text("spawn.write", "data", data) });
        },
        end: async () => {
          await invoke("plugin_proc_close_stdin", { id, proc });
        },
        kill: () => quietKill(() => invoke("plugin_proc_kill", { id, proc })),
      };
    },
    http: {
      fetch: (url, init) => invoke("plugin_http", { id, request: httpRequest(url, init) }),
    },
    secrets: {
      get: (key) => invoke("plugin_secret_get", { id, key: nonEmpty("secrets.get", "key", key) }),
      set: async (key, value) => {
        const k = nonEmpty("secrets.set", "key", key);
        await invoke("plugin_secret_set", { id, key: k, value: text("secrets.set", "value", value) });
      },
      delete: async (key) => {
        await invoke("plugin_secret_delete", { id, key: nonEmpty("secrets.delete", "key", key) });
      },
    },
    service: buildService(id, life, hasService),
    setTools: (tools: ToolSpec[]) => mirror.set(tools),
    closeTools: () => mirror.close(),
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
