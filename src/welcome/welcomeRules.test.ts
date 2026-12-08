import { describe, expect, it } from "vitest";
import { looksAbsolute, projectToOpen, tabTarget } from "./welcomeRules";

describe("projectToOpen", () => {
  const visible = ["a", "b", "c"];

  it("the project added on this run of the welcome wins", () => {
    expect(projectToOpen("c", "a", visible)).toBe("c");
  });

  it("showing the welcome again leaves you in the project you were in", () => {
    expect(projectToOpen(null, "b", visible)).toBe("b");
  });

  it("with nothing selected it is the first project this window shows", () => {
    expect(projectToOpen(null, null, visible)).toBe("a");
  });

  it("a selection this window does not show is not opened", () => {
    expect(projectToOpen(null, "other-profile", visible)).toBe("a");
    expect(projectToOpen("other-profile", null, visible)).toBe("a");
  });

  it("with no projects there is nothing to open", () => {
    expect(projectToOpen(null, null, [])).toBeNull();
    expect(projectToOpen("gone", "gone", [])).toBeNull();
  });
});

describe("tabTarget", () => {
  it("leaves Tab alone in the middle", () => {
    expect(tabTarget(4, 1, false)).toBeNull();
    expect(tabTarget(4, 2, true)).toBeNull();
  });

  it("wraps from the last control to the first", () => {
    expect(tabTarget(4, 3, false)).toBe(0);
  });

  it("wraps from the first control to the last", () => {
    expect(tabTarget(4, 0, true)).toBe(3);
  });

  it("focus that is outside the welcome is brought in", () => {
    expect(tabTarget(4, -1, false)).toBe(0);
    expect(tabTarget(4, -1, true)).toBe(3);
  });

  it("with nothing to focus, Tab goes nowhere", () => {
    expect(tabTarget(0, -1, false)).toBe(-1);
  });
});

describe("looksAbsolute", () => {
  it("takes POSIX and Windows absolute paths", () => {
    expect(looksAbsolute("/Users/you/code/app")).toBe(true);
    expect(looksAbsolute("C:\\code\\app")).toBe(true);
    expect(looksAbsolute("\\\\server\\share\\app")).toBe(true);
  });

  it("refuses what the store would take as written and never find", () => {
    expect(looksAbsolute("~/code/app")).toBe(false);
    expect(looksAbsolute("code/app")).toBe(false);
    expect(looksAbsolute("./app")).toBe(false);
    expect(looksAbsolute("")).toBe(false);
  });
});
