import { beforeEach, describe, expect, it } from "vitest";
import { forget, markEnded, markSpawned, runtimeOf } from "./sessionRuntime";

describe("sessionRuntime", () => {
  beforeEach(() => forget("a"));

  it("creates a default entry", () => {
    expect(runtimeOf("a")).toEqual({ spawned: false, spawnedDir: null, gen: 0, hint: null });
  });

  it("markSpawned records the directory", () => {
    markSpawned("a", "/x");
    expect(runtimeOf("a").spawned).toBe(true);
    expect(runtimeOf("a").spawnedDir).toBe("/x");
  });

  it("markEnded bumps gen, clears spawned and sets the hint", () => {
    markSpawned("a", "/x");
    expect(markEnded("a", "stopped")).toBe(1);
    const r = runtimeOf("a");
    expect(r.spawned).toBe(false);
    expect(r.gen).toBe(1);
    expect(r.hint).toBe("stopped");
    expect(markEnded("a", null)).toBe(2);
    expect(runtimeOf("a").hint).toBeNull();
  });

  it("forget removes the entry", () => {
    markEnded("a", "parked");
    forget("a");
    expect(runtimeOf("a").gen).toBe(0);
  });
});
