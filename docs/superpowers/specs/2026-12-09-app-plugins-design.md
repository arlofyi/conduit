# App plugins: Obsidian-style extension of everything

Status: design, awaiting approval. Nothing here is built.

## Intent

Conduit should be extendable the way Obsidian is: drop a folder in, turn it on, and that
plugin can build anything, with no change to Conduit itself. The owner wants every part of
the app to be reachable from a plugin, and wants to be able to ask an agent to write one.

Why now: the app has grown faster than core can absorb. Docs, Agents, Services, Machines and
the right column were each built into core this quarter. A plugin route lets the next ones
live outside it.

## What exists today

The July 2026 plugin work (`docs/superpowers/specs/2026-07-15-conduit-plugin-system-design.md`,
shipped as increment 1) built a sandbox for untrusted code:

- `src-tauri/src/plugins.rs`: folder discovery in `<dataDir>/plugins/<id>/`, manifest
  validation, `PluginRecord` (enabled, granted permissions, consented version) persisted in
  `state.json`, six Tauri commands.
- `src/plugins/`: a Web Worker runtime, a deny-all RPC gate (`host.ts`, `gate.ts`),
  sanitized session, fleet and lifecycle events.
- A plugin can receive those events and call `notify`. `commands`, `clipboard:write` and
  `net` appear in the consent dialog but are not wired (`host.ts` `forward`).

The follow-on "Tier-P" spec (`2026-07-16-...-tier-p-privileged-design.md`) was never built.
Its declarative widget vocabulary is the opposite of "build anything" and is superseded by
this document. Its sidecar idea survives as stage 5.

## Decision

Plugins run inside the app window as trusted code, as Obsidian's do. The owner chose this
on 2026-12-09 over a sandboxed, gated model, knowing the cost: an enabled plugin can read
anything Conduit can, including every session, transcript and token file.

The existing worker sandbox is kept unchanged as a second runtime. A manifest chooses:

| `runtime` | Where it runs | What it reaches |
| --- | --- | --- |
| `"worker"` (default, as today) | Web Worker | Only granted permissions |
| `"app"` (new) | The app window | Everything |

Defaulting to `worker` keeps every existing manifest valid and makes full access something
a manifest has to ask for by name.

New fields, none of which exist in the code yet (`plugins.rs` and `src/plugins/types.ts`
gain them in stage 1):

- `PluginManifest.runtime`: `"worker"` or `"app"`, absent reads as `"worker"`. Any other
  value is a validation problem.
- `PluginManifest.apiVersion`: integer. Required when `runtime` is `"app"`, ignored for
  `worker`. This build accepts exactly `1`; a higher number is the problem "needs a newer
  Conduit". `permissions` and `contributes.hooks` are ignored for an `app` plugin.
- `PluginRecord.consentedHash`: see "Consent and safety".
- `PluginRecord.dev`: set only by the user's switch on the Plugins page, never by a
  manifest or by a plugin.

## Goals

- A plugin can add UI anywhere a core feature can: sidebar, right column, center views,
  Settings, commands, hotkeys, status, context menus, themes.
- A plugin can do what an Obsidian plugin does with Node: files, programs, network, its own
  saved data.
- A plugin can give agents skills, MCP servers and tools.
- Everything a plugin adds goes away when it is turned off, with no restart.
- An agent session can write a plugin from a short manual.
- New core surfaces are built on the same registries plugins use.

## Non-goals

- A marketplace, ratings, or auto-update of plugins. Install is a folder (stage 5 adds
  install from a git URL).
- Plugins on the phone. Nothing a plugin adds is sent over the mobile bridge.
- Protecting the user from an enabled `app` plugin. That is not possible in this model and
  the app must not imply it is.
- Loading Obsidian plugins. The shape is borrowed, the API is Conduit's.

## Anti-goals

- A plugin being able to kill running agents by accident. The terminal stack
  (`.term-stack`, `RightColumn` terminals) is never a slot, and no plugin view is mounted
  inside it. This is the keep-alive rule from CLAUDE.md.
- A plugin running that the user did not approve in its current form. See "Consent".
- `state.json` failing to parse because of plugin data. Plugin data never goes there.

## Approaches considered

1. **Finish the July plan** (worker sandbox plus declarative UI). Safe for strangers' code,
   but every surface needs a hand-built gate and a widget vocabulary. Rejected: cannot reach
   "everything".
