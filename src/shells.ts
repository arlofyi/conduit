// Pure model for a session's list of shells in the right column. Persisted by
// the caller (localStorage under SHELLS_KEY); nothing here touches storage,
// React or the store, so it runs under the node-env vitest.
//
// Ids are shared with Rust, which recognises exactly `<session>::term` and
// `<session>::term-<k>` with k in [a-z0-9]{1,16}. Nothing else may leave here.

export const SHELLS_KEY = "conduit.shells";

export interface Shell {
  id: string;
  name: string;
}
export type ShellMap = Record<string, Shell[]>;

const TOKEN = /^[a-z0-9]{1,16}$/;
const NAME_MAX = 40;
const DEFAULT_NAME = "shell";
const NUMBERED = /^shell (\d+)$/;

export function firstShellId(sessionId: string): string {
  return `${sessionId}::term`;
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function cleanName(raw: string): string {
  const n = raw.trim().slice(0, NAME_MAX).trim();
  return n === "" ? DEFAULT_NAME : n;
}

function validId(sessionId: string, id: string): boolean {
  if (id === firstShellId(sessionId)) return true;
  const prefix = `${sessionId}::term-`;
  return id.startsWith(prefix) && TOKEN.test(id.slice(prefix.length));
}

/**
 * The session a shell id belongs to, or null when `id` is not a shell id. The same grammar
 * as Rust's `shell_ids::owner`: `<session>::term` or `<session>::term-<k>`, `k` in
 * `[a-z0-9]{1,16}`, the session non-empty and free of `::term`.
 */
export function shellOwner(id: string): string | null {
  const i = id.indexOf("::term");
  if (i <= 0) return null;
  const session = id.slice(0, i);
  return validId(session, id) ? session : null;
}

function defaultShells(sessionId: string): Shell[] {
  return [{ id: firstShellId(sessionId), name: "shell 1" }];
}

// fromEntries defines own properties, so a "__proto__" key cannot rewrite the prototype.
function withEntry(map: ShellMap, key: string, list: Shell[]): ShellMap {
  const entries = Object.entries(map).filter(([k]) => k !== key);
  entries.push([key, list]);
  return Object.fromEntries(entries);
}

export function parseShells(raw: string | null): { map: ShellMap; corrupt: boolean } {
  if (raw === null) return { map: {}, corrupt: false };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { map: {}, corrupt: true };
  }
  if (v === null) return { map: {}, corrupt: false };
  if (typeof v !== "object" || Array.isArray(v)) return { map: {}, corrupt: true };
  const entries: [string, Shell[]][] = [];
  for (const [key, list] of Object.entries(v as Record<string, unknown>)) {
    if (key === "" || key === "__proto__" || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const kept: Shell[] = [];
    for (const item of list) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const { id, name } = item as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || typeof name !== "string") continue;
      if (!validId(key, id) || seen.has(id)) continue;
      seen.add(id);
      kept.push({ id, name: cleanName(name) });
    }
    entries.push([key, kept]);
  }
  return { map: Object.fromEntries(entries), corrupt: false };
}

export function shellsOf(map: ShellMap, sessionId: string): Shell[] {
  const list = has(map, sessionId) ? map[sessionId] : undefined;
  return list && list.length > 0 ? list : defaultShells(sessionId);
}

export function addShell(map: ShellMap, sessionId: string, token: string): { map: ShellMap; shell: Shell } {
  if (!TOKEN.test(token)) throw new Error(`invalid shell token: ${token}`);
  const current = shellsOf(map, sessionId);
  const id = `${sessionId}::term-${token}`;
  if (current.some((s) => s.id === id)) throw new Error(`shell already exists: ${id}`);
  let highest = 0;
  for (const s of current) {
    const m = NUMBERED.exec(s.name);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  const shell = { id, name: `shell ${highest + 1}` };
  return { map: withEntry(map, sessionId, [...current, shell]), shell };
}

export function closeShell(map: ShellMap, sessionId: string, shellId: string): ShellMap {
  const current = shellsOf(map, sessionId);
  if (!current.some((s) => s.id === shellId)) return { ...map };
  const rest = current.filter((s) => s.id !== shellId);
  return withEntry(map, sessionId, rest.length > 0 ? rest : defaultShells(sessionId));
}

export function renameShell(map: ShellMap, sessionId: string, shellId: string, name: string): ShellMap {
  const trimmed = name.trim();
  if (trimmed === "") return { ...map };
  const current = shellsOf(map, sessionId);
  if (!current.some((s) => s.id === shellId)) return { ...map };
  const next = current.map((s) => (s.id === shellId ? { ...s, name: cleanName(trimmed) } : s));
  return withEntry(map, sessionId, next);
}

export function pruneShells(map: ShellMap, liveSessionIds: Set<string>): ShellMap {
  return Object.fromEntries(Object.entries(map).filter(([k]) => liveSessionIds.has(k)));
}

export function allShells(map: ShellMap, sessionIds: string[]): { sessionId: string; shell: Shell }[] {
  const out: { sessionId: string; shell: Shell }[] = [];
  for (const sessionId of sessionIds) for (const shell of shellsOf(map, sessionId)) out.push({ sessionId, shell });
  return out.sort((a, b) => (a.shell.id < b.shell.id ? -1 : a.shell.id > b.shell.id ? 1 : 0));
}
