import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { BrowserNotSetUp, installedVersion } from "../src/browser/availability";

/**
 * Stands in for `playwright-core` in the compiled engine (build.ts points the import here).
 *
 * The library cannot be compiled in. It finds its own files through `__dirname`, which
 * the compiler fixes to the folder it was BUILT in: the binary then looked for
 * `<the build machine's checkout>/node_modules/.../playwright-core/package.json` as it
 * started, and stopped on every machine but the one that built it (found 2026-12-09,
 * when the Windows build first ran on Windows).
 *
 * So it is not shipped. Conduit installs it into the data folder when the person asks
 * (src-tauri/src/browser_lib.rs), and this loads it from there the moment a browser is
 * first wanted. Loaded from disk, `__dirname` is the real folder again. Nothing of it is
 * in the binary, and `assertStandsAlone` in build.ts still holds.
 *
 * Looked up on every launch, never remembered, so installing needs no restart.
 */

/** `<data dir>/browser-lib`, named by main.ts as the engine starts. */
const libDir = () => process.env.CONDUIT_BROWSER_LIB ?? "";

interface Driver {
  launchPersistentContext: (...args: unknown[]) => Promise<unknown>;
}

function load(): Driver {
  const dir = libDir();
  const version =
    dir &&
    installedVersion({
      libDir: dir,
      exists: existsSync,
      read: (path) => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return null;
        }
      },
    });
  if (!version) throw new BrowserNotSetUp();

  let driver: unknown;
  try {
    // Missing, half unpacked or broken: all are "not set up". The person's way out is the same: the dock offers the install again, which replaces what is there.
    driver = (createRequire(import.meta.url)(join(dir, version, "package")) as { chromium?: unknown }).chromium;
  } catch {
    throw new BrowserNotSetUp();
  }
  if (typeof (driver as Driver | undefined)?.launchPersistentContext !== "function") throw new BrowserNotSetUp();
  return driver as Driver;
}

export const chromium = {
  // What the library itself then says (Chrome would not start) is its own to say, and is not caught here.
  launchPersistentContext: async (...args: unknown[]): Promise<unknown> => load().launchPersistentContext(...args),
};
