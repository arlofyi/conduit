import { describe, expect, it } from "vitest";
import { drawnText, editorLine, headingAbove, needleOf, pickBlock } from "./lineTarget";

describe("editorLine", () => {
  it("turns a 0-based hit into the editor's 1-based line", () => {
    expect(editorLine(0, 10)).toBe(1);
    expect(editorLine(41, 100)).toBe(42);
  });
  it("stays inside a note that got shorter since the search ran", () => {
    expect(editorLine(500, 12)).toBe(12);
    expect(editorLine(-3, 12)).toBe(1);
    expect(editorLine(Number.NaN, 12)).toBe(1);
    expect(editorLine(3, 0)).toBe(1);
  });
});

describe("headingAbove", () => {
  const headings = [
    { level: 1, text: "Top", line: 0 },
    { level: 2, text: "Plan", line: 10 },
    { level: 2, text: "Notes", line: 30 },
  ];
  it("finds the last heading at or above the line", () => {
    expect(headingAbove(headings, 12)?.text).toBe("Plan");
    expect(headingAbove(headings, 30)?.text).toBe("Notes");
    expect(headingAbove(headings, 99)?.text).toBe("Notes");
  });
  it("is null before the first heading", () => {
    expect(headingAbove(headings.slice(1), 3)).toBeNull();
    expect(headingAbove([], 3)).toBeNull();
  });
});

describe("needleOf", () => {
  it("reads a line as it is drawn", () => {
    expect(needleOf("- [ ] Ship the **new** `build` step")).toBe("ship the new build step");
    expect(needleOf("> ## Release *notes*")).toBe("release notes");
    expect(needleOf("3. See [the guide](https://example.com/x) first")).toBe("see the guide first");
    expect(needleOf("Ask [[People/Sam|Sam]] about [[Roadmap]]")).toBe("ask sam about roadmap");
    expect(needleOf("A paragraph with an id ^abc-1")).toBe("a paragraph with an id");
  });
  it("uses the longest cell of a table row", () => {
    expect(needleOf("| a | the quarterly numbers | b |")).toBe("the quarterly numbers");
  });
  it("gives up on a line with nothing to look for", () => {
    expect(needleOf("---")).toBeNull();
    expect(needleOf("  ")).toBeNull();
    expect(needleOf("- ok")).toBeNull();
  });
  it("keeps only the start of a long line", () => {
    const n = needleOf("word ".repeat(40));
    expect(n).not.toBeNull();
    expect(n!.length).toBeLessThanOrEqual(60);
  });
});

describe("pickBlock", () => {
  const blocks = ["top", "the word budget appears here", "plan", "nothing", "budget again in plan"].map(drawnText);
  it("prefers the block under the line's own heading", () => {
    expect(pickBlock(blocks, "budget", 2)).toBe(4);
    expect(pickBlock(blocks, "budget", -1)).toBe(1);
  });
  it("takes a block above the heading when none below holds the words", () => {
    expect(pickBlock(blocks, "appears here", 2)).toBe(1);
  });
  it("falls back to the heading, then to nothing", () => {
    expect(pickBlock(blocks, "absent", 2)).toBe(2);
    expect(pickBlock(blocks, null, 2)).toBe(2);
    expect(pickBlock(blocks, "absent", -1)).toBe(-1);
  });
});
