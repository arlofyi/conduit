---
name: conduit-plugins
description: Write a plugin for Conduit, the desktop app this session runs in. Use when the person asks for a Conduit plugin, or asks to add a page, a sidebar row, a panel or tab, a Settings page, a menu item, a command or a theme to Conduit without changing Conduit itself.
---

# Writing a Conduit plugin

A Conduit plugin is a folder of plain JavaScript that Conduit loads into its own window.
It can add a page, a sidebar row, a tab in the right column, a Settings page, an item
above the sidebar's footer, entries in the session, project and file menus, palette
commands and a theme. It can also read and write files, run programs, call web services
and keep secrets on this computer (see "Your computer" below). Everything it adds goes away
when it is turned off, and the programs it started are stopped.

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

Three files, and more only when you ask for them:

- `manifest.json`: who the plugin is.
- `main.js`: the code. Plain CommonJS, no build step, no `import`.
- `styles.css`: optional. Loaded while the plugin runs, removed when it stops.
- Any other file you list under `files` (a service's program, a server's script), and
  `skills/` folders. These are part of what the person approves.

Conduit writes `data.json` when the plugin saves data, and `.conduit-source.json` when the
plugin was installed from git. Do not ship either.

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

## Giving agents skills, servers and tools

A full-access plugin can equip the coding agents in the person's sessions in three ways:
skills (instructions), MCP servers (programs agents call) and tools (functions in your
plugin). The approval dialog lists what you give them.

### Skills and servers: the manifest

```json
{
  "files": ["server.js"],
  "contributes": {
    "skills": ["hello"],
    "mcpServers": {
      "api": { "command": "node", "args": ["${pluginDir}/server.js"], "env": { "MODE": "plain" } },
      "docs": { "url": "https://example.com/mcp" }
    }
  }
}
```

- `contributes.skills` lists folder names under `skills/` in your plugin folder. Each holds a
  `SKILL.md` (frontmatter `name` and `description`, then the instructions), for example
  `skills/hello/SKILL.md`. A skill name is lowercase letters, digits and `-`, up to 64
  characters. A skill folder that is a symbolic link is refused.
- **Skills are part of what the person approves.** Conduit pins approval to your manifest,
  `main.js`, styles, every declared `SKILL.md` and every file in `files`: change one and the plugin stops and asks
  again. A copy of the approved skills is what sessions read, never your live folder, so an
  edit you make afterwards reaches no session until the person approves it. (In developer
  mode sessions get a copy of your live files, made on every start: the same deliberate
  bypass developer mode is everywhere else. The approved copy is kept apart, so turning
  developer mode off gives sessions the approved skills again.) Skills reach
  sessions started after the approval, not ones already running. Only Claude sessions get
  them.
- `contributes.mcpServers` maps a name (lowercase letters, digits and `-`, up to 32
  characters) to either a stdio server (`command`, `args`, `env`) or an http server
  (`url`, with `command` empty). In a stdio server the command is a program name on the
  person's `PATH` or `${pluginDir}/<a file listed in "files">` (an absolute or relative path
  as the command is refused). `${pluginDir}/<a listed file>` in `command`, `args` and `env`
  values names the APPROVED copy of that file, which Conduit keeps in its own data folder,
  never your live plugin folder; it may appear only at the START of a value and only
  followed by `/` and a listed file (see "Listing files the approval covers"). `${pluginDir}`
  alone is refused. The server gets two environment variables: `CONDUIT_PLUGIN_FILES`, the
  folder holding the approved copies (when you list files), and `CONDUIT_PLUGIN_DIR`, your
  live plugin folder. `env` may not set `PATH`. It is not replaced in a `url`.
- Agents see a server as `plugin-<id with every `.` as `_`>_<name>`: `plugin-hello-agents_api`
  for plugin `hello-agents`, server `api`. That name must fit the limit below, so a long
  plugin id leaves little room for the server's name. A plugin whose id contains `..`
  offers no servers.
