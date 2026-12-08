import { EVERY_DAY, WORKDAYS } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { nextRun } from "./cadence";

// A Wednesday.
const at = (hours: number, minutes = 0) => new Date(2026, 10, 25, hours, minutes);

describe("when a schedule next comes due", () => {
  it("counts minutes from the moment given", () => {
    expect(nextRun({ kind: "every", minutes: 90 }, at(9))).toEqual(at(10, 30));
  });

  it("is later today when the time of day is still ahead", () => {
    expect(nextRun({ kind: "daily", time: "18:30", weekdays: EVERY_DAY }, at(9))).toEqual(at(18, 30));
  });

  it("is tomorrow when the time has passed, or is this very minute", () => {
    const tomorrow = new Date(2026, 10, 26, 9, 0);
    expect(nextRun({ kind: "daily", time: "09:00", weekdays: EVERY_DAY }, at(9))).toEqual(tomorrow);
    expect(nextRun({ kind: "daily", time: "09:00", weekdays: EVERY_DAY }, at(14))).toEqual(tomorrow);
  });

  it("skips the days it does not run on", () => {
    const friday = new Date(2026, 10, 27, 20, 0);
    expect(nextRun({ kind: "daily", time: "09:00", weekdays: WORKDAYS }, friday)).toEqual(new Date(2026, 10, 30, 9, 0));
  });

  it("comes round to the same day next week when that is its only day", () => {
    expect(nextRun({ kind: "daily", time: "08:00", weekdays: [3] }, at(9))).toEqual(new Date(2026, 11, 2, 8, 0));
  });
});
