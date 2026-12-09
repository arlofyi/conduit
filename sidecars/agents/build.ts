/**
 * Compiles the sidecar into ONE executable: no Node, no node_modules beside it.
 *
 *   bun run build.ts [--target <rust triple>] [--out <file>]   one system (default: this one)
 *   bun run build.ts --universal [--out <file>]                 both Macs, joined with lipo
 *
 * By default the binary lands where Tauri looks for an external binary:
 * `src-tauri/binaries/conduit-agents-<target triple>`.
 *
 * The one thing done to the program on the way: every `node:sqlite` import (this
 * sidecar's and open-graph-memory's) is pointed at runtime/sqlite.ts, because Bun has no
 * `node:sqlite`. `bunx --bun vitest run --config vitest.bun.config.ts` runs the whole
 * test suite against that same substitution.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const here = import.meta.dir;

/** The Rust target triple for the machine this runs on, as Tauri names external binaries. */
function targetTriple(): string {
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch as "arm64" | "x64"];
  const os = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[
    process.platform as "darwin" | "linux" | "win32"
  ];
  if (!arch || !os) throw new Error(`No target triple known for ${process.platform} ${process.arch}`);
  return `${arch}-${os}`;
}

/** `--name value`, or undefined. */
function flag(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** Bun's name for a Rust target triple it can compile for. */
const BUN_TARGET: Record<string, string> = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
};

/** Tauri looks for an external binary under this name: the triple, and `.exe` on Windows. */
function binaryName(triple: string): string {
  return `conduit-agents-${triple}${triple.includes("windows") ? ".exe" : ""}`;
}

/** Compiles the sidecar for one target into `outfile`. */
async function compile(triple: string, outfile: string): Promise<void> {
  mkdirSync(dirname(outfile), { recursive: true });
  const target = BUN_TARGET[triple];
  if (!target) throw new Error(`Cannot build the agents engine for ${triple}`);

  const result = await Bun.build({
    entrypoints: [resolve(here, "src/main.ts")],
    minify: false,
    compile: { outfile, target: target as never },
    plugins: [
      {
        name: "node-sqlite-on-bun",
        setup(build) {
          build.onResolve({ filter: /^node:sqlite$/ }, () => ({ path: resolve(here, "runtime/sqlite.ts") }));
          // Left out, not compiled in, and loaded from the data folder instead: see runtime/browserLib.ts.
          build.onResolve({ filter: /^playwright-core$/ }, () => ({ path: resolve(here, "runtime/browserLib.ts") }));
        },
      },
    ],
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  assertStandsAlone(outfile);
  console.log(`built ${outfile}`);
}

/**
 * The binary must run on a machine that has never seen this checkout. A library that
 * finds its files through `__dirname` gets THIS folder's path fixed into the binary, and
 * then works here, and in CI (which runs what it just built, in the same folder), and
 * nowhere else. Nothing but running it elsewhere shows that, so the build itself refuses:
 * the path of this folder must not appear in what it made.
 */
function assertStandsAlone(outfile: string): void {
  const built = readFileSync(outfile);
  for (const spelling of [here, here.replaceAll("/", "\\")]) {
    const at = built.indexOf(spelling);
    if (at === -1) continue;
    const around = built.subarray(Math.max(0, at - 60), at + spelling.length + 140).toString("latin1").replace(/[^\x20-\x7e]+/g, " ");
    console.error(`The binary names the folder it was built in, so it would only run here:\n  ...${around}...`);
    console.error("Something compiled in finds its own files by path. Leave it out of the build (see runtime/browserLib.ts).");
    process.exit(1);
  }
}

const binaries = resolve(here, "../../src-tauri/binaries");

if (process.argv.includes("--universal")) {
  // A macOS release is one app for both kinds of Mac (`--target universal-apple-darwin`),
  // and Tauri then looks for ONE engine named for that target. Each half is compiled on
  // its own and the two are joined with `lipo`, as Tauri joins the app itself.
  const halves = ["aarch64-apple-darwin", "x86_64-apple-darwin"].map((triple) => ({
    triple,
    file: resolve(binaries, `conduit-agents-${triple}`),
  }));
  for (const half of halves) await compile(half.triple, half.file);

  const universal = flag("--out") ? resolve(flag("--out")!) : resolve(binaries, "conduit-agents-universal-apple-darwin");
  const joined = Bun.spawnSync(["lipo", "-create", "-output", universal, ...halves.map((half) => half.file)], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (joined.exitCode !== 0) process.exit(joined.exitCode ?? 1);
  console.log(`built ${universal}`);
} else {
  const triple = flag("--target") ?? targetTriple();
  await compile(triple, flag("--out") ? resolve(flag("--out")!) : resolve(binaries, binaryName(triple)));
}