- **A server script is part of what the person approves only if you list it.** Put the
  script in `files` and name it as `${pluginDir}/<file>`: the manifest is refused
  otherwise. The agent's CLI then launches the approved copy, every time it starts the
  server. Only listed files are copied, so a script that loads a sibling (`require("./lib/x")`)
  needs that sibling listed too. What the listed program reads at run time from
  `CONDUIT_PLUGIN_DIR` (unlisted data) is not covered, so keep servers small and say what
  they do in the plugin's description.
- Private sessions get no plugin servers and no plugin tools (they still get skills), and
  neither does a session that has its own MCP server list.

### Tools: `addTool`

`addTool` gives agents a function that runs inside your plugin while it runs. Call it in
`onload`. `run` gets the arguments and `{ sessionId }`; return a string, or any value to
have it sent as JSON. A thrown error becomes the tool's error text.

```js
this.addTool({
  name: "word_count",
  description: "Count the words in a text.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: (args) => String(String(args.text).split(/\s+/).filter(Boolean).length),
});
```

- A tool name is a lowercase letter, then lowercase letters, digits or `_`, and no `__`.
- Agents see the tool as `mcp__conduit-plugins__<id with . and - as _>__<tool>`, for
  example `mcp__conduit-plugins__hello_agents__greet`. That whole name must fit the
  limit below, so a long plugin id leaves little room for the tool's name.
- A description may not contain control characters (C0 or C1) other than newline and tab.
- `addTool` applies the same rules Conduit applies when the plugin registers its tools, so
  a bad definition fails in `onload` rather than later.
- Tools are served by the main window: they work only while the main window is open and
  your plugin is running there.
- A tool must not assume the person is watching: no dialogs, no waiting on a click. It can
  run at any time, from any session, while the person is elsewhere.
- A tool list that changes reaches an agent that is already running only when it next
  lists its tools.

### Limits

- **Skills per plugin:** 32.
- **One SKILL.md:** 256 KiB.
- **MCP servers per plugin:** 8.
- **Delivered server name:** 40 characters (`plugin-<id>_<name>` as agents see it; a longer
  one makes the manifest invalid).
- **Tools per plugin:** 32 (`addTool` throws on the 33rd).
- **Tool name length:** 48 characters.
- **Tool description:** 2 KiB.
- **Tool input schema:** 16 KiB.
- **Tool arguments:** 256 KiB.
- **Tool result:** 256 KiB (a longer one is cut).
- **Time for a tool's handler:** 110 s; then the call answers that the tool did not finish.
- **Time for a tool to answer:** 120 s, after which the agent's call gives up.
- **Full tool name:** 64 characters.
- **Waiting calls per session:** 8; more are refused.
- **Waiting calls overall:** 64.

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
- **No Node.** The plugin runs in the app's window, not in Node: `require("fs")`,
  `require("child_process")` and `require` of anything outside the list above throw. Use
  `this.app.fs`, `this.app.exec` and the rest of "Your computer" below instead.

## Testing it

1. Write the folder, then tell the person to open Settings, Plugins. The plugin is listed
   as Full access and switched off. **Rescan** re-reads the folder.
2. The person switches it on and approves it in the dialog. If it fails to start, its row
   says why ("Could not start: ..."). Fix the file and ask them to approve again.
3. Approval is pinned to the files. After any edit to `manifest.json`, `main.js`,
   `styles.css`, a declared skill or a file listed in `files`, the plugin stops and its row asks for approval again, unless the person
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

## Your computer: files, programs, the network and secrets

`this.app` also reaches the computer Conduit runs on, with the person's own rights. Every
call returns a promise. Call them with `await` inside `try`/`catch`: a refusal arrives as a
plain string that says what went wrong, a bad argument as a `TypeError`, so show either
with `this.app.toast(String((e && e.message) || e), "error")`. Every call is
refused while the plugin is off, while its files differ from what the person approved
(unless they turned on Developer mode for it), and in a launch without plugins.

### Paths

