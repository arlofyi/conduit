import { describe, expect, it } from "vitest";
import { failureWords, LEAD_OPEN_ROUTE, leadPhase, PENDING, shouldReopen, type Step } from "./leadState";

const ok = <T,>(value: T): Step<T> => ({ state: "ok", value });
const failed = (message: string): Step<never> => ({ state: "failed", message });

describe("leadPhase", () => {
  it("is gone when the project is, whatever else answered", () => {
    for (const addresses of [PENDING, ok(1), failed("x")]) {
      for (const opened of [PENDING, ok("c1"), failed("y")]) {
        expect(leadPhase({ projectExists: false, addresses, opened })).toEqual({ kind: "gone" });
      }
    }
  });

  it("is loading while anything is still out", () => {
    expect(leadPhase({ projectExists: true, addresses: PENDING, opened: PENDING })).toEqual({ kind: "loading" });
    expect(leadPhase({ projectExists: true, addresses: ok(1), opened: PENDING })).toEqual({ kind: "loading" });
  });

  it("says why when Conduit has no addresses to give", () => {
    expect(
      leadPhase({ projectExists: true, addresses: failed("The fleet server is not running."), opened: PENDING }),
    ).toEqual({ kind: "unavailable", reason: "The fleet server is not running." });
  });

  it("says why when the engine does not open the chat", () => {
    expect(
      leadPhase({ projectExists: true, addresses: ok(1), opened: failed("Conduit cannot reach its agents engine.") }),
    ).toEqual({ kind: "unavailable", reason: "Conduit cannot reach its agents engine." });
  });

  it("names the first thing that went wrong", () => {
    expect(leadPhase({ projectExists: true, addresses: failed("First."), opened: failed("Second.") })).toEqual({
      kind: "unavailable",
      reason: "First.",
    });
  });

  it("is ready with the conversation once both answered", () => {
    expect(leadPhase({ projectExists: true, addresses: ok(1), opened: ok("c1") })).toEqual({
      kind: "ready",
      conversationId: "c1",
    });
  });
});

describe("failureWords", () => {
  it("makes a sentence of a command's rejected string", () => {
    expect(failureWords("the fleet server is not running")).toBe("The fleet server is not running.");
  });

  it("leaves a finished sentence as it is", () => {
    expect(failureWords(new Error("Conduit cannot reach its agents engine."))).toBe(
      "Conduit cannot reach its agents engine.",
    );
  });

  it("has words for a failure that brought none", () => {
    expect(failureWords(undefined)).toBe("The Lead could not be opened.");
    expect(failureWords("")).toBe("The Lead could not be opened.");
  });
});

describe("shouldReopen", () => {
  it("opens again when the stream comes back", () => {
    expect(shouldReopen("reconnecting", "live")).toBe(true);
    expect(shouldReopen("connecting", "live")).toBe(true);
  });

  it("does nothing while it stays live or is still down", () => {
    expect(shouldReopen("live", "live")).toBe(false);
    expect(shouldReopen("live", "reconnecting")).toBe(false);
    expect(shouldReopen("connecting", "reconnecting")).toBe(false);
  });
});

describe("the route", () => {
  it("is the one the engine serves", () => {
    expect(LEAD_OPEN_ROUTE).toBe("/api/leads/open");
  });
});
