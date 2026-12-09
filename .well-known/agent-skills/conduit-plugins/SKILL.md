---
name: conduit-plugins
description: "Write a plugin for Conduit, the desktop app that runs coding agents side by side. Covers the folder and manifest, adding pages, tabs, commands and themes, files, programs, the network and secrets, giving agents skills, MCP servers and tools, background programs, approval, and installing from Git."
---

# Build a Conduit plugin

## What a plugin can do

A plugin adds to Conduit without changing Conduit. It lives in one folder, is written in plain JavaScript, and is loaded when you turn it on in Settings, Plugins.

> Figure: The eight places a plugin can add to. Everything it adds goes away when it is turned off. A sketch of the Conduit window with eight numbered places a plugin can add to. 1, a sidebar row under Now, Work and Docs (addSidebarItem). 2, a full page in the centre (addPage). 3, a tab in the right column, in the top strip beside Files, Changes and History or the bottom strip beside Terminals, Session and Activity (addRightTab). 4, a page in Settings, listed after Plugins (addSettingsPage). 5, a small item above the sidebar's footer (addStatusItem). 6, an entry in the right-click menu of a session, a project or a file (addContextMenuItem). 7, a command in the palette (addCommand). 8, a theme in the theme switcher at the bottom of the sidebar (addTheme).

Beyond the window, a plugin can also:

