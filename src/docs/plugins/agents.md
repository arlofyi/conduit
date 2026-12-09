---
title: Equip agents · Conduit docs
description: Give the coding agents in Conduit sessions skills, MCP servers and tools from a plugin, with naming rules, limits, and which sessions receive what.
lede: A plugin can teach the coding agents in your sessions something new, hand them a server to call, or give them a function that runs inside the plugin.
label: Equip agents
order: 5
summary: Skills, MCP servers and tools for the coding agents in your sessions.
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

A plugin whose id contains `..` offers no servers. [Background programs](/docs/plugins/services/) has the full rules for `files` and `${pluginDir}`.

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
> A tool is how agents reach anything else your plugin has. To let agents use your [background program](/docs/plugins/services/), register a tool whose `run` sends it a line and awaits the answer.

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
