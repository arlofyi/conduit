// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ISOLATED_CONDUCTOR,
  ISOLATED_NEEDS_WORKTREE,
  ISOLATION_CAVEAT,
  ISOLATION_NEXT_START,
  KEEPS_PRIVATE,
  isolationOffer,
  isolationNotice,
} from "./isolation";

describe("the isolated switch", () => {
  it("is refused with the sentences Rust sends", () => {
    const rust = readFileSync("src-tauri/src/store.rs", "utf8").replace(/\s+/g, " ");
    for (const [name, text] of [
      ["ISOLATED_CONDUCTOR", ISOLATED_CONDUCTOR],
      ["ISOLATED_NEEDS_WORKTREE", ISOLATED_NEEDS_WORKTREE],
      ["KEEPS_PRIVATE", KEEPS_PRIVATE],
    ]) {
      expect(rust).toContain(`pub const ${name}: &str = "${text}";`);
    }
  });

  it("is not offered to a Conductor and is held back without a worktree", () => {
    expect(isolationOffer({ role: "conductor", useWorktree: true })).toEqual({ show: false });
    expect(isolationOffer({ role: "worker", useWorktree: false })).toEqual({
      show: true,
      disabled: ISOLATED_NEEDS_WORKTREE,
    });
    expect(isolationOffer({ role: "worker", useWorktree: true })).toEqual({ show: true });
    // Already isolated: it can always be switched off.
    expect(isolationOffer({ role: "worker", useWorktree: false, isolated: true })).toEqual({
      show: true,
    });
  });

  it("says it is not containment and when it takes hold", () => {
    expect(ISOLATION_CAVEAT).toBe("Kept out of the tools, not out of the files.");
    const on = isolationNotice("Fix login", true);
    expect(on).toContain("Fix login");
    expect(on).toContain(ISOLATION_CAVEAT);
    expect(on).toContain(ISOLATION_NEXT_START);
    expect(isolationNotice("Fix login", false)).toContain(ISOLATION_NEXT_START);
  });
});
