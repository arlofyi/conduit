import { describe, expect, it } from "vitest";
import { NotInRepo, parseNumstat, parseStatus, pathInRepo } from "./changes";

describe("parseStatus", () => {
  it("reads each kind of change", () => {
    const output = [" M src/app.ts", "A  src/new.ts", " D old.ts", "?? notes.md", ""].join("\0");

    expect(parseStatus(output).map((file) => [file.state, file.path])).toEqual([
      ["modified", "src/app.ts"],
      ["added", "src/new.ts"],
      ["deleted", "old.ts"],
      ["untracked", "notes.md"],
    ]);
  });

  it("takes a rename's old name from the entry after it", () => {
    const [renamed, next] = parseStatus(["R  src/after.ts", "src/before.ts", " M other.ts", ""].join("\0"));

    expect(renamed).toMatchObject({ state: "renamed", path: "src/after.ts", from: "src/before.ts" });
    expect(next).toMatchObject({ state: "modified", path: "other.ts", from: null });
  });

  it("keeps a name with spaces whole, and skips ignored files", () => {
    expect(parseStatus(["?? my notes.md", "!! node_modules/x", ""].join("\0")).map((file) => file.path)).toEqual(["my notes.md"]);
  });
});

describe("parseNumstat", () => {
  it("reads the lines added and removed for each file", () => {
    const counts = parseNumstat(["12\t3\tsrc/app.ts", "0\t40\told.ts", ""].join("\0"));

    expect(counts.get("src/app.ts")).toEqual({ added: 12, removed: 3 });
    expect(counts.get("old.ts")).toEqual({ added: 0, removed: 40 });
  });

  it("has no counts for a binary file", () => {
    expect(parseNumstat("-\t-\tlogo.png\0").get("logo.png")).toEqual({ added: null, removed: null });
  });

  it("files a rename under its new name", () => {
    const counts = parseNumstat(["2\t1\t", "src/before.ts", "src/after.ts", "5\t0\tother.ts", ""].join("\0"));

    expect(counts.get("src/after.ts")).toEqual({ added: 2, removed: 1 });
    expect(counts.get("other.ts")).toEqual({ added: 5, removed: 0 });
  });
});

describe("pathInRepo", () => {
  it("accepts a file inside the repo", () => {
    expect(pathInRepo("/repo", "src/app.ts")).toBe("src/app.ts");
    expect(pathInRepo("/repo", "src/../README.md")).toBe("README.md");
  });

  it("refuses a path that climbs out, an absolute one, and the repo itself", () => {
    for (const path of ["../secrets", "src/../../etc/passwd", "/etc/passwd", ".", ""]) {
      expect(() => pathInRepo("/repo", path), path).toThrow(NotInRepo);
    }
  });
});
