---
title: Build a plugin · Conduit docs
description: How to write a Conduit plugin: folder layout, manifest.json, the plugin module, permissions, events, the API, and the sandbox it runs in.
lede: A plugin is a folder with a manifest and one JavaScript module. It runs in a sandbox, sees only the events you granted, and can be written by a person or by an agent from this page alone.
---

# Build a Conduit plugin

> **Status: first increment.** The loader, the sandbox, permissions, consent, events and notifications work in current Conduit releases. `commands`, `clipboard` and `net` are declared in the API but are not wired up yet. A wider plugin system is being designed, so treat this API as early: it will grow, and names may change before 1.0. Each section says what works today.

## What a plugin is

A plugin is a folder inside Conduit's plugins directory. The folder holds a `manifest.json` that describes the plugin and a JavaScript module that Conduit loads into a Web Worker.

The module receives one object, `conduit`, and everything a plugin can do goes through it. A plugin has no access to the window, the DOM, the file system, or the network.

Plugins are off until the user enables them in Settings, Plugins, and enabling shows a consent dialog listing every permission the manifest asks for.

## Quick start

1. Open the plugins directory. It is a folder named `plugins` inside Conduit's data folder:

| Platform | Path |
| --- | --- |
| macOS | `~/Library/Application Support/ConduitTauri/plugins` |
| Linux | `~/.local/share/ConduitTauri/plugins` |
| Windows | `%APPDATA%\ConduitTauri\plugins` |

2. Create a folder named after your plugin's id, for example `turn-bell`.
3. Add `manifest.json`:

```json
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

4. Add `main.js`:

```js
export default class TurnBell {
  async onload(conduit) {
    conduit.hooks.on("lifecycle.stop", async ({ session }) => {
      await conduit.notify("Turn finished", `Session ${session} is waiting.`);
    });
  }

  async onunload() {}
}
```

5. In Conduit open Settings, Plugins, press Rescan, enable the plugin and accept the consent dialog.

Finish a turn in any session and the notification appears.

## Folder layout

```text
plugins/
  turn-bell/            the folder name must equal the manifest id
    manifest.json       required
    main.js             the module named by "main"
```

Conduit reads one file, the one `main` names. There is no bundler step and no `node_modules` resolution: a plugin that needs a library must ship it inside that single file.

## manifest.json

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits, `.` and `-`. Must start and end with a letter or digit. Must equal the folder name. |
| `name` | yes | Shown in Settings and in the consent dialog. |
| `version` | yes | Semantic version, `major.minor.patch`. |
| `minAppVersion` | yes | Semantic version. The plugin is marked incompatible on an older Conduit. |
| `main` | no | Path to the module, relative to the plugin folder. Defaults to `main.js`. May not contain `..` or start with `/`. |
| `author` | no | Free text. |
| `description` | no | Free text, shown in Settings. |
| `permissions` | no | A list of permission ids from the table below. An unknown id is a validation error. |
| `contributes.hooks` | no | The event ids this plugin wants delivered. Each needs its matching permission. |
| `contributes.commands` | no | A list of `{ "id", "title", "hotkey" }`. Accepted by the manifest; the command registry is not wired yet. |

A manifest with any validation problem cannot be enabled. Settings shows the problems next to the plugin, in the words Conduit uses internally, for example `plugin id 'Turn-Bell' must equal its folder name 'turn-bell'` or `hook 'lifecycle.stop' requires permission 'hooks:lifecycle'`.

## The plugin module

The module must be an ES module with a default export. The export is either a class, which Conduit instantiates with no arguments, or a plain object.

```js
export default class MyPlugin {
  // Called once, after the user enabled the plugin and granted its permissions.
  async onload(conduit) {}

