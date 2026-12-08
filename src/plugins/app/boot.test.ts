import { describe, expect, it } from "vitest";
import { approvalState, bootPlan, canApprove, rowState, devWatchList, movedWhileRunning, reconcile } from "./boot";
import type { PluginDescriptor, PluginRecord } from "../types";

const ok = { safeMode: false, crashed: null };

const d = (
  id: string,
  runtime: "worker" | "app",
  rec: Partial<PluginRecord> | null,
  hash = "h",
  problems: string[] = [],
): PluginDescriptor => ({
  id,
  path: `/plugins/${id}`,
  manifest: { id, name: id, version: "1.0.0", minAppVersion: "0.0.0", runtime },
  problems,
  record: rec === null
    ? null
    : { id, enabled: false, grantedPermissions: [], consentedVersion: "1.0.0", ...rec },
  contentHash: hash,
});

describe("bootPlan", () => {
  it("boot plan per window", () => {
    const descs = [d("w", "worker", { enabled: true }), d("a", "app", { enabled: true, consentedHash: "h" })];
    expect(bootPlan(descs, { safeMode: false, crashed: null }, true)).toEqual({ worker: ["w"], app: ["a"], needsApproval: [] });
    expect(bootPlan(descs, { safeMode: false, crashed: null }, false)).toEqual({ worker: [], app: ["a"], needsApproval: [] });
  });

  it("safe mode starts nothing", () => {
    expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "h" })], { safeMode: true, crashed: null }, true)).toEqual({ worker: [], app: [], needsApproval: [] });
  });

  it("a moved hash needs approval, developer mode does not", () => {
    expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "old" })], ok, true).needsApproval).toEqual(["a"]);
    expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "old", dev: true })], ok, true).app).toEqual(["a"]);
  });

  it("an enabled record with no consented hash is not approval", () => {
    expect(approvalState(d("a", "app", { enabled: true }))).toBe("needs-approval");
    expect(approvalState(d("a", "app", { enabled: true }, ""))).toBe("needs-approval");
  });

  it("disabled, missing record, or problems start nothing", () => {
    const plan = bootPlan([d("a", "app", { enabled: false, consentedHash: "h" }), d("b", "app", null), d("c", "app", { enabled: true, consentedHash: "h" }, "h", ["bad"])], ok, true);
    expect(plan).toEqual({ worker: [], app: [], needsApproval: [] });
  });

  it("both lists are sorted by id", () => {
    const plan = bootPlan(
      [d("z", "app", { enabled: true, consentedHash: "h" }), d("b", "app", { enabled: true, consentedHash: "h" }),
       d("y", "worker", { enabled: true }), d("c", "worker", { enabled: true })],
      ok,
      true,
    );
    expect(plan).toEqual({ worker: ["c", "y"], app: ["b", "z"], needsApproval: [] });
  });

  it("a disabled plugin is off", () => {
    expect(approvalState(d("a", "app", { enabled: false, consentedHash: "h" }))).toBe("off");
    expect(approvalState(d("a", "app", null))).toBe("off");
  });
});

describe("reconcile", () => {
  const plan = (app: string[]) => ({ worker: [], app, needsApproval: [] });

  it("nothing to do when running matches the plan", () => {
    expect(reconcile(["a", "b"], plan(["b", "a"]))).toEqual({ stop: [], start: [] });
  });

  it("a plugin dropped from the plan is stopped", () => {
    expect(reconcile(["a", "b"], plan(["a"]))).toEqual({ stop: ["b"], start: [] });
  });

  it("a newly approved plugin is started", () => {
    expect(reconcile(["a"], plan(["c", "a", "b"]))).toEqual({ stop: [], start: ["b", "c"] });
  });

  it("a safe-mode plan stops everything running", () => {
    expect(reconcile(["b", "a"], plan([]))).toEqual({ stop: ["a", "b"], start: [] });
  });

  it("a running plugin whose files moved is stopped and started again", () => {
    expect(reconcile(["a", "b"], plan(["a", "b"]), ["b"])).toEqual({ stop: ["b"], start: ["b"] });
    // Moved and no longer in the plan: only stopped.
    expect(reconcile(["a", "b"], plan(["a"]), ["b"])).toEqual({ stop: ["b"], start: [] });
  });
});

describe("movedWhileRunning", () => {
  it("names running non-dev plugins whose hash differs from the one loaded", () => {
    const descs = [
      d("a", "app", { enabled: true, consentedHash: "h2" }, "h2"),
      d("b", "app", { enabled: true, consentedHash: "h" }, "h"),
      d("c", "app", { enabled: true, dev: true }, "new"),
    ];
    const loaded: Record<string, string> = { a: "h1", b: "h", c: "old" };
    expect(movedWhileRunning(["a", "b", "c"], descs, (id) => loaded[id] ?? null)).toEqual(["a"]);
  });

  it("ignores ids with no descriptor or no loaded hash", () => {
    const descs = [d("a", "app", { enabled: true, consentedHash: "h" })];
    expect(movedWhileRunning(["a", "gone"], descs, () => null)).toEqual([]);
  });
});

describe("devWatchList", () => {
  it("watches enabled dev plugins that are running or errored", () => {
    const descs = [
      d("run", "app", { enabled: true, dev: true }),
      d("err", "app", { enabled: true, dev: true }),
      d("stopped", "app", { enabled: true, dev: true }),
      d("off", "app", { enabled: false, dev: true }),
      d("nodev", "app", { enabled: true, consentedHash: "h" }),
    ];
    const status: Record<string, "running" | "errored" | "stopped"> = {
      run: "running", err: "errored", stopped: "stopped", off: "errored", nodev: "running",
    };
    expect(devWatchList(descs, (id) => status[id] ?? "stopped")).toEqual(["err", "run"]);
  });
});

describe("rowState", () => {
  it("follows the row rule in order", () => {
    expect(rowState(d("a", "app", { enabled: false }), "errored")).toBe("off");
    expect(rowState(d("a", "app", null), "errored")).toBe("off");
    expect(rowState(d("a", "app", { enabled: true, consentedHash: "old" }), "errored")).toBe("needs-approval");
    expect(rowState(d("a", "app", { enabled: true, consentedHash: "h" }), "errored")).toBe("errored");
    expect(rowState(d("a", "app", { enabled: true, consentedHash: "h" }), "running")).toBe("running");
    expect(rowState(d("a", "app", { enabled: true, dev: true }), "stopped")).toBe("running");
  });
});

describe("canApprove", () => {
  it("is false until boot is known and in safe mode", () => {
    expect(canApprove(null)).toBe(false);
    expect(canApprove({ safeMode: true, crashed: null })).toBe(false);
    expect(canApprove({ safeMode: false, crashed: null })).toBe(true);
  });
});
