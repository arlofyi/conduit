import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { FolderEntry, FoldersResponse } from "@rooms/shared";
import { expand } from "../settings/folders";

/**
 * Looking at folders on this Mac, for choosing which one a project is. It
 * reads names and nothing else: no file is opened, and nothing is changed.
 */

/** A folder with more sub-folders than this is listed up to here. Nobody picks the 400th by eye. */
const FOLDERS_MAX = 300;

/** Thrown for a path that cannot be a project's folder. Its message is a sentence fit for the screen. */
export class NotAFolder extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotAFolder";
  }
}

/**
 * The folder a typed path names, as the one real path it has on disk. Two
 * spellings of the same folder (a symlink, a trailing slash) come out equal,
 * so the same folder cannot be added as two projects.
 */
export async function resolveFolder(typed: string): Promise<string> {
  const path = expand(typed.trim());
  if (!isAbsolute(path)) throw new NotAFolder("Give the whole path, starting from / or ~.");

  const entry = await stat(path).catch(() => null);
  if (!entry) throw new NotAFolder("There is no folder at that path.");
  if (!entry.isDirectory()) throw new NotAFolder("That is a file. A project is a folder.");

  return realpath(path);
}

/** True when git keeps a repo, or a worktree of one, in this folder. */
export const isGitRepo = (path: string) => stat(join(path, ".git")).then(() => true, () => false);

/** The sub-folders of a folder, by name. With no path, of your home folder. */
export async function listFolders(typed: string | undefined): Promise<FoldersResponse> {
  const path = await resolveFolder(typed || homedir());

  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new NotAFolder("Rooms is not allowed to look inside that folder.");
  });

  const names = entries
    // A symlink to a folder is followed when it is opened, and is simply not listed here.
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));

  const listed = names.slice(0, FOLDERS_MAX);
  const folders = await Promise.all(
    listed.map(async (name): Promise<FolderEntry> => {
      const folder = join(path, name);
      return { name, path: folder, isRepo: await isGitRepo(folder) };
    }),
  );

  const parent = dirname(path);
  return {
    path,
    parent: parent === path ? null : parent,
    isRepo: await isGitRepo(path),
    folders,
    truncated: names.length > listed.length,
  };
}
