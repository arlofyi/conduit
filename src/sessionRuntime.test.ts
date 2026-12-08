import { beforeEach, describe, expect, it } from "vitest";
import { endShellsOf, forget, forgetShellsOf, markEnded, markSpawned, runtimeOf } from "./sessionRuntime";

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

describe("a session's shells", () => {
  beforeEach(() => {
    for (const id of ["s", "s::term", "s::term-k1", "t::term", "s2::term"]) forget(id);
  });

  it("endShellsOf ends every spawned shell of that session and nothing else", () => {
    markSpawned("s", "/p");
    markSpawned("s::term", "/p");
    markSpawned("s::term-k1", "/p");
    markSpawned("t::term", "/q");
    markSpawned("s2::term", "/q");
    endShellsOf("s");
    expect(runtimeOf("s::term").spawned).toBe(false);
    expect(runtimeOf("s::term").gen).toBe(1);
    expect(runtimeOf("s::term-k1").spawned).toBe(false);
    expect(runtimeOf("s").spawned).toBe(true); // the agent is not a shell
    expect(runtimeOf("t::term").spawned).toBe(true);
    expect(runtimeOf("s2::term").spawned).toBe(true);
  });

  it("endShellsOf leaves an already-ended shell's gen alone", () => {
    markEnded("s::term", null);
    endShellsOf("s");
    expect(runtimeOf("s::term").gen).toBe(1);
  });

  it("forgetShellsOf drops the shells' entries only", () => {
    markSpawned("s", "/p");
    markSpawned("s::term-k1", "/p");
    markSpawned("t::term", "/q");
    forgetShellsOf("s");
    expect(runtimeOf("s::term-k1")).toEqual({ spawned: false, spawnedDir: null, gen: 0, hint: null });
    expect(runtimeOf("s").spawned).toBe(true);
    expect(runtimeOf("t::term").spawned).toBe(true);
  });
});
