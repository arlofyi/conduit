import { describe, expect, it } from "vitest";
import { ago, blameText, hunkAt, revertEdit, stepChange, titleOf, type Hunk, type TextEdit } from "./editorChanges";

const h = (kind: string, start: number, count: number, removed: string[] = []): Hunk => ({ kind, start, count, removed });

/** Apply an edit to text the way a model would, to check the result and not the numbers. */
function apply(text: string, e: TextEdit): string {
  const lines = text.split("\n");
  const offset = (line: number, col: number) =>
    lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col - 1;
  return text.slice(0, offset(e.startLine, e.startCol)) + e.text + text.slice(offset(e.endLine, e.endCol));
}
const revert = (text: string, hunk: Hunk) => {
  const lines = text.split("\n");
  return apply(text, revertEdit(hunk, lines.length, (n) => lines[n - 1].length + 1));
};

describe("hunkAt and stepChange", () => {
  const hunks = [h("modified", 4, 2, ["x"]), h("deleted", 9, 0, ["y"]), h("added", 20, 3)];
  it("finds the change a line is in", () => {
    expect(hunkAt(hunks, 5)).toBe(hunks[0]);
    expect(hunkAt(hunks, 6)).toBeNull();
    expect(hunkAt(hunks, 9)).toBe(hunks[1]);
    expect(hunkAt([h("deleted", 0, 0, ["top"])], 1)?.start).toBe(0);
  });
  it("steps forward and back and wraps", () => {
    expect(stepChange(hunks, 1, 1)).toBe(hunks[0]);
    expect(stepChange(hunks, 4, 1)).toBe(hunks[1]);
    expect(stepChange(hunks, 21, 1)).toBe(hunks[0]);
    expect(stepChange(hunks, 21, -1)).toBe(hunks[1]);
    expect(stepChange(hunks, 5, -1)).toBe(hunks[2]);
    expect(stepChange([], 1, 1)).toBeNull();
  });
});

describe("revertEdit puts HEAD's text back", () => {
  it("for changed lines", () => {
    expect(revert("a\nB1\nB2\nc", h("modified", 2, 2, ["b"]))).toBe("a\nb\nc");
    expect(revert("a\nB", h("modified", 2, 1, ["b", "c"]))).toBe("a\nb\nc");
  });
  it("for added lines: middle, end, and the whole file", () => {
    expect(revert("a\nnew1\nnew2\nb", h("added", 2, 2))).toBe("a\nb");
    expect(revert("a\nnew", h("added", 2, 1))).toBe("a");
    expect(revert("only", h("added", 1, 1))).toBe("");
  });
  it("for removed lines: top, middle and end", () => {
    expect(revert("b\nc", h("deleted", 0, 0, ["a"]))).toBe("a\nb\nc");
    expect(revert("a\nd", h("deleted", 1, 0, ["b", "c"]))).toBe("a\nb\nc\nd");
    expect(revert("a\nb", h("deleted", 2, 0, ["c"]))).toBe("a\nb\nc");
  });
});

describe("words", () => {
  it("titles a change", () => {
    expect(titleOf(h("added", 3, 1))).toBe("1 line added, line 3");
    expect(titleOf(h("modified", 3, 4, ["x"]))).toBe("Changed, lines 3 to 6");
    expect(titleOf(h("deleted", 7, 0, ["x", "y"]))).toBe("2 lines removed after line 7");
    expect(titleOf(h("deleted", 0, 0, ["x"]))).toBe("1 line removed at the top");
  });
  it("says how long ago", () => {
    const now = 1_000_000_000_000;
    const t = (s: number) => now / 1000 - s;
    expect(ago(t(5), now)).toBe("just now");
    expect(ago(t(60), now)).toBe("1 minute ago");
    expect(ago(t(7200), now)).toBe("2 hours ago");
    expect(ago(t(86400 * 3), now)).toBe("3 days ago");
    expect(ago(t(86400 * 400), now)).toBe("1 year ago");
    expect(blameText({ sha: "abc1234", author: "Ada", time: t(3600), summary: "Fix", uncommitted: false }, now)).toBe(
      "Ada, 1 hour ago · abc1234 Fix",
    );
    expect(blameText({ sha: "", author: "x", time: 0, summary: "", uncommitted: true }, now)).toBe("Not committed yet");
  });
});