  // Optional. Called when the plugin is disabled, removed, or Conduit quits.
  async onunload() {}
}
```

`onload` is the only place you receive `conduit`. Keep a reference if you need it later.

State lives in memory for as long as the worker lives. There is no storage API yet, so a plugin starts fresh each time it is loaded.

Plugins run in Conduit's main window only. A profile opened in its own window does not load them a second time.

## Permissions

A permission does two jobs: it is what the user consents to, and it is what the host checks on every call and every event. An ungranted call rejects with `permission denied: <method>`. An ungranted event is never delivered.

| Permission | Unlocks | Works today |
| --- | --- | --- |
| `hooks:lifecycle` | `lifecycle.*` events | yes |
| `hooks:session` | `session.*` events | yes |
| `hooks:fleet` | `fleet.*` events | yes |
| `notifications` | `conduit.notify` | yes |
| `commands` | `conduit.commands.register`, `unregister` | accepted, has no effect yet |
| `clipboard:write` | `conduit.clipboard.write` | not yet: rejects with `method not available` |
| `net` | `conduit.net.fetch` | not yet: rejects with `method not available` |

Ask for the smallest set. The consent dialog shows a plain-language risk line for each one.

## Events

To receive an event a plugin must do three things: hold the permission, list the event id in `contributes.hooks`, and call `conduit.hooks.on` for it. Missing any one means silence, not an error.

| Event | Permission | Payload | Fires when |
| --- | --- | --- | --- |
| `lifecycle.stop` | `hooks:lifecycle` | `{ session }` | An agent's turn ends. |
| `lifecycle.notification` | `hooks:lifecycle` | `{ session }` | An agent raises a notification, such as waiting for input. |
| `lifecycle.sessionstart` | `hooks:lifecycle` | `{ session }` | An agent process starts or resumes a conversation. |
| `lifecycle.sessionend` | `hooks:lifecycle` | `{ session }` | An agent process ends. |
| `session.start` | `hooks:session` | `{ id, title }` | A session is created or started in Conduit. |
| `session.stop` | `hooks:session` | `{ id, title }` | A session is stopped. |
| `session.rename` | `hooks:session` | `{ id, title }` | A session is renamed. |
| `fleet.spawn` | `hooks:fleet` | `{ session }` | An orchestrator starts a worker session. |

`session` and `id` are Conduit's session id, a string. `title` may be empty.

Payloads are deliberately small. A plugin never receives prompt text, transcript contents, file paths or tool input. Lifecycle events come from the agents' own hooks, so an agent that reports fewer hooks produces fewer events.

Handlers may be async. An error thrown in a handler is logged and does not stop other handlers.

## API reference

Everything below is a property of the `conduit` object passed to `onload`.

### conduit.hooks.on(event, handler)

Registers `handler` for an event id. Returns nothing. Call it once per event, normally inside `onload`. There is no `off`; handlers go away when the plugin unloads.

### conduit.notify(title, body?)

Shows a desktop notification. Returns a promise that resolves when Conduit has handed it to the system. Needs `notifications`.

### conduit.commands.register(id, handler)

Reserved for adding a command to the palette. The call resolves, but nothing appears in the palette yet. Needs `commands`.

### conduit.commands.unregister(id)

Reserved. Same status as `register`.

### conduit.clipboard.write(text)

Reserved. Rejects with `method not available: clipboard.write` today.

### conduit.net.fetch(url, init?)

Reserved. Rejects with `method not available: net.fetch` today. It is meant to return `{ status, body }` and to be limited to hosts the manifest declares.

### Types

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

Each plugin runs in its own module Web Worker. The worker has no DOM and no access to Conduit's internals. Its only channel is message passing to the host, which checks the plugin's granted permissions on every request.

These globals are removed before your module loads, so code that relies on them fails:

`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `Worker`, `SharedWorker`, `indexedDB`, `caches`, `BroadcastChannel`, `navigator.sendBeacon`.

What remains is the JavaScript language and timers. `import` of another file does not work, because the module is loaded from memory and has no folder to resolve against.

## Debugging

- A manifest problem is listed in Settings, Plugins beside the plugin. Fix the file and press Rescan.
- A runtime error in the module or a handler is written to Conduit's developer console as `[plugin <id>] <message>`.
- A permission mistake rejects the call with `permission denied: <method>`.
- If an event never arrives, check all three: the permission, `contributes.hooks`, and the `conduit.hooks.on` call.
- After editing `main.js`, disable and enable the plugin to load the new code.

A working example ships in the repository at `examples/plugins/session-logger`.

## Checklist for agents

If you are an agent asked to write a Conduit plugin, these rules are sufficient:

1. Create `<plugins dir>/<id>/manifest.json` and `<plugins dir>/<id>/main.js`. The folder name equals `id`.
2. `id` matches `^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$`.
3. `version` and `minAppVersion` are `major.minor.patch`. Use `0.13.0` for `minAppVersion` unless told otherwise.
4. Every event you subscribe to appears in `contributes.hooks`, and its group has a `hooks:<group>` permission.
5. `main.js` is one self-contained ES module with `export default` a class that has `onload(conduit)`.
6. Use only `conduit.hooks.on` and `conduit.notify` for behaviour that must work today.
7. Do not use `fetch`, `import`, timers that assume a DOM, or any storage API.
8. Do not edit files outside the plugin's own folder. Tell the person to enable the plugin in Settings, Plugins; an agent cannot grant consent.

A plain Markdown copy of this page is at [/docs/plugins.md](/docs/plugins.md).

## What is coming

The first increment is the substrate: loading, isolation, consent and events. Planned next, in the design documents in the repository under `docs/superpowers/specs/`:

- The command registry, so `contributes.commands` adds palette entries and hotkeys.
- `clipboard.write` and `net.fetch`, with network access limited to declared hosts.
- A privileged tier for plugins that need more than the sandbox allows, with a stronger consent step.

Until those land, a plugin that needs them should say so in its description rather than fail quietly.
