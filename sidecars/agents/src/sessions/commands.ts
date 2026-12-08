import type { SessionCommand } from "@rooms/shared";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";

/**
 * The commands a Claude session takes when a message starts with "/": the
 * ones built into Claude Code, and the skills and commands found on disk for
 * the folder the session works in, your own, and your plugins'.
 *
 * Sending one is sending a message. This only says which exist, so the
 * message box can offer them. A command not listed here still runs if the
 * session knows it.
 */

/** Built in, from Claude Code's own list (code.claude.com/docs/en/commands). `dialog` ones open a picker in the terminal. */
const BUILT_IN: ReadonlyArray<readonly [name: string, description: string, argumentHint: string | null, dialog?: true]> = [
  ["add-dir", "Add a working directory the session may read and change", "<path>"],
  ["agents", "How to manage subagents", null],
  ["background", "Detach the session to run in the background", "[prompt]"],
  ["branch", "Branch the conversation from here", "[name]"],
  ["btw", "Ask a side question without adding it to the conversation", "<question>"],
  ["cd", "Move the session to another folder, keeping the conversation", "<path>"],
  ["clear", "Start a new conversation with empty context", "[name]"],
  ["code-review", "Review the current diff, a PR or a branch", "[level] [target]"],
  ["compact", "Free up context by summarizing the conversation so far", "[instructions]"],
  ["config", "Open the settings", "[key=value]", true],
  ["context", "Show what the context holds and how full it is", "[all]"],
  ["copy", "Copy the last reply to the clipboard", "[N]"],
  ["cost", "Show session cost and plan usage", null],
  ["diff", "Review the changes in the working tree", null],
  ["doctor", "Check the setup for problems", null],
  ["effort", "Set how hard the model thinks", "[level]"],
  ["exit", "Exit the session", null],
  ["export", "Export the conversation as text", "[filename]"],
  ["fast", "Turn fast mode on or off", "[on|off]"],
  ["feedback", "Send feedback about Claude Code", "[report]", true],
  ["fork", "Copy the conversation into a new background session", "[prompt]"],
  ["goal", "Keep working across turns until a condition is met", "[condition|clear]"],
  ["help", "Show help and the commands there are", null, true],
  ["hooks", "View the hooks that are set up", null, true],
  ["ide", "Manage IDE integrations", null, true],
  ["init", "Write a CLAUDE.md for this project", null],
  ["insights", "Write a report on recent sessions", null],
  ["login", "Sign in to your Anthropic account", null],
  ["logout", "Sign out of your Anthropic account", null],
  ["loop", "Run a prompt again and again while the session is open", "[interval] [prompt]"],
  ["mcp", "List and manage MCP servers", "[reconnect|enable|disable]", true],
  ["memory", "Edit CLAUDE.md files and what the session remembers", null, true],
  ["model", "Switch the model", "[model]", true],
  ["output-style", "List or switch output styles", "[style]", true],
  ["permissions", "Edit the allow, ask and deny rules", null, true],
  ["plan", "Enter plan mode", "[description]"],
  ["plugin", "Manage plugins", "[subcommand]", true],
  ["recap", "Summarize the session in a line", null],
  ["release-notes", "Read the changelog", null, true],
  ["reload-plugins", "Reload the active plugins", null],
  ["reload-skills", "Look for skills and commands again", null],
  ["remote-control", "Make the session available to Remote Control", null],
  ["rename", "Rename the session", "[name]"],
  ["resume", "Resume another conversation", "[session]", true],
  ["review", "Review the current diff, a PR or a branch", "[level] [target]"],
  ["rewind", "Go back to an earlier point in the conversation or the code", null, true],
  ["sandbox", "Turn sandbox mode on or off", null],
  ["schedule", "Create or manage scheduled cloud tasks", "[description]"],
  ["security-review", "Review the branch's changes for security problems", null],
  ["simplify", "Review the changed code and clean it up", "[target]"],
  ["skills", "List skills and choose which are offered", null, true],
  ["status", "Show the session's status", null, true],
  ["statusline", "Set up the status line", null],
  ["tasks", "View and manage background work", null, true],
  ["theme", "Change the terminal's color theme", null, true],
  ["usage", "Show session cost, plan limits and activity", null, true],
  ["verify", "Build, run and observe that a change works", null],
  ["workflows", "Open the workflow progress view", null, true],
];

/** How long a folder's commands are remembered. Reading them walks several directories. */
const REMEMBER_MS = 30_000;

const remembered = new Map<string, { at: number; commands: Promise<SessionCommand[]> }>();

