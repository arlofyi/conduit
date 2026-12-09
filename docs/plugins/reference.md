
# API reference

## The Plugin class

`const { Plugin } = require("conduit")`. Your `main.js` exports a class that extends it.

| Member | Signature | Purpose |
| --- | --- | --- |
| `app` | `App` | The app object. See below. |
| `manifest` | `{ id, name, version }` | From your manifest. |
| `onload` | `() => void \| Promise<void>` | Runs when the plugin starts. 10 s at most. |
| `onunload` | `() => void \| Promise<void>` | Runs when the plugin stops. |
| `register` | `(dispose: () => void) => void` | Run `dispose` when the plugin stops. |
| `registerEvent` | `(off: () => void) => void` | Remove a listener when the plugin stops. |
| `addPage` | `({ id, title, component })` | A full page. |
| `addSidebarItem` | `({ id, label, icon?, page?, run?, order? })` | A sidebar row. Exactly one of `page` or `run`. |
| `addRightTab` | `({ id, label, zone, component })` | A right-column tab. `zone` is `"top"` or `"bottom"`. |
| `addSettingsPage` | `({ id, label, keywords?, component })` | A page in Settings. |
| `addStatusItem` | `({ id, component, order? })` | An item above the sidebar's footer. |
| `addContextMenuItem` | `({ id, target, label, danger?, when?, run })` | A right-click entry. `target` is `"session"`, `"project"` or `"file"`. |
| `addCommand` | `({ id, label, section?, hotkey?, run })` | A palette command. |
| `addTheme` | `({ id, label, appearance, base?, cssVars })` | A theme. |
| `addTool` | `({ name, description, inputSchema?, run })` | A tool for coding agents. |
| `openPage` | `(id: string) => void` | Open one of this plugin's pages. |
| `loadData` | `() => Promise<unknown>` | This plugin's saved data, or `null`. |
| `saveData` | `(value: unknown) => Promise<void>` | Save any JSON value. |

## The app object

`this.app`, inside your class.

### In the window

| Member | Signature | Purpose |
| --- | --- | --- |
| `toast` | `(body, kind?: "info" \| "error") => void` | A toast. |
| `notify` | `(title, body?) => Promise<void>` | A system notification. |
| `log` | `(message) => void` | The window's console. |
| `events.on` | `(name, fn) => () => void` | Listen. Returns the remover. |
| `window.isMain` | `boolean` | True in the main window. |
| `React` | The app's React | For plugins that do not `require("react")`. |

### On the computer

| Member | Signature | Platforms |
| --- | --- | --- |
| `paths` | `() => Promise<{ plugin, home, temp }>` | All |
| `fs.readText` | `(path) => Promise<string>` | All |
| `fs.readBytes` | `(path) => Promise<Uint8Array>` | All |
| `fs.writeText` | `(path, text) => Promise<void>` | All |
| `fs.writeBytes` | `(path, bytes) => Promise<void>` | All |
| `fs.list` | `(path) => Promise<DirEntry[]>` | All |
| `fs.stat` | `(path) => Promise<FileStat \| null>` | All |
| `fs.mkdir` | `(path) => Promise<void>` | All |
| `fs.remove` | `(path, { recursive? }?) => Promise<void>` | All |
| `exec` | `(command, args?, { cwd?, env?, stdin?, timeoutMs? }?) => Promise<ExecResult>` | All |
| `spawn` | `(command, args?, { cwd?, env? }?) => Promise<SpawnHandle>` | All |
| `http.fetch` | `(url, { method?, headers?, body?, timeoutMs?, responseType? }?) => Promise<{ status, headers, body, base64 }>` | All |
| `secrets.get` | `(key) => Promise<string \| null>` | macOS |
| `secrets.set` | `(key, value) => Promise<void>` | macOS |
| `secrets.delete` | `(key) => Promise<void>` | macOS |

### The service

| Member | Signature |
| --- | --- |
| `service.status` | `() => Promise<ServiceStatus>` |
| `service.recent` | `() => Promise<string[]>` |
| `service.send` | `(line) => Promise<void>` |
| `service.restart` | `() => Promise<void>` |
| `service.onMessage` | `(cb: (line) => void) => () => void` |
| `service.onStatus` | `(cb: (status) => void) => () => void` |

### Unstable

Availability: Unstable · May change in any release

| Member | What it is |
| --- | --- |
| `store` | The app's Zustand store. Its shape changes between releases. |
| `invoke` | Tauri's `invoke`. Command names and arguments change between releases. |
| `router` | The app's router. |
| `navigate` | Go to a route. Prefer `openPage`. |
| `events.emit` | Do not call it. The events are Conduit's. |

## Events

