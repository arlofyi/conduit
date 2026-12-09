import { describe, expect, it } from "vitest";
import { addDays, daysBetween, nextWeekday, parseDayWord, readDue } from "./days";

// A Wednesday.
const TODAY = "2026-11-25";

describe("parseDayWord", () => {
  it.each([
    ["today", "2026-11-25"],
    ["Tomorrow", "2026-11-26"],
    ["fri", "2026-11-27"],
    ["friday", "2026-11-27"],
    ["wed", "2026-12-02"],
    ["3d", "2026-11-28"],
    ["2w", "2026-12-09"],
    ["2026-12-31", "2026-12-31"],
  ])("reads %s as %s", (word, day) => {
    expect(parseDayWord(word, TODAY)).toBe(day);
  });

  it.each(["", "soon", "frizzle", "2026-13-40", "d3"])("does not read %j as a day", (word) => {
    expect(parseDayWord(word, TODAY)).toBeNull();
  });
});

describe("day arithmetic", () => {
  it("crosses a month and a year", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
  });

  it("never answers today for a weekday", () => {
    expect(nextWeekday(TODAY, 3)).toBe("2026-12-02");
  });
});

describe("readDue", () => {
  it("says how late an open task is", () => {
    expect(readDue("2026-11-24", TODAY)).toEqual({ label: "Yesterday", tone: "late" });
    expect(readDue("2026-11-20", TODAY)).toEqual({ label: "5 days late", tone: "late" });
  });

  it("marks the next two days as coming up", () => {
    expect(readDue(TODAY, TODAY)).toEqual({ label: "Today", tone: "soon" });
    expect(readDue("2026-11-26", TODAY)).toEqual({ label: "Tomorrow", tone: "soon" });
    expect(readDue("2026-11-27", TODAY).tone).toBe("soon");
    expect(readDue("2026-11-28", TODAY).tone).toBe("plain");
  });

  it("never calls a closed task late", () => {
    expect(readDue("2026-11-20", TODAY, true).tone).toBe("plain");
  });
});