A path is absolute (`/Users/me/notes.md`, `C:\Users\me\notes.md`) or starts with `~/`
(`~/notes.md`, the home folder). A relative path is refused, and so is `~other/x`.
`this.app.paths()` gives three folders: `plugin` (the plugin's own folder), `home` and
`temp`:

```js
const p = await this.app.paths();
const file = p.plugin + "/cache.json"; // on Windows paths use "\\"
```

### Files

```js
const text = await this.app.fs.readText("~/notes/today.md");
const bytes = await this.app.fs.readBytes(p.plugin + "/icon.png"); // a Uint8Array
await this.app.fs.mkdir(p.plugin + "/out");                        // creates missing parents
await this.app.fs.writeText(p.plugin + "/out/today.txt", text);
await this.app.fs.writeBytes(p.plugin + "/out/icon.png", bytes);
const entries = await this.app.fs.list("~/notes");     // [{ name, isDir, isFile, isSymlink }], sorted by name
const info = await this.app.fs.stat("~/notes/today.md"); // { isDir, isFile, isSymlink, size, modifiedMs } or null
await this.app.fs.remove(p.plugin + "/out", { recursive: true });
```

- `fs.readText` needs UTF-8 text; anything else is an error that says to use `fs.readBytes`.
  Both read only a regular file: a folder, a pipe or a device is refused.
- `fs.writeText` and `fs.writeBytes` replace the whole file at once, keeping an existing
  file's permissions. The folder must already exist (`fs.mkdir` it first). A read-only file
  is refused.
- `fs.list` and `fs.stat` report a link as a link and do not follow it. `fs.stat` answers
  `null` when nothing is there.
- `fs.remove` takes a file, a link (never what it points at) or an empty folder; a folder
  with anything in it needs `{ recursive: true }`. It refuses the home folder, a filesystem
  root, and any folder that contains Conduit's data folder.
- **Conduit's own data folder cannot be written.** `fs.writeText`, `fs.writeBytes`,
  `fs.mkdir` and `fs.remove` refuse anything in it except the plugin's own folder (the
  error says it is off limits). That folder holds `state.json`, the approvals and tokens;
  do not read them either. A write path containing `..` is refused.
- A write to a symlinked file writes through the link: the file it points to gets the new
  contents and the link stays a link (a dotfiles-managed `~/.zshrc` keeps pointing at its
  repository). Where the link leads must be writable too.
- Do not write the plugin's own `manifest.json`, `main.js`, `styles.css`, skills or listed
  `files`: approval is pinned to them, so the plugin stops and asks the person again. Keep settings in
  `saveData`, and other files in a subfolder of the plugin's folder.

### Running programs

`this.app.exec` runs a program to its end and returns its output:

```js
const r = await this.app.exec("git", ["status", "--short"], { cwd: "~/code/site", timeoutMs: 20000 });
// r = { code, stdout, stderr, timedOut, truncated }; code is null when it was killed
if (r.code !== 0) this.app.toast(r.stderr || "git failed", "error");
const sorted = await this.app.exec("sort", [], { stdin: "b\na\n" });
```

- **No shell.** `command` is a program and `args` its arguments, passed exactly as given.
  Pipes, globs, `~`, `$VAR`, `&&` and redirects mean nothing. To use them, run a shell
  yourself: `this.app.exec("/bin/sh", ["-c", "ls *.md | wc -l"], { cwd: "~/notes" })`. Put
  nothing you did not choose inside that `-c` string. On Windows a built-in such as `echo`
  or `dir` needs `this.app.exec("cmd", ["/C", "dir"])`.
- A program named without a folder is found on the person's login-shell `PATH`, so `git`,
  `node` or `brew` work as they do in their terminal. `env` adds variables (setting `PATH`
  there replaces it). `cwd` defaults to the plugin's own folder and must exist.
- `stdin` is written to the program, then closed. When the time runs out the program is
  killed and `timedOut` is true. Output past the limit is dropped and `truncated` is true.

`this.app.spawn` starts a program and streams its output while it runs:

