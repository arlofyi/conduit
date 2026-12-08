import { describe, expect, it } from "vitest";
import { shouldStartHeadless, type StartInput } from "./sessionStart";

const base: StartInput = {
  shellOnly: false,
  stopped: false,
  parked: false,
  launchResume: false,
  createdThisRun: false,
  launchMode: "working",
  inCurrentProject: false,
  spawned: false,
};
const f = (o: Partial<StartInput>) => shouldStartHeadless({ ...base, ...o });

describe("shouldStartHeadless", () => {
  it("never starts one already spawned", () => {
    expect(f({ spawned: true, launchResume: true })).toBe(false);
  });
  it("never starts a shell-only session", () => {
    expect(f({ shellOnly: true, launchResume: true })).toBe(false);
  });
  it("never starts a stopped session", () => {
    expect(f({ stopped: true, launchResume: true })).toBe(false);
  });
  it("a parked session never starts", () => {
    expect(f({ parked: true, launchResume: true, createdThisRun: true, inCurrentProject: true })).toBe(false);
  });
  it("a launch-resume session starts in any project", () => {
    expect(f({ launchResume: true })).toBe(true);
  });
  it("a session created this run in the current project starts with no terminal mounted", () => {
    expect(f({ createdThisRun: true, inCurrentProject: true })).toBe(true);
  });
  it("a session created this run elsewhere does not start", () => {
    expect(f({ createdThisRun: true, inCurrentProject: false })).toBe(false);
  });
  it("project mode starts the current project's sessions only", () => {
    expect(f({ launchMode: "project", inCurrentProject: true })).toBe(true);
    expect(f({ launchMode: "project", inCurrentProject: false })).toBe(false);
  });
  it("working mode starts nobody by itself", () => {
    expect(f({ launchMode: "working", inCurrentProject: true })).toBe(false);
  });
  it("none mode starts only created-this-run or resume", () => {
    expect(f({ launchMode: "none", inCurrentProject: true })).toBe(false);
  });
});
