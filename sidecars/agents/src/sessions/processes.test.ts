import { describe, expect, it } from "vitest";
import { hasGrandchild, parentsToChildren } from "./processes";

describe("hasGrandchild", () => {
  // 100 is the terminal's agent. 200 is a helper it started. 300 is a shell it ran, with a dev server under it.
  const childrenOf = parentsToChildren("  200   100\n  300   100\n  400   300\n  900     1\n");

  it("is busy when something runs two steps below", () => {
    expect(hasGrandchild(childrenOf, 100)).toBe(true);
  });

  it("is not busy with only its own helpers under it", () => {
    expect(hasGrandchild(parentsToChildren("200 100\n"), 100)).toBe(false);
  });

  it("is not busy when nothing is under it at all", () => {
    expect(hasGrandchild(childrenOf, 900)).toBe(false);
  });
});
