---
name: conduit-plugins
description: Write a plugin for Conduit, the desktop app this session runs in. Use when the person asks for a Conduit plugin, or asks to add a page, a sidebar row, a panel or tab, a Settings page, a menu item, a command or a theme to Conduit without changing Conduit itself.
---

# Writing a Conduit plugin

A Conduit plugin is a folder of plain JavaScript that Conduit loads into its own window.
It can add a page, a sidebar row, a tab in the right column, a Settings page, an item
above the sidebar's footer, entries in the session, project and file menus, palette
commands and a theme. Everything it adds goes away when it is turned off.

You write the folder. The person turns it on. You never approve it yourself (see the end).

If you have Conduit's source, `examples/plugins/hello-views` is the model to copy. It adds
a page, a sidebar row that opens it, a right-column tab, a Settings page, a session menu
entry, a theme, and two status items, one of which throws on purpose to show that a broken
component only empties its own slot. It adds no command; `examples/plugins/hello-app`
shows `addCommand`.

## Where a plugin lives

One folder per plugin, in the `plugins` folder of Conduit's data directory:

- macOS: `~/Library/Application Support/ConduitTauri/plugins/<id>/`
- Linux: `~/.local/share/ConduitTauri/plugins/<id>/` (or `$XDG_DATA_HOME/ConduitTauri/plugins/<id>/`)
- Windows: `%APPDATA%\ConduitTauri\plugins\<id>\`

A development build of Conduit started with `CONDUIT_DATA_DIR_NAME` set uses the folder
of that name instead of `ConduitTauri`. The folder name must equal the manifest's `id`,
or the plugin is refused.

Three files:

- `manifest.json`: who the plugin is.
- `main.js`: the code. Plain CommonJS, no build step, no `import`.
- `styles.css`: optional. Loaded while the plugin runs, removed when it stops.

Conduit writes a fourth, `data.json`, when the plugin saves data. Do not ship one.

## The manifest

```json
{
  "id": "my-notes",
  "name": "My notes",
  "version": "1.0.0",
  "author": "",
  "description": "One line the person reads before turning it on.",
  "minAppVersion": "0.59.0",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

- `id`: lowercase letters, digits, `.` and `-` only, starting and ending with a letter or
  digit. `my-notes` is valid; `My_Notes` is not. It is the folder name and prefixes
  everything the plugin registers. A folder whose id breaks this rule is skipped without
  an error: the plugin does not appear in Settings, Plugins.
- `version` and `minAppVersion` are `X.Y.Z`. `minAppVersion` must not be newer than the
  Conduit the person runs (Settings, About shows it), or the plugin will not load.
- `"runtime": "app"` and `"apiVersion": 1` are required. Without `"runtime": "app"` the
  folder is a sandboxed worker plugin, which this manual does not cover.

## The Plugin class and its lifecycle

`main.js` exports one class that extends `Plugin`:

```js
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

module.exports = class MyNotes extends Plugin {
  async onload() {
    this.addCommand({ id: "hello", label: "My notes: say hello", run: () => this.app.toast("Hello") });
  }

  onunload() {}
};
```

- `onload` runs when the plugin starts. It may be `async`; it must finish within 10 s. If it
  throws, everything it had registered is undone and the Plugins page shows the error.
- `onunload` runs when it stops. You rarely need it: every `add…` call, and every
  `register` / `registerEvent`, is undone for you.
- `register` takes a function to run when the plugin stops (clear a timer, close a socket).
- `require` reaches only these modules: `conduit`, `react`, `react-dom`,
  `react/jsx-runtime`, `zustand`, `@tauri-apps/api/core`, `@tauri-apps/api/event`. Anything
  else throws. Components are plain functions returning `h(...)`, and hooks
  (`React.useState`, `React.useEffect`) work in them.
- The plugin starts in every Conduit window. `this.app.window.isMain` is true in the main
  one, for work that should happen once.
- `this.app.toast(text)` shows a toast (`this.app.toast(text, "error")` for an error),
  `this.app.notify(title, body)` a system notification, `this.app.log(text)` writes to the
  window's console. Never log the person's data or secrets.

## Adding to the app

Ids you pass are local to the plugin; Conduit prefixes them with the plugin id. A component
that throws hides itself and is reported; the rest of the app keeps running. Every `add…`
call checks its argument first (an `id` or `label` that is not a non-empty string, a
`component` or `run` that is not a function, an unknown `zone`, `target` or `appearance`)
and throws a `TypeError` naming the method and the field, so `onload` fails and the Plugins
page shows why.

`addPage` adds a full page. Open it with `openPage`. A page `id` appears in the page's
address, so it must be letters, digits, `.`, `_` or `-`, starting with a letter or digit
(`home`, `notes.list`); `addPage` refuses any other, and so fails `onload`:

```js
this.addPage({ id: "home", title: "My notes", component: () => h("div", { className: "my-notes-page" }, "Notes") });
this.addCommand({ id: "open", label: "My notes: open", run: () => this.openPage("home") });
```

`addSidebarItem` adds a row under Now, Work and Docs. Give exactly one of `page` (opens
that page, and the row is highlighted while it shows) or `run`:

```js
this.addSidebarItem({ id: "home", label: "My notes", page: "home" });
this.addSidebarItem({ id: "ping", label: "Ping", run: () => this.app.toast("pong") });
```

`addRightTab` adds a tab to the right column, `zone: "top"` beside Files, Changes and
History, or `"bottom"` beside Terminals. The component gets the open project's
`projectId`, the active `sessionId` (or null) and that session's folder `dir` (or null):

```js
const Tab = (props) => h("div", { className: "my-notes-tab" }, "Project " + props.projectId);
this.addRightTab({ id: "tab", label: "Notes", zone: "top", component: Tab });
```

`addSettingsPage` adds a page to Settings, listed after Plugins. Settings search matches
its `label` and `keywords`:

```js
const Prefs = () => h("div", { className: "my-notes-settings" }, "Settings for My notes");
this.addSettingsPage({ id: "prefs", label: "My notes", keywords: "notes journal", component: Prefs });
```

`addStatusItem` adds a small component above the sidebar's footer. Keep it to a word or a
number:

```js
const Count = () => h("span", { className: "my-notes-status" }, "3 notes");
this.addStatusItem({ id: "count", component: Count });
```

`addContextMenuItem` adds an entry to the right-click menu of a session, a project or a
file in the Files tree. `run` and the optional `when` receive the target: `kind`,
`projectId`, and `sessionId` for a session, `rootDir`, `path` and `isDir` for a file. A
`when` that returns anything but `true`, or throws, hides the entry:

```js
this.addContextMenuItem({ id: "hi", target: "session", label: "Say hi", run: (t) => this.app.toast("Hi " + (t.kind === "session" ? t.sessionId : "")) });
this.addContextMenuItem({ id: "md", target: "file", label: "Open as note", when: (t) => t.kind === "file" && t.path.endsWith(".md"), run: (t) => this.app.log(t.kind) });
```

`addCommand` adds a command palette entry. A `hotkey` must include `Mod` (Cmd on macOS,
Ctrl elsewhere) or `Alt`, for example `"Mod+Shift+N"`; any other hotkey is ignored and the
command is listed without one:

```js
this.addCommand({ id: "new", label: "My notes: new note", hotkey: "Mod+Shift+N", run: () => this.openPage("home") });
this.addCommand({ id: "count", label: "My notes: count", section: "My notes", run: () => this.app.toast("3") });
```

`addTheme` adds a theme to the theme switcher (the half-filled circle at the bottom of the
sidebar). It is a built-in theme with some CSS variables replaced. `base` is
`"warm-near-black"`, `"warm-dim"` or `"warm-light"` and defaults by `appearance`. A
variable the base does not define is dropped, so only override real ones such as
`--accent`, `--panel-bg`, `--sidebar-bg`, `--term-bg`, `--term-fg`:

```js
this.addTheme({ id: "red", label: "Red", appearance: "dark", cssVars: { "--accent": "#ff5555" } });
this.addTheme({ id: "paper", label: "Paper", appearance: "light", base: "warm-light", cssVars: { "--panel-bg": "#fbf8f1" } });
```

If the plugin stops while its theme is chosen, Conduit shows its default theme and
returns to this one when the plugin runs again.

## Events

`this.app.events.on(name, fn)` returns the function that removes the listener. Pass it to
`registerEvent` so it is removed when the plugin stops:

```js
this.registerEvent(this.app.events.on("session.status", (p) => this.app.log(p.id + " is " + p.status)));
this.registerEvent(this.app.events.on("route.change", () => this.app.log("page changed")));
```

The events and what `fn` receives:

- `session.start`: `{ id, title }` when a session is added (`{ id }` when a stopped one starts again).
- `session.stop`: `{ id }`.
- `session.rename`: `{ id, title }`.
- `session.status`: `{ id, status }`, status one of `idle`, `running`, `needsInput`, `done`.
- `hook`: the agent hook event as Conduit received it, read-only.
- `fleet.spawn`: `{ session }`, the id of a session started for the fleet (a Conductor's
  worker, or work a root chat dispatched and the person approved).
- `project.change`: `{ projectId }`, the selected project (or null).
- `layout.change`: `{ projectId }`, that project's panes or tabs changed.
- `route.change`: `{ route }`, the page changed.

Listen only. Do not call `this.app.events.emit`; the events are Conduit's.

## Saving data

`loadData` returns what the plugin last saved, or `null` before the first save.
`saveData` stores any JSON value in the plugin's own `data.json`:

```js
const saved = await this.loadData();
await this.saveData({ count: (saved && saved.count) || 0 });
```

A plugin can reach only its own data. Do not write `data.json` by hand while the plugin runs.

## The rules that bite

- **Share the app's React.** Use `require("react")` (or `this.app.React`). Never bundle or
  load another copy of React: its hooks would break against the app's.
- **Namespace every CSS class** with the plugin id (`.my-notes-page`). `styles.css` shares
  the page with the app. Never define `.hidden` or `.visible`, or any rule on a bare
  element or an app class: Conduit's terminals rely on `.hidden` and `.visible`, and a rule
  for them breaks every terminal. Use the app's variables (`var(--accent)`,
  `var(--panel-bg)`) so the plugin follows the theme.
