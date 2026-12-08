import { describe, expect, it } from "vitest";
import { driftTarget, isExpanded, lastSegment, shellRowKey, shellToken } from "./shellRows";

describe("shellToken", () => {
  it("makes six chars of [a-z0-9]", () => {
    const t = shellToken(new Uint8Array([0, 25, 26, 35, 36, 255, 7]));
    expect(t).toBe("az09a" + "abcdefghijklmnopqrstuvwxyz0123456789"[255 % 36]);
    expect(t).toMatch(/^[a-z0-9]{6}$/);
  });
  it("refuses too few bytes", () => {
    expect(() => shellToken(new Uint8Array(3))).toThrow();
  });
});

describe("lastSegment", () => {
  it("takes the last folder name", () => {
    expect(lastSegment("/Users/me/repo")).toBe("repo");
    expect(lastSegment("/Users/me/repo/")).toBe("repo");
    expect(lastSegment("C:\\code\\repo")).toBe("repo");
  });
  it("keeps the root and the empty string", () => {
    expect(lastSegment("/")).toBe("/");
    expect(lastSegment("")).toBe("");
  });
});

describe("driftTarget", () => {
  const base = "/repo";
  const wt = "/repo/.claude/worktrees/x";
  it("is null while the agent is in the base dir", () => {
    expect(driftTarget(base, base, base)).toBeNull();
    expect(driftTarget("/repo/", base, base)).toBeNull();
  });
  it("names the new dir for a shell left in the base", () => {
    expect(driftTarget(wt, base, base)).toBe(wt);
  });
  it("is null for a shell already started there", () => {
    expect(driftTarget(wt, base, wt + "/")).toBeNull();
  });
  it("is null while either dir is unknown", () => {
    expect(driftTarget(undefined, base, base)).toBeNull();
    expect(driftTarget(wt, undefined, base)).toBeNull();
  });
});

describe("isExpanded", () => {
  it("defaults to the first row only", () => {
    expect(isExpanded({}, "a", true)).toBe(true);
    expect(isExpanded({}, "b", false)).toBe(false);
  });
  it("lets an explicit choice win", () => {
    expect(isExpanded({ a: false }, "a", true)).toBe(false);
    expect(isExpanded({ b: true }, "b", false)).toBe(true);
  });
});

describe("shellRowKey", () => {
  it("is the bare id until a close bumps the generation", () => {
    expect(shellRowKey("s::term", undefined)).toBe("s::term");
    expect(shellRowKey("s::term", 0)).toBe("s::term");
    expect(shellRowKey("s::term", 2)).toBe("s::term#2");
  });
});
