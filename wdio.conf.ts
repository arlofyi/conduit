import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { createContinuityDb } from "./e2e/continuityFixture";
import { e2eDataDirName } from "./src/e2eDataDirName";

/**
 * GUI end-to-end. Drives the REAL built app through WebdriverIO's embedded provider —
 * the only one that works on macOS, because there is no WKWebView driver and the
 * WebDriver server therefore runs inside the app itself.
 *
 * That is also why the app under test must be built with `--features wdio` and the
 * `tauri.wdio.conf.json` override: neither the plugin nor the global Tauri bridge may
 * exist in a shipped binary. See `src-tauri/build.rs` and `cli_shim.rs`'s guard tests.
 */

/**
 * Isolate the app under test from the developer's real Conduit. The service spawns the
 * app as a child of this process, so it inherits this; `e2e/cli-launcher.e2e.ts` passes
 * the same value to the shim, which is what makes the two agree on a data directory.
 * Set here rather than in a script so a bare `wdio run` cannot skip it.
 *
 * Every checkout shares this folder, and `onPrepare` wipes it, so two runs at once (two
 * worktrees) delete each other's state mid-spec. Both apps also serve WebDriver on 4445
 * by default: the second cannot bind it, and its specs then drive the FIRST run's app.
 * A run that must coexist with another sets its own folder and port:
 *   CONDUIT_E2E_DATA_DIR_NAME=ConduitTauri-e2e-<name> TAURI_WEBDRIVER_PORT=<port> pnpm test:e2e
 * (the name must match /^ConduitTauri-e2e[-\w]*$/; loading this config refuses anything else).
 */
export const E2E_DATA_DIR = e2eDataDirName(process.env.CONDUIT_E2E_DATA_DIR_NAME);
process.env.CONDUIT_DATA_DIR_NAME = E2E_DATA_DIR;

/**
 * A hermetic continuity database for every spec. The app reads `CONTINUITY_DB_PATH`
 * (`continuity_read::db_path`) instead of `~/.continuity/continuity.db`, so no spec ever
 * sees the developer's real sessions. Fixed path (not mkdtemp) because the launcher and
 * the workers each evaluate this module and must agree; `onPrepare` creates it fresh.
 * Only the specs write it -- the app never does.
 */
export const E2E_CONTINUITY_DB = join(
  tmpdir(),
  E2E_DATA_DIR === "ConduitTauri-e2e" ? "conduit-e2e-continuity" : `${E2E_DATA_DIR}-continuity`,
  "continuity.db",
);
process.env.CONTINUITY_DB_PATH = E2E_CONTINUITY_DB;

/**
 * A stand-in `ssh`, first on the app's PATH, so the Machines spec signs in to nothing
 * real. It runs its last argument (the command) in a local shell, and a hang-up
 * (`-O exit`) does nothing. Fixed path for the same reason as the database above;
 * `onPrepare` writes it. POSIX only: the Machines spec skips itself on Windows.
 */
export const E2E_BIN_DIR = join(tmpdir(), "conduit-e2e-bin");
if (platform() !== "win32") process.env.PATH = `${E2E_BIN_DIR}:${process.env.PATH ?? ""}`;

/**
 * The service SPAWNS this path, so on macOS it must be the executable inside the bundle
 * — a `.app` is a directory and spawning it fails with EACCES. It still has to be the
 * bundled copy rather than `target/debug/conduit-tauri`, because only the bundle carries
 * the Info.plist and the resources (the continuity plugin) the app reads at startup.
 */
const binary =
  platform() === "win32"
    ? resolve("src-tauri/target/debug/conduit-tauri.exe")
    : platform() === "darwin"
      ? resolve("src-tauri/target/debug/bundle/macos/Conduit.app/Contents/MacOS/conduit-tauri")
      : resolve("src-tauri/target/debug/conduit-tauri");

/** Where the app under test keeps its state — `store::data_dir`'s rule, in Node. */
export function e2eDataDir(): string {
  const base =
    platform() === "win32"
      ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : platform() === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
  return join(base, E2E_DATA_DIR);
}

/**
 * Every spec, listed from the directory rather than matched by a glob.
 *
 * The recursive glob this used (every `.e2e.ts` under `e2e/`) matched nothing in two places: in CI (the `e2e` workflow
 * exited "No specs found to run" on every push, so it had been testing nothing), and in
 * any checkout whose path has a dot-directory in it, such as a worktree under
 * `.claude/worktrees/`. An explicit list of files has no pattern to go wrong, and a
 * directory that cannot be read fails loudly here instead of reporting zero specs.
 */
function specFiles(): string[] {
  const dir = resolve("e2e");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".e2e.ts"))
    .sort()
    .map((f) => join(dir, f));
  if (files.length === 0) throw new Error(`no *.e2e.ts specs in ${dir}`);
  return files;
}

export const config: WebdriverIO.Config = {
  runner: "local",
  specs: specFiles(),
  // One app instance: the specs share the app's state deliberately (the second spec
  // asserts the FIRST one's project was not added twice).
  maxInstances: 1,
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": { application: binary },
    },
  ],
  services: ["@wdio/tauri-service"],
  framework: "mocha",
  reporters: ["spec"],
  logLevel: "warn",
  // A cold app boot plus a real agent spawn is slow; these are wall-clock budgets, not
  // expectations.
  mochaOpts: { ui: "bdd", timeout: 180_000 },

  /**
   * Start from an empty app. The previous run's projects survive in state.json and
   * share this spec's project NAME, so counting sidebar rows by name would see them and
   * the "not added twice" assertion would fail for a reason that is not a bug.
   *
   * Guarded on the marker: this deletes a directory, and it must only ever be the
   * harness's own.
   */
  onPrepare() {
    if (!/^ConduitTauri-e2e[-\w]*$/.test(E2E_DATA_DIR)) {
      throw new Error(`refusing to reset ${E2E_DATA_DIR}: not an e2e data directory`);
    }
    if (!process.env.CONDUIT_E2E_DATA_DIR_NAME !== !process.env.TAURI_WEBDRIVER_PORT) {
      console.warn("[e2e] set both CONDUIT_E2E_DATA_DIR_NAME and TAURI_WEBDRIVER_PORT to run beside another e2e run; one alone still collides");
    }
    rmSync(e2eDataDir(), { recursive: true, force: true });
    rmSync(dirname(E2E_CONTINUITY_DB), { recursive: true, force: true });
    mkdirSync(dirname(E2E_CONTINUITY_DB), { recursive: true });
    if (platform() !== "win32") {
      mkdirSync(E2E_BIN_DIR, { recursive: true });
      const ssh = join(E2E_BIN_DIR, "ssh");
      writeFileSync(ssh, '#!/bin/sh\ncase "$*" in *"-O exit"*) exit 0 ;; esac\nfor last; do :; done\nexec /bin/sh -c "$last"\n');
      chmodSync(ssh, 0o755);
    }
    // Needs the `sqlite3` CLI, which not every runner image has (the Windows one may not).
    // Only the Continuity-view spec writes this DB, and it skips itself when the file is
    // absent; every other spec only needs CONTINUITY_DB_PATH to point AWAY from the real
    // DB, which a missing file does just as well. So a failure here is a warning, never a
    // reason to take the whole run down.
    try {
      createContinuityDb(E2E_CONTINUITY_DB);
    } catch (e) {
      console.warn(
        `[e2e] could not create the Continuity fixture DB (is the sqlite3 CLI on PATH?): ${
          (e as Error).message
        }\n[e2e] the Continuity-view spec will be skipped; every other spec still runs.`,
      );
    }
  },
};