- **Never touch the terminals.** Do not query, move, wrap or restyle anything under
  `.term-stack`, or any element the app drew. Moving a terminal's element kills the agent
  running in it. Draw only inside your own components.
- **Navigate with `openPage`** for the plugin's own pages. `this.app.navigate` and
  `this.app.router` can reach other pages, but they are unstable.
- **`this.app.store`, `this.app.invoke` and `this.app.router` are unstable.** They are the
  app's own internals and change between releases. Use them only when the person accepts
  that the plugin may break on an update, and say so.
- **Shortcuts need `Mod` or `Alt`.** A bare key would be taken from every terminal and text
  field, so Conduit refuses it.
- **No Node.** The plugin runs in the app's window, not in Node: `fs`, `child_process`
  and `require` of anything outside the list above do not exist.

## Testing it

1. Write the folder, then tell the person to open Settings, Plugins. The plugin is listed
   as Full access and switched off. **Rescan** re-reads the folder.
2. The person switches it on and approves it in the dialog. If it fails to start, its row
   says why ("Could not start: ..."). Fix the file and ask them to approve again.
3. Approval is pinned to the files. After any edit to `manifest.json`, `main.js` or
   `styles.css`, the plugin stops and its row asks for approval again, unless the person
   has turned on **Developer mode** for it on that row. Then it reloads by itself as you
   edit. Developer mode is theirs to turn on; ask them if you will iterate.
4. If a plugin breaks the app, **Restart without plugins** on the Plugins page (or starting
   Conduit with `CONDUIT_SAFE_MODE=1`) starts Conduit with no plugins. A plugin that
   crashed Conduit while starting is turned off at the next launch.

## Approval is the person's

A plugin runs as part of Conduit with full access to Conduit and to this computer. Only the
person decides to run it. So:

- Write the folder, then tell the person its name and where it is, and ask them to turn it
  on in Settings, Plugins after reading `main.js`.
- Never try to approve it, switch it on, or turn on Developer mode yourself.
- Never edit Conduit's own files (`state.json` or anything else in the data directory
  outside the plugin's folder) to change what is approved.
