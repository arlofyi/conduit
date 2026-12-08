import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { ChangedFile, ChangeState, FileDiff, SessionChanges } from "@rooms/shared";

const run = promisify(execFile);

/**
 * What a session has changed: the files in its folder that differ from the
 * last commit, and how each one differs. Everything here asks git, and only
 * ever reads. Nothing is staged, discarded or committed from Rooms.
 *
 * Every git call is an argument list handed to the program itself. No shell
 * sees a file name, so a name can never be run as a command.
 */

/** A diff longer than this is cut. One file's changes beyond it are a rewrite, better read in an editor. */
export const DIFF_MAX_BYTES = 200_000;

/** Lines are counted in this many untracked files at most, and only in ones up to this size. */
const UNTRACKED_COUNTED = 200;
const COUNTED_MAX_BYTES = 1_000_000;

export class NotInRepo extends Error {
  constructor() {
    super("That file is not in this session's folder.");
    this.name = "NotInRepo";
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Like git(), for a question whose "no" is an error exit: no upstream, no commits yet. */
const ask = (cwd: string, args: readonly string[]) => git(cwd, args).then((out) => out.trim(), () => null);

export async function readChanges(cwd: string): Promise<SessionChanges> {
  const top = await ask(cwd, ["rev-parse", "--show-toplevel"]);
  if (top === null) return { repo: false, branch: null, base: null, ahead: null, files: [] };

  const [status, counts, branch, cutFrom] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    // A repo with no commit yet has no HEAD to compare against. Every file in it is untracked anyway.
    git(cwd, ["diff", "--numstat", "-z", "HEAD"]).catch(() => ""),
    ask(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    baseOf(cwd),
  ]);

  const lines = parseNumstat(counts);
  const files = parseStatus(status).map((file) => ({ ...file, ...(lines.get(file.path) ?? {}) }));

  const untracked = files.filter((file) => file.state === "untracked").slice(0, UNTRACKED_COUNTED);
  await Promise.all(
    untracked.map(async (file) => {
      file.added = await countLines(join(top, file.path));
      file.removed = file.added === null ? null : 0;
    }),
  );

  return { repo: true, branch: branch === "HEAD" ? null : branch, ...cutFrom, files };
}

/**
 * For a session in a worktree of its own: the branch the main checkout is on,
 * which is what the worktree was cut from, and how many commits the session
 * has made on top of it. A session in the main checkout has no base.
 */
async function baseOf(cwd: string): Promise<Pick<SessionChanges, "base" | "ahead">> {
  const none = { base: null, ahead: null };

  const worktrees = await ask(cwd, ["worktree", "list", "--porcelain"]);
  const here = await ask(cwd, ["rev-parse", "--show-toplevel"]);
  const main = /^worktree (.+)$/m.exec(worktrees ?? "")?.[1];
  if (!main || !here || resolve(main) === resolve(here)) return none;

  const base = await ask(main, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!base || base === "HEAD") return none;

  const ahead = await ask(cwd, ["rev-list", "--count", `${base}..HEAD`]);
  return ahead === null ? none : { base, ahead: Number(ahead) };
}

type Listed = Pick<ChangedFile, "path" | "from" | "state"> & Pick<ChangedFile, "added" | "removed">;

/**
 * Reads `git status --porcelain=v1 -z`. Each entry is two status letters, a
 * space and a path, ended by a NUL. A rename is followed by one more entry:
 * the old name, with no letters.
 */
export function parseStatus(output: string): Listed[] {
  const entries = output.split("\0");
  const files: Listed[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;

    const letters = entry.slice(0, 2);
    const state = stateOf(letters);
    // A rename or a copy names where it came from in the entry that follows.
    const from = /[RC]/.test(letters) ? (entries[++i] ?? null) : null;

    if (state) files.push({ path: entry.slice(3), from, state, added: null, removed: null });
  }

  return files;
}

function stateOf(letters: string): ChangeState | null {
  if (letters === "??") return "untracked";
  if (letters === "!!") return null;
  if (letters.includes("R")) return "renamed";
  if (letters.includes("D")) return "deleted";
  if (letters.includes("A") || letters.includes("C")) return "added";
  return "modified";
}

/**
 * Reads `git diff --numstat -z`: added, removed and path, tab separated, each
 * ended by a NUL. A rename leaves the path empty and gives the old and new
 * names as the next two entries. A binary file has "-" for both counts.
 */
export function parseNumstat(output: string): Map<string, Pick<ChangedFile, "added" | "removed">> {
  const entries = output.split("\0");
  const counts = new Map<string, Pick<ChangedFile, "added" | "removed">>();

  for (let i = 0; i < entries.length; i++) {
    const [added, removed, path] = entries[i]!.split("\t");
    if (added === undefined || removed === undefined || path === undefined) continue;

    // The new name is the one status lists the file under.
    const name = path === "" ? entries[(i += 2)] : path;
    if (!name) continue;

    const binary = added === "-";
    counts.set(name, { added: binary ? null : Number(added), removed: binary ? null : Number(removed) });
  }

  return counts;
}

/** How many lines a file has, or null when it is binary, too large to be worth reading, or gone. */
async function countLines(path: string): Promise<number | null> {
  try {
    const { size } = await stat(path);
    if (size > COUNTED_MAX_BYTES) return null;

    const file = await open(path, "r");
    try {
      const { buffer } = await file.read(Buffer.alloc(size), 0, size, 0);
      if (buffer.includes(0)) return null;

      const breaks = buffer.reduce((count, byte) => count + (byte === 0x0a ? 1 : 0), 0);
      // A last line without a line break at its end is still a line.
      return size === 0 || buffer[size - 1] === 0x0a ? breaks : breaks + 1;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/**
 * A path from a request, checked to lie inside the repo. The folder is never
 * taken from a request. Only the file within it is, and one that climbs out
 * of the folder ("../../etc/passwd", an absolute path) is refused.
 */
export function pathInRepo(repo: string, path: string): string {
  const inside = relative(repo, resolve(repo, path));
  if (!path || isAbsolute(path) || inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new NotInRepo();
  }
  return inside;
}

/** One file's changes against the last commit. A file git has never seen is shown as all added. */
export async function readDiff(cwd: string, path: string): Promise<FileDiff> {
  const top = await ask(cwd, ["rev-parse", "--show-toplevel"]);
  if (top === null) throw new NotInRepo();

  const file = pathInRepo(top, path);
  const tracked = (await ask(top, ["ls-files", "--error-unmatch", "--", file])) !== null;

  const text = tracked
    ? await git(top, ["diff", "--no-color", "--no-ext-diff", "HEAD", "--", file]).catch(() => "")
    : await againstNothing(top, file);

  // In place of a diff it will not draw, git writes one line saying the two files differ. A diff's own
  // lines all begin with "+", "-" or a space, so that line at the start of a line is never file content.
  if (/^Binary files .* differ$/m.test(text)) {
    return { path: file, binary: true, truncated: false, diff: "" };
  }

  const truncated = Buffer.byteLength(text) > DIFF_MAX_BYTES;
  return { path: file, binary: false, truncated, diff: truncated ? cutAtLine(text, DIFF_MAX_BYTES) : text };
}

/** `git diff --no-index` exits 1 when the two sides differ, which here is always. Its output is the diff all the same. */
async function againstNothing(top: string, file: string): Promise<string> {
  try {
    return await git(top, ["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", file]);
  } catch (cause) {
    return String((cause as { stdout?: string }).stdout ?? "");
  }
}

function cutAtLine(text: string, bytes: number): string {
  const cut = Buffer.from(text).subarray(0, bytes).toString("utf8");
  return cut.slice(0, cut.lastIndexOf("\n") + 1);
}
