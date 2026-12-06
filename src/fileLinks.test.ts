// Mirrored case for case by mobile/src/logic/fileLinks.test.ts.
import { describe, expect, it } from "vitest";
import { dirOf, findFileRefs, imageMime, joinDocPath, looksLikeFilePath, wholeFileRef } from "./fileLinks";

const tokens = (t: string) => findFileRefs(t).map((r) => r.token);

describe("findFileRefs", () => {
  it("finds relative, absolute, home and Windows paths", () => {
    expect(tokens("Edited src/store.ts and /home/u/proj/README.md")).toEqual([
      "src/store.ts",
      "/home/u/proj/README.md",
    ]);
    expect(tokens("see ~/notes/todo.md or ./scripts/run.sh")).toEqual([
      "~/notes/todo.md",
      "./scripts/run.sh",
    ]);
    expect(tokens("at C:\\Users\\me\\proj\\main.rs")).toEqual(["C:\\Users\\me\\proj\\main.rs"]);
  });

  it("keeps line and column suffixes", () => {
    const [a, b, c] = findFileRefs("src/a.ts:12 src/b.ts:3:7 src/c.ts#L40-L52");
    expect([a.path, a.line, a.col]).toEqual(["src/a.ts", 12, undefined]);
    expect([b.path, b.line, b.col]).toEqual(["src/b.ts", 3, 7]);
    expect([c.path, c.line]).toEqual(["src/c.ts", 40]);
    expect(c.token).toBe("src/c.ts#L40-L52");
  });

  it("drops trailing prose punctuation and reports exact offsets", () => {
    const text = "Look at (src/a.ts), then lib/b.rs.";
    const refs = findFileRefs(text);
    expect(refs.map((r) => r.token)).toEqual(["src/a.ts", "lib/b.rs"]);
    for (const r of refs) expect(text.slice(r.start, r.end)).toBe(r.token);
  });

  it("accepts bare names with a known extension only", () => {
    expect(tokens("open store.ts, Cargo.toml and README.md")).toEqual([
      "store.ts",
      "Cargo.toml",
      "README.md",
    ]);
    expect(tokens("Makefile and Dockerfile")).toEqual(["Makefile", "Dockerfile"]);
    expect(tokens("e.g. this, i.e. that, etc. and example.com")).toEqual([]);
    expect(tokens("built on Node.js and Vue.js")).toEqual([]);
  });

  it("is not fooled by URLs, versions, numbers and slashed prose", () => {
    expect(tokens("https://github.com/x/y/blob/main/src/a.ts")).toEqual([]);
    expect(tokens("www.example.com/docs/a.md")).toEqual([]);
    expect(tokens("github.com/uziiuzair/conduit")).toEqual([]);
    expect(tokens("version 0.59.0 and v1.2.3, pi is 3.14")).toEqual([]);
    expect(tokens("and/or, true/false, 1/2, read/write")).toEqual([]);
  });

  it("allows a dotless file only when the path is anchored", () => {
    expect(tokens("run ./bin/conduit or /usr/bin/tmux")).toEqual(["./bin/conduit", "/usr/bin/tmux"]);
    expect(tokens("src/bin")).toEqual([]);
  });

  it("does not take a path glued to a word", () => {
    expect(tokens("key:src/a.ts")).toEqual([]);
  });
});

describe("wholeFileRef", () => {
  it("matches only when the whole text is one path", () => {
    expect(wholeFileRef("src/a.ts:3")?.line).toBe(3);
    expect(wholeFileRef(" README.md ")?.path).toBe("README.md");
    expect(wholeFileRef("npm run build")).toBeNull();
    expect(wholeFileRef("useState")).toBeNull();
  });
});

describe("looksLikeFilePath", () => {
  it("refuses empty and dot-ended names", () => {
    expect(looksLikeFilePath("")).toBe(false);
    expect(looksLikeFilePath("src/a.")).toBe(false);
    expect(looksLikeFilePath("a.ts")).toBe(true);
  });
});

describe("document-relative paths", () => {
  it("joins and normalizes against the document's folder", () => {
    expect(joinDocPath("/p/docs", "img/a.png")).toBe("/p/docs/img/a.png");
    expect(joinDocPath("/p/docs", "./a.png")).toBe("/p/docs/a.png");
    expect(joinDocPath("/p/docs", "../src/a.ts#L3")).toBe("/p/src/a.ts");
    expect(joinDocPath("/p/docs", "my%20pic.png?raw=1")).toBe("/p/docs/my pic.png");
    expect(joinDocPath("C:\\p\\docs", "..\\a.png")).toBe("C:\\p\\a.png");
  });
  it("takes the folder and image type of a path", () => {
    expect(dirOf("/p/docs/a.md")).toBe("/p/docs");
    expect(dirOf("C:\\p\\a.md")).toBe("C:\\p");
    expect(imageMime("a.PNG")).toBe("image/png");
    expect(imageMime("a.svg")).toBe("image/svg+xml");
    expect(imageMime("a.md")).toBeNull();
  });
});
