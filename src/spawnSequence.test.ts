import { describe, expect, it } from "vitest";
import { runAfterInflight } from "./spawnSequence";

const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("runAfterInflight", () => {
  it("runs at once (synchronously) when nothing is in flight", () => {
    const map = new Map<string, Promise<void>>();
    let ran = false;
    void runAfterInflight(map, "a", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("a second call waits for the first to settle", async () => {
    const map = new Map<string, Promise<void>>();
    const first = deferred();
    const order: string[] = [];
    void runAfterInflight(map, "a", async () => {
      order.push("first:start");
      await first.promise;
      order.push("first:end");
    });
    const second = runAfterInflight(map, "a", async () => {
      order.push("second");
    });
    await tick();
    expect(order).toEqual(["first:start"]);
    first.resolve();
    await second;
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("calls for different ids do not wait on each other", () => {
    const map = new Map<string, Promise<void>>();
    void runAfterInflight(map, "a", () => new Promise<void>(() => {}));
    let ran = false;
    void runAfterInflight(map, "b", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("a rejected first call does not reject the second", async () => {
    const map = new Map<string, Promise<void>>();
    const first = runAfterInflight(map, "a", async () => {
      throw new Error("boom");
    });
    const second = runAfterInflight(map, "a", async () => "ok");
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe("ok");
  });

  it("removes the entry after a resolved call settles", async () => {
    const map = new Map<string, Promise<void>>();
    await runAfterInflight(map, "a", async () => {});
    await tick();
    expect(map.has("a")).toBe(false);
  });

  it("removes the entry after a rejected call settles", async () => {
    const map = new Map<string, Promise<void>>();
    await runAfterInflight(map, "a", async () => {
      throw new Error("boom");
    }).catch(() => {});
    await tick();
    expect(map.has("a")).toBe(false);
  });

  it("keeps the entry while a later call is still in flight", async () => {
    const map = new Map<string, Promise<void>>();
    const second = deferred();
    const p1 = runAfterInflight(map, "a", async () => {});
    void runAfterInflight(map, "a", () => second.promise);
    await p1;
    await tick();
    expect(map.has("a")).toBe(true);
    second.resolve();
    await tick();
    expect(map.has("a")).toBe(false);
  });
});
