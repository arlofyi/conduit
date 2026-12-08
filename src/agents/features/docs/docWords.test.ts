import { describe, expect, it } from "vitest";
import { ago, alsoDeletes, changedBy, countWords, wordCount } from "./docWords";

const NOW = new Date("2026-11-22T12:00:00.000Z");
const before = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("ago", () => {
  it("counts in the largest unit that fits", () => {
    expect(ago(before(20_000), NOW)).toBe("just now");
    expect(ago(before(5 * MINUTE), NOW)).toBe("5 min ago");
    expect(ago(before(HOUR), NOW)).toBe("1 hour ago");
    expect(ago(before(3 * HOUR), NOW)).toBe("3 hours ago");
    expect(ago(before(30 * HOUR), NOW)).toBe("yesterday");
    expect(ago(before(4 * DAY), NOW)).toBe("4 days ago");
  });

  it("gives the day once it is more than a week old", () => {
    expect(ago(before(20 * DAY), NOW)).toMatch(/Nov/);
  });
});

describe("counting words", () => {
  it("counts words, not Markdown marks", () => {
    expect(countWords("# Plan\n\n- [ ] Ship **it** on 3 Nov")).toBe(6);
    expect(countWords("")).toBe(0);
  });

  it("says how long a doc is", () => {
    expect(wordCount(0)).toBe("Empty");
    expect(wordCount(1)).toBe("1 word");
    expect(wordCount(240)).toBe("240 words");
  });
});

describe("what is said about a doc", () => {
  it("names who changed it and when", () => {
    expect(changedBy("Strategist", before(5 * MINUTE), NOW)).toBe("Strategist, 5 min ago");
  });

  it("warns what goes with a deleted doc, and says nothing when it holds none", () => {
    expect(alsoDeletes(0)).toBeNull();
    expect(alsoDeletes(1)).toBe("1 doc under it goes too.");
    expect(alsoDeletes(3)).toBe("3 docs under it go too.");
  });
});
