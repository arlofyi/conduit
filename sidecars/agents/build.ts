/**
 * Compiles the sidecar into ONE executable: no Node, no node_modules beside it.
 *
 *   bun run build.ts [--out <file>]
 *
 * By default the binary lands where Tauri looks for an external binary:
 * `src-tauri/binaries/conduit-agents-<target triple>`.
 *
 * The one thing done to the program on the way: every `node:sqlite` import (this
 * sidecar's and open-graph-memory's) is pointed at runtime/sqlite.ts, because Bun has no
 * `node:sqlite`. `bunx --bun vitest run --config vitest.bun.config.ts` runs the whole
 * test suite against that same substitution.
 */
import { mkdirSync } from "node:fs";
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

const outFlag = process.argv.indexOf("--out");
const outfile =
  outFlag === -1
    ? resolve(here, "../../src-tauri/binaries", `conduit-agents-${targetTriple()}`)
    : resolve(process.argv[outFlag + 1] ?? "");

mkdirSync(dirname(outfile), { recursive: true });

const result = await Bun.build({
  entrypoints: [resolve(here, "src/main.ts")],
  target: "bun",
  minify: false,
  compile: { outfile },
  plugins: [
    {
      name: "node-sqlite-on-bun",
      setup(build) {
        build.onResolve({ filter: /^node:sqlite$/ }, () => ({ path: resolve(here, "runtime/sqlite.ts") }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(`built ${outfile}`);
