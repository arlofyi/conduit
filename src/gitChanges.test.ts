import { describe, expect, it } from "vitest";
import { RELIST_CAP, changedPath, dirsToRelist, realChanges, unquoteGitPath } from "./gitChanges";

describe("unquoteGitPath", () => {
  // The quoted spellings below are what `git status --porcelain -uall` printed for these
  // files (git 2.x, default core.quotePath).
  it("reads git's own quoting", () => {
    expect(unquoteGitPath('"sub/keep me.ts"')).toBe("sub/keep me.ts");
    expect(unquoteGitPath('"sub/caf\\303\\251.ts"')).toBe("sub/café.ts");
    expect(unquoteGitPath('"sub/q\\"uote.ts"')).toBe('sub/q"uote.ts');
    expect(unquoteGitPath('"a\\\\b\\tc"')).toBe("a\\b\tc");
  });

  it("leaves an ordinary path alone", () => {
    expect(unquoteGitPath("src/a.ts")).toBe("src/a.ts");
    expect(unquoteGitPath('"')).toBe('"');
    expect(unquoteGitPath("")).toBe("");
  });
});

describe("changedPath", () => {
  it("takes the new side of a rename", () => {
    expect(changedPath("R", "sub/old.ts -> sub/new.ts")).toBe("sub/new.ts");
    expect(changedPath("R", '"old name.ts" -> "new name.ts"')).toBe("new name.ts");
    expect(changedPath("R", 'old.ts -> "new name.ts"')).toBe("new name.ts");
    expect(changedPath("C", "a.ts -> b.ts")).toBe("b.ts");
  });

  it("does not split a path that only looks like a rename", () => {
    // Only R and C lines are renames; a modified file may really be called this.
    expect(changedPath("M", "odd -> name.ts")).toBe("odd -> name.ts");
  });

  it("unquotes every other line", () => {
    expect(changedPath("M", '"sub/keep me.ts"')).toBe("sub/keep me.ts");
    expect(changedPath("A", "plain.ts")).toBe("plain.ts");
  });
});

describe("realChanges", () => {
  it("fixes the paths and keeps the rest of each row", () => {
    const rows = [
      { status: "M", path: '"a b.ts"', added: 1, removed: 2 },
      { status: "R", path: "x.ts -> y.ts", added: 0, removed: 0 },
      { status: "A", path: "z.ts", added: 3, removed: 0 },
    ];
    const out = realChanges(rows);
    expect(out.map((r) => r.path)).toEqual(["a b.ts", "y.ts", "z.ts"]);
    expect(out[0]).toMatchObject({ status: "M", added: 1, removed: 2 });
    // An untouched row is the same object, so nothing re-renders for it.
    expect(out[2]).toBe(rows[2]);
  });
});

describe("dirsToRelist", () => {
  it("lists nothing again on the first read", () => {
    expect(dirsToRelist(null, ["a/b.ts"])).toEqual([]);
  });

  it("names every folder above a path that appeared", () => {
    const dirs = dirsToRelist(["x.ts"], ["x.ts", "a/b/new.ts"]);
    expect(dirs).not.toBe("remount");
    expect(new Set(dirs as string[])).toEqual(new Set(["a/b", "a", ""]));
  });

  it("does the same for a path that left the list", () => {
    expect(new Set(dirsToRelist(["a/gone.ts"], []) as string[])).toEqual(new Set(["a", ""]));
  });

  it("lists nothing when the same paths are changed", () => {
    expect(dirsToRelist(["a/b.ts", "c.ts"], ["c.ts", "a/b.ts"])).toEqual([]);
  });

  it("asks for one remount when too many folders changed", () => {
    const many = Array.from({ length: RELIST_CAP + 5 }, (_, i) => `d${i}/f.ts`);
    expect(dirsToRelist([], many)).toBe("remount");
  });
});
