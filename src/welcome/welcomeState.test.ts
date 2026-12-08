import { describe, expect, it } from "vitest";
import {
  FIRST_STEPS_HIDDEN_KEY,
  LEGACY_SETUP_KEY,
  WELCOMED_KEY,
  readWelcomeState,
} from "./welcomeState";

const NOW = "2026-12-08T12:00:00.000Z";
const read = (entries: Record<string, string>) =>
  readWelcomeState(
    (k) => entries[k] ?? null,
    () => NOW,
  );

describe("readWelcomeState", () => {
  it("a fresh profile has not been welcomed and shows first steps", () => {
    expect(read({})).toEqual({
      state: { welcomedAt: null, firstStepsHidden: false },
      writes: [],
    });
  });

  it("someone who finished the old setup is never shown the welcome or the list", () => {
    expect(read({ [LEGACY_SETUP_KEY]: "1" })).toEqual({
      state: { welcomedAt: NOW, firstStepsHidden: true },
      writes: [
        [WELCOMED_KEY, NOW],
        [FIRST_STEPS_HIDDEN_KEY, "1"],
      ],
    });
  });

  it("a stored welcome wins over the old flag", () => {
    const r = read({ [LEGACY_SETUP_KEY]: "1", [WELCOMED_KEY]: "2026-01-01T00:00:00.000Z" });
    expect(r.state.welcomedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(r.writes).toEqual([]);
  });

  it("any non-empty stored value counts as welcomed, even one that is not a date", () => {
    expect(read({ [WELCOMED_KEY]: "garbage" }).state.welcomedAt).toBe("garbage");
  });

  it("an empty stored value is not a welcome", () => {
    expect(read({ [WELCOMED_KEY]: "" }).state.welcomedAt).toBeNull();
  });

  it("a reader that throws is a fresh profile, not a crash", () => {
    const r = readWelcomeState(
      () => {
        throw new Error("denied");
      },
      () => NOW,
    );
    expect(r).toEqual({ state: { welcomedAt: null, firstStepsHidden: false }, writes: [] });
  });

  it("only the exact value 1 hides first steps", () => {
    expect(read({ [FIRST_STEPS_HIDDEN_KEY]: "1" }).state.firstStepsHidden).toBe(true);
    expect(read({ [FIRST_STEPS_HIDDEN_KEY]: "true" }).state.firstStepsHidden).toBe(false);
  });
});
