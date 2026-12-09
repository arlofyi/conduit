import { EVERY_DAY } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { STARTERS, isComplete, until } from "./scheduleWords";

const now = new Date(2026, 10, 25, 8, 0);
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 10, day, hours, minutes).toISOString();

describe("how long until a schedule runs", () => {
  it("counts minutes, then hours, while it is close", () => {
    expect(until(at(25, 8, 0), now)).toBe("any moment");
    expect(until(at(25, 8, 20), now)).toBe("in 20 min");
    expect(until(at(25, 9, 0), now)).toBe("in 1 hour");
    expect(until(at(25, 11, 0), now)).toBe("in 3 hours");
  });

  it("names the day and the time once it is further off", () => {
    expect(until(at(25, 18, 30), now)).toBe("today at 18:30");
    expect(until(at(26, 9, 0), now)).toBe("tomorrow at 09:00");
    expect(until(at(28, 9, 0), now)).toMatch(/^Sat at 09:00$/);
  });
});

describe("a schedule that can be saved", () => {
  const draft = { title: "Review", prompt: "Look at everything.", cadence: { kind: "daily" as const, time: "09:00", weekdays: EVERY_DAY } };

  it("says what and how often", () => {
    expect(isComplete(draft)).toBe(true);
    expect(isComplete({ ...draft, title: "  " })).toBe(false);
    expect(isComplete({ ...draft, cadence: { ...draft.cadence, weekdays: [] } })).toBe(false);
  });
});

describe("STARTERS", () => {
  // Inside Conduit a hired agent has no tool that lists projects, reads or starts a
  // session, or asks a lead (sidecars/agents/src/leads/appTools.ts, `embedded`). A starter
  // that names one is a schedule that cannot do its job.
  it("asks only for what a hired agent can do inside Conduit", () => {
    for (const starter of STARTERS) {
      expect(starter.prompt, starter.title).not.toMatch(/\bsessions?\b|\blead\b|\bboard\b|every project|each project|\brooms?\b/i);
      expect(isComplete(starter), starter.title).toBe(true);
    }
  });
});
