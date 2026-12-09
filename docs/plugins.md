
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
