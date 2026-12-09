// Join a native root with a git-style (forward-slash) relative path so the result
// string-compares equal to paths the file tree / registry produce natively. On
// Windows the tree's paths use backslashes; a "/"-joined variant of the same file
// would key a DUPLICATE tab and Monaco model.

export function joinPath(dir: string, rel: string): string {
  const winSep = dir.includes("\\");
  const sep = winSep ? "\\" : "/";
  const relNative = winSep ? rel.replace(/\//g, "\\") : rel;
  return (dir.endsWith(sep) ? dir : dir + sep) + relNative;
}

/** The prefix under which `joinPath(dir, …)` results live (for startsWith checks). */
export function dirPrefix(dir: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir : dir + sep;
}

/** Whether `path` lies under `dir` (not `dir` itself), whichever separator the paths use. */
export function isUnder(dir: string, path: string): boolean {
  return path.startsWith(dirPrefix(dir));
}

/**
 * Whether a file-tree drag of `dragPath` may be dropped into `targetDir`: not where it
 * already is, not onto itself, and not into its own subfolder. The tree used to test the
 * last with a "/" by hand, so on Windows (backslashes) a folder could be dropped into
 * itself and the move then failed in the file system.
 */
export function canMoveInto(dragPath: string | null, targetDir: string): boolean {
  if (!dragPath) return false;
  const trimmed = dragPath.replace(/[/\\]+$/, "");
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const parent = i < 0 ? trimmed : i === 0 ? "/" : trimmed.slice(0, i);
  if (targetDir === parent) return false;
  return targetDir !== dragPath && !isUnder(dragPath, targetDir);
}

/** `path` is `dir` itself or lies under it. */
export function atOrUnder(dir: string, path: string): boolean {
  return path === dir || isUnder(dir, path);
}

/**
 * Where `path` is after `from` (a file, or a folder above it) was renamed or moved to `to`.
 * Null when the move does not touch it.
 */
export function movedPath(from: string, to: string, path: string): string | null {
  if (path === from) return to;
  return isUnder(from, path) ? to + path.slice(from.length) : null;
}