2. **In-process, webview only.** Plugin gets the store, React and existing Tauri commands.
   Cheap, but the CSP blocks outside network and there is no file or process access, so it
   is not "build anything".
3. **In-process plus native primitives, then a plugin-owned background process.** Chosen.
   Stage 3 adds files, programs, HTTP and secrets from Rust; stage 5 adds a supervised
   process for the surfaces that are compiled Rust today (agent adapters, usage meters).

## How a plugin looks

```
<dataDir>/plugins/linear/
  manifest.json
  main.js          CommonJS bundle, one file
  styles.css       optional
  data.json        written by the plugin (saveData)
  skills/          optional, stage 4
```

```json
{
  "id": "linear",
  "name": "Linear",
  "version": "0.1.0",
  "minAppVersion": "0.61.0",
  "runtime": "app",
  "apiVersion": 1
}
```

```js
const { Plugin } = require("conduit");
const React = require("react");

module.exports = class Linear extends Plugin {
  async onload() {
    this.settings = (await this.loadData()) ?? {};
    this.addCommand({ id: "open", label: "Linear: open my issues", run: () => this.app.views.open("linear:issues") });
    this.addPage({ id: "issues", title: "Issues", icon: "list", component: IssuesView });
    this.addSidebarItem({ id: "issues", label: "Issues", view: "issues" });
    this.registerEvent(this.app.events.on("session.status", (e) => { /* ... */ }));
  }
  onunload() {}
};
```

Everything registered through `this.*` is recorded and undone on unload, which is
Obsidian's pattern and what makes turn-off clean.

### Loading

`main.js` is CommonJS and the host supplies `require`. The CSP forbids `eval` and
`new Function` (`script-src 'self' blob:`), so the loader wraps the source as
`export default function (module, exports, require) { ... }`, makes a Blob URL and uses
dynamic `import()`. The worker sandbox already loads from a Blob URL under this policy.
`tauri dev` does not apply the CSP, so the loader must be verified with
`pnpm tauri build --debug --no-bundle`.

`require` resolves a fixed list and throws for anything else: `conduit`, `react`,
`react-dom`, `react/jsx-runtime`, `zustand`, `@tauri-apps/api/core`,
`@tauri-apps/api/event`. Plugins bundle their own other dependencies. Sharing the host's
React is required: a second copy breaks hooks.

`styles.css` is added as a `<style data-plugin="<id>">` element and removed on unload.

### The API

Stable (covered by `apiVersion`):

| Area | Members |
| --- | --- |
| Lifecycle | `onload`, `onunload`, `register(disposer)` |
| Data | `loadData()`, `saveData(obj)` to `<plugin dir>/data.json`, written atomically |
| Commands | `addCommand({ id, label, section?, hotkey?, run })` into the palette's `Command` list (`src/commands.ts`) |
| Events | `app.events.on(name, fn)`: `session.start/stop/rename/status`, `hook` (the raw hook payload, not the sanitized worker one), `fleet.spawn`, `project.change`, `layout.change`, `route.change` |
| Views (stage 2) | `addPage`, `addRightTab`, `addSidebarItem`, `addSettingsPage`, `addStatusItem`, `addContextMenuItem`, `addTheme` |
| Native (stage 3) | `app.fs`, `app.exec`, `app.spawn`, `app.http`, `app.secrets` |
| Agents (stage 4) | `contributes.skills`, `contributes.mcpServers`, `app.agents.registerTool` |
| Feedback | `app.toast`, `app.notify`, `app.log` (to `diag`, tagged with the plugin id) |

Unstable, offered on purpose, and documented as able to break in any release:

- `app.store`: the Zustand store itself.
- `app.invoke`: Tauri `invoke`, so any of the app's commands.
- `app.router`: the app's router. A plugin changes the page with `app.router.navigate`,
  never by writing `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen` or
  `centerMode` on the store: those mirror the route and a second writer puts the two out
  of step.

Obsidian has the same split (documented API, plus internals plugins poke at). It is what
makes "anything" true before a stable API exists for a given surface.

Ids are namespaced by the host: a plugin's `open` command is `linear:open`.

All events in the table are stage 1. They are fed from the same places that feed the
worker runtime today (`src/plugins/index.ts`: `feedHook`, `feedSession`, `feedFleet`), plus
a store subscription for `session.status`, `project.change` and `layout.change`. An `app`
plugin declares nothing in its manifest to receive them.

## Extension points

"Everything is extendable" becomes one rule: **a surface that lists things reads them from
a registry, and core registers its own entries the same way a plugin does.**

