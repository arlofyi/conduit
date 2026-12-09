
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
