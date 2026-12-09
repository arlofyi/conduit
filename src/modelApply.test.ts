import { describe, expect, it } from "vitest";
import { applyPlan } from "./modelApply";

describe("applyPlan", () => {
  it("never restarts a session that has no process", () => {
    // Restarting one started a session the person had stopped on purpose.
    expect(applyPlan({ stopped: true, parked: false, busyAgent: false })).toBe("next-start");
    expect(applyPlan({ stopped: false, parked: true, busyAgent: false })).toBe("next-start");
    // A stale "running" on a stopped session changes nothing.
    expect(applyPlan({ stopped: true, parked: false, busyAgent: true })).toBe("next-start");
  });

  it("waits for a turn in flight, and restarts an idle session", () => {
    expect(applyPlan({ stopped: false, parked: false, busyAgent: true })).toBe("wait");
    expect(applyPlan({ stopped: false, parked: false, busyAgent: false })).toBe("restart");
  });
});