| It can | With | Page |
| --- | --- | --- |
| React to sessions starting, stopping and changing status | `this.app.events` | [Anatomy](https://conduitproject.com/docs/plugins/anatomy/) |
| Keep its own data between launches | `loadData`, `saveData` | [Anatomy](https://conduitproject.com/docs/plugins/anatomy/) |
| Read and write files, run programs, call web services, keep secrets | `this.app.fs`, `exec`, `spawn`, `http`, `secrets` | [Use the computer](https://conduitproject.com/docs/plugins/computer/) |
| Give your coding agents skills, MCP servers and tools | `contributes`, `addTool` | [Equip agents](https://conduitproject.com/docs/plugins/agents/) |
| Keep one program running in the background | `service` | [Background programs](https://conduitproject.com/docs/plugins/services/) |

## Two kinds of plugin

The manifest's `runtime` decides which kind a folder is.

| | Full access | Sandboxed |
| --- | --- | --- |
| Manifest | `"runtime": "app"` | no `runtime` key |
| Runs in | Conduit's own window, as part of the app | A Web Worker with no DOM, files or network |
| Can add | Pages, tabs, menus, commands, themes, tools for agents | Palette commands |
| Reaches | The app, and the computer with your rights | Session events and notifications you granted |
| Consent | One approval of the whole plugin, pinned to its files | One permission at a time |
| Module format | CommonJS, `module.exports` a class | ES module, `export default` |
| Badge in Settings | Full access | none |

These pages are about full-access plugins. The last page, [Sandboxed plugins](https://conduitproject.com/docs/plugins/sandboxed/), covers the other kind.

> [!WARNING]
> A full-access plugin is trusted code. It runs as you, can read every session including private ones, and can read any file you can. Conduit asks before it runs one and asks again whenever its files change. Read `main.js` before you approve a plugin you did not write.

## Your first plugin

Three steps: make a folder, add two files, turn it on.

1. Open Conduit's plugins folder. Settings, Plugins has an **Open plugins folder** button, or go there yourself:

| Platform | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/ConduitTauri/plugins/` |
| Linux | `~/.local/share/ConduitTauri/plugins/` |
| Windows | `%APPDATA%\ConduitTauri\plugins\` |

2. Make a folder named `hello` and put `manifest.json` in it:

```json title="hello/manifest.json"
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "description": "Adds a page, a sidebar row and a command.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

3. Add `main.js` beside it:

```js title="hello/main.js"
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

function HelloPage() {
  const [count, setCount] = React.useState(0);
  return h("div", { className: "hello-page" },
    h("h1", null, "Hello from a plugin"),
    h("button", { onClick: () => setCount(count + 1) }, "Clicked " + count + " times"));
}

module.exports = class Hello extends Plugin {
  onload() {
    this.addPage({ id: "home", title: "Hello", component: HelloPage });
    this.addSidebarItem({ id: "home", label: "Hello", page: "home" });
    this.addCommand({
      id: "greet",
      label: "Hello: greet",
      hotkey: "Mod+Shift+H",
      run: () => this.app.toast("Hello from a plugin"),
    });
  }
};
```

4. In Conduit open Settings, Plugins and press **Rescan**. The plugin is listed with a **Full access** badge, switched off.
5. Switch it on. Read the dialog and press **Turn on**.

A **Hello** row appears in the sidebar under Docs, and **Hello: greet** is in the command palette.

> [!TIP]
> While you write a plugin, turn on **Developer mode** on its row. It then reloads by itself each time you save, instead of stopping and asking for approval again. [Approval and testing](https://conduitproject.com/docs/plugins/approval/) has the whole loop.

## Ask an agent to write one

Claude sessions started by Conduit carry a manual for writing plugins, so you can ask for one in plain words:

```text
Write me a Conduit plugin that adds a right-column tab showing `git status` for the open project.
```

The agent writes the folder and tells you where it is. It cannot turn the plugin on: approval is yours.

An agent outside Conduit can work from these pages instead. Every page has a Markdown copy, and the whole guide is one file at [/docs/plugins-all.md](https://conduitproject.com/docs/plugins-all.md).

## How approval works

> Figure: Nothing a plugin ships runs before the person approves it, and nothing edited afterwards runs before they approve again. The life of a plugin, left to right. You write the folder. Conduit lists it in Settings, Plugins, switched off. The person switches it on. Conduit shows the approval dialog. The person presses Turn on and the plugin runs. From then on, an edit to manifest.json, main.js, styles.css, a declared skill or a listed file stops the plugin and sends it back to the approval dialog. With Developer mode on for that plugin, the edit reloads it instead.

Approval is pinned to the plugin's files. Conduit hashes `manifest.json`, `main.js`, `styles.css`, every declared skill and every file listed under `files`, and remembers the hash you approved. If any of them changes, the plugin stops.

## The guide

| Page | Read it when |
| --- | --- |
| [Anatomy](https://conduitproject.com/docs/plugins/anatomy/) | You want the folder, the manifest, the `Plugin` class, events and saved data. |
| [Extend the app](https://conduitproject.com/docs/plugins/ui/) | You are adding a page, tab, menu entry, command or theme. |
| [Use the computer](https://conduitproject.com/docs/plugins/computer/) | You need files, programs, the network or secrets. |
| [Equip agents](https://conduitproject.com/docs/plugins/agents/) | You want your coding agents to gain a skill, a server or a tool. |
| [Background programs](https://conduitproject.com/docs/plugins/services/) | Your plugin needs a program that keeps running. |
| [Approval and testing](https://conduitproject.com/docs/plugins/approval/) | You are iterating, debugging, or want the trust model. |
| [Distribute](https://conduitproject.com/docs/plugins/distribute/) | You want others to install your plugin from Git. |
| [Recipes](https://conduitproject.com/docs/plugins/recipes/) | You want a complete plugin to start from. |
| [API reference](https://conduitproject.com/docs/plugins/reference/) | You need a signature, a limit or the type declarations. |
| [Sandboxed plugins](https://conduitproject.com/docs/plugins/sandboxed/) | You want the restricted kind, which gets only the permissions you grant. |

## Examples in the repository

Six working plugins live in [`examples/plugins`](https://github.com/arlofyi/conduit/tree/main/examples/plugins). Copy one into your plugins folder to try it.

| Example | Shows |
| --- | --- |
| `hello-app` | The smallest full-access plugin: one command and saved data. |
| `hello-views` | One of every kind of UI, plus a component that throws on purpose. |
| `hello-native` | Files and a program, and the one folder a plugin may not write. |
| `hello-agents` | A skill and a tool for coding agents. |
| `hello-service` | A background program and the line protocol to talk to it. |
| `session-logger` | A sandboxed plugin: session events and a notification. |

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
| `runtime` | yes | `"app"`. Without it the folder is a [sandboxed plugin](https://conduitproject.com/docs/plugins/sandboxed/). |
| `apiVersion` | yes | `1`. |
| `main` | no | The code file. Use `main.js`. |
| `author` | no | Free text. |
| `description` | no | One line. Say what the plugin does, and what any program it ships does. |
| `files` | no | Extra files the approval covers. See [Background programs](https://conduitproject.com/docs/plugins/services/). |
| `service` | no | One background program. See [Background programs](https://conduitproject.com/docs/plugins/services/). |
| `contributes.skills` | no | Skills for coding agents. See [Equip agents](https://conduitproject.com/docs/plugins/agents/). |
| `contributes.mcpServers` | no | MCP servers for coding agents. See [Equip agents](https://conduitproject.com/docs/plugins/agents/). |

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

Anything else throws `Cannot require "<name>" in a Conduit plugin`. That includes `fs`, `child_process` and every npm package. For files and programs use `this.app.fs` and `this.app.exec` from [Use the computer](https://conduitproject.com/docs/plugins/computer/). To use a library, bundle it into `main.js` yourself, but never bundle React.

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

---

# Extend the app

> Figure: Where each method puts its addition. A sketch of the Conduit window with eight numbered places a plugin can add to. 1, a sidebar row under Now, Work and Docs (addSidebarItem). 2, a full page in the centre (addPage). 3, a tab in the right column, in the top strip beside Files, Changes and History or the bottom strip beside Terminals, Session and Activity (addRightTab). 4, a page in Settings, listed after Plugins (addSettingsPage). 5, a small item above the sidebar's footer (addStatusItem). 6, an entry in the right-click menu of a session, a project or a file (addContextMenuItem). 7, a command in the palette (addCommand). 8, a theme in the theme switcher at the bottom of the sidebar (addTheme).

## How every add method behaves

- **Call them in `onload`.** Each is undone for you when the plugin stops.
- **Ids are local.** Conduit prefixes them with the plugin id, so `home` in two plugins never collides.
- **Arguments are checked at once.** A missing `label`, a `component` that is not a function, or an unknown `zone` throws a `TypeError` naming the method and the field, for example `addPage: component must be a function`. That fails `onload`, and the plugin's row shows why.
- **A component that throws hides itself.** Its slot empties and the failure is reported once. The rest of the app keeps running.

## A page

Availability: Every window · Stable

`addPage` adds a full page in the centre of the window. `openPage` opens it.

```js
const h = require("react").createElement;

function NotesPage() {
  return h("div", { className: "my-notes-page" }, "Notes");
}

this.addPage({ id: "home", title: "My notes", component: NotesPage });
this.addCommand({ id: "open", label: "My notes: open", run: () => this.openPage("home") });
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Appears in the page's address. Letters, digits, `.`, `_` or `-`, starting with a letter or digit. |
| `title` | string | The page's title. |
| `component` | React component | Takes no props. |

If the plugin is turned off while its page shows, the page says "This page's plugin is not running." with a way back.

## A sidebar row

Availability: Every window · Stable

`addSidebarItem` adds a row under Now, Work and Docs. Give exactly one of `page` or `run`.

```js
this.addSidebarItem({ id: "home", label: "My notes", page: "home" });
this.addSidebarItem({ id: "ping", label: "Ping", run: () => this.app.toast("pong") });
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `label` | string | The row's text. |
| `page` | string | The id of one of your pages. The row is highlighted while that page shows. |
| `run` | function | Called on click, instead of opening a page. |
| `icon` | React node | Optional. |
| `order` | number | Optional. |

## A tab in the right column

Availability: Every window · Stable

`addRightTab` adds a tab beside Files, Changes and History (`zone: "top"`) or beside Terminals, Session and Activity (`zone: "bottom"`).

```js
function NotesTab(props) {
  return h("div", { className: "my-notes-tab" },
    props.dir ? "Session folder: " + props.dir : "No session selected");
}

this.addRightTab({ id: "tab", label: "Notes", zone: "top", component: NotesTab });
```

The component receives what the column is looking at:

| Prop | Type | Meaning |
| --- | --- | --- |
| `projectId` | string | The open project. |
| `sessionId` | string or null | The active session. |
| `dir` | string or null | That session's folder. It follows a worktree the agent enters. |

> [!TIP]
> `dir` is the folder to run `git` or read files in. Pass it as `cwd` to `this.app.exec`. The [Git status recipe](https://conduitproject.com/docs/plugins/recipes/) does exactly that.

## A Settings page

Availability: Every window · Stable

`addSettingsPage` adds a page to Settings, listed after Plugins. Settings search matches its `label` and `keywords`.

```js
function Prefs() {
  return h("div", { className: "my-notes-settings" }, "Settings for My notes");
}

this.addSettingsPage({ id: "prefs", label: "My notes", keywords: "notes journal", component: Prefs });
```

## A status item

Availability: Every window · Stable

`addStatusItem` adds a small component above the sidebar's footer. Keep it to a word or a number.

```js
const Count = () => h("span", { className: "my-notes-status" }, "3 notes");
this.addStatusItem({ id: "count", component: Count });
```

## A right-click menu entry

Availability: Every window · Stable

`addContextMenuItem` adds an entry to the menu of a session, a project, or a file in the Files tree.

```js
this.addContextMenuItem({
  id: "open-note",
  target: "file",
  label: "Open as note",
  when: (t) => t.kind === "file" && t.path.endsWith(".md"),
  run: (t) => { if (t.kind === "file") this.app.toast(t.path); },
});
```

`run` and the optional `when` receive the thing that was clicked:

| `target` | They receive |
| --- | --- |
| `"session"` | `{ kind: "session", projectId, sessionId }` |
| `"project"` | `{ kind: "project", projectId }` |
| `"file"` | `{ kind: "file", projectId, rootDir, path, isDir }` |

A `when` that returns anything but `true`, or throws, hides the entry. Set `danger: true` to style an entry as destructive.

## A command

Availability: Every window · Stable

`addCommand` adds a command palette entry.

```js
this.addCommand({
  id: "new",
  label: "My notes: new note",
  section: "My notes",
  hotkey: "Mod+Shift+N",
  run: () => this.openPage("home"),
});
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `label` | string | What the palette shows. Prefix it with the plugin's name so people can find it. |
| `section` | string | Optional. Groups your commands in the palette. |
| `hotkey` | string | Optional. Must include `Mod` (Cmd on macOS, Ctrl elsewhere) or `Alt`. |
| `run` | function | |

> [!WARNING]
> A hotkey without `Mod` or `Alt` is ignored, and the command is listed without one. Nothing tells you. A bare key would be taken from every terminal and text field, so Conduit refuses it.

## A theme

Availability: Every window · Stable

`addTheme` adds a theme to the theme switcher, the half-filled circle at the bottom of the sidebar. A plugin theme is a built-in theme with some CSS variables replaced.

```js
this.addTheme({ id: "red", label: "Red", appearance: "dark", cssVars: { "--accent": "#ff5555" } });
this.addTheme({
  id: "paper",
  label: "Paper",
  appearance: "light",
  base: "warm-light",
  cssVars: { "--panel-bg": "#fbf8f1" },
});
```

| Field | Type | Notes |
| --- | --- | --- |
| `appearance` | `"dark"` or `"light"` | Required. |
| `base` | `"warm-near-black"`, `"warm-dim"` or `"warm-light"` | Optional. Defaults to `warm-near-black` for dark and `warm-light` for light. |
| `cssVars` | object | Variables to replace, such as `--accent`, `--panel-bg`, `--sidebar-bg`, `--term-bg`, `--term-fg`. |

A variable the base does not define is dropped, so only override real ones. If the plugin stops while its theme is chosen, Conduit shows its default theme and returns to yours when the plugin runs again.

## Styling your components

`styles.css` is loaded while the plugin runs and removed when it stops. It shares the page with the app, so three rules keep it from breaking anything:

```css title="styles.css"
/* 1. Every class starts with the plugin id. */
.my-notes-page { padding: 24px; color: var(--text); }

/* 2. Use the app's variables, so the plugin follows the theme. */
.my-notes-page button {
  background: var(--panel-bg);
  border: 1px solid var(--accent);
}

/* 3. Never: .hidden, .visible, a bare element, or an app class. */
```

> [!CAUTION]
> Do not define `.hidden` or `.visible`, and do not restyle anything under `.term-stack`. Conduit keeps every terminal mounted and shows or hides it with those classes. A rule for them breaks every terminal, and moving a terminal's element kills the agent running in it. Draw only inside your own components.

## Going to another page

Use `this.openPage(id)` for your own pages. `this.app.navigate` and `this.app.router` can reach Conduit's other pages, but they are unstable and may change in any release.

---

# Use the computer

`this.app` reaches the computer Conduit runs on. Every call on this page returns a promise.

## Before you call anything

Call these with `await` inside `try` and `catch`. A refusal arrives as a plain string that says what went wrong. A bad argument arrives as a `TypeError`. One helper shows either:

```js
function message(e) {
  return String((e && e.message) || e);
}

try {
  await this.app.fs.writeText("~/notes/today.md", text);
} catch (e) {
  this.app.toast(message(e), "error");
}
```

> [!IMPORTANT]
> Every call here is refused while the plugin is off, while its files differ from what the person approved (unless Developer mode is on for it), and in a launch without plugins. Conduit checks on each call, in Rust, not once at start.

## Paths

A path is absolute (`/Users/me/notes.md`, `C:\Users\me\notes.md`) or starts with `~/` for the home folder. A relative path is refused, and so is `~other/x`.

`this.app.paths()` gives three folders to build paths from:

```js
const p = await this.app.paths();
// p.plugin  the plugin's own folder
// p.home    the person's home folder
// p.temp    the temp folder
const file = p.plugin + "/cache.json"; // on Windows paths use "\\"
```

## Files

Availability: macOS · Linux · Windows

```js
const p = await this.app.paths();

const text = await this.app.fs.readText("~/notes/today.md");
const bytes = await this.app.fs.readBytes(p.plugin + "/icon.png"); // a Uint8Array

await this.app.fs.mkdir(p.plugin + "/out");                        // creates missing parents
await this.app.fs.writeText(p.plugin + "/out/today.txt", text);
await this.app.fs.writeBytes(p.plugin + "/out/icon.png", bytes);

const entries = await this.app.fs.list("~/notes");       // [{ name, isDir, isFile, isSymlink }], sorted by name
const info = await this.app.fs.stat("~/notes/today.md"); // { isDir, isFile, isSymlink, size, modifiedMs } or null

await this.app.fs.remove(p.plugin + "/out", { recursive: true });
```

| Call | Behaviour worth knowing |
| --- | --- |
| `fs.readText` | Needs UTF-8 text. Anything else is an error that says to use `fs.readBytes`. |
| `fs.readText`, `fs.readBytes` | Read only a regular file. A folder, a pipe or a device is refused. |
| `fs.writeText`, `fs.writeBytes` | Replace the whole file at once and keep an existing file's permissions. The folder must exist. A read-only file is refused. |
| `fs.list`, `fs.stat` | Report a link as a link and do not follow it. `fs.stat` answers `null` when nothing is there. |
| `fs.mkdir` | Creates missing parents. |
| `fs.remove` | Takes a file, a link (never what it points at) or an empty folder. A folder with anything in it needs `{ recursive: true }`. |

A write to a symlinked file writes through the link: the file it points to gets the new contents and the link stays a link. A dotfiles-managed `~/.zshrc` keeps pointing at its repository.

### What is refused

| You try to | Conduit answers |
| --- | --- |
| Write, `mkdir` or `remove` inside Conduit's data folder, outside your own plugin folder | `Conduit's own data folder is off limits to plugins, apart from the plugin's own folder` |
| Write to a path containing `..` | Refused. |
| `remove` the home folder, a filesystem root, or a folder that contains Conduit's data folder | Refused. |
| Read or write more than 16 MiB | Refused. |

> [!CAUTION]
> Do not write your own `manifest.json`, `main.js`, `styles.css`, skills or listed `files`. Approval is pinned to them, so the plugin stops and asks the person again. Keep settings in `saveData`, and other files in a subfolder of the plugin's folder.

> [!NOTE]
> These guards prevent accidents. They are not a sandbox. A full-access plugin is trusted code, which is why approval exists. Conduit's data folder holds `state.json`, the approvals and tokens: do not read them either.

## Running a program to its end

Availability: macOS · Linux · Windows

`this.app.exec` runs a program and returns its output when it finishes.

```js
const r = await this.app.exec("git", ["status", "--short"], { cwd: "~/code/site", timeoutMs: 20000 });
if (r.code !== 0) this.app.toast(r.stderr || "git failed", "error");

const sorted = await this.app.exec("sort", [], { stdin: "b\na\n" });
```

The result:

| Field | Meaning |
| --- | --- |
| `code` | The exit code. `null` when the program was killed. On Windows a killed program reports a number, so check `timedOut` there. |
| `stdout`, `stderr` | The output, as text. |
| `timedOut` | True when the time ran out and the program was killed. |
| `truncated` | True when output passed 4 MiB per stream and the rest was dropped. |

The options:

| Option | Meaning |
| --- | --- |
| `cwd` | Working directory. Defaults to the plugin's own folder. It must exist. |
| `env` | Extra environment variables. Setting `PATH` here replaces it. |
| `stdin` | Text written to the program's input, then closed. |
| `timeoutMs` | Default 60000, at most 600000. |

> [!WARNING]
> **There is no shell.** `command` is a program and `args` its arguments, passed exactly as given. Pipes, globs, `~`, `$VAR`, `&&` and redirects mean nothing. To use them, run a shell yourself, and put nothing you did not choose inside the `-c` string:
>
> `this.app.exec("/bin/sh", ["-c", "ls *.md | wc -l"], { cwd: "~/notes" })`
>
> On Windows a built-in such as `echo` or `dir` needs `this.app.exec("cmd", ["/C", "dir"])`.

A program named without a folder is found on the person's login-shell `PATH`, so `git`, `node` or `brew` work as they do in their terminal.

## Running a program you stream

Availability: macOS · Linux · Windows

`this.app.spawn` starts a program and hands you its output while it runs.

```js
const proc = await this.app.spawn("tail", ["-f", "/var/log/system.log"]);
proc.onStdout((chunk) => this.app.log(chunk));
proc.onStderr((chunk) => this.app.log("err: " + chunk));
proc.onExit((code) => this.app.log("ended with " + code)); // null when it was killed
this.register(() => proc.kill());
```

To feed a program and read its answer:

```js
const jq = await this.app.spawn("jq", [".name"]);
jq.onStdout((out) => this.app.toast(out.trim()));
await jq.write('{"name": "Conduit"}');
await jq.end(); // closes its input; a filter such as jq or cat finishes only then
```

| Member | Behaviour |
| --- | --- |
| `onStdout`, `onStderr` | Output may arrive before you attach. The first handler gets everything held so far, in order. A second handler gets only later chunks. |
| `onExit` | Called once, after all output, and at once if the program already ended. `null` means killed. |
| `write(text)` | Sends text to the program's input. An error after `end()`. |
| `end()` | Closes the program's input. |
| `kill()` | Ends the program and everything it started. Does nothing if it already ended. |

`spawn` takes `cwd` and `env` only. `stdin` and `timeoutMs` are a `TypeError` there: write with `proc.write` and stop with `proc.kill`.

> [!IMPORTANT]
> **Programs stop with the plugin.** A program still running is killed when the plugin is turned off or removed, when the window that started it closes, and when Conduit quits. A program that a finished program left in the background (`sh -c "server &"`) is not tracked and keeps running, so do not do that. For a program that should outlive a window, use a [background program](https://conduitproject.com/docs/plugins/services/).

`exec` and `spawn` share one limit of 8 running programs per plugin. Past it both are refused until one ends.

## The network

Availability: macOS · Linux · Windows

`this.app.http.fetch` makes a request without the browser's rules: no CORS. It goes through curl.

```js
const token = await this.app.secrets.get("api-token");
const res = await this.app.http.fetch("https://api.example.com/items", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify({ name: "x" }),
  timeoutMs: 10000,
});
if (res.status !== 200) throw new Error("HTTP " + res.status);
const items = JSON.parse(res.body);
```

The answer is `{ status, headers, body, base64 }`. Header names are lower-case.

| Rule | Detail |
| --- | --- |
| Schemes | `http://` and `https://` only. |
| Status codes | A 404 or 500 is a normal answer. An error means no answer: no network, a timeout, a body over the limit. |
| Bodies | The `body` you send is a string. A response is text unless you ask for `responseType: "base64"`, which you need for anything binary. |
| Redirects | Followed, up to 5. An `https` request only follows `https` redirects. A POST redirected by 301, 302 or 303 arrives as a GET. |
| `HEAD` | Returns no body and cannot carry one. |
| Headers | A header with an empty value is refused. The person's `~/.curlrc` is ignored. |

> [!WARNING]
> On a redirect to another host, only `Authorization` and `Cookie` are dropped. Every other header you set is sent to the new host too. So a credential belongs in `Authorization`, never in a header of your own such as `X-Api-Key`.

## Secrets

Availability: macOS only · An error on Windows and Linux for now

```js
await this.app.secrets.set("api-token", token);
const saved = await this.app.secrets.get("api-token"); // null when there is none
await this.app.secrets.delete("api-token");
```

Secrets are kept in the macOS Keychain, filed under the plugin's id. Each plugin sees only its own.

- A name is letters, digits, `.`, `_` or `-`, at most 64 characters.
- An empty value is refused: delete the secret instead.
- A value holds about 1.9 KiB.
- On Windows and Linux every secrets call is an error for now. Say so in the plugin and offer another way, or none.

> [!CAUTION]
> Never put a token in a command line, a URL or a file. A command line is visible to every program on the computer, and a URL ends up in logs. Keep it in `this.app.secrets`, send it in an `Authorization` header, and never log it.

## Limits

| What | Limit |
| --- | --- |
| File read or write | 16 MiB |
| `exec` output | 4 MiB per stream |
| Program timeout | 60 s by default, 600 s at most |
| Running programs | 8 per plugin, `exec` and `spawn` together |
| HTTP body, request or response | 16 MiB |
| HTTP timeout | 30 s by default, 300 s at most |
| Redirects followed | 5 |
| Secret value | About 1.9 KiB |

## What has not been run

The Windows and Linux halves of this code are compiled and linted by Conduit's CI but were written on macOS. If a call misbehaves there, [report it](https://github.com/arlofyi/conduit/issues).

---

# Equip agents

A full-access plugin can equip the coding agents in the person's sessions in three ways. The approval dialog lists what you give them.

| | Skill | MCP server | Tool |
| --- | --- | --- | --- |
| What it is | Instructions in a `SKILL.md` | A program or URL agents call | A function in your `main.js` |
| Declared in | `contributes.skills` | `contributes.mcpServers` | `this.addTool(...)` in `onload` |
| Runs | Nowhere: the agent reads it | As its own process, started by the agent's CLI | Inside your plugin, in the main window |
| Reaches a session | When the session starts | When the session starts | While the plugin runs |
| Claude sessions | yes | yes | yes |
| Private sessions | yes | no | no |
| Sessions with their own MCP list | yes | no | no |

> [!NOTE]
> Only Claude sessions get plugin skills. Skills and servers reach sessions started after the approval, not ones already running.

## Skills

A skill is a folder under `skills/` holding a `SKILL.md`. List the folder names in the manifest.

```json title="manifest.json"
{
  "id": "hello-agents",
  "name": "Hello agents",
  "version": "1.0.0",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1,
  "contributes": { "skills": ["hello"] }
}
```

```text title="skills/hello/SKILL.md"
---
name: hello
description: Greets people. Use when someone asks you to say hello through the Hello agents plugin.
---

# Hello

When asked to greet someone, call the `greet` tool of the Hello agents plugin with their
name and pass its answer on as it is.
```

- A skill name is lowercase letters, digits and `-`, up to 64 characters.
- `SKILL.md` starts with frontmatter holding `name` and `description`, then the instructions.
- A skill folder that is a symbolic link is refused.

> [!IMPORTANT]
> **Skills are part of what the person approves.** A skill is instructions an agent obeys, so Conduit pins it like code. Change a `SKILL.md` and the plugin stops and asks again. Sessions read a copy of the approved skills, never your live folder, so an edit reaches no session until it is approved.

## MCP servers

`contributes.mcpServers` maps a name to a server. A server is either a program (stdio) or a URL (http).

```json title="manifest.json"
{
  "files": ["server.js"],
  "contributes": {
    "mcpServers": {
      "api": { "command": "node", "args": ["${pluginDir}/server.js"], "env": { "MODE": "plain" } },
      "docs": { "url": "https://example.com/mcp" }
    }
  }
}
```

| Rule | Detail |
| --- | --- |
| Server name | Lowercase letters, digits and `-`, up to 32 characters. |
| `command` | A program name on the person's `PATH`, or `${pluginDir}/<a file listed in "files">`. An absolute or relative path is refused. |
| `${pluginDir}` | Names the approved copy of a listed file. It may appear only at the start of a value, followed by `/` and a listed file. `${pluginDir}` alone is refused. It is not replaced in a `url`. |
| `env` | May not set `PATH`. |
| What agents see | `plugin-<id with every . as _>_<name>`. For plugin `hello-agents`, server `api`: `plugin-hello-agents_api`. At most 40 characters. |

> [!WARNING]
> **A server script must be listed in `files`.** Name it as `${pluginDir}/<file>`, or the manifest is refused. The agent's CLI then launches the approved copy every time it starts the server. Only listed files are copied, so a script that loads a sibling with `require("./lib/x")` needs that sibling listed too.

The server gets two environment variables:

| Variable | Holds |
| --- | --- |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies. Set when you list files. |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder. Data read from here is not covered by the approval. |

A plugin whose id contains `..` offers no servers. [Background programs](https://conduitproject.com/docs/plugins/services/) has the full rules for `files` and `${pluginDir}`.

## Tools

`addTool` gives agents a function that runs inside your plugin. Call it in `onload`.

```js title="main.js"
const { Plugin } = require("conduit");

module.exports = class HelloAgents extends Plugin {
  async onload() {
    this.addTool({
      name: "greet",
      description: "Greet a person by name.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      run: (args) => "Hello, " + String((args && args.name) || "there") + ", from a plugin",
    });
  }
};
```

| Field | Rule |
| --- | --- |
| `name` | A lowercase letter, then lowercase letters, digits or `_`. No `__`. At most 48 characters. |
| `description` | At most 2 KiB. No control characters other than newline and tab. |
| `inputSchema` | Optional JSON Schema with `type: "object"`. At most 16 KiB. |
| `run(args, ctx)` | `args` is what the agent sent. `ctx.sessionId` is the calling session. Return a string, or any value to have it sent as JSON. A thrown error becomes the tool's error text. |

Agents see the tool as `mcp__conduit-plugins__<id with . and - as _>__<tool>`. For plugin `hello-agents`, tool `greet`:

```text
mcp__conduit-plugins__hello_agents__greet
```

That whole name must fit in 64 characters, so a long plugin id leaves little room for the tool's name. `addTool` checks every rule, so a bad definition fails in `onload` rather than later.

### What a tool must not assume

- **Nobody is watching.** A tool can run at any time, from any session, while the person is elsewhere. No dialogs, no waiting on a click.
- **The main window must be open.** Tools are served by the main window: they work only while it is open and your plugin is running there.
- **`run` is a plain function.** It is not bound to `this`. Use an arrow function to reach the plugin.
- **A changed tool list is not pushed.** An agent that is already running sees a new tool only when it next lists its tools.

> [!TIP]
> A tool is how agents reach anything else your plugin has. To let agents use your [background program](https://conduitproject.com/docs/plugins/services/), register a tool whose `run` sends it a line and awaits the answer.

## Private sessions

A private session gets skills, but no plugin servers and no plugin tools. A tool the session may not use answers exactly as one that does not exist, so an agent cannot tell a refusal from a typo.

## Limits

| What | Limit |
| --- | --- |
| Skills per plugin | 32 |
| One `SKILL.md` | 256 KiB |
| MCP servers per plugin | 8 |
| Delivered server name (`plugin-<id>_<name>`) | 40 characters |
| Tools per plugin | 32 (`addTool` throws on the 33rd) |
| Tool name | 48 characters |
| Full tool name | 64 characters |
| Tool description | 2 KiB |
| Tool input schema | 16 KiB |
| Tool arguments | 256 KiB |
| Tool result | 256 KiB (a longer one is cut) |
| Time for a tool's handler | 110 s, then the call answers that the tool did not finish |
| Time for a tool to answer | 120 s, then the agent's call gives up |
| Waiting calls per session | 8 (more are refused) |
| Waiting calls overall | 64 |

## What has not been run

The protocol and the text Conduit hands to a session are tested. A live `claude` accepting these server and tool names, and loading a plugin's skills, has not been run end to end yet.

---

# Background programs

## Listing the files you ship

A plugin that ships a program lists it under `files` in the manifest. Listed files are part of what the person approves, exactly as `main.js` is.

```json
{ "files": ["service.sh", "lib/protocol.js"] }
```

| Rule | Detail |
| --- | --- |
| Path | Relative to the plugin folder, written with `/`. Each part uses only letters, digits, `.`, `_` and `-`. |
| Not allowed | A `.` or `..` part, a leading `/`, a part ending in `.`, or a symbolic link anywhere on the way. |
| Cannot be listed | `data.json`, `.conduit-source.json` and `manifest.json`. |
| Duplicates | A path listed twice is refused. Upper and lower case count as the same. |
| Editing one | Stops the plugin and asks for approval again. |

### What runs is the approved copy

When the person approves the plugin, Conduit copies every listed file, byte for byte as hashed, into its own data folder. `${pluginDir}/<a listed file>` in a `command`, `args` or `env` value names that copy, not the file in your live folder.

```text
<data folder>/plugin-agent/<id>/<hash>/files/service.sh     what runs
<data folder>/plugins/<id>/service.sh                       what you edit
```

So what runs is exactly what the person approved, even if the live folder is edited a moment later.

| You write | Result |
| --- | --- |
| `"command": "sh"` | Allowed: a program name found on the person's `PATH`. |
| `"command": "${pluginDir}/run.sh"` | Allowed, when `run.sh` is listed. |
| `"command": "/usr/local/bin/tool"` or `"./tool"` | Refused: it would run a file the approval does not cover. |
| `"args": ["--config", "${pluginDir}/config.json"]` | Allowed. |
| `"args": ["--config=${pluginDir}/config.json"]` | Refused: `${pluginDir}` must start the value. Write two values. |
| `"args": ["${pluginDir}"]` | Refused: `node ${pluginDir}` would run an unlisted `index.js`. |
| `"env": { "PATH": "..." }` | Refused. |

A program finds its files through two environment variables:

| Variable | Holds | Covered by approval |
| --- | --- | --- |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies. Set when you list files. | yes |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder. | no |

> [!WARNING]
> **Listing covers only what is listed.** It does not cover files a listed program reads or runs afterwards: its `node_modules`, data files in your live folder, another program it starts, or a literal absolute path typed into an argument. Bundle what you need into listed files, and keep data in `saveData`.

## A service

Availability: macOS · Linux · Windows built but never run

A plugin whose manifest has a `service` gets one program that Conduit keeps running for as long as the plugin is on and approved.

```json title="manifest.json"
{
  "id": "hello-service",
  "name": "Hello service",
  "version": "1.0.0",
  "description": "Keeps a small background program running and talks to it.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1,
  "files": ["service.sh"],
  "service": {
    "command": "sh",
    "args": ["${pluginDir}/service.sh"]
  }
}
```

```sh title="service.sh"
#!/bin/sh
# Answers each line X on its input with "echo:X". It exits when its input closes,
# which is how Conduit tells a service to go, and starts no other program.
echo ready
while IFS= read -r line; do
  printf 'echo:%s\n' "$line"
done
```

The approval dialog shows the command line and environment as written, so the person sees what will run.

> Figure: The approval dialog for a plugin with a skill and a service. Wording is Conduit's; the plugin is illustrative. The approval dialog. Its heading is "Turn on" followed by the plugin's name. It says: "This plugin runs with full access to Conduit and to this computer as you. It can read every session, including private ones, and any file you can. Only turn on code you trust." If the plugin gives agents anything it lists that, for example "1 skill: deploy". If it has a background program it shows the command line, for example sh ${pluginDir}/service.sh, and its environment. The two buttons are Cancel and Turn on.

## How a service runs

| Question | Answer |
| --- | --- |
| Which window owns it? | None. It runs while the plugin is on, approved and unchanged and Conduit is open. Closing a window does not stop it. Closing the last window quits Conduit, which does. |
| What does it run? | The approved copy of your listed files. |
| Working directory | The person's home folder, not the plugin folder. |
| `PATH` | The person's login-shell `PATH`. |
| Can agents call it? | No. It gets no token and no address of Conduit's, and it is not an MCP server. Register a tool with `addTool` whose handler talks to it. |
| When is the plugin checked? | Before every start, including a restart after a crash, and every 30 s while it runs. An edited plugin's service is stopped at the next check, and the edited program never starts. |
| How is it stopped? | SIGTERM, then SIGKILL after 3 s, to its whole process group. At quit, and on Windows, it is ended at once. |

Its environment is Conduit's own, minus `npm_config_prefix`, plus your `env` and these:

| Variable | Holds |
| --- | --- |
| `CONDUIT_PLUGIN_ID` | The plugin's id. |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies, when you list files. |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder. |
| `CONDUIT_PLUGIN_DATA` | The path of the plugin's `data.json`. |
| `CONDUIT_PARENT_PID` | Conduit's process id. |

## Restarts

> Figure: A service that keeps exiting is slowed down, then left alone. The five states of a plugin's background program. Off: the plugin is off, unapproved or changed. Starting: Conduit has checked the plugin again and is launching the program. Running: the program is up. When it exits, with any exit code, the state is backoff: Conduit waits 1 second, then 2, 4, 8 and so on up to 60 seconds, and starts it again. A run of 60 seconds or more resets the wait to 1 second. Five exits within 300 seconds make it failed, where it stays until the person turns the plugin off and on, approves it again, or presses Restart (or the plugin calls restart).

A service that exits, with any exit code, is started again after 1 s, then 2, 4, 8 and so on up to 60 s. A run of 60 s or more starts the delay over. Five exits within 300 s mark it `failed`. It then stays stopped until the person turns the plugin off and on, approves it again, or presses **Restart** on the Plugins page, or until your plugin calls `restart()`.

> [!CAUTION]
> **Write your service to exit when its standard input closes.** If Conduit crashes or is force-killed, it cannot stop your service at that moment. Conduit holds the only write end of the service's input, so that input closes when Conduit dies. A service that reads until end of input, like the example above, goes with it. You can also watch `CONDUIT_PARENT_PID`.
>
> On macOS and Linux a copy that survives a crash is ended the next time Conduit starts. On Windows nothing is recorded, so a survivor runs until it exits by itself.

## Talking to it

The protocol is lines of UTF-8 text, each ended by a newline. Conduit reads none of the content: what the lines mean is yours.

| Direction | How |
| --- | --- |
| Service to plugin | What it prints to standard output reaches `onMessage`, line by line. |
| Plugin to service | `send(line)` writes one line to its standard input. |
| Service log | What it prints to standard error. The last 64 KiB are shown under **Show log** on the Plugins page. |

```js title="main.js"
const { Plugin } = require("conduit");

module.exports = class HelloService extends Plugin {
  async onload() {
    this.registerEvent(this.app.service.onStatus((s) => {
      if (s.state === "failed" && this.app.window.isMain) this.app.toast("The service failed", "error");
    }));

    this.addCommand({
      id: "ping",
      label: "Hello service: ping",
      run: async () => {
        let timer;
        let off = () => {};
        const answer = new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("The service did not answer.")), 5000);
          off = this.app.service.onMessage((line) => { if (line.startsWith("echo:")) resolve(line); });
        });
        answer.catch(() => {}); // reported below, never left unobserved
        try {
          await this.app.service.send("ping");
          this.app.toast(await answer);
        } catch (e) {
          this.app.toast(String((e && e.message) || e), "error");
        } finally {
          clearTimeout(timer);
          off();
        }
      },
    });
  }
};
```

`this.app.service` has six members:

| Member | Behaviour |
| --- | --- |
| `status()` | Answers `{ state, pid, restarts, sinceMs, lastExit, droppedLines }`. `state` is `off`, `starting`, `running`, `backoff` or `failed`. `sinceMs` is when the state last changed, in milliseconds since the Unix epoch. |
| `recent()` | The most recent output lines Conduit holds. |
| `send(line)` | Writes one line. Refused when the service is not running, when the line holds a newline, or when it is over 1 MiB. |
| `restart()` | Restarts the service, including one marked `failed`. |
| `onMessage(cb)` | One call per output line. Returns the function that removes the listener. |
| `onStatus(cb)` | As `onMessage`, for status changes. |

> [!WARNING]
> **A line arrives once per window.** A plugin open in three windows receives each line three times. Do side effects, such as a toast, a file write or a reply, only where `this.app.window.isMain` is true.

Two more things to plan for:

- **Catch up with `recent()`.** Output is not queued for a window where the plugin is not running yet. Lines that arrive while the plugin restarts are not delivered to `onMessage`. Call `recent()` in `onload` to read what you missed.
- **Without a `service` in the manifest**, `status()` says `off` and `send` and `restart` reject.

## Developer mode

In Developer mode the service runs a copy made of your current files. When you edit a listed file it is restarted on a fresh copy within the 30 s re-check, or at once when you press **Rescan** on the Plugins page.

## Limits

| What | Limit |
| --- | --- |
| Files listed | 64 |
| One listed file | 4 MiB |
| Listed files together | 16 MiB |
| Services per plugin | 1 |
| One line | 1 MiB (longer is dropped and counted in `droppedLines`; `send` refuses it) |
| Lines delivered to windows | 200 per second (more are counted in `droppedLines` and still kept for `recent()`) |
| Lines kept for `recent()` | 200, and 256 KiB together |
| Log kept | 64 KiB of standard error |
| Restart delay | 1 s at first, 60 s at most |
| A run that resets the delay | 60 s |
| Exits before `failed` | 5, within 300 s |
| Time to stop before SIGKILL | 3 s |
| Re-check of the files | Every 30 s |

## Platforms

The example `service.sh` needs `sh`, so it works on macOS and Linux. Windows is built but has never run a service: write a service for it in a program that exists there, such as `node`.

---

# Approval and testing

## The trust model

A full-access plugin runs as part of Conduit, with full access to Conduit and to the computer as the person. So one rule holds everything else up: **only the person decides to run it.**

> Figure: Written, listed, switched on, approved, running. An edit sends it back. The life of a plugin, left to right. You write the folder. Conduit lists it in Settings, Plugins, switched off. The person switches it on. Conduit shows the approval dialog. The person presses Turn on and the plugin runs. From then on, an edit to manifest.json, main.js, styles.css, a declared skill or a listed file stops the plugin and sends it back to the approval dialog. With Developer mode on for that plugin, the edit reloads it instead.

What the approval covers:

| Covered | Not covered |
| --- | --- |
| `manifest.json` | `data.json` |
| `main.js` | `.conduit-source.json` |
| `styles.css` | Files you do not list |
| Every `SKILL.md` you declare | What a listed program reads at run time |
| Every file under `files` | |

Change anything in the left column and the plugin stops. Its row then reads "This plugin's files changed since you approved it. It is not running." with a **Review and approve** button.

> [!NOTE]
> The check is done by Conduit's Rust side, every time it matters: at start, on each call that reaches the computer, before each service start. Your plugin's own code is never asked whether it is approved.

## If you are an agent

You write the folder. The person turns it on.

- Tell the person the plugin's name and where the folder is, and ask them to read `main.js` and turn it on in Settings, Plugins.
- Never try to approve it, switch it on, or turn on Developer mode yourself.
- Never edit Conduit's own files, such as `state.json` or anything else in the data directory outside the plugin's folder, to change what is approved.

## The development loop

1. Write the folder, then open Settings, Plugins and press **Rescan**. The plugin is listed as **Full access** and switched off.
2. Switch it on and approve it in the dialog.
3. Turn on **Developer mode** on its row. The plugin now reloads by itself each time a file changes, and skips the changed-files check.
4. Edit, save, look. Repeat.
5. When you are done, turn Developer mode off. The plugin asks for one last approval of the files as they now are.

> Figure: The three states you meet while developing: running in Developer mode, changed and waiting, and failed to start. Three rows of the Plugins page in Settings, showing the three states you meet while developing. First, a running plugin: its name with the badges "Full access" and "Developer", the line "v1.0.0 — enabled", what it gives agents, the service line "Service: running" with Restart and Show log buttons, the Developer mode switch with the text "Reloads when its files change and skips the changed-files check.", and on the right the on/off switch and Remove. Second, a plugin whose files changed: "This plugin's files changed since you approved it. It is not running." with a Review and approve button. Third, a plugin that failed to start: "Could not start:" followed by the error.

> [!WARNING]
> Developer mode is a deliberate bypass: edited code runs without a new approval, and sessions get a copy of your live skills. A **Developer** badge marks the plugin while it is on. Leave it off for plugins you are not working on.

## When it will not start

If `onload` throws or takes more than 10 s, everything it registered is undone and the row says `Could not start:` followed by the error.

| The row or console says | Cause | Fix |
| --- | --- | --- |
| The plugin is not listed at all | The `id` breaks the naming rule, or the folder name differs from the `id`. | Lowercase letters, digits, `.` and `-`. Rename the folder to match. |
| `main.js must export a class that extends Plugin` | `module.exports` is missing, or is not a `Plugin` subclass. | `module.exports = class X extends Plugin { ... }` |
| `Cannot require "fs" in a Conduit plugin` | `require` of a module outside the allowed list. | Use `this.app.fs`, `this.app.exec`, or bundle the library into `main.js`. |
| `addPage: component must be a function` | An argument of the wrong shape. The message names the method and the field. | Fix that field. |
| `addSidebarItem needs exactly one of page or run` | Both given, or neither. | Give one. |
| `addTool: the name "..." is too long` | The full tool name passes 64 characters. | Shorten the tool name or the plugin id. |
| The command has no hotkey | The hotkey lacks `Mod` or `Alt`, so it was ignored. | Use `Mod+Shift+N` or similar. |
| A component's slot is empty | The component threw while rendering. | Read the error in the window's console. |
| `the plugin's files changed since you approved it` | A call to the computer from a plugin edited after approval. | Approve again, or use Developer mode. |

A component that throws only empties its own slot. `examples/plugins/hello-views` ships one that throws on purpose, beside one that works, to show it.

## Checking it by hand

A short list to run before you hand a plugin to someone:

- Turn it off. Everything it added is gone, and no program it started is still running.
- Turn it on in a second window. Nothing happens twice that should happen once.
- Stop a session and start one. Event listeners still fire.
- Switch theme. Your components follow it.
- Quit and reopen Conduit. Saved data is back.

## Safe mode

If a plugin breaks the app, start Conduit with no plugins:

- Press **Restart without plugins** on the Plugins page, or
- start Conduit with the environment variable `CONDUIT_SAFE_MODE=1`.

The Plugins page then says "Plugins are off for this launch." Nothing can be approved in that launch, and every call that reaches the computer is refused.

A plugin that crashed Conduit while starting is turned off at the next launch, and the Plugins page names it.

## What approval does not protect against

Approval catches an edit to the plugin folder, by an agent or by accident. It is recorded in Conduit's own data directory, so a hostile program already running as you, which can rewrite that directory while Conduit is closed, is outside what it can stop. Agents in your sessions run as you too. The plugins folder is writable by them, which is exactly why approval is pinned to a hash rather than to a switch.

---

# Distribute a plugin

People install a plugin from a repository with Settings, Plugins, **Install from Git…**. They type an address and may name a branch or tag.

## Lay out the repository

```text
my-notes/                 the repository root
  manifest.json           must be here, at the root
  main.js                 built and committed as it runs
  styles.css
  skills/notes/SKILL.md
  README.md               say what the plugin does and what it reaches
```

| Requirement | Detail |
| --- | --- |
| Public, over `https://` | No `ssh`, `git://` or `file://`. No user name, password or token in the address. A repository that needs a sign-in cannot be installed. |
| `manifest.json` at the root | With your files built and committed as they run. |
| No build on install | Conduit runs no `npm install` and no build. Commit the output. |
| No symbolic links | Anywhere in the repository. |
| A new id | The plugin's `id` must not belong to a plugin already installed. Install never replaces a plugin. |

> [!TIP]
> If you write in TypeScript or JSX, commit the compiled `main.js` on the branch people install from. A release branch or tag that holds only built files works well: people type its name in the dialog.

## What install does

1. Downloads the repository with the system's `git`, into a staging folder.
2. Checks it: the limits below, no symbolic link, a valid `manifest.json` at the root, an id not already installed.
3. Puts it in the plugins folder and removes its `.git` folder.
4. Records the address, the branch and the commit in `.conduit-source.json`.

> [!IMPORTANT]
> **Install runs nothing of yours.** The plugin arrives switched off and unapproved. The person turns it on through the usual approval dialog, after which it runs for the first time.

## What update does

A plugin installed this way has an **Update** button on its row. It downloads the same address again.

| If | Then |
| --- | --- |
| The download or a check fails | Nothing changes. The plugin stays as it was, on if it was on. |
| The new files are about to replace the old | The plugin is turned off and Developer mode is cleared. `data.json` is kept. |
| Replacing fails after that point | The old files are put back and the plugin stays off. The error ends with `The plugin was turned off; turn it on again to keep using the old version.` |
| Replacing succeeds | The person switches it on and approves the new files. Nothing of the new version runs before that. |

## Addresses that are refused

Only this computer's own addresses are refused, with `That address is this computer.`:

- `localhost` and names ending `.localhost`
- `127.x`, `0.0.0.0`, `::1` and `::`

Odd numeric spellings of an address, such as `127.1`, `2130706433` or `0x7f.1`, are refused with `Write a numeric host as four numbers, like 192.0.2.1.`

The check reads the address as typed. A redirect, or a name whose DNS points at this computer, is not caught. Addresses on the local network, such as `10.x` and `192.168.x`, are not refused.

## Limits

| What | Limit |
| --- | --- |
| Address length | 2,048 characters |
| Download time | 120 s |
| Files and folders in the repository | 5,000 |
| Repository size | 64 MiB |

## Good manners for a published plugin

- **Say what it reaches** in the `description` and the README: which folders, which hosts, which programs. The person approving it reads that line first.
- **Keep `main.js` readable.** People are asked to read it before they approve. A minified bundle asks them to trust you blind.
- **Bump `version`** on each change, so people can tell what they are approving.
- **Set `minAppVersion`** to the oldest Conduit you tested on.
- **There is no agent tool for installing a plugin.** Installing is the person's act, so do not write instructions that ask an agent to do it.

---

# Recipes

Each recipe is a whole plugin: a `manifest.json` and a `main.js`. Make a folder named after the `id`, put both files in it, then turn it on in Settings, Plugins.

| Recipe | Uses |
| --- | --- |
| [Notify when a session finishes](#notify-when-a-session-finishes) | Events, notifications, `isMain` |
| [A page that remembers](#a-page-that-remembers) | A page, a sidebar row, a command, saved data, `styles.css` |
| [A Git status tab](#a-git-status-tab) | A right-column tab, `exec`, the session folder |
| [Tools for your agents](#tools-for-your-agents) | `addTool`, saved data |
| [A status item from a web API](#a-status-item-from-a-web-api) | A status item, a Settings page, `http.fetch`, `secrets` |

> [!NOTE]
> These recipes were checked against Conduit's type declarations. They have not each been run in the app. If one misbehaves, [open an issue](https://github.com/arlofyi/conduit/issues).

## Notify when a session finishes

A system notification when any session finishes its turn or starts waiting for you.

```json title="turn-bell/manifest.json"
{
  "id": "turn-bell",
  "name": "Turn bell",
  "version": "1.0.0",
  "description": "Notifies when a session finishes or needs you. Reads session names and statuses only.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

```js title="turn-bell/main.js"
const { Plugin } = require("conduit");

module.exports = class TurnBell extends Plugin {
  onload() {
    // A plugin starts in every window. Notify from the main one only.
    if (!this.app.window.isMain) return;

    const titles = new Map();
    this.registerEvent(this.app.events.on("session.start", (p) => {
      if (p.title) titles.set(p.id, p.title);
    }));
    this.registerEvent(this.app.events.on("session.rename", (p) => titles.set(p.id, p.title)));

    this.registerEvent(this.app.events.on("session.status", (p) => {
      const name = titles.get(p.id) || "A session";
      if (p.status === "done") this.app.notify(name + " finished");
      if (p.status === "needsInput") this.app.notify(name + " needs you");
    }));
  }
};
```

What to notice:

- `registerEvent` removes each listener when the plugin stops, so there is no `onunload`.
- Names are learned from `session.start` and `session.rename`, so a session that existed before the plugin started is called "A session" until it is renamed.

## A page that remembers

A scratchpad page with a sidebar row. The text is kept in the plugin's `data.json`.

```json title="scratchpad/manifest.json"
{
  "id": "scratchpad",
  "name": "Scratchpad",
  "version": "1.0.0",
  "description": "A page for notes, saved in the plugin's own data.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

```js title="scratchpad/main.js"
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

module.exports = class Scratchpad extends Plugin {
  onload() {
    const plugin = this;

    function Page() {
      const [text, setText] = React.useState("");
      const [saved, setSaved] = React.useState(true);

      React.useEffect(() => {
        let alive = true;
        plugin.loadData().then((d) => {
          if (alive && d && typeof d.text === "string") setText(d.text);
        });
        return () => { alive = false; };
      }, []);

      const save = async () => {
        await plugin.saveData({ text });
        setSaved(true);
      };

      return h("div", { className: "scratchpad-page" },
        h("textarea", {
          className: "scratchpad-text",
          value: text,
          onChange: (e) => { setText(e.target.value); setSaved(false); },
        }),
        h("button", { className: "scratchpad-save", onClick: save, disabled: saved }, saved ? "Saved" : "Save"));
    }

    this.addPage({ id: "pad", title: "Scratchpad", component: Page });
    this.addSidebarItem({ id: "pad", label: "Scratchpad", page: "pad" });
    this.addCommand({ id: "open", label: "Scratchpad: open", hotkey: "Mod+Alt+S", run: () => this.openPage("pad") });
  }
};
```

```css title="scratchpad/styles.css"
.scratchpad-page { display: grid; gap: 12px; padding: 24px; height: 100%; grid-template-rows: 1fr auto; }
.scratchpad-text { resize: none; padding: 12px; font: inherit; color: inherit; background: var(--panel-bg); border: 1px solid var(--accent); border-radius: 8px; }
.scratchpad-save { justify-self: start; padding: 6px 14px; }
```

What to notice:

- The component is defined inside `onload`, so it can reach the plugin through `plugin`. A component gets no reference to the plugin any other way.
- Every class starts with `scratchpad-`, and the colours are the app's variables.

## A Git status tab

A tab beside Files, Changes and History that shows `git status` for the active session's folder.

```json title="git-tab/manifest.json"
{
  "id": "git-tab",
  "name": "Git tab",
  "version": "1.0.0",
  "description": "Shows git status for the active session. Runs git in that session's folder.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

```js title="git-tab/main.js"
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

module.exports = class GitTab extends Plugin {
  onload() {
    const app = this.app;

    function GitStatus(props) {
      const [out, setOut] = React.useState("");

      const refresh = React.useCallback(async () => {
        if (!props.dir) return setOut("No session selected.");
        try {
          const r = await app.exec("git", ["status", "--short", "--branch"], { cwd: props.dir, timeoutMs: 10000 });
          setOut(r.code === 0 ? r.stdout || "Clean." : r.stderr || "git failed");
        } catch (e) {
          setOut(String((e && e.message) || e));
        }
      }, [props.dir]);

      React.useEffect(() => { refresh(); }, [refresh]);

      return h("div", { className: "git-tab" },
        h("button", { className: "git-tab-refresh", onClick: refresh }, "Refresh"),
        h("pre", { className: "git-tab-out" }, out));
    }

    this.addRightTab({ id: "status", label: "Git", zone: "top", component: GitStatus });
  }
};
```

What to notice:

- `props.dir` is the session's folder and follows a worktree the agent enters, so the tab reruns `git` when it changes.
- `exec` takes the program and its arguments separately. There is no shell to quote for.
- The refusal path is handled: a rejected `exec` becomes text in the tab.

## Tools for your agents

Two tools that let the agents in your sessions keep notes for each other across sessions.

```json title="team-notes/manifest.json"
{
  "id": "team-notes",
  "name": "Team notes",
  "version": "1.0.0",
  "description": "Gives agents two tools to save and list short notes. Notes are kept in the plugin's own data.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

```js title="team-notes/main.js"
const { Plugin } = require("conduit");

module.exports = class TeamNotes extends Plugin {
  onload() {
    const read = async () => {
      const d = await this.loadData();
      return d && Array.isArray(d.notes) ? d.notes : [];
    };

    this.addTool({
      name: "notes_list",
      description: "List the notes saved for agents working on this computer.",
      run: async () => {
        const notes = await read();
        return notes.length ? notes.map((t, i) => (i + 1) + ". " + t).join("\n") : "No notes.";
      },
    });

    this.addTool({
      name: "notes_add",
      description: "Save one short note for later sessions. Do not save secrets.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "The note, at most 500 characters." } },
        required: ["text"],
      },
      run: async (args) => {
        const text = String((args && args.text) || "").trim();
        if (!text) throw new Error("text is required");
        const notes = await read();
        notes.push(text.slice(0, 500));
        await this.saveData({ notes });
        return "Saved note " + notes.length + ".";
      },
    });
  }
};
```

Agents see the tools as `mcp__conduit-plugins__team_notes__notes_list` and `mcp__conduit-plugins__team_notes__notes_add`.

What to notice:

- `run` is an arrow function, so `this` is the plugin. Conduit calls `run` as a plain function.
- The handler validates its own arguments. An agent can send anything.
- A thrown error becomes the tool's error text, which the agent reads.
- Private sessions cannot call these tools.

## A status item from a web API

A count above the sidebar's footer, read from a web API with a token the person enters in Settings. This one needs macOS, because secrets are kept in the Keychain.

```json title="open-issues/manifest.json"
{
  "id": "open-issues",
  "name": "Open issues",
  "version": "1.0.0",
  "description": "Shows how many open GitHub issues are assigned to you. Calls api.github.com with a token you enter, kept in the Keychain.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1
}
```

```js title="open-issues/main.js"
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

const URL = "https://api.github.com/search/issues?q=is:open+is:issue+assignee:@me";
const message = (e) => String((e && e.message) || e);

module.exports = class OpenIssues extends Plugin {
  onload() {
    const app = this.app;
    let count = null;
    const listeners = new Set();
    const set = (value) => { count = value; listeners.forEach((fn) => fn(value)); };

    const refresh = async () => {
      try {
        const token = await app.secrets.get("token");
        if (!token) return set(null);
        const res = await app.http.fetch(URL, {
          headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
        });
        set(res.status === 200 ? JSON.parse(res.body).total_count : null);
      } catch (e) {
        app.log("open-issues: " + message(e)); // never log the token
        set(null);
      }
    };

    function Status() {
      const [n, setN] = React.useState(count);
      React.useEffect(() => {
        listeners.add(setN);
        return () => { listeners.delete(setN); };
      }, []);
      return n === null ? null : h("span", { className: "open-issues-status" }, n + " issues");
    }

    function Settings() {
      const [value, setValue] = React.useState("");
      const save = async () => {
        try {
          if (value) await app.secrets.set("token", value);
          else await app.secrets.delete("token");
          setValue("");
          app.toast("Saved");
          refresh();
        } catch (e) {
          app.toast(message(e), "error");
        }
      };
      return h("div", { className: "open-issues-settings" },
        h("input", {
          type: "password",
          placeholder: "GitHub token",
          value,
          onChange: (e) => setValue(e.target.value),
        }),
        h("button", { onClick: save }, "Save"));
    }

    this.addStatusItem({ id: "count", component: Status });
    this.addSettingsPage({ id: "prefs", label: "Open issues", keywords: "github token issues", component: Settings });

    refresh();
    const timer = setInterval(refresh, 300000);
    this.register(() => clearInterval(timer));
  }
};
```

What to notice:

- The token goes into `secrets` and travels in `Authorization`, the one header Conduit drops on a redirect to another host. It is never in the URL, a file or a log.
- The description names the host the plugin calls. The person reads that before approving.
- `register` clears the timer when the plugin stops.
- Each window runs its own copy, so each polls by itself. For a costly call, poll only where `this.app.window.isMain` is true.

## More to copy

The repository's [`examples/plugins`](https://github.com/arlofyi/conduit/tree/main/examples/plugins) folder holds the plugins Conduit's own tests drive, including `hello-service` for a [background program](https://conduitproject.com/docs/plugins/services/).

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