```js
const proc = await this.app.spawn("tail", ["-f", "/var/log/system.log"]);
proc.onStdout((chunk) => this.app.log(chunk));
proc.onStderr((chunk) => this.app.log("err: " + chunk));
proc.onExit((code) => this.app.log("ended with " + code)); // null when it was killed
this.register(() => proc.kill());

const jq = await this.app.spawn("jq", [".name"]);
jq.onStdout((out) => this.app.toast(out.trim()));
await jq.write('{"name": "Conduit"}');
await jq.end(); // closes its input; a filter such as jq or cat finishes only then
```

- Output may arrive before you attach a handler. The FIRST `onStdout` (and the first
  `onStderr`) handler gets everything held so far, in order; a second handler is added
  beside it and gets only later chunks. `onExit` is called once, after all output, and at
  once if the program already ended.
- `proc.write` sends text to the program's input; after `proc.end` it is an error.
  `proc.kill` ends the program and everything it started; on a program that already ended
  it does nothing.
- **Programs stop with the plugin.** A program still running is killed when the plugin is
  turned off or removed, when the window that started it closes (or stops the plugin), and
  when Conduit quits. A program that a finished program left running in the background
  (`sh -c "server &"`) is not tracked and keeps running, so do not do that.
- `spawn` takes `cwd` and `env` only: `stdin` and `timeoutMs` are a `TypeError` there.
  Write to the program with `proc.write`, and end it with `proc.kill`.
- `exec` and `spawn` share one limit of running programs per plugin; past it both are
  refused until one ends.

### The network

`this.app.http.fetch` makes a request without the browser's rules (no CORS), through curl:

```js
const token = await this.app.secrets.get("api-token");
const res = await this.app.http.fetch("https://api.example.com/items", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify({ name: "x" }),
  timeoutMs: 10000,
});
// res = { status, headers, body, base64 }; headers have lower-case names
if (res.status !== 200) throw new Error("HTTP " + res.status);
const items = JSON.parse(res.body);
const png = await this.app.http.fetch("https://example.com/logo.png", { responseType: "base64" });
```

- Only `http://` and `https://`. A status such as 404 or 500 is a normal answer, not an
  error; an error means no answer (no network, a timeout, a body over the limit).
- The `body` you send is a string. A response is text unless you ask for
  `responseType: "base64"`, which you need for anything binary.
- Redirects are followed. An `https` request only follows `https` redirects. On a redirect
  to another host ONLY `Authorization` and `Cookie` are dropped; every other header you set
  is sent to the new host too. So a credential belongs in `Authorization`, never in a
  header of your own such as `X-Api-Key`. A POST redirected by 301, 302 or 303 arrives as
  a GET.
- `HEAD` returns no body and cannot carry one. A header with an empty value is refused.
  The person's `~/.curlrc` is ignored.

### Secrets

```js
await this.app.secrets.set("api-token", token);
const saved = await this.app.secrets.get("api-token"); // null when there is none
await this.app.secrets.delete("api-token");
```

- Secrets are kept in the macOS Keychain, filed under the plugin's id; each plugin sees
  only its own. On Windows and Linux every secrets call is an error for now, so say so in
  the plugin and offer another way (or none).
- A name is letters, digits, `.`, `_` or `-`, at most 64 characters. An empty value is
  refused: delete the secret instead.
- **Never put a token in a command line, a URL or a file.** Keep it in `this.app.secrets`
  and send it in an `Authorization` header. A command line is visible to every program on
  the computer, and a URL ends up in logs. Never log a secret.

### Limits

- **File read or write:** 16 MiB.
- **`exec` output:** 4 MiB per stream.
- **Program timeout, default:** 60 s.
- **Program timeout, longest:** 600 s.
- **Running programs:** 8 per plugin, `exec` and `spawn` together.
- **HTTP response body:** 16 MiB (a request body too).
- **HTTP timeout, default:** 30 s.
- **HTTP timeout, longest:** 300 s.
- **Redirects followed:** 5.
- **Secret value:** about 1.9 KiB (macOS Keychain only for now; an error on other platforms).

