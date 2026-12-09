import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { BrowserAvailability } from "@rooms/shared";
import paths from "./chromePaths.json";

/**
 * Whether the browser inside the app can be used on this computer.
 *
 * It needs two things Conduit does not ship. Google Chrome, which it runs without a
 * window; and the library that drives Chrome, which cannot be compiled into this binary
 * (runtime/browserLib.ts says why) and is installed by Conduit into the data folder when
 * the person asks. The browser is on exactly while both are there.
 *
 * Asked fresh every time, never remembered: the library may be installed, updated or
 * removed, and Chrome installed or deleted, while this runs. Nothing needs a restart.
 *
 * Conduit asks the same two questions itself, in Rust, for its welcome and its Settings
 * (src-tauri/src/browser_lib.rs). Both read chromePaths.json, so they cannot disagree
 * about where Chrome is looked for.
 */

/** The version of the library this code was written against. A test holds it to package.json. */
export const WANTED_VERSION = "1.65.2";

/** What every part of the browser says while it cannot be used. The window knows this sentence's code, not its words. */
export const BROWSER_NOT_SET_UP = "The browser is not set up on this computer. Set it up in Conduit's Settings, under General.";

/**
 * The driver library is not there, or is there and will not load. Its own kind of error,
 * so that it reaches the person as "not set up" and never as "Chrome would not start".
 */
export class BrowserNotSetUp extends Error {
  constructor() {
    super(BROWSER_NOT_SET_UP);
    this.name = "BrowserNotSetUp";
  }
}

/** The file in the library folder that names the installed version. A name, never a path. */
const CURRENT = "current";

interface Machine {
  /** `<data dir>/browser-lib`. */
  libDir: string;
  platform: string;
  env: Record<string, string | undefined>;
  home: string;
  exists: (path: string) => boolean;
  /** A small file's text, or null when it is not there. */
  read: (path: string) => string | null;
}

/** Where Chrome is looked for on a platform, with the home folder and Windows' variables filled in. */
export function chromePlaces(platform: string, env: Record<string, string | undefined>, home: string): string[] {
  const listed: readonly string[] = (paths as Record<string, string[]>)[platform] ?? [];
  const named = new Map(Object.entries(env).map(([name, value]) => [name.toLowerCase(), value]));

  return listed.flatMap((place) => {
    if (place.startsWith("~/")) return [`${home}/${place.slice(2)}`];

    // A place under a variable that is not set is not looked at: without its root it would be a path somewhere else.
    const variable = /^%([^%]+)%/.exec(place);
    if (!variable) return [place];
    const root = named.get(variable[1]!.toLowerCase());
    return root ? [root + place.slice(variable[0].length)] : [];
  });
}

/** The installed library's version, if `current` names one that is really there. */
export function installedVersion({ libDir, exists, read }: Pick<Machine, "libDir" | "exists" | "read">): string | null {
  const version = read(`${libDir}/${CURRENT}`)?.trim() ?? "";
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version) || version.includes("..")) return null;
  return exists(`${libDir}/${version}/package/package.json`) ? version : null;
}

export function availability(machine: Machine): BrowserAvailability {
  const libraryVersion = installedVersion(machine);

  return {
    chrome: chromePlaces(machine.platform, machine.env, machine.home).some(machine.exists),
    library: libraryVersion === WANTED_VERSION,
    libraryVersion,
    wantedVersion: WANTED_VERSION,
  };
}

export const browserReady = (found: BrowserAvailability): boolean => found.chrome && found.library;

/** The same question, asked of this computer. */
export function availabilityHere(libDir: string): BrowserAvailability {
  return availability({
    libDir,
    platform: process.platform,
    env: process.env,
    home: homedir(),
    exists: existsSync,
    read: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
  });
}
