// Tools an app plugin gives the coding agents. Pure: no store, no Tauri. The `invoke`
// calls that send a list to Rust and answer a call live in api.ts, host.ts and index.ts.

import { envPairs } from "./service";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema?: object;
  run: (args: unknown, ctx: { sessionId: string }) => unknown | Promise<unknown>;
}

export interface ToolSpec { name: string; description: string; inputSchema: object }

// The limits Rust enforces (`plugin_tools_set`).
const NAME = /^[a-z][a-z0-9_]{0,47}$/;
const DESCRIPTION_MAX = 2048;
const SCHEMA_MAX = 16 * 1024;
/** Rust's `MAX_TOOLS_PER_PLUGIN` (tied by a test). */
export const MAX_TOOLS = 32;

/** What agents see: `mcp__<server>__<tool>`, with the server named after the plugin id. */
export const FULL_NAME_MAX = 64;
export function fullToolName(pluginId: string, toolName: string): string {
  return `mcp__conduit-plugins__${pluginId.replace(/[.-]/g, "_")}__${toolName}`;
}

const bytes = (s: string): number => new TextEncoder().encode(s).length;

function bad(field: string, want: string): never {
  throw new TypeError(`addTool: ${field} must be ${want}`);
}

export function checkTool(t: unknown): ToolDef {
  if (typeof t !== "object" || t === null) throw new TypeError("addTool: expects an object");
  const a = t as Record<string, unknown>;
  if (typeof a.name !== "string" || !NAME.test(a.name) || a.name.includes("__")) {
    bad("name", "1 to 48 characters: a lowercase letter, then lowercase letters, digits or single `_` (no `__`)");
  }
  if (typeof a.description !== "string" || a.description === "" || bytes(a.description) > DESCRIPTION_MAX
    || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(a.description)) {
    bad("description", `a string of 1 to ${DESCRIPTION_MAX} bytes, with no control characters but newline and tab`);
  }
  if (typeof a.run !== "function") bad("run", "a function");
  let inputSchema: object | undefined;
  if (a.inputSchema !== undefined) {
    const s = a.inputSchema as Record<string, unknown> | null;
    if (typeof s !== "object" || s === null || Array.isArray(s) || s.type !== "object") {
      bad("inputSchema", 'an object with `type: "object"` when given');
    }
    let json: string | undefined;
    try { json = JSON.stringify(s); } catch { json = undefined; }
    if (json === undefined || bytes(json) > SCHEMA_MAX) bad("inputSchema", `plain JSON of at most ${SCHEMA_MAX} bytes`);
    inputSchema = JSON.parse(json) as object;
  }
  return { name: a.name, description: a.description, inputSchema, run: a.run as ToolDef["run"] };
}

export function toSpec(t: ToolDef): ToolSpec {
  return { name: t.name, description: t.description, inputSchema: t.inputSchema ?? { type: "object" } };
}

export const TOOL_TIMEOUT_TEXT = "The tool did not finish in time.";

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : String(e);
}

/** Runs a handler and turns whatever happens (a value, a throw, a timeout) into what Rust
 *  expects. Never throws. Nothing is cut here: Rust truncates a result over 256 KiB. */
export async function answer(
  run: ToolDef["run"], args: unknown, ctx: { sessionId: string }, timeoutMs: number,
): Promise<{ ok: boolean; text: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: boolean; text: string }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, text: TOOL_TIMEOUT_TEXT }), timeoutMs);
  });
  const done = (async () => {
    try {
      const fn = run; // unbound: the handler gets no `this`
      const v = await fn(args, ctx);
      if (typeof v === "string") return { ok: true, text: v };
      if (v === undefined) return { ok: true, text: "" };
      const text = JSON.stringify(v, null, 2);
      return { ok: true, text: text === undefined ? "" : text };
    } catch (e) {
      return { ok: false, text: messageOf(e) };
    }
  })();
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** What a contributed MCP server runs, as the manifest writes it: a stdio server's command
 *  and arguments joined by spaces, then its environment (`envPairs`) in parentheses; an
 *  http server's url. */
function serverRuns(s: unknown): string {
  const o = (typeof s === "object" && s !== null ? s : {}) as { command?: unknown; args?: unknown; env?: unknown; url?: unknown };
  if (typeof o.command === "string" && o.command !== "") {
    const args = Array.isArray(o.args) ? o.args.filter((a): a is string => typeof a === "string") : [];
    const env = envPairs(o.env);
    return [o.command, ...args].join(" ") + (env ? ` (environment: ${env})` : "");
  }
  return typeof o.url === "string" ? o.url : "";
}

/** What the approval dialog and the Plugins row list as given to agents. Each server names
 *  what it runs: `1 MCP server: api — node ${pluginDir}/server.js`. */
export function agentGifts(manifest: { contributes?: { skills?: string[]; mcpServers?: Record<string, unknown> } }): string[] {
  const out: string[] = [];
  const skills = manifest.contributes?.skills ?? [];
  if (skills.length) out.push(`${skills.length} ${plural(skills.length, "skill", "skills")}: ${skills.join(", ")}`);
  const servers = Object.entries(manifest.contributes?.mcpServers ?? {});
  if (servers.length) {
    const each = servers.map(([name, s]) => {
      const runs = serverRuns(s);
      return runs ? `${name} — ${runs}` : name;
    });
    out.push(`${servers.length} ${plural(servers.length, "MCP server", "MCP servers")}: ${each.join("; ")}`);
  }
  return out;
}

export interface ToolCall { callId: string; plugin: string; tool: string; args: unknown; session: string }

/** Decides one agent call: finds the tool and answers, whatever happens. Never throws. */
export async function serveCall(
  find: (plugin: string, tool: string) => ToolDef | undefined,
  call: ToolCall,
  timeoutMs: number,
): Promise<{ callId: string; ok: boolean; text: string }> {
  const tool = find(call.plugin, call.tool);
  if (!tool) return { callId: call.callId, ok: false, text: "No such tool." };
  const r = await answer(tool.run, call.args, { sessionId: String(call.session ?? "") }, timeoutMs);
  return { callId: call.callId, ...r };
}

export interface ToolMirror { set(specs: ToolSpec[]): void; close(): Promise<void> }

/**
 * Keeps Rust's list of a plugin's tools equal to the latest one, sending one list at a time.
 * `close` makes the end state "cleared": it drops a queued list, waits for the one in
 * flight, then clears exactly once. Nothing sent after it. Never rejects.
 */
export function toolMirror(
  send: (specs: ToolSpec[]) => Promise<void>,
  clear: () => Promise<void>,
  onError: (what: string, e: unknown) => void,
): ToolMirror {
  let inFlight: Promise<void> | null = null;
  let pending: ToolSpec[] | null = null;
  let closing: Promise<void> | null = null;
  const pump = async (first: ToolSpec[]): Promise<void> => {
    let next: ToolSpec[] | null = first;
    while (next) {
      try { await send(next); } catch (e) { onError("tools were refused", e); }
      next = closing ? null : pending;
      pending = null;
    }
    inFlight = null;
  };
  return {
    set(specs) {
      if (closing) return;
      if (inFlight) { pending = specs; return; }
      inFlight = pump(specs);
    },
    close() {
      if (closing) return closing;
      pending = null;
      closing = (async () => {
        await inFlight;
        try { await clear(); } catch (e) { onError("could not withdraw its tools", e); }
      })();
      return closing;
    },
  };
}
