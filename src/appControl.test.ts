import { describe, it, expect } from "vitest";
import { moveCanvasNodes } from "./appControl";

describe("moveCanvasNodes", () => {
  const nodes = [
    { ref: "s1", projectId: "a", x: 1 },
    { ref: "s2", projectId: "a", x: 2 },
  ];

  it("a moved session's card follows it", () => {
    const next = moveCanvasNodes(nodes, "s1", "b");
    expect(next).toEqual([
      { ref: "s1", projectId: "b", x: 1 },
      { ref: "s2", projectId: "a", x: 2 },
    ]);
    expect(nodes[0].projectId).toBe("a");
  });

  it("nothing changes for a session with no card", () => {
    expect(moveCanvasNodes(nodes, "s9", "b")).toBe(nodes);
  });

  it("nothing changes for a card already there", () => {
    expect(moveCanvasNodes(nodes, "s1", "a")).toBe(nodes);
  });
});
