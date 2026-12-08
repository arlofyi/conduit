import { describe, expect, it } from "vitest";
import { approvalState, bootPlan } from "./boot";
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
