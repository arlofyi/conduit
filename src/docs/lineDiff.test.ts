import { describe, expect, it } from "vitest";
import { lineDiff } from "./lineDiff";

describe("lineDiff", () => {
  it("marks an inserted line and keeps the rest", () => {
    expect(lineDiff("a\nb", "a\nx\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "added", text: "x" },
      { kind: "same", text: "b" },
    ]);
  });

  it("marks a removed line", () => {
    expect(lineDiff("a\nb\nc", "a\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "same", text: "c" },
    ]);
  });

  it("puts removed lines before added ones when a line is replaced", () => {
    expect(lineDiff("a\nold\nc", "a\nnew\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "old" },
      { kind: "added", text: "new" },
      { kind: "same", text: "c" },
    ]);
  });

  it("finds nothing between identical texts, and reads CRLF as LF", () => {
    expect(lineDiff("a\r\nb", "a\nb").every((l) => l.kind === "same")).toBe(true);
    expect(lineDiff("", "")).toEqual([]);
  });
});
