import { describe, expect, it } from "vitest";
import { lateAnswerNotice, stopAsker, stopConfirmMessage } from "./fleetStop";

describe("stopConfirmMessage", () => {
  it("names the Lead when a Lead asked, and the Conductor otherwise", () => {
    expect(stopAsker("lead")).toBe("The Lead");
    expect(stopAsker("conductor")).toBe("The Conductor");
    expect(stopAsker(undefined)).toBe("The Conductor");
    const lead = stopConfirmMessage({ by: "lead", name: "fix-auth", branch: "", dirty: false });
    expect(lead.startsWith('The Lead wants to stop "fix-auth".')).toBe(true);
    expect(lead).not.toContain("Conductor");
  });
  it("carries the branch, the uncommitted-changes warning and the time limit", () => {
    const m = stopConfirmMessage({
      by: "conductor",
      name: "w1",
      branch: "feat/x",
      dirty: true,
      timeoutSecs: 60,
    });
    expect(m).toContain('The Conductor wants to stop "w1" (feat/x).');
    expect(m).toContain("uncommitted changes");
    expect(m).toContain("after 60 seconds");
    expect(m.endsWith("Allow?")).toBe(true);
    expect(stopConfirmMessage({ name: "w1", branch: "", dirty: false })).not.toContain("seconds");
  });
});

describe("lateAnswerNotice", () => {
  const r = { name: "w1", by: "lead" };
  it("is silent when the answer was delivered, or was a no", () => {
    expect(lateAnswerNotice(r, true, true)).toBeNull();
    expect(lateAnswerNotice(r, false, true)).toBeNull();
    expect(lateAnswerNotice(r, false, false)).toBeNull();
  });
  it("says a late yes stopped nothing", () => {
    const n = lateAnswerNotice(r, true, false);
    expect(n).toContain('"w1" was not stopped');
    expect(n).toContain("Ask the Lead again");
  });
});