`src/extensions/registry.ts` is a small pure module (no store import, so it runs under the
node-env vitest). Components read it with `useSyncExternalStore`.

```ts
register<P extends Point>(point: P, entry: Entry<P>): () => void  // synchronous disposer
list<P extends Point>(point: P): readonly Entry<P>[]              // stable identity until a change
subscribe(point: Point, onChange: () => void): () => void
```

Every entry has `id` and `order?: number`; built-ins keep their current order and plugin
entries follow them. Registering an id that exists throws. The module is created in stage 1
with the `commands` point only; stage 2 adds the rest.

Points, in the order they are converted:

| Point | Today | Notes |
| --- | --- | --- |
| `commands` | `buildCommands` in `CommandPalette.tsx` | Stage 1 |
| `pages` | `Route` in `src/router/routes.ts`, `PageSwitch.tsx` | One route, `/plugin/:pluginId/:viewId`, whose page looks the view up in the registry; `resolveRoute` sends it home when the plugin is off. Not a workspace route. See "Where routing lives" in CLAUDE.md |
| `rightTabs` | `TopTab` / `BottomTab` in `rightTabs.ts` | `zone: "top" \| "bottom"`; the plugin adds a new tab beside the built-in ones, it does not add to an existing tab |
| `sidebarItems` | The top block and stub sections in `Sidebar.tsx` | An item opens a view or runs a command |
| `settingsPages` | `SECTIONS` in `settingsNav.ts` | Entry must carry `keywords`, or search cannot find it |
| `statusItems` | Usage and status pills | |
| `contextMenus` | Session, project and file menus | Entry gets the target as an argument |
| `themes` | `theme.css` variables | A theme is a named set of variable values |

`SettingsTab` becomes `string` with the built-in ids kept as constants. Persisted selections that name a plugin's view fall back to the default when the
plugin is absent.

Each plugin view is wrapped in its own `ErrorBoundary`. That is allowed here because plugin
views are conditionally mounted and never contain terminals.