| Event | Payload |
| --- | --- |
| `session.start` | `{ id, title }`, or `{ id }` when a stopped session starts again |
| `session.stop` | `{ id }` |
| `session.rename` | `{ id, title }` |
| `session.status` | `{ id, status }`, `status` one of `idle`, `running`, `needsInput`, `done` |
| `hook` | The agent hook event as Conduit received it, read-only |
| `fleet.spawn` | `{ session }` |
| `project.change` | `{ projectId }`, or null |
| `layout.change` | `{ projectId }` |
| `route.change` | `{ route }` |

## Manifest keys

| Key | Type | Notes |
| --- | --- | --- |
| `id` | string | Lowercase letters, digits, `.`, `-`. Equals the folder name. |
| `name` | string | |
| `version` | string | `X.Y.Z` |
| `minAppVersion` | string | `X.Y.Z`, not newer than the running Conduit. |
| `main` | string | `main.js` |
| `runtime` | `"app"` | Required for a full-access plugin. |
| `apiVersion` | `1` | Required for a full-access plugin. |
| `author`, `description` | string | Optional. |
| `files` | string[] | Extra files the approval covers. At most 64. |
| `service` | `{ command, args?, env? }` | One background program. |
| `contributes.skills` | string[] | Folder names under `skills/`. At most 32. |
| `contributes.mcpServers` | object | Name to `{ command, args?, env? }` or `{ url }`. At most 8. |

## Naming rules

| Name | Rule |
| --- | --- |
| Plugin id | Lowercase letters, digits, `.` and `-`, starting and ending with a letter or digit. |
| Page id | Letters, digits, `.`, `_` or `-`, starting with a letter or digit. |
| Skill name | Lowercase letters, digits and `-`, up to 64 characters. |
| MCP server name | Lowercase letters, digits and `-`, up to 32 characters. |
| Tool name | A lowercase letter, then lowercase letters, digits or `_`, no `__`, up to 48 characters. |
| Secret name | Letters, digits, `.`, `_` or `-`, up to 64 characters. |
| Listed file path | Relative, `/` separated, each part letters, digits, `.`, `_` and `-`. |
| Hotkey | Must include `Mod` or `Alt`. |

What agents see:

| Thing | Name |
| --- | --- |
| A tool | `mcp__conduit-plugins__<id with . and - as _>__<tool>`, at most 64 characters |
| An MCP server | `plugin-<id with . as _>_<name>`, at most 40 characters |

## Environment variables

Given to a service and to a stdio MCP server:

| Variable | Holds | Service | MCP server |
| --- | --- | --- | --- |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies, when you list files | yes | yes |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder | yes | yes |
| `CONDUIT_PLUGIN_ID` | The plugin's id | yes | no |
| `CONDUIT_PLUGIN_DATA` | The path of the plugin's `data.json` | yes | no |
| `CONDUIT_PARENT_PID` | Conduit's process id | yes | no |

Read by Conduit itself:

| Variable | Effect |
| --- | --- |
| `CONDUIT_SAFE_MODE=1` | Start Conduit with no plugins. |

## All limits

| Area | What | Limit |
| --- | --- | --- |
| Lifecycle | `onload` | 10 s |
| Files | One read or write | 16 MiB |
| Programs | `exec` output | 4 MiB per stream |
| Programs | Timeout | 60 s default, 600 s at most |
| Programs | Running at once | 8 per plugin, `exec` and `spawn` together |
| Network | Request or response body | 16 MiB |
| Network | Timeout | 30 s default, 300 s at most |
| Network | Redirects | 5 |
| Secrets | One value | About 1.9 KiB |
| Agents | Skills | 32 per plugin, 256 KiB each |
| Agents | MCP servers | 8 per plugin |
| Agents | Tools | 32 per plugin |
| Agents | Tool description | 2 KiB |
| Agents | Tool input schema | 16 KiB |
| Agents | Tool arguments, tool result | 256 KiB each |
| Agents | Tool handler time | 110 s |
| Agents | Waiting calls | 8 per session, 64 overall |
| Listed files | Count | 64 |
| Listed files | Size | 4 MiB each, 16 MiB together |
| Service | One line | 1 MiB |
| Service | Lines delivered | 200 per second |
| Service | Lines kept for `recent()` | 200, and 256 KiB together |
| Service | Log kept | 64 KiB |
| Service | Restart delay | 1 s to 60 s |
| Service | Exits before `failed` | 5 within 300 s |
| Install from Git | Download time | 120 s |
| Install from Git | Repository | 5,000 files and folders, 64 MiB |

## Type declarations

This is `conduit.d.ts` as it ships in Conduit's source, at `src/plugins/app/conduit.d.ts`. Copy it next to your plugin's source to get completion and checking in an editor.

```ts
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
```
