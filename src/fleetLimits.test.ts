import { describe, expect, it } from "vitest";
import { capReading, readFleetLimits, workerCount } from "./fleetLimits";

describe("workerCount", () => {
  it("counts every session but the Conductor, as Rust does", () => {
    expect(workerCount([{ role: "conductor" }, { role: "worker" }, {}, { role: null }])).toBe(3);
    expect(workerCount([])).toBe(0);
  });
});

describe("capReading", () => {
  it("says how many of the cap are in use and when it is full", () => {
    expect(capReading(5, 8)).toEqual({ count: 5, max: 8, full: false, text: "5 of 8" });
    expect(capReading(8, 8).full).toBe(true);
    expect(capReading(8, 8).text).toBe("8 of 8, full");
    expect(capReading(9, 8).full).toBe(true);
  });
});

describe("readFleetLimits", () => {
  it("takes the three numbers Rust sends", () => {
    expect(readFleetLimits({ maxWorkers: 8, spawnsPerMinute: 4, stopConfirmSecs: 60 })).toEqual({
      maxWorkers: 8,
      spawnsPerMinute: 4,
      stopConfirmSecs: 60,
    });
  });
  it("answers null for anything else, never a guessed limit", () => {
    expect(readFleetLimits(null)).toBeNull();
    expect(readFleetLimits({ maxWorkers: 8 })).toBeNull();
    expect(readFleetLimits({ maxWorkers: "8", spawnsPerMinute: 4, stopConfirmSecs: 60 })).toBeNull();
    expect(readFleetLimits({ maxWorkers: 0, spawnsPerMinute: 4, stopConfirmSecs: 60 })).toBeNull();
  });
});
