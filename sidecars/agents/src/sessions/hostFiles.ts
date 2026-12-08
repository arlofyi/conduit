import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_PREFIX, routes } from "@rooms/shared";
import { RUNTIME_FILE, TOKEN_HEADER } from "../runtimeFile";

/**
 * The files Rooms keeps on disk for the sessions it hosts. They are written
 * again on every boot, so an update to Rooms updates them, and a session
 * started months ago picks up the new ones the next time it uses them.
 */
export interface HostFiles {
  /** tmux's settings for the server Rooms' sessions live on. */
  tmuxConfig: string;
  /** Claude Code settings that make a session report what it is doing. */
  claudeSettings: string;
  /** Where the first message of a session waits, for the moment between starting it and it being read. */
  briefsDir: string;
  /** The secret a session's tools carry. Unlike the app's token it outlives a restart, because sessions do. */
  toolsToken: string;
  /** Writes the file that tells one session's agent where its Rooms tools are, and returns its path. */
  writeToolsConfig(sessionId: string, port: number): string;
}

/** What a session's agent is told about at each of these moments. */
const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PostToolUse", "Notification", "Stop", "SessionEnd"];

export function writeHostFiles(dataDir: string): HostFiles {
  const dir = join(dataDir, "sessions");
  const briefsDir = join(dir, "briefs");
  mkdirSync(briefsDir, { recursive: true, mode: 0o700 });

  const hook = join(dir, "report.sh");
  writeFileSync(hook, reportScript(dataDir), { mode: 0o700 });
  // An existing file keeps its old mode through a rewrite. It must be runnable.
  chmodSync(hook, 0o700);

  const claudeSettings = join(dir, "claude-settings.json");
  // The command is a line of shell, and the data folder has a space in its name.
  const run = [{ hooks: [{ type: "command", command: shellQuote(hook) }] }];
  writeFileSync(claudeSettings, JSON.stringify({ hooks: Object.fromEntries(HOOK_EVENTS.map((event) => [event, run])) }, null, 2));

  const tmuxConfig = join(dir, "tmux.conf");
  writeFileSync(tmuxConfig, TMUX_CONFIG);

  const toolsToken = readOrMake(join(dir, "tools-token"));
  const toolsDir = join(dir, "tools");
  mkdirSync(toolsDir, { recursive: true, mode: 0o700 });

  return {
    tmuxConfig,
    claudeSettings,
    briefsDir,
    toolsToken,

    writeToolsConfig(sessionId, port) {
      const path = join(toolsDir, `${sessionId}.json`);
      const server = {
        type: "http",
        url: `http://127.0.0.1:${port}${routes.sessionTools(sessionId)}`,
        headers: { [TOKEN_HEADER]: toolsToken },
      };

      writeFileSync(path, JSON.stringify({ mcpServers: { rooms: server } }, null, 2), { mode: 0o600 });
      return path;
    },
  };
}

/**
 * Tells Rooms what a session is doing. Claude Code runs it at each step and
 * hands it the event as JSON on standard input.
 *
 * A session outlives the sidecar that started it, and every sidecar has a new
 * port and token. So nothing about the sidecar is baked in: the script reads
 * where it is each time. With no sidecar running it does nothing, quietly,
 * because a session must never stall on Rooms being closed.
 */
function reportScript(dataDir: string): string {
  return `#!/bin/sh
# Written by Conduit Rooms on every start. Edits here are lost.
[ -n "$ROOMS_SESSION_ID" ] || exit 0

runtime=${shellQuote(join(dataDir, RUNTIME_FILE))}
[ -r "$runtime" ] || exit 0

port=$(sed -n 's/.*"port": *\\([0-9]*\\).*/\\1/p' "$runtime")
token=$(sed -n 's/.*"token": *"\\([^"]*\\)".*/\\1/p' "$runtime")
[ -n "$port" ] && [ -n "$token" ] || exit 0

curl --silent --max-time 2 --output /dev/null \\
  --request POST --header "${TOKEN_HEADER}: $token" --header "content-type: application/json" \\
  --data-binary @- "http://127.0.0.1:$port${API_PREFIX}/sessions/$ROOMS_SESSION_ID/report" || true
exit 0
`;
}

/** A secret kept in a file only you can read, made the first time it is asked for. */
function readOrMake(path: string): string {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();

  const secret = randomBytes(32).toString("hex");
  writeFileSync(path, secret, { mode: 0o600 });
  return secret;
}

const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * Your own ~/.tmux.conf is not read: a prefix key or a status bar meant for
 * your terminal would get in the way of an agent's.
 */
const TMUX_CONFIG = `# Written by Conduit Rooms on every start. Edits here are lost.

# No status line: the app draws its own chrome around the terminal.
set -g status off

# Agents print a lot. This is how far back a terminal can be scrolled.
set -g history-limit 50000

# Escape is a key agents use. Do not wait to see if it starts a sequence.
set -s escape-time 0

set -g default-terminal "tmux-256color"
set -g focus-events on
set -s extended-keys on
set -g allow-passthrough on

# A session that fails to start keeps its terminal, so the reason can be read.
set -g remain-on-exit failed

# The terminal is the size of whoever looked at it last.
set -g window-size latest
`;
