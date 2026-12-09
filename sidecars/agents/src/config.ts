import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_GATE_MODEL } from "./leads/ollamaGate";

/** Everything the sidecar reads from its environment, resolved once at boot. */
export interface Config {
  /** Where Rooms keeps rooms.db and its runtime file. */
  dataDir: string;
  /** Where Conduit keeps state.json. Read only. */
  conduitDataDir: string;
  /** The tmux server Rooms keeps its own sessions on. */
  tmuxSocket: string;
  /** The port the HTTP API listens on, on 127.0.0.1 only. */
  port: number;
  /** Browser origins allowed to call the API. */
  allowedOrigins: string[];
  /** How leads authenticate. Without a key, the Agent SDK uses the local Claude Code login. */
  leadAuth: "api_key" | "claude_login";
  /**
   * The gate: what decides who an untagged message is for. Jev (TypeSafe's
   * classifier) when its key is set, otherwise a local model served by Ollama.
   */
  gate: { jevKey: string | null; url: string; model: string };
  /**
   * Where memory gets its vectors: an Ollama server and an embedding model
   * on it. Without it, agents keep their notes and have no memory.
   */
  memory: { embedUrl: string; embedModel: string };
  /**
   * Running inside Conduit, as its agents engine, rather than as Rooms' own sidecar.
   * Conduit decides who may read or type into a session (private sessions, its input
   * gate), so everything here that reaches a session, a terminal or the browser is closed:
   * the tools (leads/appTools.ts), the routes (`isBlockedWhenEmbedded`) and the timers
   * that serve them (main.ts). The rest is unchanged, so the two stay one program.
   */
  embedded: boolean;
  /** Conduit's pid when embedded. The sidecar exits once that process is gone. */
  parentPid: number | null;
  /**
   * The `claude` to run. The Agent SDK normally runs the one in its own package folder,
   * which does not exist in a single compiled binary, so Conduit names the one it found.
   */
  claudePath: string | null;
}

/**
 * Route prefixes that answer "not found" when embedded. Whole path segments only.
 *
 * `/api/now` and `/api/timeline` are here because they READ sessions: Now reads each
 * Claude session's transcript and, for one waiting on the person, its terminal screen;
 * the timeline reads when each was working. Both walk every session in Conduit's
 * state.json, private ones included, without passing Conduit's private-session rule. No
 * Conduit screen calls either (its Now page is built from Conduit's own state, and reads
 * upcoming runs from `/api/schedules`).
 */
export const EMBEDDED_BLOCKED_PATHS = [
  "/api/sessions",
  "/api/session-tools",
  "/api/browser",
  "/api/now",
  "/api/timeline",
] as const;

export function isBlockedWhenEmbedded(path: string): boolean {
  return EMBEDDED_BLOCKED_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

const DEFAULT_ORIGINS = ["http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost"];

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const APP_SUPPORT = join(homedir(), "Library", "Application Support");
const DEFAULT_PORT = 8530;

function loadEnvFile(): void {
  const path = join(REPO_ROOT, ".env.local");
  if (existsSync(path)) process.loadEnvFile(path);
}

/** Treats an empty value the same as an unset one, so a blank line in .env.local is harmless. */
function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function loadConfig(): Config {
  loadEnvFile();

  // An empty key would make the SDK try it and fail, instead of falling back to the login.
  if (!env("ANTHROPIC_API_KEY")) delete process.env.ANTHROPIC_API_KEY;

  return {
    dataDir: env("ROOMS_DATA_DIR") ?? join(APP_SUPPORT, "ConduitRooms"),
    conduitDataDir: env("CONDUIT_DATA_DIR") ?? join(APP_SUPPORT, "ConduitTauri"),
    tmuxSocket: env("ROOMS_TMUX_SOCKET") ?? "rooms",
    port: Number(env("ROOMS_SIDECAR_PORT") ?? DEFAULT_PORT),
    allowedOrigins: originsFrom(env("ROOMS_ALLOWED_ORIGINS")) ?? DEFAULT_ORIGINS,
    leadAuth: env("ANTHROPIC_API_KEY") ? "api_key" : "claude_login",
    gate: {
      jevKey: env("TYPESAFE_API_KEY") ?? null,
      url: env("ROOMS_GATE_URL") ?? "http://127.0.0.1:11434",
      model: env("ROOMS_GATE_MODEL") ?? DEFAULT_GATE_MODEL,
    },
    memory: {
      embedUrl: env("ROOMS_MEMORY_EMBED_URL") ?? "http://127.0.0.1:11434",
      // The one open-graph-memory was measured with.
      embedModel: env("ROOMS_MEMORY_EMBED_MODEL") ?? "bge-m3",
    },
    // The exact flag only: "true" or "yes" must not half-switch a program between two roles.
    embedded: env("CONDUIT_EMBEDDED") === "1",
    parentPid: pidFrom(env("CONDUIT_PARENT_PID")),
    claudePath: env("CONDUIT_CLAUDE_PATH") ?? null,
  };
}

/** A comma-separated list of origins, or nothing when none is named. */
function originsFrom(value: string | undefined): string[] | undefined {
  const origins = (value ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
  return origins.length > 0 ? origins : undefined;
}

/** A real process id, or null. Never 0 or below: signalling those reaches a whole group. */
function pidFrom(value: string | undefined): number | null {
  const pid = Number(value);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}