## Listing files the approval covers

A plugin that ships a program (a service, or an MCP server's script) lists the files it runs
under `files` in the manifest. Those files are part of what the person approves, as
`main.js` is:

```json
{ "files": ["service.sh", "lib/protocol.js"] }
```

- A path is relative to the plugin folder, written with `/`, and each part may use only
  letters, digits, `.`, `_` and `-`. No `.` or `..` part, no leading `/`, and no part may
  end with `.`. A listed file must be a regular file reached through real folders (no
  symbolic link anywhere on the way).
- `data.json`, `.conduit-source.json` and `manifest.json` cannot be listed (Conduit writes
  the first two; the manifest is always covered). A path listed twice is refused, upper and
  lower case counting as the same.
- Editing a listed file, or adding or removing one, stops the plugin and asks the person to
  approve again, exactly as for `main.js`. A manifest with no `files` is approved as before.
- **A program run from the plugin folder must be listed.** A `command` is either a bare
  program name found on the person's `PATH` (`node`, `python3`, `sh`) or
  `${pluginDir}/<a listed file>`. An absolute or relative path as the command is refused.
  This applies to a service and to a `contributes.mcpServers` stdio server alike.
- **`${pluginDir}/<a listed file>` names the APPROVED copy of that file, and may appear
  only at the START of a value, followed by `/` and a listed file.** When the person
  approves the plugin (and in Developer mode, whenever your files change), Conduit copies
  every listed file, byte for byte as hashed, to
  `<data folder>/plugin-agent/<id>/<hash>/files/<path>` (a script is made executable there),
  and `${pluginDir}` is replaced by that `files` folder, absolute. So what runs is exactly what
  the person approved, even if your live folder is edited a moment later.
  `"--config", "${pluginDir}/config.json"` is right; `"--config=${pluginDir}/config.json"` is
  refused, and so is `${pluginDir}` alone (the folder) in `args` and `env` values, because
  `node ${pluginDir}` would run an unlisted `index.js`. `env` may not set `PATH`.
- **Two folders reach a program as environment variables**, a service and a stdio MCP
  server alike: `CONDUIT_PLUGIN_FILES`, the `files` folder of approved copies (set when you
  list files), and `CONDUIT_PLUGIN_DIR`, your LIVE plugin folder. A program that needs a
  sibling file must list it, and find it next to itself or under `CONDUIT_PLUGIN_FILES`
  (only listed files are copied). Unlisted data read through `CONDUIT_PLUGIN_DIR` is NOT
  covered by the approval: anything may have changed it. (A service's variables are always
  Conduit's; a stdio MCP server's manifest `env` may set its own, which then wins.)
- **What listing does not cover:** files a listed program reads or runs afterwards from
  anywhere but its approved copies (its `node_modules`, data files in your live folder,
  another program it starts), and a literal absolute path typed into an argument or env
  value (only `${pluginDir}` references are checked). Bundle what you need into listed
  files, and keep data in the plugin's `saveData`.

### Limits

- **Files listed:** 64.
- **One listed file:** 4 MiB.
- **Listed files together:** 16 MiB.

## A background program

A plugin whose manifest has a `service` gets ONE program that Conduit keeps running for as
long as the plugin is on and approved. Only a full-access plugin can have one.

```json
{
  "runtime": "app",
  "apiVersion": 1,
  "files": ["service.sh"],
  "service": {
    "command": "sh",
    "args": ["${pluginDir}/service.sh"],
    "env": { "MODE": "plain" }
  }
}
```

`command` is a program name on the person's `PATH` or `${pluginDir}/<a listed file>`; `args`
and `env` are optional. The rules under "Listing files the approval covers" apply (the
program must be covered, `${pluginDir}` only at the start of a value, no `PATH` in `env`).
The approval dialog shows the command line, so the person sees what will run.

### How it runs

- **It belongs to no single window.** It runs while the plugin is on, approved and
  unchanged and Conduit is open. Closing a window does not stop it; closing the LAST window
  quits Conduit, which does. It also stops when the plugin is turned off, removed or edited
  without approval. Its whole process group is ended. Stopping sends SIGTERM and, after
  3 s, SIGKILL; at quit, and on Windows, it is ended at once.
- **It runs the approved copy of your listed files** (see "Listing files the approval
  covers"): `${pluginDir}/service.sh` is the copy Conduit made when the person approved the
  plugin, not the file in your live folder.
- **Its environment** is Conduit's own, minus `npm_config_prefix`, plus your `env` and
  `CONDUIT_PLUGIN_ID`, `CONDUIT_PLUGIN_FILES` (the folder of approved copies, when you list
  files), `CONDUIT_PLUGIN_DIR` (your live plugin folder: unlisted data, not covered by the
  approval), `CONDUIT_PLUGIN_DATA` (the path of the plugin's `data.json`) and
  `CONDUIT_PARENT_PID` (Conduit's process id). Its `PATH` is the person's login-shell
  `PATH`. Its working directory is the person's home folder (an empty folder in Conduit's
  data folder if there is no home folder), not the plugin folder: use `${pluginDir}/<file>`
  or `CONDUIT_PLUGIN_FILES` for your listed files.
- **It gets no token and no address of Conduit's, and it is not an MCP server.** Agents
  cannot call it. It reaches Conduit only through your plugin's window code
  (`this.app.service` below). To let agents use it, register a tool with `addTool` whose
  handler talks to the service.
- **Conduit checks again before every start**, including a restart after a crash, that the
  plugin is still approved and unchanged, and every 30 s while a service runs. An edited
  plugin's service is stopped at the next check, and the edited program never starts.
- **In Developer mode** the service runs the copy made of your current files, and when you
  edit a listed file it is restarted on a fresh copy within the 30 s re-check (or at once
  when the Plugins page's Rescan runs).
- **Restarts.** A service that exits, with any exit code, is started again after 1 s, then
  2, 4, 8 and so on up to 60 s. A run of 60 s or more starts the delay over. If it exits 5
  times within 300 s it is marked `failed` and left alone until the person turns the plugin
  off and on, approves it again, or presses Restart on the Plugins page (or you call
  `restart`).
- **If Conduit itself crashes or is force-killed, Conduit does not stop your service at
  that moment.** Write it to exit when its standard input closes (Conduit holds the only
  write end, so it closes then), and optionally to watch `CONDUIT_PARENT_PID`. When the
  plugin is turned off or Conduit quits normally, Conduit ends the service's whole process
  group, children included. A copy that survives a crash is ended, with its process group,
  the next time Conduit starts (macOS and Linux; Conduit records each service's process
  and checks it is still that process before ending it). On Windows nothing is recorded:
  a survivor runs until it exits, so exiting on end of input matters most there.

### Talking to it

Lines of UTF-8 text, each ended by a newline. Conduit reads none of the content: the
protocol is yours.

- What the service prints to standard output, line by line, reaches your plugin's code in
  every window where the plugin runs, through `onMessage`. A plugin open in several windows
  receives each line once PER WINDOW: do side effects (a toast, a file write, a reply)
  only where `this.app.window.isMain` is true.
- `send(line)` writes one line (no newline inside it) to the service's standard input. It
  is refused when the service is not running.
- What it prints to standard error is its log: the last 64 KiB are kept in memory and
  shown under "Show log" on the Plugins page. Nothing of a service's output is written to
  Conduit's own log file.
- Output is not queued for a window where the plugin is not running yet (a window still
  opening, a plugin still starting). Conduit keeps the most recent lines, and `recent()`
  returns them to a plugin instance that starts later.

```js
const off = this.app.service.onMessage((line) => this.app.log(line));
this.registerEvent(this.app.service.onStatus((s) => { if (s.state === "failed") this.app.toast("The service failed", "error"); }));
await this.app.service.send("ping");
const status = await this.app.service.status(); // { state, pid, restarts, sinceMs, lastExit, droppedLines }
const missed = await this.app.service.recent();
await this.app.service.restart();
```

- `status()` answers `state` (`off`, `starting`, `running`, `backoff` or `failed`), `pid`,
  `restarts`, `sinceMs` (when the state last changed, in milliseconds since the Unix epoch), `lastExit` (text) and `droppedLines`.
- `recent()`, `send(line)`, `restart()`, `onMessage(cb)` and `onStatus(cb)` are the rest.
  `onMessage` and `onStatus` return the function that removes the listener; stopping the
  plugin removes it too.
- Lines that arrive while the plugin restarts are not delivered to `onMessage`; call
  `recent()` in `onload` to catch up. After the plugin stops, `status`, `recent`, `send`
  and `restart` reject, and `onMessage` and `onStatus` add nothing and return a function
  that does nothing.
- Without a `service` in the manifest, `status()` says `off` and `send` and `restart`
  reject.
- `recent`, `send` and `restart` are refused while the plugin is off, changed since
  approval, or in a launch without plugins, like every call that reaches the computer;
  `status` is not (it says `off`).

### Limits

- **One line:** 1 MiB (longer is dropped and counted in `droppedLines`; `send` refuses it).
- **Lines delivered to windows:** 200 per second; more are counted in `droppedLines` and
  still kept for `recent()`.
- **Lines kept for `recent()`:** 200, and 256 KiB together.
- **Log kept:** 64 KiB of standard error.
- **First restart delay:** 1 s.
- **Longest restart delay:** 60 s.
- **A run that resets the delay:** 60 s.
- **Exits before `failed`:** 5, within 300 s.
- **Time to stop before SIGKILL:** 3 s.
- **Re-check of the files:** every 30 s.

### Platforms

The example `service.sh` needs `sh`, so it works on macOS and Linux. Windows is built but
has never run a service: write a service for it in a program that exists there (`node`).

## Installing from git

The person installs a plugin from a repository with Settings, Plugins, **Install from
Git...**. They type an address and may name a branch or tag. For your plugin to be
installable:

- The repository is public and its address starts with `https://` (no `ssh`, `git://`,
  `file://`, no user name, password or token in the address). A repository that needs a
  sign-in cannot be installed.
- `manifest.json` is at the repository root, with your files built and committed as they
  run. Conduit runs no `npm install` and no build.
- The repository holds no symbolic link, at most 5000 files and folders and at most
  64 MiB, and downloads within 120 s. Its `.git` folder is not kept.
- The plugin's `id` must not belong to a plugin already installed. Install never replaces
  a plugin.

The person's address, branch and the commit installed are recorded in
`.conduit-source.json` in the plugin folder, which is not part of the approval and which
you must not write.

- **Install runs nothing of yours.** The plugin arrives switched off and unapproved; the
  person turns it on through the usual approval dialog.
- **An update** (the **Update** button on a plugin installed this way) downloads the same
  address again and keeps the plugin's `data.json`. A failure while downloading or checking
  changes nothing: the plugin stays as it was, on if it was on. Once the new files are about
  to replace the old, the plugin is turned OFF and Developer mode is cleared; the person
  switches it on and approves the new files. A failure after that point puts the old files
  back and leaves the plugin off, and the error ends with `The plugin was turned off; turn it
  on again to keep using the old version.` Nothing of the new version runs before approval.
- Only this computer's own addresses are refused: `localhost`, names ending `.localhost`,
  `127.x`, `0.0.0.0`, `::1` and `::`, and odd numeric spellings of an address (`127.1`,
  `2130706433`, `0x7f.1`, with the message `Write a numeric host as four numbers, like
  192.0.2.1.`). The check reads the address as typed: a redirect, or a name whose DNS
  points at this computer, is not caught. Addresses on the local network (`10.x`,
  `192.168.x`) are not refused.
- There is no agent tool for installing a plugin: it is the person's act.

### Limits

- **Download time:** 120 s.
- **Files and folders in the repository:** 5000.
- **Repository size:** 64 MiB.
