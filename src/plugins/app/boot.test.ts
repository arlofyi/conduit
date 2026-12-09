import { describe, expect, it } from "vitest";
import { approvalState, bootPlan, canApprove, rowState, devWatchList, movedWhileRunning, reconcile, serialQueue, latestWins } from "./boot";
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

describe("serialQueue", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("runs each call only after the one before it has finished", async () => {
    const q = serialQueue();
    const log: string[] = [];
    let release!: () => void;
    const first = q(async () => {
      log.push("first start");
      await new Promise<void>((r) => (release = r));
      log.push("first end");
    });
    const second = q(async () => {
      log.push("second");
    });
    await tick();
    await tick();
    expect(log).toEqual(["first start"]);
    release();
    await Promise.all([first, second]);
    expect(log).toEqual(["first start", "first end", "second"]);
  });

  it("hands back each call's own result or error, and an error does not stop the next call", async () => {
    const q = serialQueue();
    const failed = q(async () => {
      throw new Error("boom");
    });
    const after = q(async () => 42);
    await expect(failed).rejects.toThrow("boom");
    await expect(after).resolves.toBe(42);
  });

  // The race the Plugins page hit: its mount-time sync read the list (plugin enabled), the
  // switch-off then stopped the plugin, and the sync, seeing it not running, started it
  // again before the record said "off". Queued, the sync decides on what it reads AFTER the
  // switch-off has finished.
  it("a sync queued behind a switch-off sees the plugin off and does not start it again", async () => {
    const q = serialQueue();
    let enabled = true;
    const running = new Set(["p"]);
    const started: string[] = [];
    const descs = () => [d("p", "app", enabled ? { enabled: true, consentedHash: "h" } : { enabled: false })];
    const turnOff = q(async () => {
      running.delete("p");
      await tick(); // the stop's own awaits (onunload, process kills)
      enabled = false;
    });
    const sync = q(async () => {
      const { start } = reconcile([...running], bootPlan(descs(), ok, true));
      for (const id of start) {
        running.add(id);
        started.push(id);
      }
    });
    await Promise.all([turnOff, sync]);
    expect(started).toEqual([]);
    expect([...running]).toEqual([]);
  });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((rs, rj) => { resolve = rs; reject = rj; });
  return { promise, resolve, reject };
}

describe("latestWins", () => {
  it("a single call applies and resolves with its value", async () => {
    const run = latestWins<number>();
    const applied: number[] = [];
    expect(await run(async () => 1, (v) => applied.push(v))).toBe(1);
    expect(applied).toEqual([1]);
  });
  it("an older reply landing last is dropped; both awaiters get the newer value after it is applied", async () => {
    const run = latestWins<number>();
    const a = deferred<number>(); const b = deferred<number>();
    const applied: number[] = [];
    const seen: string[] = [];
    const p1 = run(() => a.promise, (v) => applied.push(v)).then((v) => seen.push(`1:${v}:${applied.length}`));
    const p2 = run(() => b.promise, (v) => applied.push(v)).then((v) => seen.push(`2:${v}:${applied.length}`));
    b.resolve(2);
    await p2;
    a.resolve(1);
    await p1;
    expect(applied).toEqual([2]);
    expect(seen.sort()).toEqual(["1:2:1", "2:2:1"]);
  });
  it("the older awaiter waits for the newer read even when its own reply lands first", async () => {
    const run = latestWins<number>();
    const a = deferred<number>(); const b = deferred<number>();
    const applied: number[] = [];
    let first: number | null = null;
    const p1 = run(() => a.promise, (v) => applied.push(v)).then((v) => { first = v; });
    const p2 = run(() => b.promise, (v) => applied.push(v));
    a.resolve(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(first).toBeNull();
    b.resolve(2);
    await Promise.all([p1, p2]);
    expect(first).toBe(2);
    expect(applied).toEqual([2]);
  });
  it("a rejected latest read rejects its awaiters and the next call works", async () => {
    const run = latestWins<number>();
    const a = deferred<number>();
    const applied: number[] = [];
    const p = run(() => a.promise, (v) => applied.push(v));
    a.reject(new Error("boom"));
    await expect(p).rejects.toThrow("boom");
    expect(await run(async () => 5, (v) => applied.push(v))).toBe(5);
    expect(applied).toEqual([5]);
  });
  it("three overlapping calls all resolve with the third value", async () => {
    const run = latestWins<number>();
    const d = [deferred<number>(), deferred<number>(), deferred<number>()];
    const applied: number[] = [];
    const ps = d.map((x) => run(() => x.promise, (v) => applied.push(v)));
    d[1].resolve(2); d[0].resolve(1); d[2].resolve(3);
    expect(await Promise.all(ps)).toEqual([3, 3, 3]);
    expect(applied).toEqual([3]);
  });
});
