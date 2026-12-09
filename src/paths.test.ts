import { describe, expect, it } from "vitest";
import { atOrUnder, canMoveInto, isUnder, joinPath, movedPath } from "./paths";

describe("isUnder / canMoveInto", () => {
  it("knows what lies under a folder with either separator", () => {
    expect(isUnder("/p/src", "/p/src/a.ts")).toBe(true);
    expect(isUnder("/p/src", "/p/src")).toBe(false);
    expect(isUnder("/p/src", "/p/srcs/a.ts")).toBe(false);
    expect(isUnder("C:\\p\\src", "C:\\p\\src\\a.ts")).toBe(true);
    expect(isUnder("C:\\p\\src", "C:\\p\\srcs\\a.ts")).toBe(false);
  });

  it("refuses a move that changes nothing or puts a folder inside itself", () => {
    expect(canMoveInto(null, "/p")).toBe(false);
    expect(canMoveInto("/p/src/a.ts", "/p/src")).toBe(false); // already there
    expect(canMoveInto("/p/src", "/p/src")).toBe(false); // onto itself
    expect(canMoveInto("/p/src", "/p/src/deep")).toBe(false); // into its own subfolder
    expect(canMoveInto("/p/src/a.ts", "/p/lib")).toBe(true);
    // A sibling whose name merely starts the same is a fine target.
    expect(canMoveInto("/p/src", "/p/src2")).toBe(true);
  });

  it("applies the same rules to Windows paths", () => {
    expect(canMoveInto("C:\\p\\src", "C:\\p\\src\\deep")).toBe(false);
    expect(canMoveInto("C:\\p\\src\\a.ts", "C:\\p\\src")).toBe(false);
    expect(canMoveInto("C:\\p\\src\\a.ts", "C:\\p\\lib")).toBe(true);
  });

  it("joins a typed name with the folder's own separator", () => {
    expect(joinPath("C:\\p\\src", "new.ts")).toBe("C:\\p\\src\\new.ts");
    expect(joinPath("/p/src", "new.ts")).toBe("/p/src/new.ts");
  });
});

describe("atOrUnder / movedPath", () => {
  it("covers the path itself and everything below it", () => {
    expect(atOrUnder("/p/src", "/p/src")).toBe(true);
    expect(atOrUnder("/p/src", "/p/src/deep/a.ts")).toBe(true);
    expect(atOrUnder("/p/src", "/p/src2/a.ts")).toBe(false);
  });

  it("follows a file through a rename of it or of a folder above it", () => {
    expect(movedPath("/p/a.ts", "/p/b.ts", "/p/a.ts")).toBe("/p/b.ts");
    expect(movedPath("/p/src", "/p/lib", "/p/src/deep/a.ts")).toBe("/p/lib/deep/a.ts");
    expect(movedPath("C:\\p\\src", "C:\\p\\lib", "C:\\p\\src\\a.ts")).toBe(
      "C:\\p\\lib\\a.ts",
    );
  });

  it("leaves other files alone", () => {
    expect(movedPath("/p/src", "/p/lib", "/p/src2/a.ts")).toBeNull();
    expect(movedPath("/p/a.ts", "/p/b.ts", "/p/a.tsx")).toBeNull();
  });
});
