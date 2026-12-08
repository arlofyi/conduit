import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The same tests, run on Bun with `node:sqlite` replaced by runtime/sqlite.ts: the
 * combination the shipped binary is made of. `pnpm test` (Node, the real node:sqlite) says
 * the program is right; this says the shim behaves the same under it.
 *
 *   bunx --bun vitest run --config vitest.bun.config.ts
 */
export default defineConfig({
  resolve: {
    alias: { "node:sqlite": fileURLToPath(new URL("./runtime/sqlite.ts", import.meta.url)) },
  },
  test: {
    // open-graph-memory imports node:sqlite itself; inlined so the alias reaches it.
    server: { deps: { inline: ["open-graph-memory"] } },
  },
});
