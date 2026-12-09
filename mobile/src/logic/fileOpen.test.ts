import { fallbackPath, notFoundText, openFailedText } from "./fileOpen";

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

describe("openFailedText", () => {
  it("names a path outside the session's folder instead of a generic refusal", () => {
    expect(openFailedText("~/run/updates/a.md", "not available")).toContain("outside this session's folder");
    expect(openFailedText("/etc/hosts", "not available")).toContain("/etc/hosts");
    expect(openFailedText("C:\\x\\a.md", "not available")).toContain("outside");
  });
  it("keeps the other answers", () => {
    expect(openFailedText("a.ts", "not found")).toBe(notFoundText("a.ts"));
    expect(openFailedText("a.ts", "not available")).toBe("This can't be opened from the phone.");
    expect(openFailedText("a.ts", "too large")).toBe("Too large to open on the phone.");
  });
});
