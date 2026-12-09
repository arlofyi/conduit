// Tools an app plugin gives the coding agents. Pure: no store, no Tauri. The `invoke`
// calls that send a list to Rust and answer a call live in api.ts, host.ts and index.ts.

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

const bytes = (s: string): number => new TextEncoder().encode(s).length;

function bad(field: string, want: string): never {
  throw new TypeError(`addTool: ${field} must be ${want}`);
}

export function checkTool(t: unknown): ToolDef {
  if (typeof t !== "object" || t === null) throw new TypeError("addTool: expects an object");
  const a = t as Record<string, unknown>;
  if (typeof a.name !== "string" || !NAME.test(a.name)) {
    bad("name", "1 to 48 characters: a lowercase letter, then lowercase letters, digits or `_`");
  }
  if (typeof a.description !== "string" || a.description === "" || bytes(a.description) > DESCRIPTION_MAX) {
    bad("description", `a string of 1 to ${DESCRIPTION_MAX} bytes`);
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

/** Runs a handler and turns whatever happens into what Rust expects. Never throws. */
export async function answer(
  run: ToolDef["run"], args: unknown, ctx: { sessionId: string }, timeoutMs: number,
): Promise<{ ok: boolean; text: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: boolean; text: string }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, text: TOOL_TIMEOUT_TEXT }), timeoutMs);
  });
  const done = (async () => {
    try {
      const v = await run(args, ctx);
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

/** What the approval dialog and the Plugins row list as given to agents. */
export function agentGifts(manifest: { contributes?: { skills?: string[]; mcpServers?: Record<string, unknown> } }): string[] {
  const out: string[] = [];
  const skills = manifest.contributes?.skills ?? [];
  if (skills.length) out.push(`${skills.length} ${plural(skills.length, "skill", "skills")}: ${skills.join(", ")}`);
  const servers = Object.keys(manifest.contributes?.mcpServers ?? {});
  if (servers.length) out.push(`${servers.length} ${plural(servers.length, "MCP server", "MCP servers")}: ${servers.join(", ")}`);
  return out;
}
