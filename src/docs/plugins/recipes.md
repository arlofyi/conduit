---
title: Plugin recipes · Conduit docs
description: Five complete Conduit plugins to copy: a turn notifier, a page with saved data, a Git status tab, tools for agents, and a status item backed by a web API and a secret.
lede: Five complete plugins, each small enough to read in a minute. Copy the folder, change the id, and build from there.
label: Recipes
order: 9
summary: Five complete plugins to copy: notifier, saved page, Git tab, agent tools, API status item.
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

The repository's [`examples/plugins`](https://github.com/arlofyi/conduit/tree/main/examples/plugins) folder holds the plugins Conduit's own tests drive, including `hello-service` for a [background program](/docs/plugins/services/).
