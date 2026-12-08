import { describe, expect, it } from "vitest";
import {
  applyToStored,
  closeNeedsConfirm,
  driftTarget,
  isExpanded,
  lastSegment,
  shellRowKey,
  shellsToRemount,
  shellToken,
} from "./shellRows";
import { addShell, closeShell, type ShellMap } from "./shells";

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

describe("closeNeedsConfirm", () => {
  it("skips the prompt only for a shell made this run with no live PTY", () => {
    expect(closeNeedsConfirm(true, false)).toBe(false);
  });
  it("asks for a running shell, whenever it was made", () => {
    expect(closeNeedsConfirm(true, true)).toBe(true);
    expect(closeNeedsConfirm(false, true)).toBe(true);
  });
  it("asks for a shell from a previous run even when no PTY is attached", () => {
    expect(closeNeedsConfirm(false, false)).toBe(true);
  });
});

describe("shellsToRemount", () => {
  const map: ShellMap = {
    a: [{ id: "a::term", name: "shell 1" }, { id: "a::term-x1", name: "shell 2" }],
  };
  it("names every shell of a session that went from stopped to started", () => {
    expect(shellsToRemount({ a: true, b: false }, { a: false, b: false }, map)).toEqual([
      "a::term",
      "a::term-x1",
    ]);
  });
  it("uses the default first shell for a session with no stored list", () => {
    expect(shellsToRemount({ b: true }, { b: false }, map)).toEqual(["b::term"]);
  });
  it("ignores sessions that were not stopped, are being stopped, or stay stopped", () => {
    expect(shellsToRemount({ a: false }, { a: false }, map)).toEqual([]);
    expect(shellsToRemount({ a: false }, { a: true }, map)).toEqual([]);
    expect(shellsToRemount({ a: true }, { a: true }, map)).toEqual([]);
  });
  it("does nothing on first sight of a session or after it is gone", () => {
    expect(shellsToRemount({}, { a: false }, map)).toEqual([]);
    expect(shellsToRemount({ a: true }, {}, map)).toEqual([]);
  });
});

describe("applyToStored", () => {
  const mine: ShellMap = { s: [{ id: "s::term", name: "shell 1" }] };
  it("applies the op to what storage holds now, not this window's copy", () => {
    const other = addShell({}, "s", "bbbbbb").map; // another window added a shell
    const r = applyToStored(JSON.stringify(other), mine, (m) => addShell(m, "s", "aaaaaa").map);
    expect(r.corrupt).toBe(false);
    expect(r.map.s.map((x) => x.id)).toEqual(["s::term", "s::term-bbbbbb", "s::term-aaaaaa"]);
  });
  it("a close in one window keeps the other window's additions", () => {
    const stored = addShell(addShell({}, "s", "bbbbbb").map, "s", "cccccc").map;
    const r = applyToStored(JSON.stringify(stored), mine, (m) => closeShell(m, "s", "s::term-cccccc"));
    expect(r.map.s.map((x) => x.id)).toEqual(["s::term", "s::term-bbbbbb"]);
  });
  it("treats nothing stored as an empty map", () => {
    const r = applyToStored(null, mine, (m) => m);
    expect(r).toEqual({ map: {}, corrupt: false });
  });
  it("falls back to this window's map and reports a corrupt value", () => {
    const r = applyToStored("{not json", mine, (m) => addShell(m, "s", "aaaaaa").map);
    expect(r.corrupt).toBe(true);
    expect(r.map.s.map((x) => x.id)).toEqual(["s::term", "s::term-aaaaaa"]);
  });
});
