/** Reading a value this app stored for itself, without trusting it.
 *
 *  `localStorage` outlives the build that wrote it and can be edited by hand, so a stored
 *  value may be absent, not JSON, JSON of another shape (`null`, `5`, `[]`), or the right
 *  shape with one field of the wrong type. A reader that returns `JSON.parse(raw)` as its
 *  type hands that to the store's initializer, and a throw there is a blank window.
 *
 *  Pure and store-free (store.ts cannot be imported under the node-env vitest). */

import type { McpServer } from "./agents";

/** Parse `raw` and pass it through `guard`. Never throws: an absent value, invalid JSON, a
 *  guard that returns null and a guard that throws all answer `fallback`. */
export function readJson<T>(raw: string | null | undefined, guard: (v: unknown) => T | null, fallback: T): T {
  if (raw === null || raw === undefined || raw === "") return fallback;
  try {
    return guard(JSON.parse(raw)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `defaults` with each field replaced by the stored one ONLY when the stored value has
 *  the default's type (and, where `allowed` lists values for the key, is one of them). A
 *  field holding a plain object is read the same way, one level down. Keys the defaults do
 *  not have are dropped. So the result always has the defaults' shape. */
export function likeDefaults<T extends object>(
  defaults: T,
  stored: unknown,
  allowed: Partial<Record<keyof T, readonly unknown[]>> = {},
): T {
  if (!isRecord(stored)) return { ...defaults };
  const out = { ...defaults } as Record<string, unknown>;
  for (const [k, d] of Object.entries(defaults as Record<string, unknown>)) {
    const s = stored[k];
    if (isRecord(d)) {
      out[k] = likeDefaults(d, s);
    } else if (typeof s === typeof d && s !== null && !Array.isArray(s)) {
      const list = allowed[k as keyof T];
      if (!list || list.includes(s)) out[k] = s;
    }
  }
  return out as T;
}

export type McpStored = { servers: McpServer[]; enabled: Record<string, string[]> };

const isStr = (v: unknown): v is string => typeof v === "string";

function mcpServerFrom(v: unknown): McpServer | null {
  if (!isRecord(v) || !isStr(v.name) || v.name === "") return null;
  if (v.transport !== "stdio" && v.transport !== "http") return null;
  const s: McpServer = { name: v.name, transport: v.transport };
  if (isStr(v.command)) s.command = v.command;
  if (Array.isArray(v.args) && v.args.every(isStr)) s.args = v.args;
  if (isStr(v.url)) s.url = v.url;
  if (Array.isArray(v.env)) {
    s.env = v.env.filter(
      (p): p is [string, string] => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isStr(p[1]),
    );
  }
  if (isStr(v.serviceId)) s.serviceId = v.serviceId;
  return s;
}

/** The MCP registry (`conduit.mcp`) from a parsed value, or null when the value is not a
 *  registry at all. A server with no name or an unknown transport is dropped (it could not
 *  be applied to an agent); an optional field of the wrong type is dropped from its server;
 *  two servers may not share a name. */
export function mcpStateFrom(v: unknown): McpStored | null {
  if (!isRecord(v) || !Array.isArray(v.servers)) return null;
  const servers: McpServer[] = [];
  for (const raw of v.servers) {
    const s = mcpServerFrom(raw);
    if (s && !servers.some((x) => x.name === s.name)) servers.push(s);
  }
  const enabled: Record<string, string[]> = {};
  if (isRecord(v.enabled)) {
    for (const [name, agents] of Object.entries(v.enabled)) {
      if (name === "__proto__" || !Array.isArray(agents)) continue;
      enabled[name] = agents.filter(isStr);
    }
  }
  return { servers, enabled };
}
