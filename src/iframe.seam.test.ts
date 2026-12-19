import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readdirSync, readFileSync, statSync } from "node:fs";
// @ts-expect-error same reason as above
import { join } from "node:path";

/**
 * The app has ONE frame: the page an agent wrote, beside its chat.
 *
 * The window's policy allows a frame from any port of this computer
 * (`frame-src http://127.0.0.1:*` in tauri.conf.json), because the engine's port is not
 * known at build time. That is acceptable only while nothing else in the app makes a
 * frame, and while the one that exists is sealed: scripts allowed, no origin of its own
 * to read the app with, and loaded from an address, never filled from a string (a frame
 * filled from a string takes on the window's own policy and runs nothing).
 */

const ONLY = "src/agents/features/artifact/PageDock.tsx";

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, acc);
    else if (/\.(ts|tsx)$/.test(entry)) acc.push(path.replace(/\\/g, "/"));
  }
  return acc;
}

describe("iframe seam", () => {
  const withFrames = sourceFiles("src").filter(
    (file) => !file.endsWith(".test.ts") && /<iframe|createElement\(["']iframe/.test(readFileSync(file, "utf8")),
  );

  it("has one frame in the whole app, the page dock's", () => {
    expect(withFrames).toEqual([ONLY]);
  });

  it("keeps that frame sealed", () => {
    const source = readFileSync(ONLY, "utf8");
    expect(source).toContain('sandbox="allow-scripts"');
    expect(source).not.toContain("allow-same-origin");
    expect(source).not.toMatch(/srcDoc=/);
  });

  it("allows frames from this computer only", () => {
    const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(conf.app.security.csp["frame-src"]).toBe("http://127.0.0.1:*");
  });

  it("media_src_names_nothing_remote: audio and video play only from bytes Rust read", () => {
    const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(conf.app.security.csp["media-src"]).toBe("'self' blob: data:");
  });
});
