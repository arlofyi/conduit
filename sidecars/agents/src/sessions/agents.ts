import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentInfo } from "@rooms/shared";

const run = promisify(execFile);

/**
 * The agents a session can run: command-line programs that work in a
 * terminal. The list and each one's flags follow Conduit's adapters
 * (conduit src-tauri/src/agent.rs), so a session started here behaves like
 * one started there.
 */
export interface AgentCli {
  id: string;
  label: string;
  /** The program's name on your PATH. */
  binary: string;
  /**
   * True when the agent tells Rooms what it is doing as it goes. The others
   * are judged from the outside, by whether their terminal is printing.
   */
  reports: boolean;
  /** The command that starts a new conversation. */
  fresh(launch: Launch): string[];
  /** The command that picks a conversation back up. Null when the agent cannot, and a resume starts afresh. */
  resume(launch: Launch): string[] | null;
  /** What goes before the first message on the command line. Empty when the message is simply the last word. */
  briefFlag: string[];
}

export interface Launch {
  /** The id the conversation is, or will be, known by to the agent. */
  conversationId: string;
  /** Claude Code settings that make the session report to Rooms. */
  claudeSettings: string;
  /** A file naming the tools Rooms gives the session: the tracker it shares with you and the leads. */
  toolsConfig: string;
  permissionMode: string;
  model: string | null;
  effort: string | null;
}

const option = (flag: string, value: string | null) => (value ? [flag, value] : []);

function claude(launch: Launch, conversation: string[]): string[] {
  return [
    "claude",
    ...conversation,
    "--settings",
    launch.claudeSettings,
    // Added to your own tool servers, not in place of them.
    "--mcp-config",
    launch.toolsConfig,
    // "default" is Claude's own behaviour, so it is not said.
    ...(launch.permissionMode === "default" ? [] : ["--permission-mode", launch.permissionMode]),
    ...option("--model", launch.model),
    ...option("--effort", launch.effort),
  ];
}

export const AGENTS: readonly AgentCli[] = [
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    reports: true,
    fresh: (launch) => claude(launch, ["--session-id", launch.conversationId]),
    resume: (launch) => claude(launch, ["--resume", launch.conversationId]),
    briefFlag: [],
  },
  {
    id: "codex",
    label: "Codex",
    binary: "codex",
    reports: false,
    fresh: ({ model, effort }) => ["codex", ...option("-m", model), ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : [])],
    resume: () => null,
    briefFlag: [],
  },
  {
    id: "conduitcode",
    label: "Conduit Code",
    binary: "conduit-code",
    reports: false,
    fresh: ({ model, effort }) => ["conduit-code", ...option("--model", model), ...option("--effort", effort)],
    resume: ({ conversationId, model, effort }) => [
      "conduit-code",
      ...option("--model", model),
      ...option("--effort", effort),
      "--resume",
      conversationId,
    ],
    briefFlag: [],
  },
  {
    id: "gemini",
    label: "Gemini",
    binary: "gemini",
    reports: false,
    fresh: () => ["gemini"],
    resume: () => null,
    briefFlag: [],
  },
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    reports: false,
    fresh: () => ["opencode"],
    resume: () => null,
    briefFlag: ["--prompt"],
  },
  {
    id: "antigravity",
    label: "Antigravity",
    binary: "agy",
    reports: false,
    fresh: () => ["agy"],
    resume: () => null,
    briefFlag: ["--prompt-interactive"],
  },
  {
    id: "hermes",
    label: "Hermes",
    binary: "hermes",
    reports: false,
    fresh: ({ conversationId, model, effort }) => [
      "hermes",
      "chat",
      "-c",
      conversationId,
      "--create-if-missing",
      ...option("--model", model),
      ...option("--reasoning", effort),
    ],
    resume: ({ conversationId }) => ["hermes", "chat", "-c", conversationId],
    briefFlag: ["-q"],
  },
];

export const agentCli = (id: string) => AGENTS.find((agent) => agent.id === id) ?? null;

