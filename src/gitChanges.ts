// src/gitChanges.ts — reading the Changes list git gives us. NO Tauri / Zustand / React.
//
// Rust lists `git status --porcelain -uall` lines as they are (git.rs `changes`). Two of
// git's spellings are not file paths, and the list used to hand them on as if they were:
//
//   - a name with a space, a quote or a non-ASCII letter arrives QUOTED like a C string
//     (`"sub/keep me.ts"`, `"sub/caf\303\251.ts"`), measured with git 2.x;
//   - a rename arrives as `old -> new`.
//
// A row made from either opened a file that does not exist, and Discard was handed the same
// text. `realChanges` turns both into the path on disk.

/** Undo git's C-style quoting. Text that is not quoted comes back unchanged. */
export function unquoteGitPath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const enc = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      for (const b of enc.encode(ch)) bytes.push(b);
      continue;
    }
    const next = body[++i];
    if (next === undefined) break;
    const octal = /^[0-7]{1,3}/.exec(body.slice(i));
    if (octal) {
      bytes.push(parseInt(octal[0], 8) & 0xff);
      i += octal[0].length - 1;
      continue;
    }
    const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 };
    if (next in simple) bytes.push(simple[next]);
    else for (const b of enc.encode(next)) bytes.push(b); // \" and \\ and anything else
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Where a quoted token starting at 0 ends (index after the closing quote), or -1. */
function quotedEnd(s: string): number {
  if (!s.startsWith('"')) return -1;
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === '"') return i + 1;
  }
  return -1;
}

/**
 * The path on disk a status line names. For a rename or a copy (`R`, `C`) that is the NEW
 * side of `old -> new`; either side may be quoted.
 */
export function changedPath(status: string, raw: string): string {
  if (status === "R" || status === "C") {
    const end = quotedEnd(raw);
    const arrow = end >= 0 ? (raw.startsWith(" -> ", end) ? end : -1) : raw.indexOf(" -> ");
    if (arrow >= 0) return unquoteGitPath(raw.slice(arrow + 4));
  }
  return unquoteGitPath(raw);
}

/** The list with every `path` a real path (see the file header). */
export function realChanges<T extends { status: string; path: string }>(list: readonly T[]): T[] {
  return list.map((c) => {
    const path = changedPath(c.status, c.path);
    return path === c.path ? c : { ...c, path };
  });
}

/** Past this many folders one remount is cheaper than relisting each. */
export const RELIST_CAP = 60;

/**
 * Which folders of the file tree to list again after a new Changes read: every folder above
 * a path that entered or left the list ("" is the root). Paths are git's, with "/".
 *
 * Nothing else tells the tree that an AGENT made, removed or renamed a file: it listed a
 * folder once and kept that until Refresh, which also folds every folder shut. A changed
 * path is what a new, deleted or renamed file looks like in git. Files git ignores are not
 * seen this way and still need Refresh.
 *
 * `prev` is null for the first read of a folder (the tree has just listed itself). Answers
 * "remount" past `RELIST_CAP` folders (a checkout of another branch by path, a huge write).
 */
export function dirsToRelist(
  prev: readonly string[] | null,
  next: readonly string[],
): string[] | "remount" {
  if (prev === null) return [];
  const before = new Set(prev);
  const after = new Set(next);
  const dirs = new Set<string>();
  const add = (path: string) => {
    let p = path.replace(/\/+$/, "");
    for (;;) {
      const i = p.lastIndexOf("/");
      p = i < 0 ? "" : p.slice(0, i);
      dirs.add(p);
      if (p === "") return;
    }
  };
  for (const p of after) if (!before.has(p)) add(p);
  for (const p of before) if (!after.has(p)) add(p);
  return dirs.size > RELIST_CAP ? "remount" : [...dirs];
}
