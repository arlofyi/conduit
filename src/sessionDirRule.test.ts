import { describe, expect, it } from "vitest";
import { branchBarLabel, decideDirs, type DirFacts } from "./sessionDirRule";

const base: DirFacts = {
  projectPath: "/p",
  worktreePath: null,
  worktreeExists: null,
  observedRoot: null,
  observedExists: false,
  prevBase: undefined,
};
const f = (o: Partial<DirFacts>): DirFacts => ({ ...base, ...o });

describe("shellBase (today's rules)", () => {
  it("no worktreePath gives the project path", () => {
    expect(decideDirs(f({})).shellBase).toBe("/p");
  });
  it("pending worktree that does not exist gives undefined", () => {
    expect(decideDirs(f({ worktreePath: "/p/wt", worktreeExists: false })).shellBase).toBeUndefined();
  });
  it("pending worktree keeps prevBase when one is set", () => {
    expect(
      decideDirs(f({ worktreePath: "/p/wt", worktreeExists: false, prevBase: "/p" })).shellBase,
    ).toBe("/p");
  });
  it("existing worktree gives the worktree path", () => {
    expect(decideDirs(f({ worktreePath: "/p/wt", worktreeExists: true })).shellBase).toBe("/p/wt");
  });
  it("confirmed then gone falls back to the project path", () => {
    expect(
      decideDirs(f({ worktreePath: "/p/wt", worktreeExists: false, prevBase: "/p/wt" })).shellBase,
    ).toBe("/p");
  });
  it("not checked this tick keeps prevBase", () => {
    expect(
      decideDirs(f({ worktreePath: "/p/wt", worktreeExists: null, prevBase: "/p/wt" })).shellBase,
    ).toBe("/p/wt");
    expect(decideDirs(f({ worktreePath: "/p/wt", worktreeExists: null })).shellBase).toBeUndefined();
  });
});

describe("panel", () => {
  it("drift moves panels, never the shell base", () => {
    expect(
      decideDirs(f({ observedRoot: "/p/.claude/worktrees/x", observedExists: true, prevBase: "/p" })),
    ).toEqual({ panel: "/p/.claude/worktrees/x", shellBase: "/p" });
  });
  it("observed root deleted: panels fall back to the base", () => {
    expect(
      decideDirs(f({ observedRoot: "/p/.claude/worktrees/x", observedExists: false, prevBase: "/p" }))
        .panel,
    ).toBe("/p");
  });
  it("no observed root: panel is the shell base", () => {
    expect(decideDirs(f({ prevBase: "/p" })).panel).toBe("/p");
  });
});

describe("branchBarLabel", () => {
  it("project root shows the git branch", () => {
    expect(branchBarLabel("/p", "/p", null, null, "main")).toBe("main");
    expect(branchBarLabel("/p", "/p", null, null, null)).toBe("no branch");
  });
  it("session worktree shows the session branch", () => {
    expect(branchBarLabel("/p/wt", "/p", "/p/wt", "feat/a", "feat/a")).toBe("worktree · feat/a");
    expect(branchBarLabel("/p/wt", "/p", "/p/wt", null, null)).toBe("worktree · session");
  });
  it("an observed worktree shows its folder name", () => {
    expect(branchBarLabel("/p/.claude/worktrees/x", "/p", null, null, "x-branch")).toBe("worktree · x");
    expect(branchBarLabel("C:\\p\\.claude\\worktrees\\x\\", "C:\\p", null, null, null)).toBe("worktree · x");
  });
});
