import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error node builtins are deliberately untyped (see tsconfig.json "types")
import { readdirSync, readFileSync } from "node:fs";

/**
 * PDF.js's character maps and standard fonts, served from the app itself (`/pdfjs/...`):
 * the PDF viewer fetches nothing from the network (stage 5). Emitted into the build, and
 * served from node_modules by the dev server.
 */
function pdfjsAssets() {
  const base = "node_modules/pdfjs-dist";
  const dirs = ["cmaps", "standard_fonts"];
  return {
    name: "conduit-pdfjs-assets",
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { end: (b: unknown) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/pdfjs\/(cmaps|standard_fonts)\/([A-Za-z0-9_.-]+)$/.exec((req.url ?? "").split("?")[0]);
        if (!m) return next();
        try {
          res.end(readFileSync(`${base}/${m[1]}/${m[2]}`));
        } catch {
          next();
        }
      });
    },
    generateBundle(this: { emitFile: (f: { type: "asset"; fileName: string; source: Uint8Array }) => void }) {
      for (const d of dirs) {
        for (const f of readdirSync(`${base}/${d}`) as string[]) {
          this.emitFile({ type: "asset", fileName: `pdfjs/${d}/${f}`, source: readFileSync(`${base}/${d}/${f}`) });
        }
      }
    },
  };
}

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
// Another Tauri app's dev server may already hold 1420 (they all default to it).
// CONDUIT_DEV_PORT moves this one; pair it with a matching `tauri dev --config`
// devUrl override so the webview looks at the same port.
// @ts-expect-error process is a nodejs global
const port = Number(process.env.CONDUIT_DEV_PORT) || 1420;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), pdfjsAssets()],

  resolve: {
    alias: {
      "@agents": "/src/agents",
      "@rooms/shared": "/sidecars/agents/shared/src/index.ts",
    },
  },

  // Monaco is a large ESM tree with CJS interop; pre-bundle it so dev cold-start and
  // the packaged `tauri build` resolve its entrypoints deterministically. (Phase 0 spike;
  // validated to be required for the offline packaged worker load.)
  optimizeDeps: {
    include: ["monaco-editor"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: port + 1,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
