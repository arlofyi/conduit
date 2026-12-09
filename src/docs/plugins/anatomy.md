---
title: Anatomy of a plugin · Conduit docs
description: The plugin folder, every manifest field, the Plugin class and its lifecycle, what require can reach, events, and saved data.
lede: One folder, one manifest, one class. This page covers what goes where, when your code runs, and the parts every plugin uses: events and saved data.
label: Anatomy
order: 2
summary: The folder, every manifest field, the `Plugin` class and lifecycle, events and saved data.
---

# Anatomy of a plugin

## The folder

One folder per plugin, inside the `plugins` folder of Conduit's data directory. The folder name must equal the manifest's `id`, or the plugin is refused.

```text
plugins/
  my-notes/              the folder name is the plugin's id
    manifest.json        required: who the plugin is
    main.js              required: the code, plain CommonJS
    styles.css           optional: loaded while the plugin runs
    skills/              optional: skills for coding agents
      notes/SKILL.md
    server.js            optional: any file you list under "files"
    data.json            written by Conduit when the plugin saves data
    .conduit-source.json written by Conduit when installed from Git
```

| Platform | Plugins folder |
| --- | --- |
| macOS | `~/Library/Application Support/ConduitTauri/plugins/<id>/` |
| Linux | `~/.local/share/ConduitTauri/plugins/<id>/`, or `$XDG_DATA_HOME/ConduitTauri/plugins/<id>/` |
| Windows | `%APPDATA%\ConduitTauri\plugins\<id>\` |

A development build of Conduit started with `CONDUIT_DATA_DIR_NAME` set uses the folder of that name instead of `ConduitTauri`.

> [!CAUTION]
> Do not ship `data.json` or `.conduit-source.json`, and do not write either by hand while the plugin runs. Conduit owns both.

## The manifest

```json title="manifest.json"
{
  "id": "my-notes",
  "name": "My notes",
  "version": "1.0.0",
  "author": "",
  "description": "One line the person reads before turning it on.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits, `.` and `-`, starting and ending with a letter or digit. It is the folder name and prefixes everything the plugin registers. |
| `name` | yes | Shown in Settings and in the approval dialog. |
| `version` | yes | `X.Y.Z`. |
| `minAppVersion` | yes | `X.Y.Z`. Must not be newer than the Conduit the person runs (Settings, About shows it), or the plugin will not load. |
| `runtime` | yes | `"app"`. Without it the folder is a [sandboxed plugin](/docs/plugins/sandboxed/). |
| `apiVersion` | yes | `1`. |
| `main` | no | The code file. Use `main.js`. |
| `author` | no | Free text. |
| `description` | no | One line. Say what the plugin does, and what any program it ships does. |
| `files` | no | Extra files the approval covers. See [Background programs](/docs/plugins/services/). |
| `service` | no | One background program. See [Background programs](/docs/plugins/services/). |
| `contributes.skills` | no | Skills for coding agents. See [Equip agents](/docs/plugins/agents/). |
| `contributes.mcpServers` | no | MCP servers for coding agents. See [Equip agents](/docs/plugins/agents/). |

> [!WARNING]
> A folder whose `id` breaks the rule is skipped without an error: the plugin does not appear in Settings, Plugins at all. `my-notes` is valid. `My_Notes` is not. If your plugin is missing from the list, check the id first.

## The Plugin class

`main.js` exports one class that extends `Plugin`.

```js title="main.js"
const { Plugin } = require("conduit");

module.exports = class MyNotes extends Plugin {
  async onload() {
    this.addCommand({
      id: "hello",
      label: "My notes: say hello",
      run: () => this.app.toast("Hello"),
    });
  }

  onunload() {}
};
```

Inside the class you have two things:

| Member | What it is |
| --- | --- |
| `this.app` | The app object: toasts, events, files, programs, the network, secrets, the service. |
| `this.manifest` | `{ id, name, version }` from your manifest. |

## Lifecycle

| Moment | What happens |
| --- | --- |
| The plugin is turned on, or Conduit starts with it on | `onload` runs. It may be `async` and must finish within 10 s. |
| `onload` throws or times out | Everything it had registered is undone. The plugin's row shows `Could not start:` and the error. |
| The plugin is turned off, removed, or its files change | `onunload` runs, then every `add…`, `register` and `registerEvent` is undone for you. |

You rarely need `onunload`. For anything Conduit cannot undo by itself, hand it a function with `register`:

```js
async onload() {
  const timer = setInterval(() => this.refresh(), 60000);
  this.register(() => clearInterval(timer));
}
```

> [!NOTE]
> **A plugin starts in every Conduit window.** A second window loads its own copy, with its own state. `this.app.window.isMain` is true in the main window: use it for work that should happen once, such as a notification or a file write.

## What require can reach

The plugin runs in the app's window, not in Node. `require` reaches exactly these modules:

| Module | Gives you |
| --- | --- |
| `conduit` | The `Plugin` base class. |
| `react`, `react-dom`, `react/jsx-runtime` | The app's own React. |
| `zustand` | The app's own Zustand. |
| `@tauri-apps/api/core`, `@tauri-apps/api/event` | Tauri's bridge. Unstable, see below. |

Anything else throws `Cannot require "<name>" in a Conduit plugin`. That includes `fs`, `child_process` and every npm package. For files and programs use `this.app.fs` and `this.app.exec` from [Use the computer](/docs/plugins/computer/). To use a library, bundle it into `main.js` yourself, but never bundle React.

Components are plain functions that return `React.createElement(...)`. Hooks work in them. There is no JSX unless you compile it away before shipping.

## Telling the person something

```js
this.app.toast("Saved");                       // a toast in the window
this.app.toast("Could not save", "error");     // an error toast
await this.app.notify("Build done", "website"); // a system notification
this.app.log("refreshed");                     // the window's console
```

Never log the person's data or a secret.

## Events

`this.app.events.on(name, fn)` returns the function that removes the listener. Pass it to `registerEvent` so it is removed when the plugin stops.

```js
this.registerEvent(this.app.events.on("session.status", (p) => {
  if (p.status === "needsInput") this.app.toast("A session is waiting for you");
}));
```

| Event | `fn` receives | Fires when |
| --- | --- | --- |
| `session.start` | `{ id, title }`, or `{ id }` when a stopped session starts again | A session is added or started. |
| `session.stop` | `{ id }` | A session is stopped. |
| `session.rename` | `{ id, title }` | A session is renamed. |
| `session.status` | `{ id, status }` | A session's status changes. `status` is `idle`, `running`, `needsInput` or `done`. |
| `hook` | The agent hook event as Conduit received it, read-only | An agent reports a hook. |
| `fleet.spawn` | `{ session }` | A session is started for the fleet: a Conductor's worker, or work a root chat dispatched and the person approved. |
| `project.change` | `{ projectId }`, or null | The selected project changes. |
| `layout.change` | `{ projectId }` | That project's panes or tabs change. |
| `route.change` | `{ route }` | The page changes. |

> [!CAUTION]
> Listen only. Do not call `this.app.events.emit`. The events are Conduit's, and other plugins trust them.

## Saving data

`loadData` returns what the plugin last saved, or `null` before the first save. `saveData` stores any JSON value in the plugin's own `data.json`.

```js
const saved = await this.loadData();
const count = (saved && saved.count) || 0;
await this.saveData({ count: count + 1 });
```

A plugin reaches only its own data. Keep settings here rather than in a file you write yourself: `saveData` is the one write that never disturbs the approval.

## The rules that bite

- **Share the app's React.** Use `require("react")` or `this.app.React`. A second copy of React breaks hooks against the app's.
- **Namespace every CSS class** with the plugin id, such as `.my-notes-page`. `styles.css` shares the page with the app.
- **Never define `.hidden` or `.visible`**, a rule on a bare element, or a rule on an app class. Conduit's terminals rely on `.hidden` and `.visible`, and a rule for them breaks every terminal.
- **Never touch the terminals.** Do not query, move, wrap or restyle anything under `.term-stack`, or any element the app drew. Moving a terminal's element kills the agent running in it.
- **Shortcuts need `Mod` or `Alt`.** A bare key would be taken from every terminal and text field, so Conduit ignores it.
- **`this.app.store`, `this.app.invoke`, `this.app.router` and `this.app.navigate` are unstable.** They are the app's internals and change between releases. Use them only when the person accepts that the plugin may break on an update, and say so.