export function sessionCommands(folder: string | null): Promise<SessionCommand[]> {
  const key = folder ?? "";
  const known = remembered.get(key);
  if (known && Date.now() - known.at < REMEMBER_MS) return known.commands;

  const commands = findCommands(folder);
  remembered.set(key, { at: Date.now(), commands });
  return commands;
}

async function findCommands(folder: string | null): Promise<SessionCommand[]> {
  const home = join(homedir(), ".claude");

  const found = await Promise.all([
    ...(folder ? [skillsIn(join(folder, ".claude", "skills"), "project", null), commandsIn(join(folder, ".claude", "commands"), "project", null)] : []),
    skillsIn(join(home, "skills"), "user", null),
    commandsIn(join(home, "commands"), "user", null),
    ...(await pluginFolders(home)).flatMap(({ name, path }) => [skillsIn(join(path, "skills"), "plugin", name), commandsIn(join(path, "commands"), "plugin", name)]),
  ]);

  const builtIn = BUILT_IN.map<SessionCommand>(([name, description, argumentHint, dialog]) => ({ name, description, argumentHint, source: "built-in", opensDialog: dialog === true }));

  // A name on disk wins over a built-in of the same name, as it does in the session. First found wins among the rest.
  const byName = new Map<string, SessionCommand>();
  for (const command of [...found.flat(), ...builtIn]) if (!byName.has(command.name)) byName.set(command.name, command);

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

type Source = SessionCommand["source"];

/** Skills: a folder each, named for the command, with a SKILL.md inside. */
async function skillsIn(folder: string, source: Source, plugin: string | null): Promise<SessionCommand[]> {
  const names = await readdir(folder).catch(() => []);
  const read = await Promise.all(names.map((name) => commandFrom(join(folder, name, "SKILL.md"), name, source, plugin)));
  return read.flatMap((command) => (command ? [command] : []));
}

/** The older kind: a Markdown file each. One in a subfolder is named "folder:file". */
async function commandsIn(folder: string, source: Source, plugin: string | null): Promise<SessionCommand[]> {
  const files = await readdir(folder, { recursive: true }).catch(() => []);
  const read = await Promise.all(
    files
      .filter((file) => file.endsWith(".md"))
      .map((file) => commandFrom(join(folder, file), relative(folder, join(folder, file)).replace(/\.md$/, "").split("/").join(":"), source, plugin)),
  );
  return read.flatMap((command) => (command ? [command] : []));
}

async function commandFrom(path: string, fallbackName: string, source: Source, plugin: string | null): Promise<SessionCommand | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;

  const meta = frontmatter(text);
  if (meta["user-invocable"] === "false") return null;

  const name = meta.name || fallbackName;
  return {
    name: plugin ? `${plugin}:${name}` : name,
    description: (meta.description || firstLine(text)).slice(0, 200),
    argumentHint: meta["argument-hint"] || null,
    source,
    opensDialog: false,
  };
}

/**
 * The keys at the top of a skill or command file, between its "---" lines.
 * A value is the rest of its line, or, written as a block (`description: >`),
 * the indented lines under it joined into one.
 */
function frontmatter(text: string): Record<string, string> {
  const lines = (/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "").split("\n");
  const meta: Record<string, string> = {};

  lines.forEach((line, at) => {
    const match = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (!match) return;

    const [, key, value = ""] = match;
    const isBlock = /^[>|][+-]?$/.test(value.trim());
    const under = [];
    for (let next = at + 1; isBlock && next < lines.length && /^\s+\S/.test(lines[next]!); next++) under.push(lines[next]!.trim());

    meta[key!] = isBlock ? under.join(" ") : value.trim().replace(/^["']|["']$/g, "");
  });
  return meta;
}

function firstLine(text: string): string {
  const body = text.replace(/^---\n[\s\S]*?\n---/, "");
  return body.split("\n").find((line) => line.trim() && !line.startsWith("#"))?.trim() ?? "";
}

/** The plugins you have installed, each with the name its commands are prefixed with and where it lives. */
async function pluginFolders(home: string): Promise<Array<{ name: string; path: string }>> {
  try {
    const { plugins } = JSON.parse(await readFile(join(home, "plugins", "installed_plugins.json"), "utf8")) as {
      plugins?: Record<string, Array<{ installPath?: string }>>;
    };

    return Object.entries(plugins ?? {}).flatMap(([id, installs]) => {
      const path = installs.at(-1)?.installPath;
      // "superpowers@claude-plugins-official" is the plugin "superpowers".
      return path ? [{ name: id.split("@")[0] || basename(path), path }] : [];
    });
  } catch {
    return [];
  }
}
