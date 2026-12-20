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
  it("a session created this run in a project that is NOT the selected one starts", () => {
    expect(f({ createdThisRun: true, inCurrentProject: false })).toBe(true);
  });
  it("a parked or stopped created-this-run session does not start", () => {
    expect(f({ createdThisRun: true, parked: true })).toBe(false);
    expect(f({ createdThisRun: true, stopped: true })).toBe(false);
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

import { idsToStart, newlyStopped, removedIds } from "./sessionStart";

describe("idsToStart", () => {
  const mk = (id: string, o: Partial<StartInput> = {}) => ({ ...base, id, ...o });
  it("is empty for nothing", () => {
    expect(idsToStart([])).toEqual([]);
  });
  it("is sorted and order-stable", () => {
    const a = [mk("b", { launchResume: true }), mk("a", { launchResume: true })];
    expect(idsToStart(a)).toEqual(["a", "b"]);
    expect(idsToStart([...a].reverse())).toEqual(["a", "b"]);
  });
  it("leaves out each excluded kind", () => {
    const r = { launchResume: true };
    expect(
      idsToStart([
        mk("ok", r),
        mk("spawned", { ...r, spawned: true }),
        mk("shell", { ...r, shellOnly: true }),
        mk("stopped", { ...r, stopped: true }),
        mk("parked", { ...r, parked: true }),
        mk("idle"),
      ]),
    ).toEqual(["ok"]);
  });
});

describe("newlyStopped", () => {
  it("returns spawned sessions whose record is stopped", () => {
    expect(
      newlyStopped([
        { id: "a", stopped: true, spawned: true },
        { id: "b", stopped: true, spawned: false },
        { id: "c", stopped: false, spawned: true },
      ]),
    ).toEqual(["a"]);
  });
});

describe("removedIds", () => {
  it("returns known ids absent from the store", () => {
    expect(removedIds(new Set(["a", "b"]), new Set(["b"]))).toEqual(["a"]);
  });
});

import { mayAttempt, MAX_START_ATTEMPTS, START_RETRY_MS } from "./sessionStart";

describe("mayAttempt", () => {
  it("constants", () => {
    expect(MAX_START_ATTEMPTS).toBe(3);
    expect(START_RETRY_MS).toBe(10_000);
  });
  it("allows the first attempt", () => {
    expect(mayAttempt(undefined, 0)).toBe(true);
  });
  it("refuses a second attempt within 10 s", () => {
    expect(mayAttempt({ attempts: 1, lastAt: 1000 }, 10_999)).toBe(false);
  });
  it("allows a second attempt after 10 s", () => {
    expect(mayAttempt({ attempts: 1, lastAt: 1000 }, 11_000)).toBe(true);
    expect(mayAttempt({ attempts: 2, lastAt: 1000 }, 99_000)).toBe(true);
  });
  it("refuses a fourth attempt whatever the time", () => {
    expect(mayAttempt({ attempts: 3, lastAt: 0 }, 10_000_000)).toBe(false);
  });
});

describe("retriesAfter", () => {
  it("does not retry a start that waits for the person", async () => {
    const { retriesAfter } = await import("./sessionStart");
    const { CLOUD_CONSENT_NEEDED } = await import("./cloudConsent");
    expect(retriesAfter(new Error(CLOUD_CONSENT_NEEDED))).toBe(false);
    expect(retriesAfter(CLOUD_CONSENT_NEEDED)).toBe(false);
    expect(retriesAfter(new Error("worktree setup failed"))).toBe(true);
  });
});
