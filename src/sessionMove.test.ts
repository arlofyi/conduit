import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { moveRefusal, moveTargets } from "./sessionMove";

describe("moving a session to another project", () => {
  it("is allowed only when stopped, without a worktree, and not a Conductor", () => {
    expect(moveRefusal({ stopped: true })).toBeNull();
    expect(moveRefusal({})).toContain("Stop it first");
    expect(moveRefusal({ stopped: true, useWorktree: true })).toContain("worktree");
    expect(moveRefusal({ stopped: true, worktreePath: "/w" })).toContain("worktree");
    expect(moveRefusal({ stopped: true, role: "conductor" })).toContain("Conductor");
  });

  it("checks the same three things Rust refuses", () => {
    // Rust decides again at the call; this keeps the menu from offering what it refuses.
    const rust: string = readFileSync("src-tauri/src/app_control.rs", "utf8");
    const body = rust.slice(rust.indexOf("pub fn move_refusal("), rust.indexOf("pub fn create_path("));
    expect(body).toContain("!target.stopped");
    expect(body).toContain("target.use_worktree || target.worktree_path.is_some()");
    expect(body).toContain("SessionRole::Conductor");
    // Five refusals there: own session (never the person), the three here, same project
    // (`moveTargets` leaves it out). A sixth would need a twin here.
    expect(body.match(/return Some\(/g)?.length).toBe(5);
  });

  it("offers every visible project but its own", () => {
    expect(moveTargets([{ id: "a" }, { id: "b" }], "a")).toEqual([{ id: "b" }]);
    expect(moveTargets([{ id: "a" }], "a")).toEqual([]);
  });
});
