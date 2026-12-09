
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
