---
title: Sandboxed plugins · Conduit docs
description: Write a sandboxed Conduit plugin: an ES module in a Web Worker that sees only the session events it was granted and can show notifications and add palette commands.
lede: The restricted kind of plugin. It runs in a Web Worker with no DOM, no files and no network, and sees only what the person granted, one permission at a time.
label: Sandboxed plugins
order: 11
summary: The restricted kind: a Web Worker that gets only the permissions the person grants.
---

# Sandboxed plugins

A manifest without `"runtime": "app"` makes a sandboxed plugin. Choose it when session events, notifications and palette commands are all you need: the person grants less, and reads less before saying yes.

| | Sandboxed | Full access |
| --- | --- | --- |
| Runs in | A Web Worker | Conduit's window |
| Module | ES module, `export default` | CommonJS, `module.exports` |
| Consent | Per permission | The whole plugin |
| Windows | Main window only | Every window |
| Storage | None | `loadData`, `saveData` |

## A complete plugin

```json title="turn-bell/manifest.json"
{
  "id": "turn-bell",
  "name": "Turn Bell",
  "version": "1.0.0",
  "description": "Notifies when an agent finishes a turn.",
  "minAppVersion": "0.13.0",
  "main": "main.js",
  "permissions": ["hooks:lifecycle", "notifications"],
  "contributes": { "hooks": ["lifecycle.stop"] }
}
```

```js title="turn-bell/main.js"
export default class TurnBell {
  async onload(conduit) {
    conduit.hooks.on("lifecycle.stop", async ({ session }) => {
      await conduit.notify("Turn finished", "Session " + session + " is waiting.");
    });
  }

  async onunload() {}
}
```

Put the folder in the plugins directory, open Settings, Plugins, press **Rescan**, press **Enable** and accept the consent dialog.

## manifest.json

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits, `.` and `-`. Starts and ends with a letter or digit. Equals the folder name. |
| `name` | yes | Shown in Settings and in the consent dialog. |
| `version` | yes | `X.Y.Z`. A changed version asks for consent again. |
| `minAppVersion` | yes | `X.Y.Z`. |
| `main` | no | Path to the module. Defaults to `main.js`. May not contain `..` or start with `/`. |
| `author`, `description` | no | Free text. |
| `permissions` | no | A list of permission ids from the table below. An unknown id is a validation error. |
| `contributes.hooks` | no | The event ids this plugin wants delivered. Each needs its matching permission. |
| `contributes.commands` | no | A list of `{ "id", "title", "hotkey" }`. See Commands below. |

A manifest with a validation problem cannot be enabled. Settings shows the problem beside the plugin.

## Permissions

A permission is what the person consents to, and what the host checks on every call and every event. An ungranted call rejects with `permission denied: <method>`. An ungranted event is never delivered.

| Permission | The consent dialog says | Unlocks |
| --- | --- | --- |
| `hooks:lifecycle` | See agent activity signals | `lifecycle.*` events |
| `hooks:session` | See when sessions start, stop, or are renamed | `session.*` events |
| `hooks:fleet` | See fleet / Conductor spawn events | `fleet.*` events |
| `notifications` | Show desktop notifications | `conduit.notify` |
| `commands` | Add commands to the palette and bind hotkeys | `conduit.commands.register`, `unregister` |
| `clipboard:write` | Write to the clipboard | Not available yet |
| `net` | Make network requests to declared hosts | Not available yet |

> [!WARNING]
> `conduit.clipboard.write` and `conduit.net.fetch` are declared but reject with `method not available`. A plugin that needs the clipboard or the network today must be a full-access plugin.

## Events

To receive an event a plugin must do three things: hold the permission, list the event id in `contributes.hooks`, and call `conduit.hooks.on` for it.

> [!CAUTION]
> Missing any one of the three means silence, not an error. If an event never arrives, check all three.

| Event | Permission | Payload | Fires when |
| --- | --- | --- | --- |
| `lifecycle.stop` | `hooks:lifecycle` | `{ session }` | An agent's turn ends. |
| `lifecycle.notification` | `hooks:lifecycle` | `{ session }` | An agent raises a notification, such as waiting for input. |
| `lifecycle.sessionstart` | `hooks:lifecycle` | `{ session }` | An agent process starts or resumes a conversation. |
| `lifecycle.sessionend` | `hooks:lifecycle` | `{ session }` | An agent process ends. |
| `session.start` | `hooks:session` | `{ id, title }` | A session is created or started. |
| `session.stop` | `hooks:session` | `{ id, title }` | A session is stopped. |
| `session.rename` | `hooks:session` | `{ id, title }` | A session is renamed. |
| `fleet.spawn` | `hooks:fleet` | `{ session }` | An orchestrator starts a worker session. |

Payloads are deliberately small. A sandboxed plugin never receives prompt text, transcript contents, file paths or tool input.

## Commands

A command needs both halves: a declaration in the manifest, which sets its title and hotkey, and a `register` call, which sets what it does.

```json
{
  "permissions": ["commands"],
  "contributes": { "commands": [{ "id": "ring", "title": "Turn Bell: ring now", "hotkey": "Mod+Shift+B" }] }
}
```

```js
await conduit.commands.register("ring", () => conduit.notify("Ring"));
```

- Registering an id the manifest does not declare rejects with `command not declared in manifest: <id>`.
- A hotkey must include `Mod` or `Alt`. Any other hotkey is dropped and the command is kept.

## The API

```ts
interface ConduitPluginApi {
  hooks: { on(event: string, fn: (payload: unknown) => void | Promise<void>): void };
  commands: {
    register(id: string, fn: () => void | Promise<void>): Promise<void>;
    unregister(id: string): Promise<void>;
  };
  notify(title: string, body?: string): Promise<void>;
  clipboard: { write(text: string): Promise<void> };
  net: { fetch(url: string, init?: RequestInit): Promise<{ status: number; body: string }> };
}

interface ConduitPlugin {
  onload(conduit: ConduitPluginApi): void | Promise<void>;
  onunload?(): void | Promise<void>;
}
```

## The sandbox

Each plugin runs in its own module Web Worker. Its only channel is message passing to the host, which checks the granted permissions on every request.

These globals are removed before your module loads:

`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `Worker`, `SharedWorker`, `indexedDB`, `caches`, `BroadcastChannel`, `navigator.sendBeacon`.

What remains is the JavaScript language and timers. `import` of another file does not work, so a plugin is one self-contained file. State lives in memory for as long as the worker lives.

## Debugging

- A manifest problem is listed in Settings, Plugins beside the plugin. Fix the file and press **Rescan**.
- A permission mistake rejects the call with `permission denied: <method>`.
- If an event never arrives, check the permission, `contributes.hooks`, and the `conduit.hooks.on` call.
- After editing `main.js`, disable and enable the plugin to load the new code.

A working example ships in the repository at [`examples/plugins/session-logger`](https://github.com/arlofyi/conduit/tree/main/examples/plugins/session-logger).