A plugin can also touch the DOM directly. That is not stopped and not supported. The manual
names the two things that will kill sessions: reordering or remounting anything under
`.term-stack`, and defining an unprefixed `.hidden` or `.visible` rule (see "Where Tailwind
lives").

## Consent and safety

The model gives up containment. What is kept is that the user always knows what is running.

- **Turning on an `app` plugin shows a plain warning**: it runs with full access to Conduit
  and to this computer as you; only enable code you trust. The existing permission list is
  not shown for `app` plugins, because it would be untrue.
- **Consent is for exact contents.** `PluginRecord` gains `consentedHash` (SHA-256 over
  `manifest.json`, `main.js` and `styles.css`, each as its length, then its bytes, in that
  order; an absent `styles.css` counts as empty). Rust computes it, both when the user
  approves and at load, so the frontend never supplies it. At load, a mismatch means the plugin does
  not run and the Plugins page asks again. Reason: the plugins folder is writable by every
  agent session, and without this an agent editing `main.js` gains the app's access on next
  launch with nobody asked. The limit, stated plainly: `consentedHash` and `dev` are kept in
  `state.json`, in the same data directory, so a process running as this user can rewrite
  them while Conduit is closed. The pin catches an edit by something that only writes the
  plugin folder (and accidental edits), not a hostile process running as this user that
  also rewrites `state.json`; that is the same limit as CLAUDE.md's "Where the local trust
  boundary lives".
- **Developer mode per plugin** (`PluginRecord.dev`) skips the hash check and reloads on
  a change to any of the three hashed files, within about two seconds. It is how a person
  or their agent iterates. It is shown as a badge.
- **Safe mode.** `CONDUIT_SAFE_MODE=1`, or a "Restart without plugins" button, starts with
  no plugin loaded.
- **Crash-loop guard.** Before loading a plugin the host writes `<dataDir>/plugins/.loading`
  naming it and removes it when `onload` settles. A marker found at startup means that
  plugin took the window down: it is disabled and the user is told. Plugins load one at a
  time, so the file holds one plugin id as plain text, and only that plugin is disabled.
  An `onload` that has not settled after 10 seconds is treated as loaded (the marker is
  removed and the next plugin starts) so one slow plugin cannot block the rest.
- **A plugin that throws in `onload` is unloaded** (its registrations disposed) and marked
  errored. A throw in an event handler is logged, never propagated.
- **Private sessions.** An `app` plugin can read them. The Plugins page says so. No attempt
  is made to hide them in-process, because it could not be enforced.
- New `PluginRecord` fields are `#[serde(default)]` and skipped when empty, so an older
  build still reads `state.json` (the orphan-sweep rule).

## Native primitives (stage 3)

New Rust module `plugin_native.rs`. Every command takes the plugin id and refuses unless
that plugin is enabled with `runtime: "app"`. This is not containment; it stops a
`worker` plugin or stray frontend code from using them.

- `app.fs`: read, write, list, stat, mkdir, remove, watch. Paths are absolute; `~` expands.
- `app.exec(cmd, args, { cwd, env, stdin, timeout })` returns `{ code, stdout, stderr }`.
  `app.spawn` streams. Both run through the user's login shell environment
  (`pty::login_shell`, `agent::posix_path_fallback`), because a GUI app's own `PATH` lacks
  the user's tools. Children get `close_inherited_fds` and their own process group, as jobs
  do, and are killed on unload and on quit.
- `app.http.fetch(url, init)` shells out to `curl`, per the lean-dependencies rule. The
  webview's own `fetch` stays blocked by `connect-src`.
- `app.secrets.get/set/delete`, namespaced by plugin id. macOS Keychain first; on other
  platforms it reports unavailable rather than writing a plaintext file.
- All are `#[tauri::command(async)]`. None logs arguments or output.

## Agent contributions (stage 4)

Delivery reuses seams that already exist:

- `contributes.skills`: the plugin folder is passed as an extra `--plugin-dir` to Claude
  sessions (the list `pty.rs` already takes for `conduit-plugin`).
- `contributes.mcpServers`: merged into the session's MCP config with
  `agent::add_mcp_block`, and folded in under `--strict-mcp-config` the way
  `agent::plugin_mcp_servers` does for continuity. Reaches Claude and Command Code only,
  like Machines.
- `app.agents.registerTool({ name, description, schema, run })`: served by a fifth in-app
  MCP server with its own port range and `url_key` scope, sharing no authorizer with the
  other four. Never added to `--allowedTools`, so the agent's own permission prompt
  applies. Private sessions are no caller.

All three take effect at a session's next start.

## Stages

Each stage is its own plan and can ship alone.

1. **Runtime.** `runtime: "app"`, the loader, `Plugin` base class, lifecycle, consent hash,
   developer mode, safe mode, crash-loop guard, `loadData`/`saveData`, commands (also wiring
   the dead `commands` permission for `worker` plugins), events, `app.store`, `app.invoke`,
   `styles.css`, an example plugin, type definitions.
2. **Extension points.** The registry, the eight points above converted with core using
   them, and a `conduit-plugin-dev` skill so an agent can write a plugin.
3. **Native primitives.**
4. **Agent contributions.**
5. **Background process and install from a git URL.** Needs its own design.

## Constraints

- Keep-alive terminals, the `tw:` prefix rule, `state.json` forward compatibility and the
  CSP are unchanged.
- No new Rust HTTP client.
- Windows and Linux legs must compile and pass; `exec` needs a Windows arm.
- Plugins load in every window (profile windows included). `app.window.isMain` lets a
  plugin do background work once. This is the author's call, not the owner's.
- Other branches are editing `Sidebar.tsx`, `RightColumn.tsx`, `App.tsx` and `Settings.tsx`
  this week. Stage 1 touches none of them except one boot call in `App.tsx`; stage 2 should
  start after those branches land.

## Testing

- Pure and unit-tested: the registry, `require` resolution, id namespacing, hash
  computation, crash-marker decisions, manifest validation of the new fields (Rust).
- One e2e spec: a fixture plugin in a temp data dir is approved, adds a command, the
  command runs, the plugin is turned off and the command is gone.
- The loader under the real CSP is checked by hand with a debug build.

## Left to the builder

- The exact TypeScript shape of each registry entry.
- Whether `Plugin` is a class, as shown, or a plain object with the same methods.
- File-watch mechanism for developer mode.
- Icon naming for views.

## Calls made by the author

- Keep the worker runtime rather than delete it.
- Consent pinned to a content hash, with a per-plugin developer mode.
- CommonJS with a host `require`, as Obsidian does.
- `app.store` and `app.invoke` exposed and labelled unstable.
- Plugins load in every window.
- Tier-P's declarative UI is dropped. The mobile-provider plugin that was waiting on it
  would be an `app` plugin with a stage 5 background process.
