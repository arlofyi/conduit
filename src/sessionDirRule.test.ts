import { describe, expect, it } from "vitest";
import {
  branchBarLabel,
  decideDirs,
  hookCwd,
  observedConfirmed,
  relativeSub,
  type DirFacts,
} from "./sessionDirRule";

const base: DirFacts = {
  projectPath: "/p",
  worktreePath: null,
  worktreeExists: null,
  observedRoot: null,
  observedExists: false,
  baseRoot: "/p",
  projectSub: "",
  observedSubExists: false,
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

describe("observedConfirmed", () => {
  it("matches the panel dir whatever the separator or trailing slash", () => {
    expect(observedConfirmed("C:\\p\\.claude\\worktrees\\x", "C:/p/.claude/worktrees/x", "")).toBe(true);
    expect(observedConfirmed("/p/wt/", "/p/wt", "")).toBe(true);
  });
  it("recognises the subfolder-mapped panel dir", () => {
    expect(observedConfirmed("/repo/.claude/worktrees/x/sub", "/repo/.claude/worktrees/x", "sub")).toBe(true);
    expect(observedConfirmed("/repo/.claude/worktrees/x/sub", "/repo/.claude/worktrees/x", "")).toBe(false);
  });
  it("is false when the panel shows something else or nothing yet", () => {
    expect(observedConfirmed("/p", "/p/.claude/worktrees/x", "")).toBe(false);
    expect(observedConfirmed(undefined, "/p/.claude/worktrees/x", "")).toBe(false);
  });
});

describe("hookCwd", () => {
  it("takes the main thread's cwd", () => {
    expect(hookCwd({ cwd: "/p/wt" })).toBe("/p/wt");
    expect(hookCwd({ cwd: "/p/wt", agent_id: "" })).toBe("/p/wt");
  });
  it("ignores a subagent's cwd", () => {
    expect(hookCwd({ cwd: "/elsewhere", agent_id: "a1b2" })).toBeNull();
  });
  it("is null for a missing, empty or non-string cwd", () => {
    expect(hookCwd({})).toBeNull();
    expect(hookCwd({ cwd: "" })).toBeNull();
    expect(hookCwd({ cwd: 3 })).toBeNull();
    expect(hookCwd(null)).toBeNull();
    expect(hookCwd(undefined)).toBeNull();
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

describe("drift in git coordinates", () => {
  const obs = { observedRoot: "/p/.claude/worktrees/x", observedExists: true };
  it("subfolder project with cwd inside it is no drift", () => {
    expect(
      decideDirs(f({ projectPath: "/repo/sub", baseRoot: "/repo", observedRoot: "/repo", observedExists: true,
        projectSub: "sub", prevBase: "/repo/sub" })).panel,
    ).toBe("/repo/sub");
  });
  it("symlink-spelled base is no drift", () => {
    expect(
      decideDirs(f({ projectPath: "/tmp/p", baseRoot: "/private/tmp/p", observedRoot: "/private/tmp/p/",
        observedExists: true, prevBase: "/tmp/p" })).panel,
    ).toBe("/tmp/p");
  });
  it("confirmed worktree plus drift: panel observed, shell stays on worktree", () => {
    expect(
      decideDirs(f({ worktreePath: "/p/wt", worktreeExists: true, baseRoot: "/p/wt", ...obs, prevBase: "/p/wt" })),
    ).toEqual({ panel: "/p/.claude/worktrees/x", shellBase: "/p/wt" });
  });
  it("confirmed worktree observed at the project root is drift", () => {
    expect(
      decideDirs(f({ worktreePath: "/p/wt", worktreeExists: true, baseRoot: "/p/wt", observedRoot: "/p",
        observedExists: true, prevBase: "/p/wt" })),
    ).toEqual({ panel: "/p", shellBase: "/p/wt" });
  });
  it("unknown base root means no drift", () => {
    expect(decideDirs(f({ baseRoot: null, ...obs, prevBase: "/p" })).panel).toBe("/p");
  });
  it("pending worktree gives panel undefined", () => {
    expect(decideDirs(f({ worktreePath: "/p/wt", worktreeExists: false })).panel).toBeUndefined();
  });
  it("maps a subfolder project into the observed worktree when it exists, else its root", () => {
    const sub = f({ projectPath: "/repo/sub", baseRoot: "/repo", projectSub: "sub",
      observedRoot: "/repo/.claude/worktrees/x", observedExists: true, prevBase: "/repo/sub" });
    expect(decideDirs({ ...sub, observedSubExists: true }).panel).toBe("/repo/.claude/worktrees/x/sub");
    expect(decideDirs({ ...sub, observedSubExists: false }).panel).toBe("/repo/.claude/worktrees/x");
  });
  it("relativeSub", () => {
    expect(relativeSub("/repo/sub/a", "/repo")).toBe("sub/a");
    expect(relativeSub("/repo", "/repo")).toBe("");
    expect(relativeSub("/tmp/p", "/private/tmp/p")).toBe("");
    expect(relativeSub("/repo", null)).toBe("");
  });
  it("label for a subfolder-mapped dir names the worktree, not the subfolder", () => {
    expect(branchBarLabel("/repo/.claude/worktrees/x/sub", "/repo/sub", null, null, "main", "sub")).toBe("worktree · x");
  });
});
