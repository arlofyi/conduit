import { beforeEach, describe, expect, it, vi } from "vitest";
import { list, resetForTests } from "../../extensions/registry";
import { AppEvents } from "./events";
import { Plugin, disposeAll, runOnload, type PluginApp } from "./plugin";

const m = { id: "hello", name: "Hello", version: "1.0.0" };
function fakeApp(): PluginApp {
  const data = new Map<string, unknown>();
  return {
    events: new AppEvents(),
    loadData: async (id) => data.get(id),
    saveData: async (id, v) => { data.set(id, v); },
  };
}

describe("Plugin", () => {
  beforeEach(() => resetForTests());

  it("namespaces command ids and removes them on dispose", () => {
    const p = new Plugin(fakeApp(), m);
    p.addCommand({ id: "open", label: "Open", run() {} });
    expect(list("commands").map((c) => c.id)).toEqual(["hello:open"]);
    disposeAll(p);
    expect(list("commands")).toEqual([]);
  });
  it("failed onload disposes what it registered", async () => {
    class Bad extends Plugin { onload() { this.addCommand({ id: "a", label: "A", run() {} }); throw new Error("boom"); } }
    const r = await runOnload(new Bad(fakeApp(), m), 10_000);
    expect(r).toMatchObject({ error: expect.any(Error) });
    expect(list("commands")).toEqual([]);
  });
  it("a slow onload is reported and keeps its registrations", async () => {
    class Slow extends Plugin { onload() { this.addCommand({ id: "a", label: "A", run() {} }); return new Promise<void>(() => {}); } }
    expect(await runOnload(new Slow(fakeApp(), m), 5)).toBe("slow");
    expect(list("commands")).toHaveLength(1);
  });
  it("one throwing disposer does not strand the rest", () => {
    const p = new Plugin(fakeApp(), m); const ran: number[] = [];
    p.register(() => ran.push(1)); p.register(() => { throw new Error("x"); }); p.register(() => ran.push(3));
    disposeAll(p);
    expect(ran).toEqual([3, 1]);
  });
  it("saveData rejects a value that cannot be serialised", async () => {
    const p = new Plugin(fakeApp(), m); const loop: Record<string, unknown> = {}; loop.self = loop;
    await expect(p.saveData(loop)).rejects.toThrow();
  });
  it("events registered through registerEvent stop on dispose", () => {
    const app = fakeApp(); const p = new Plugin(app, m); const fn = vi.fn();
    p.registerEvent(app.events.on("hook", fn)); disposeAll(p);
    app.events.emit("hook", 1); expect(fn).not.toHaveBeenCalled();
  });
});
