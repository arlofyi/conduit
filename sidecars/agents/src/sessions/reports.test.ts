import { describe, expect, it } from "vitest";
import { parseReport, stateAfter, type AgentReport } from "./reports";

const report = (event: AgentReport["event"], notificationType: string | null = null): AgentReport => ({
  event,
  conversationId: null,
  notificationType,
});

describe("parseReport", () => {
  it("reads the moment and the conversation from a hook's JSON", () => {
    expect(parseReport({ hook_event_name: "SessionStart", session_id: "abc" })).toEqual({
      event: "start",
      conversationId: "abc",
      notificationType: null,
    });
  });

  it("ignores hooks Rooms does not listen for, and anything that is not a hook", () => {
    expect(parseReport({ hook_event_name: "PreCompact" })).toBeNull();
    expect(parseReport("Stop")).toBeNull();
    expect(parseReport(null)).toBeNull();
  });
});

describe("stateAfter", () => {
  it("is working from a prompt until the turn stops", () => {
    expect(stateAfter("idle", report("prompt"))).toBe("running");
    expect(stateAfter("running", report("stop"))).toBe("done");
  });

  it("goes back to working when a tool runs after a question was answered", () => {
    expect(stateAfter("needsInput", report("tool"))).toBe("running");
  });

  it("does not restart a finished turn when a tool reports late", () => {
    expect(stateAfter("done", report("tool"))).toBeNull();
  });

  it("needs you only for the notifications that ask something", () => {
    expect(stateAfter("running", report("notification", "permission_prompt"))).toBe("needsInput");
    expect(stateAfter("running", report("notification", null))).toBe("needsInput");
    expect(stateAfter("running", report("notification", "idle_prompt"))).toBeNull();
  });

  it("says nothing about state when a conversation starts", () => {
    expect(stateAfter("running", report("start"))).toBeNull();
  });
});
