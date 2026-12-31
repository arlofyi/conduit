import { describe, expect, it } from "vitest";
import { NO_PROMPT_AT_START, failureMessage, joinPrompts, planSend, withoutTyping, type SendInput } from "./sessionSendRule";
import { AGENTS } from "./agents";

const base: SendInput = { exists: true, spawnedHere: false, running: false, keptAlive: false, agent: "claude" };

describe("planSend", () => {
  it("types into a session whose process exists, whatever this window thinks", () => {
    expect(planSend({ ...base, running: true, spawnedHere: true })).toEqual({ kind: "type" });
    // After a window reload the runtime map is empty but Rust still has the PTY.
    expect(planSend({ ...base, running: true })).toEqual({ kind: "type" });
  });
  it("waits for a start already in flight rather than starting a second time", () => {
    expect(planSend({ ...base, spawnedHere: true })).toEqual({ kind: "wait-then-type" });
  });
  it("never types into nothing: a stopped or parked session is started first", () => {
    for (const agent of AGENTS.map((a) => a.id)) {
      const plan = planSend({ ...base, agent });
      expect(plan.kind.startsWith("start")).toBe(true);
    }
  });
  it("attaches and types when tmux kept the agent running", () => {
    expect(planSend({ ...base, keptAlive: true })).toEqual({ kind: "start-then-type" });
    expect(planSend({ ...base, keptAlive: true, agent: "gemini" })).toEqual({ kind: "start-then-type" });
  });
  it("carries the message on a fresh start, except for agents that take no prompt there", () => {
    expect(planSend(base)).toEqual({ kind: "start-with-prompt" });
    expect(planSend({ ...base, agent: "commandcode" })).toEqual({ kind: "start-with-prompt" });
    for (const agent of NO_PROMPT_AT_START) expect(planSend({ ...base, agent })).toEqual({ kind: "start-only" });
  });
  it("answers gone for a session that is not in the store", () => {
    expect(planSend({ ...base, exists: false, running: true })).toEqual({ kind: "gone" });
  });
  it("names only real agents as taking no prompt", () => {
    const ids = AGENTS.map((a) => a.id as string);
    for (const a of NO_PROMPT_AT_START) expect(ids).toContain(a);
  });
});

describe("withoutTyping", () => {
  // Whether its agent is ready, asking or gone is not known here, so for a phone's message
  // everything that would type becomes "start it and say so".
  it("leaves only the ways in that type nothing", () => {
    const kinds = ["gone", "type", "wait-then-type", "start-then-type", "start-with-prompt", "start-only"] as const;
    expect(kinds.map((kind) => withoutTyping({ kind }).kind)).toEqual([
      "gone",
      "start-only",
      "start-only",
      "start-only",
      "start-with-prompt",
      "start-only",
    ]);
  });
});

describe("failureMessage", () => {
  it("always says the message was kept, and names the session", () => {
    for (const r of ["starting", "start-failed", "write-failed"] as const) {
      const m = failureMessage(r, "api work", "no such session");
      expect(m).toContain("api work");
      expect(m).toMatch(/still here/);
    }
    expect(failureMessage("write-failed", "x", "boom")).toContain("(boom)");
    expect(failureMessage("gone", "x")).toMatch(/not sent/);
  });
});

describe("joinPrompts", () => {
  it("keeps a waiting brief ahead of the message", () => {
    expect(joinPrompts(undefined, "hi")).toBe("hi");
    expect(joinPrompts("  ", "hi")).toBe("hi");
    expect(joinPrompts("do the task", "hi")).toBe("do the task\n\nhi");
  });
});
