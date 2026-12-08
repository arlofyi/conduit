import { describe, expect, it } from "vitest";
import { formatSpan, formatUntil } from "./time";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("formatSpan", () => {
  it("says a length of time in the fewest words that are still true", () => {
    expect(formatSpan(20_000)).toBe("a moment");
    expect(formatSpan(4 * MINUTE + 59_000)).toBe("4 min");
    expect(formatSpan(2 * HOUR)).toBe("2 h");
    expect(formatSpan(2 * HOUR + 10 * MINUTE)).toBe("2 h 10 min");
    expect(formatSpan(3 * 24 * HOUR + 5 * HOUR)).toBe("3 d");
  });
});

describe("formatUntil", () => {
  const now = Date.parse("2026-11-24T10:00:00");

  it("counts down to something near, and names the time of something far", () => {
    expect(formatUntil(new Date(now + 12 * MINUTE).toISOString(), now)).toBe("in 12 min");
    expect(formatUntil(new Date(now - MINUTE).toISOString(), now)).toBe("any moment");
    expect(formatUntil(new Date(now + 26 * HOUR).toISOString(), now)).toMatch(/\d{2}:\d{2}$/);
  });
});
