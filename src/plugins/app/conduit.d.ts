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

  export interface RunOptions {
    /** Working directory. */
    cwd?: string;
    /** Extra environment variables, added to the app's own. */
    env?: Record<string, string>;
    /** Text written to the program's standard input, then closed (`exec` only). */
    stdin?: string;
    /** Milliseconds before the program is killed. Default 60000, at most 600000. */
    timeoutMs?: number;
  }

  export interface ExecResult {
    /** The exit code. On macOS and Linux `null` means the program was killed by a signal
     *  (a timeout, `kill`, the plugin stopping). On Windows a killed program reports a
     *  non-null code, so check `timedOut` rather than `code === null` there. */
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    /** True when output passed 4 MiB per stream and the rest was dropped. */
    truncated: boolean;
  }

  export interface DirEntry { name: string; isDir: boolean; isFile: boolean; isSymlink: boolean }
  export interface FileStat { isDir: boolean; isFile: boolean; isSymlink: boolean; size: number; modifiedMs: number | null }

  export interface SpawnHandle {
    /** The process id Conduit gave it (`p1`, `p2`, ...). */
    id: string;
    /** Output may arrive before you attach: the FIRST handler gets everything held so far, in order;
     *  later handlers are added and get only later chunks. */
    onStdout(fn: (chunk: string) => void): void;
    onStderr(fn: (chunk: string) => void): void;
    /** Called once, after all output; at once if the program already exited. `null` = killed. */
    onExit(fn: (code: number | null) => void): void;
    /** Write text to the program's standard input. An error after `end()`. */
    write(data: string): Promise<void>;
    /** Close standard input, so a filter such as `cat` or `jq` can finish. */
    end(): Promise<void>;
    /** Ends the program and its children. Resolves quietly if it already exited. */
    kill(): Promise<void>;
  }

  export interface HttpInit {
    /** Default "GET". */
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    /** Default 30000, at most 300000. */
    timeoutMs?: number;
    /** "base64" returns the body base64-encoded (for binary). Default "text". */
    responseType?: "text" | "base64";
  }

  export interface ServiceStatus {
    state: "off" | "starting" | "running" | "backoff" | "failed";
    pid: number | null;
    restarts: number;
    /** When the state last changed, in milliseconds since the Unix epoch (not a duration). */
    sinceMs: number;
    lastExit: string | null;
    /** Lines dropped because nobody read them fast enough. */
    droppedLines: number;
  }

  /** After the plugin stops, every method rejects and `onMessage`/`onStatus` register nothing.
   *  Callbacks are called as plain functions, not bound to `this`. */
  export interface Service {
    status(): Promise<ServiceStatus>;
    /** The most recent output lines held. Lines that arrive while the plugin restarts (the old
     *  copy dropped, the new one's `onload` not finished) are not delivered to listeners: call
     *  this to catch up. */
    recent(): Promise<string[]>;
    /** Write one line (no newline in it, at most 1 MiB) to the program's input. */
    send(line: string): Promise<void>;
    restart(): Promise<void>;
    /** One call per output line, in every window where the plugin runs (open in N windows, a
     *  line arrives N times: do side effects in the main window, `app.window.isMain`). Returns
     *  the function that removes the listener; stopping the plugin removes it too. Called after
     *  the plugin stopped, it adds nothing and returns a function that does nothing. */
    onMessage(cb: (line: string) => void): () => void;
    /** As `onMessage`, for status changes. */
    onStatus(cb: (status: ServiceStatus) => void): () => void;
  }

  export interface App {
    /** The background program named by the manifest's `service`. Without one, `status` says "off" and `send` and `restart` reject. */
    service: Service;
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

    /** This plugin's own folder, the user's home and the temp folder. */
    paths(): Promise<{ plugin: string; home: string; temp: string }>;
    /** Files, anywhere the user can reach except Conduit's own data folder (refused). Files up to 16 MiB. */
    fs: {
      readText(path: string): Promise<string>;
      /** Reads at most 16 MiB. */
      readBytes(path: string): Promise<Uint8Array>;
      writeText(path: string, text: string): Promise<void>;
      writeBytes(path: string, bytes: Uint8Array): Promise<void>;
      list(path: string): Promise<DirEntry[]>;
      /** `null` when nothing is there. */
      stat(path: string): Promise<FileStat | null>;
      mkdir(path: string): Promise<void>;
      /** A folder needs `{ recursive: true }`. */
      remove(path: string, opts?: { recursive?: boolean }): Promise<void>;
    };
    /** Run a program to completion. No shell: `command` is a program and `args` its arguments
     *  (`["-c", "..."]` to a shell yourself). Output is capped at 4 MiB per stream. Counts toward the 8-process limit together with `spawn`. */
    exec(command: string, args?: string[], opts?: RunOptions): Promise<ExecResult>;
    /** Start a program and stream its output. At most 8 running per plugin; they are killed when
     *  the plugin stops. No shell. */
    spawn(command: string, args?: string[], opts?: Pick<RunOptions, "cwd" | "env">): Promise<SpawnHandle>;
    /** HTTP through curl, with no browser rules (no CORS). Body up to 16 MiB, up to 5 redirects. */
    http: { fetch(url: string, init?: HttpInit): Promise<{ status: number; headers: Record<string, string>; body: string; base64: boolean }> };
    /** This plugin's secrets, kept in the macOS Keychain (macOS only). A value is about 1.9 KiB at most. */
    secrets: {
      get(key: string): Promise<string | null>;
      set(key: string, value: string): Promise<void>;
      delete(key: string): Promise<void>;
    };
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
    /** A tool the coding agents in the user's sessions can call while the plugin runs. `run`
     *  receives the arguments the agent sent and the calling session; a string result is
     *  returned as is, anything else as JSON; a throw is reported to the agent as an error.
     *  `run` is called as a plain function (no `this`). Gives up after 110 s; a result over
     *  256 KiB is truncated. `name`: lowercase letters, digits and single `_` (no `__`), up to 48,
     *  starting with a letter; agents see `mcp__conduit-plugins__<plugin id, `.` and `-` as `_`>__<name>`,
     *  which must be at most 64 characters. `description`: no control characters but newline and
     *  tab. At most 32 tools per plugin. */
    addTool(tool: {
      name: string; description: string; inputSchema?: { type: "object"; [key: string]: unknown };
      run: (args: unknown, ctx: { sessionId: string }) => unknown | Promise<unknown>;
    }): void;
    /** Open one of this plugin's pages. */
    openPage(id: string): void;
    /** This plugin's data.json, or null before the first save. */
    loadData(): Promise<unknown>;
    saveData(value: unknown): Promise<void>;
  }
}
