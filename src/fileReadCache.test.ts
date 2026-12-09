import { describe, expect, it } from "vitest";
import { createReadCache } from "./fileReadCache";

function setup() {
  const disk = new Map<string, string>();
  const buffers = new Set<string>();
  let reads = 0;
  const cache = createReadCache(
    async (p: string) => {
      reads += 1;
      const v = disk.get(p);
      return v === undefined ? { error: "unreadable", text: "" } : { error: null, text: v };
    },
    (p) => buffers.has(p),
  );
  return { disk, buffers, cache, reads: () => reads };
}

describe("the editor's read cache", () => {
  it("reuses a read while its buffer lives", async () => {
    const t = setup();
    t.disk.set("/a", "one");
    expect((await t.cache.load("/a")).text).toBe("one");
    t.buffers.add("/a");
    t.disk.set("/a", "two");
    expect((await t.cache.load("/a")).text).toBe("one");
    expect(t.reads()).toBe(1);
  });
  it("reads again once the file was closed and its buffer disposed", async () => {
    const t = setup();
    t.disk.set("/a", "one");
    await t.cache.load("/a");
    t.buffers.add("/a");
    t.buffers.delete("/a"); // last tab closed
    t.disk.set("/a", "two");
    expect((await t.cache.load("/a")).text).toBe("two");
  });
  it("never keeps a read that made no buffer: an error is not for the whole run", async () => {
    const t = setup();
    expect((await t.cache.load("/a")).error).toBe("unreadable");
    t.disk.set("/a", "fixed");
    const again = await t.cache.load("/a");
    expect(again.error).toBeNull();
    expect(again.text).toBe("fixed");
  });
  it("holds nothing for paths with no buffer besides the one just read", async () => {
    const t = setup();
    t.disk.set("/a", "a");
    t.disk.set("/b", "b");
    await t.cache.load("/a");
    t.buffers.add("/a");
    await t.cache.load("/b");
    t.buffers.delete("/a");
    await t.cache.load("/c");
    expect(t.cache.paths().sort()).toEqual(["/c"]);
  });
});
