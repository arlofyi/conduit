import type { ReplyStep } from "@rooms/shared";
import { basename, isAbsolute, relative } from "node:path";
import { wordsOf } from "../connectors/words";
import { FLEET_SERVER } from "./conduitLead";
import type { WakeAccess } from "./runtime";

/**
 * Turns one tool call into the step it is: which file was read, what was
 * searched for. Paths are given from the repo's root, with the repo's name in
 * front when a product's lead has several to read from. How a step is put
 * into words is decided in packages/shared/src/steps.ts.
 */
export function stepOf(toolName: string, toolInput: unknown, access: WakeAccess): ReplyStep {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const roots = access.kind === "repo" ? access.roots : [];
  const where = text("path") ? { where: shortPath(text("path"), roots) } : {};

  switch (toolName) {
    case "Read":
      return { kind: "read", subject: shortPath(text("file_path"), roots) };
    case "Glob":
      return { kind: "find", subject: clip(text("pattern")), ...where };
    case "Grep":
      return { kind: "search", subject: clip(text("pattern")), ...where };
    case "WebSearch":
      return { kind: "web_search", subject: clip(text("query")) };
    case "WebFetch":
      return { kind: "web_page", subject: hostOf(text("url")) };
    default:
      if (toolName.startsWith(FLEET_PREFIX)) return fleetStep(toolName.slice(FLEET_PREFIX.length), text);
      return access.kind === "service" ? serviceStep(toolName) : { kind: "other", subject: toolName };
  }
}

const FLEET_PREFIX = `mcp__${FLEET_SERVER}__`;

/**
 * A call to Conduit's fleet server by a project's Lead. Starting a session and sending
 * one more work are the steps Rooms already shows for its own sessions, with the
 * session's name as the label it is found again by. The rest are named in words.
 */
function fleetStep(tool: string, text: (key: string) => string): ReplyStep {
  switch (tool) {
    case "fleet_spawn":
      return { kind: "start_session", subject: "this project", label: clip(text("name") || "Worker") };
    case "fleet_send":
      return { kind: "message_session", subject: "this project", label: clip(text("id")) };
    case "fleet_list":
      return { kind: "sessions", subject: "this project" };
    default:
      return { kind: "tool", subject: wordsOf(tool.replace(/^fleet_/, "")) };
  }
}

/** A service's tool, named the way a person would say it: "mcp__linear__create_issue" is "create issue". */
function serviceStep(toolName: string): ReplyStep {
  const ownName = toolName.split("__").slice(2).join("__") || toolName;
  return { kind: "tool", subject: wordsOf(ownName) };
}

const MAX_SHOWN = 80;

function clip(value: string): string {
  return value.length > MAX_SHOWN ? `${value.slice(0, MAX_SHOWN)}...` : value;
}

/** A path as someone working in the repo would say it. One outside every root is shown whole. */
function shortPath(path: string, roots: readonly string[]): string {
  if (!isAbsolute(path)) return clip(path);

  for (const root of roots) {
    const fromRoot = relative(root, path);
    if (fromRoot.startsWith("..") || isAbsolute(fromRoot)) continue;

    const inRepo = fromRoot || ".";
    return clip(roots.length > 1 ? `${basename(root)}/${inRepo}` : inRepo);
  }
  return clip(path);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return clip(url);
  }
}
