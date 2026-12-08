import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AccountFolderResponse, DataFolderResponse } from "@rooms/shared";

/**
 * The two folders Settings deals with: one you type, for a Claude account,
 * and Rooms' own, which it shows you and can open in Finder.
 */

/** The files Claude Code leaves in a config folder once someone has signed in there. */
const SIGN_IN_FILES = [".claude.json", ".credentials.json"];

/** Where Claude Code keeps the login a Mac has without any account being set up. */
const OWN_LOGIN = join(homedir(), ".claude");

/** Looks at a folder typed for an account. Nothing is created or changed. */
export async function checkAccountFolder(typed: string): Promise<AccountFolderResponse> {
  const path = expand(typed.trim());
  const answer = (problem: string | null, signedIn = false) => ({ path, problem, signedIn });

  if (!isAbsolute(path)) return answer("Give the whole path, starting from / or ~.");
  if (path === OWN_LOGIN) return answer("That is this Mac's own login, which every session can already use.");

  const entry = await stat(path).catch(() => null);
  if (!entry) return answer("There is no folder at that path.");
  if (!entry.isDirectory()) return answer("That is a file. An account needs a folder.");

  const found = await Promise.all(SIGN_IN_FILES.map((name) => exists(join(path, name))));
  return answer(null, found.some(Boolean));
}

/** A typed path with "~" resolved. One that is not absolute comes back as it was, for the caller to refuse. */
export function expand(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return isAbsolute(path) ? resolve(path) : path;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

/** What is in Rooms' data folder, in the words the Data page uses. */
const DATA_FILES = [
  { name: "rooms.db", holds: "Your rooms, messages, briefs, tasks and settings" },
  { name: "connector-secrets.json", holds: "Sign-ins for the services you connected. Readable only by you" },
  { name: "sessions", holds: "What Rooms needs to run sessions in its own terminals" },
  { name: "sidecar.json", holds: "Where the app finds its sidecar. Rewritten on every start" },
];

export async function describeDataFolder(dataDir: string): Promise<DataFolderResponse> {
  const files = await Promise.all(
    DATA_FILES.map(async ({ name, holds }) => {
      const entry = await stat(join(dataDir, name)).catch(() => null);
      return entry ? [{ name, holds, bytes: entry.isFile() ? entry.size : null }] : [];
    }),
  );
  return { path: dataDir, files: files.flat() };
}

/** Opens Rooms' data folder in Finder. It takes no path from the request, so it can open nothing else. */
export function revealDataFolder(dataDir: string): void {
  execFile("open", [dataDir], (error) => {
    if (error) console.error("[sidecar] could not open the data folder:", error);
  });
}
