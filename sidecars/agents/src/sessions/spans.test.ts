import { describe, expect, it } from "vitest";
import { spansOf, turnsOf, TURN_GAP_MS, type Moment } from "./spans";

const MIN = 60_000;
const T0 = Date.parse("2026-11-22T10:00:00.000Z");
const at = (minutes: number, prompt = false): Moment => ({ at: T0 + minutes * MIN, prompt });
const clock = (iso: string | null) => (iso === null ? null : (Date.parse(iso) - T0) / MIN);
const window = { from: T0 - 60 * MIN, now: T0 + 120 * MIN };

describe("turnsOf", () => {
  it("runs a turn from its prompt to the last thing recorded", () => {
    expect(turnsOf([at(0, true), at(1), at(3)])).toEqual([{ from: T0, to: T0 + 3 * MIN }]);
  });

  it("starts a new turn at the next prompt, even with no pause", () => {
    expect(turnsOf([at(0, true), at(1), at(2, true), at(3)])).toHaveLength(2);
  });

  it("ends a turn at a long silence", () => {
    const later = TURN_GAP_MS / MIN + 2;
    expect(turnsOf([at(0, true), at(1), at(later)])).toHaveLength(2);
  });
});

describe("spansOf", () => {
  const twoTurns = [at(0, true), at(4), at(30, true), at(34)];

  it("puts idle between two turns, so the session stays one object", () => {
    const spans = spansOf(twoTurns, { status: "done", since: null }, window);

    expect(spans.map((span) => [span.state, clock(span.from), clock(span.to)])).toEqual([
      ["working", 0, 4],
      ["idle", 4, 30],
      ["working", 30, 34],
    ]);
  });

  it("leaves the last turn open when the session is working and was just heard from", () => {
    const spans = spansOf(twoTurns, { status: "working", since: null }, { from: window.from, now: T0 + 36 * MIN });
    expect(spans.at(-1)).toMatchObject({ state: "working", to: null });
    expect(spans).toHaveLength(3);
  });

  it("opens a new working span when it is working again after a long quiet", () => {
    const spans = spansOf(twoTurns, { status: "working", since: T0 + 100 * MIN }, window);
    expect(spans.at(-1)).toMatchObject({ state: "working", to: null });
    expect(clock(spans.at(-1)!.from)).toBe(100);
  });

  it("waits on you from when its last turn ended", () => {
    const spans = spansOf(twoTurns, { status: "needs_you", since: null }, window);
    expect(spans.at(-1)).toMatchObject({ state: "needs_you", to: null });
    expect(clock(spans.at(-1)!.from)).toBe(34);
  });

  it("drops what ended before the window, and trims what straddles its start", () => {
    const late = { from: T0 + 2 * MIN, now: T0 + 120 * MIN };
    const spans = spansOf(twoTurns, { status: "done", since: null }, late);

    expect(clock(spans[0]!.from)).toBe(2);
    expect(spans).toHaveLength(3);
    expect(spansOf(twoTurns, { status: "done", since: null }, { from: T0 + 60 * MIN, now: T0 + 120 * MIN })).toEqual([]);
  });

  it("shows a session with nothing recorded only by what it is doing now", () => {
    expect(spansOf([], { status: "idle", since: null }, window)).toEqual([]);
    expect(spansOf([], { status: "needs_you", since: null }, window)).toHaveLength(1);
  });
});
