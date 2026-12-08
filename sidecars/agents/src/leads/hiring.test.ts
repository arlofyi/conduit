import { describe, expect, it } from "vitest";
import { EVERY_DAY, WORKDAYS } from "@rooms/shared";
import { parseCadence, parseDraft } from "./hiring";

describe("parseDraft", () => {
  it("splits a draft at its two headings", () => {
    const draft = parseDraft(
      "## Instructions\nYou are the CTO.\nBe blunt.\n\n## Persona\nCTO is a technical advisor.\nAsk me about: architecture.\nNot mine: bugs in one repo.",
    );

    expect(draft.instructions).toBe("You are the CTO.\nBe blunt.");
    expect(draft.persona).toBe("CTO is a technical advisor.\nAsk me about: architecture.\nNot mine: bugs in one repo.");
  });

  it("ignores anything written before the first heading", () => {
    expect(parseDraft("Here you go.\n\n## Instructions\nA\n\n## Persona\nB")).toEqual({ instructions: "A", persona: "B", schedule: null });
  });

  it("refuses a reply that is missing a part", () => {
    expect(() => parseDraft("## Instructions\nOnly this")).toThrow();
    expect(() => parseDraft("## Persona\nB\n## Instructions\nA")).toThrow();
  });

  it("reads a schedule when the job is one done on a clock", () => {
    const draft = parseDraft(
      "## Instructions\nA\n\n## Persona\nB\n\n## Schedule\nTitle: Morning review\nWhen: weekdays 9:00\nDo: Go through every project.\nUpdate the board.",
    );

    expect(draft.persona).toBe("B");
    expect(draft.schedule).toEqual({
      title: "Morning review",
      prompt: "Go through every project.\nUpdate the board.",
      cadence: { kind: "daily", time: "09:00", weekdays: WORKDAYS },
    });
  });

  it("has no schedule when the draft says none, or says something unreadable", () => {
    expect(parseDraft("## Instructions\nA\n\n## Persona\nB\n\n## Schedule\nnone").schedule).toBeNull();
    expect(parseDraft("## Instructions\nA\n\n## Persona\nB\n\n## Schedule\nTitle: X\nWhen: sometimes\nDo: Y").schedule).toBeNull();
  });
});

describe("parseCadence", () => {
  it("reads the rhythms a draft may name", () => {
    expect(parseCadence("daily 18:30")).toEqual({ kind: "daily", time: "18:30", weekdays: EVERY_DAY });
    expect(parseCadence("every 4 hours")).toEqual({ kind: "every", minutes: 240 });
    expect(parseCadence("Every 1 day")).toEqual({ kind: "every", minutes: 1440 });
  });

  it("holds a rhythm to the fastest one allowed", () => {
    expect(parseCadence("every 2 minutes")).toEqual({ kind: "every", minutes: 15 });
  });
});
