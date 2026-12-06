/**
 * Opening a file an agent named, on the phone. The computer maps the name (`fsresolve`);
 * these are the pure decisions around that call.
 */
import { findFileRefs } from "./fileLinks";
import { normPath } from "./files";

/** When the computer does not answer `fsresolve` (it predates it), a plain relative path can
 * still be tried as written. An absolute path cannot: the phone never knows the session root. */
export function fallbackPath(token: string): { path: string; line: number | null } | null {
  const ref = findFileRefs(token.trim())[0];
  const raw = ref ? ref.path : token.trim();
  if (!raw || /^([\\/~]|[A-Za-z]:[\\/])/.test(raw) || raw.split(/[\\/]/).includes("..")) return null;
  const path = normPath(raw);
  return path ? { path, line: ref?.line ?? null } : null;
}

/** "src/a.ts" -> what to say when it is not in the session's folder. */
export function notFoundText(token: string): string {
  return `Couldn't find ${token} in this session's folder on your computer.`;
}
