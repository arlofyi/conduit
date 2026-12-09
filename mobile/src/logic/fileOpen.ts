/**
 * Opening a file an agent named, on the phone. The computer maps the name (`fsresolve`);
 * these are the pure decisions around that call.
 */
import { findFileRefs } from "./fileLinks";
import { fsErrorText, normPath } from "./files";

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

/** Absolute on any desktop (`/x`, `~/x`, `C:\\x`). */
function isAbsolute(token: string): boolean {
  return /^([\\/~]|[A-Za-z]:[\\/])/.test(token.trim());
}

/** Why a tapped name did not open. The computer answers "not available" for an absolute path
 * outside the session's folder (the phone can read only inside it), and its generic wording
 * read as "the phone can't open files at all". */
export function openFailedText(token: string, error: string): string {
  if (error === "not found") return notFoundText(token);
  if (error === "not available" && isAbsolute(token)) {
    return `${token.trim()} is outside this session's folder. The phone can open only files inside the folder the session works in.`;
  }
  return fsErrorText(error);
}