/**
 * A model or effort is put on a command line. Anything but a plain name is
 * refused, so a pasted value can never carry a second command with it
 * (Conduit's fix 842a4af, where a line break in a model name did exactly that).
 */
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$/;

export const isPlainName = (value: string) => PLAIN_NAME.test(value);

// ---- Which agents are installed ----

/**
 * The shell a session runs under: yours, as a login shell and an interactive
 * one, because that is what puts tools like nvm and Homebrew on the PATH.
 */
export const userShell = () => process.env.SHELL || "/bin/zsh";

const FOUND_FOR_MS = 60_000;
let found: { at: number; agents: AgentInfo[] } | null = null;

/** Every agent, with whether its program is on your PATH. Looked up in your own shell, and remembered for a minute. */
export async function detectAgents(): Promise<AgentInfo[]> {
  if (found && Date.now() - found.at < FOUND_FOR_MS) return found.agents;

  const names = AGENTS.map((agent) => agent.binary).join(" ");
  const script = `for b in ${names}; do printf '%s\\t%s\\n' "$b" "$(command -v "$b")"; done`;

  const { stdout } = await run(userShell(), ["-i", "-l", "-c", script], { env: sessionEnv(), timeout: 15_000 }).catch(() => ({
    stdout: "",
  }));

  const paths = new Map(
    stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((parts): parts is [string, string] => parts.length === 2),
  );

  const agents = await Promise.all(
    AGENTS.map(async (agent) => {
      const path = paths.get(agent.binary)?.trim() || null;
      return { id: agent.id, label: agent.label, installed: path !== null, version: path && (await versionOf(path)) };
    }),
  );

  found = { at: Date.now(), agents };
  return agents;
}

/** What the program says its version is, or null when it will not say quickly. */
async function versionOf(path: string): Promise<string | null> {
  const { stdout } = await run(path, ["--version"], { env: sessionEnv(), timeout: 4_000 }).catch(() => ({ stdout: "" }));
  return /\d+\.\d+[\w.-]*/.exec(stdout)?.[0] ?? null;
}

/**
 * The environment sessions start from: a short list taken from the
 * sidecar's own, and nothing else.
 *
 * It is a list of what to pass, not of what to hold back, because a list of
 * what to hold back only covers what someone thought of. The sidecar's
 * environment once carried CONDUIT_SESSION_ID (it had been started from
 * inside a Conduit session), nobody had thought of that, and every session
 * Rooms started reported to Conduit as that session.
 *
 * Little is lost by passing so little. A session's agent is started by your
 * login shell (hosted.ts), which builds the rest the way your own terminal
 * does: PATH from your profile, your keys, your version managers.
 */
export function sessionEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TERM: "xterm-256color", COLORTERM: "truecolor" };

  for (const [name, value] of Object.entries(from)) {
    if (value !== undefined && (PASSED_ON.has(name) || PASSED_ON_PREFIXES.some((prefix) => name.startsWith(prefix)))) env[name] = value;
  }

  // PATH is how tmux itself is found. Started through pnpm, the sidecar's PATH also
  // leads into Rooms' own node_modules, and a session must not pick up a tool from there.
  if (env.PATH) env.PATH = env.PATH.split(":").filter((folder) => !folder.includes("node_modules")).join(":");
  return env;
}

/**
 * Who you are and where your things are, which the login shell needs before
 * it can read your profile, and what cannot be found again from inside a
 * terminal: your language, your time zone, and the agent that holds your
 * SSH keys, without which git cannot push.
 */
const PASSED_ON = new Set(["HOME", "USER", "LOGNAME", "SHELL", "PATH", "TMPDIR", "LANG", "LANGUAGE", "TZ", "SSH_AUTH_SOCK", "__CF_USER_TEXT_ENCODING"]);

/** Locale settings and the XDG folders, which come as families. */
const PASSED_ON_PREFIXES = ["LC_", "XDG_"];
