import { describe, expect, it } from "vitest";
import { neighbour, stepThrough } from "./useWorkKeys";

const columns = [["a1", "a2", "a3"], [], ["c1"]];

describe("neighbour", () => {
  it("starts on the first task when the keyboard is nowhere", () => {
    expect(neighbour(columns, null, 0, 1)).toBe("a1");
    expect(neighbour(columns, "gone", 1, 0)).toBe("a1");
  });

  it("moves within a column and stops at its ends", () => {
    expect(neighbour(columns, "a1", 0, 1)).toBe("a2");
    expect(neighbour(columns, "a3", 0, 1)).toBe("a3");
    expect(neighbour(columns, "a1", 0, -1)).toBe("a1");
  });

  it("skips an empty column and keeps the row where it can", () => {
    expect(neighbour(columns, "a3", 1, 0)).toBe("c1");
    expect(neighbour(columns, "c1", -1, 0)).toBe("a1");
  });

  it("answers nothing when there are no tasks", () => {
    expect(neighbour([[], []], null, 0, 1)).toBeNull();
  });
});

describe("stepThrough", () => {
  const order = ["a", "b", "c"];

  it("goes to the task after or before the open one", () => {
    expect(stepThrough(order, "b", 1)).toBe("c");
    expect(stepThrough(order, "b", -1)).toBe("a");
  });

  it("stops at either end", () => {
    expect(stepThrough(order, "c", 1)).toBeNull();
    expect(stepThrough(order, "a", -1)).toBeNull();
  });

  it("goes nowhere from a task a filter has hidden", () => {
    expect(stepThrough(order, "z", 1)).toBeNull();
  });
});
