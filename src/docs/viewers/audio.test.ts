import { describe, expect, it } from "vitest";
import { clock, nextSpeed, peaks, speedFrom, timeOf } from "./audio";

describe("audio", () => {
  it("writes times", () => {
    expect([0, 9.9, 83, 3725, NaN, Infinity].map(clock)).toEqual(["0:00", "0:09", "1:23", "1:02:05", "0:00", "0:00"]);
  });
  it("measures loudness against the loudest part", () => {
    expect(peaks(new Float32Array([0, 0.25, -0.5, 0.1]), 2)).toEqual([0.5, 1]);
    expect(peaks(new Float32Array(4), 2)).toEqual([0, 0]);
    expect(peaks(new Float32Array([0.5]), 3)).toHaveLength(3);
  });
  it("goes round the speeds and ignores a bad memory", () => {
    expect(nextSpeed(1)).toBe(1.25);
    expect(nextSpeed(2)).toBe(0.75);
    expect(speedFrom("1.5")).toBe(1.5);
    for (const bad of [null, "", "9", "x"]) expect(speedFrom(bad)).toBe(1);
  });
  it("reads the time in a link", () => {
    expect(timeOf("t=83")).toBe(83);
    expect(timeOf("page=3")).toBeNull();
    expect(timeOf(null)).toBeNull();
  });
});
