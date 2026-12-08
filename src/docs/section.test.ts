import { describe, expect, it } from "vitest";
import { sectionOf } from "./section";

const text = ["# Top", "intro", "## Part", "part body", "### Sub", "sub body", "## Next", "next body ^blk1", "", "last"].join("\n");
const headings = [
  { level: 1, text: "Top", line: 0 },
  { level: 2, text: "Part", line: 2 },
  { level: 3, text: "Sub", line: 4 },
  { level: 2, text: "Next", line: 6 },
];

describe("sectionOf", () => {
  it("returns the whole note when nothing is asked for", () => {
    expect(sectionOf(text, headings, null, null)).toBe(text);
  });

  it("returns a heading's section up to the next heading of the same or a higher level", () => {
    expect(sectionOf(text, headings, "Part", null)).toBe("## Part\npart body\n### Sub\nsub body");
    expect(sectionOf(text, headings, "sub", null)).toBe("### Sub\nsub body");
    expect(sectionOf(text, headings, "Next", null)).toBe("## Next\nnext body ^blk1\n\nlast");
  });

  it("returns the block that carries an id, without the id", () => {
    expect(sectionOf(text, headings, null, "blk1")).toBe("next body");
  });

  it("returns a multi-line paragraph whose last line carries the id", () => {
    expect(sectionOf("a\n\nline one\nline two ^p1\n\nb", [], null, "p1")).toBe("line one\nline two");
  });

  it("answers null when the heading or block is not there", () => {
    expect(sectionOf(text, headings, "Nope", null)).toBeNull();
    expect(sectionOf(text, headings, null, "nope")).toBeNull();
  });

  it("does not mistake a longer id for the one asked for", () => {
    expect(sectionOf("x ^blk10", [], null, "blk1")).toBeNull();
  });
});
