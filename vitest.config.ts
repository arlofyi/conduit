import { defineConfig } from "vitest/config";
import path from "path";

// Node env only — the registry is framework-agnostic and never imports monaco,
// so its ref-count / dirty logic is exercised with a fake model (no DOM).
export default defineConfig({
  resolve: {
    alias: {
      "@agents": path.resolve(__dirname, "src/agents"),
      "@rooms/shared": path.resolve(__dirname, "sidecars/agents/shared/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
