import { describe, expect, it } from "vitest";
import { shellSpawnDir, spawnTarget } from "./spawnArgs";

describe("spawnTarget", () => {
  it("an agent id is its own owner", () => {
    expect(spawnTarget("abc")).toEqual({ ownerId: "abc", shellOnly: false });
  });
  it("every shell id form names its session", () => {
    expect(spawnTarget("abc::term")).toEqual({ ownerId: "abc", shellOnly: true });
    expect(spawnTarget("abc::term-k1")).toEqual({ ownerId: "abc", shellOnly: true });
  });
  it("a malformed shell-looking id is not a shell", () => {
    expect(spawnTarget("abc::term-BAD")).toEqual({ ownerId: "abc::term-BAD", shellOnly: false });
  });
});

describe("shellSpawnDir", () => {
  const base = { projectPath: "/p", hasWorktree: false };
  it("the row's own directory wins", () => {
    expect(shellSpawnDir({ ...base, given: "/x", baseDir: "/wt" })).toBe("/x");
  });
  it("else the shell base, never anything drift-aware", () => {
    expect(shellSpawnDir({ ...base, given: undefined, baseDir: "/wt" })).toBe("/wt");
  });
  it("else the project root", () => {
    expect(shellSpawnDir({ ...base, given: undefined, baseDir: undefined })).toBe("/p");
  });
  it("a worktree session with no base yet is not ready", () => {
    expect(
      shellSpawnDir({ given: undefined, baseDir: undefined, projectPath: "/p", hasWorktree: true }),
    ).toBeNull();
  });
});
