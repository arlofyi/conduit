# hello-agents

A full-access ("app runtime") plugin that equips the coding agents in your sessions:

- **A skill.** `contributes.skills: ["hello"]` ships `skills/hello/SKILL.md`. It is part of
  what you approve: the approval dialog lists `1 skill: hello`, and editing the file makes
  Conduit stop the plugin and ask again. Sessions read a copy made at approval
  (`<data dir>/plugin-agent/hello-agents/`), never the live folder, and only sessions
  started after the approval get it.
- **A tool.** `addTool` registers `greet`, which answers `Hello, <name>, from a plugin`.
  Agents see it as `mcp__conduit-plugins__hello_agents__greet`. It works while the main
  window is open and the plugin is running; private sessions get no plugin tools.
- **No MCP server** (`mcpServers` is empty): a real one needs a program this example cannot
  assume. A server is `{ "command", "args", "env" }` or `{ "url" }`, and reaches agents as
  `plugin-hello-agents_<name>`. A stdio server's `command` is a program name on PATH or
  `${pluginDir}/<a file listed in "files">`, so its script is part of what you approve.
  `${pluginDir}/<listed file>` names the approved copy of that file that Conduit keeps
  (`<data dir>/plugin-agent/hello-agents/<hash>/files/`), never the live folder, so the
  agent's CLI always launches the approved bytes. `${pluginDir}` may appear only at the
  start of a value; the copy's folder reaches the program as `CONDUIT_PLUGIN_FILES`, and the
  live plugin folder (unlisted data, not covered by the approval) as `CONDUIT_PLUGIN_DIR`.

Install: copy this folder into `<data dir>/plugins/hello-agents`, open Settings -> Plugins,
switch it on and approve it. It runs as part of Conduit with full access, so read `main.js`
first. Start a new Claude session afterwards to see the skill.

The manual an agent reads to write a plugin like this, with every limit, is
`src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`.
`e2e/plugin-agents.e2e.ts` drives this example in the real window.
