import { fallbackPath, notFoundText } from "./fileOpen";

describe("fallbackPath", () => {
  it("tries a relative path as written, with its line", () => {
    expect(fallbackPath("src/a.ts:12")).toEqual({ path: "src/a.ts", line: 12 });
    expect(fallbackPath("./docs/x.md")).toEqual({ path: "docs/x.md", line: null });
  });
  it("cannot place an absolute or climbing path", () => {
    expect(fallbackPath("/home/u/p/a.ts")).toBeNull();
    expect(fallbackPath("~/a.ts")).toBeNull();
    expect(fallbackPath("C:\\p\\a.ts")).toBeNull();
    expect(fallbackPath("../a.ts")).toBeNull();
    expect(fallbackPath("")).toBeNull();
  });
  it("words a miss", () => {
    expect(notFoundText("a.ts")).toContain("a.ts");
  });
});
