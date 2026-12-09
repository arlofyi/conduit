---
title: Plugin API reference · Conduit docs
description: Every member of the Conduit plugin API on one page: the Plugin class, the app object, events, manifest keys, limits, and the full type declarations.
lede: Every method, event, manifest key and limit on one page, with the type declarations Conduit ships.
label: API reference
order: 10
summary: Every method, event, manifest key and limit, plus the full type declarations.
---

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

::source src/plugins/app/conduit.d.ts | ts | conduit.d.ts
