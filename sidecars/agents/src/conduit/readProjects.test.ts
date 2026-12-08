import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConduitProjects } from "./readProjects";

function stateWith(sessions: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "conduit-state-"));
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ projects: [{ id: "p1", name: "repo", path: "/r", sessions }] }),
  );
  return dir;
}

describe("what a project's lead may not read", () => {
  it("is the worktree of every private session, and nothing else", async () => {
    const dir = stateWith([
      { id: "a", name: "a", silo: true, worktreePath: "/r/.claude/worktrees/a" },
      { id: "b", name: "b", localOnly: true, worktreePath: "/r/.claude/worktrees/b" },
      { id: "c", name: "c", worktreePath: "/r/.claude/worktrees/c" },
      { id: "d", name: "d", silo: true },
      { id: "e", name: "e", silo: true, worktreePath: null },
    ]);

    const [project] = await readConduitProjects(dir);

    expect(project!.deniedPaths).toEqual(["/r/.claude/worktrees/a", "/r/.claude/worktrees/b"]);
  });

  it("is nothing for a state file written before sessions could be private", async () => {
    const [project] = await readConduitProjects(stateWith([{ id: "a", name: "a" }]));

    expect(project!.deniedPaths).toEqual([]);
    expect(project!.hasConductor).toBe(false);
  });

  it("does not fail the whole file over a privacy flag it cannot read", async () => {
    const [project] = await readConduitProjects(
      stateWith([{ id: "a", name: "a", silo: "yes", worktreePath: "/r/.claude/worktrees/a" }]),
    );

    expect(project!.sessions).toHaveLength(1);
  });
});

describe("whether Conduit's Conductor runs the project", () => {
  it("is true with a conductor session, stopped or not", async () => {
    const [project] = await readConduitProjects(
      stateWith([{ id: "c", name: "c", role: "conductor", stopped: true }]),
    );

    expect(project!.hasConductor).toBe(true);
  });
});
