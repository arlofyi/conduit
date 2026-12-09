import { beforeEach, describe, expect, it, vi } from "vitest";
import { list, resetForTests } from "../../extensions/registry";
import { AppEvents } from "./events";
import { Plugin, disposeAll, toolOf, runOnload, runOnunload, type PluginApp } from "./plugin";

const m = { id: "hello", name: "Hello", version: "1.0.0" };
function fakeApp(): PluginApp {
  const data = new Map<string, unknown>();
  return {
    events: new AppEvents(),
    loadData: async (id) => data.get(id),
    saveData: async (id, v) => { data.set(id, v); },
    navigate: vi.fn(),
    setTools: vi.fn(),
    service: {
      status: async () => ({ state: "off", pid: null, restarts: 0, sinceMs: 0, lastExit: null, droppedLines: 0 }),
      recent: async () => [], send: async () => {}, restart: async () => {},
      onMessage: () => () => {}, onStatus: () => () => {},
    },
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

  it("lists a command whose hotkey does not parse, without the shortcut", () => {
    const p = new Plugin(fakeApp(), m);
    p.addCommand({ id: "a", label: "A", hotkey: "a", run() {} });
    p.addCommand({ id: "b", label: "B", hotkey: "Mod+B", run() {} });
    const [a, b] = list("commands");
    expect(a).toMatchObject({ id: "hello:a", label: "A" });
    expect(a.hotkey).toBeUndefined();
    expect(b.hotkey).toBe("Mod+B");
    disposeAll(p);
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
  it("stopping the plugin disposes its service listeners", () => {
    const offs = { msg: vi.fn(), st: vi.fn() };
    const app = fakeApp();
    app.service.onMessage = () => offs.msg;
    app.service.onStatus = () => offs.st;
    const p = new Plugin(app, m);
    p.app.service.onMessage(() => {}); p.app.service.onStatus(() => {});
    expect(offs.msg).not.toHaveBeenCalled();
    disposeAll(p);
    expect(offs.msg).toHaveBeenCalled(); expect(offs.st).toHaveBeenCalled();
  });
  it("registering after dispose undoes it at once", () => {
    const p = new Plugin(fakeApp(), m);
    disposeAll(p);
    p.addCommand({ id: "late", label: "Late", run() {} });
    expect(list("commands")).toEqual([]);
  });
  it("a disposer registered while disposing still runs", () => {
    const p = new Plugin(fakeApp(), m); const ran: string[] = [];
    p.register(() => { p.register(() => ran.push("inner")); });
    disposeAll(p);
    expect(ran).toContain("inner");
  });
  it("a late onload failure after slow disposes and reports", async () => {
    let reject!: (e: unknown) => void;
    class Late extends Plugin {
      onload() { this.addCommand({ id: "a", label: "A", run() {} }); return new Promise<void>((_, rj) => { reject = rj; }); }
    }
    const spy = vi.fn(); const err = new Error("late");
    expect(await runOnload(new Late(fakeApp(), m), 5, spy)).toBe("slow");
    expect(list("commands")).toHaveLength(1);
    reject(err);
    await new Promise((r) => setTimeout(r, 0));
    expect(list("commands")).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(err);
  });
});

describe("Plugin extension points", () => {
  beforeEach(() => resetForTests());

  it("every add method namespaces its id and is undone on dispose", () => {
    const p = new Plugin(fakeApp(), m); const C = () => null;
    p.addPage({ id: "v", title: "V", component: C });
    p.addSidebarItem({ id: "s", label: "S", page: "v" });
    p.addRightTab({ id: "t", label: "T", zone: "top", component: C });
    p.addSettingsPage({ id: "g", label: "G", component: C });
    p.addStatusItem({ id: "i", component: C });
    p.addContextMenuItem({ id: "c", target: "session", label: "C", run() {} });
    p.addTheme({ id: "th", label: "Th", appearance: "dark", cssVars: { "--accent": "#f00" } });
    for (const pt of ["pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) {
      expect(list(pt).map((e) => e.id)).toEqual([`hello:${{pages:"v",sidebarItems:"s",rightTabs:"t",settingsPages:"g",statusItems:"i",contextMenuItems:"c",themes:"th"}[pt]}`]);
      expect(list(pt)[0].pluginId).toBe("hello");
    }
    disposeAll(p);
    for (const pt of ["pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) expect(list(pt)).toEqual([]);
  });
  it("a sidebar item with a page opens that page", () => {
    const app = fakeApp(); const p = new Plugin(app, m);
    p.addSidebarItem({ id: "s", label: "S", page: "v" });
    list("sidebarItems")[0].onSelect();
    expect(app.navigate).toHaveBeenCalledWith({ name: "plugin", pluginId: "hello", viewId: "v" });
  });
  it("a sidebar item needs exactly one of page or run", () => {
    const p = new Plugin(fakeApp(), m);
    expect(() => p.addSidebarItem({ id: "s", label: "S" })).toThrow("addSidebarItem needs exactly one of page or run");
    expect(() => p.addSidebarItem({ id: "s", label: "S", page: "v", run() {} })).toThrow("addSidebarItem needs exactly one of page or run");
  });
  it("a duplicate id throws and leaves the first entry", () => {
    const p = new Plugin(fakeApp(), m); const C = () => null;
    p.addPage({ id: "v", title: "One", component: C });
    expect(() => p.addPage({ id: "v", title: "Two", component: C })).toThrow(/already registered/);
    expect(list("pages").map((e) => e.title)).toEqual(["One"]);
  });
  it("a theme's base follows its appearance unless given", () => {
    const p = new Plugin(fakeApp(), m);
    p.addTheme({ id: "d", label: "D", appearance: "dark", cssVars: {} });
    p.addTheme({ id: "l", label: "L", appearance: "light", cssVars: {} });
    p.addTheme({ id: "x", label: "X", appearance: "dark", base: "warm-dim", cssVars: {} });
    expect(list("themes").map((t) => t.base)).toEqual(["warm-near-black", "warm-light", "warm-dim"]);
  });

  it("rejects a malformed argument with a TypeError naming the method, and registers nothing", () => {
    const C = () => null;
    const run = () => {};
    // Each row is one bad value from untyped plugin code; the rest of the argument is valid.
    const cases: [string, (p: any) => void][] = [
      ["addCommand", (p) => p.addCommand(null)],
      ["addCommand", (p) => p.addCommand({ id: "", label: "A", run })],
      ["addCommand", (p) => p.addCommand({ id: "a", label: 3, run })],
      ["addCommand", (p) => p.addCommand({ id: "a", label: "A", run: "no" })],
      ["addPage", (p) => p.addPage({ id: "v", title: "", component: C })],
      ["addPage", (p) => p.addPage({ id: "v", title: "V", component: {} })],
      ["addPage", (p) => p.addPage({ id: "has space", title: "V", component: C })],
      ["addPage", (p) => p.addPage({ id: "-v", title: "V", component: C })],
      ["addSidebarItem", (p) => p.addSidebarItem({ id: "s", label: null, run })],
      ["addSidebarItem", (p) => p.addSidebarItem({ id: "s", label: "S", page: "", run: null })],
      ["addSidebarItem", (p) => p.addSidebarItem({ id: "s", label: "S", page: null })],
      ["addSidebarItem", (p) => p.addSidebarItem({ id: "s", label: "S", run, order: NaN })],
      ["addRightTab", (p) => p.addRightTab({ id: "t", label: "T", zone: "left", component: C })],
      ["addRightTab", (p) => p.addRightTab({ id: "t", label: "T", zone: "top" })],
      ["addSettingsPage", (p) => p.addSettingsPage({ id: "g", label: "G", keywords: 5, component: C })],
      ["addSettingsPage", (p) => p.addSettingsPage({ id: "g", component: C })],
      ["addStatusItem", (p) => p.addStatusItem({ id: 7, component: C })],
      ["addStatusItem", (p) => p.addStatusItem({ id: "i", component: C, order: "1" })],
      ["addContextMenuItem", (p) => p.addContextMenuItem({ id: "c", target: "tab", label: "C", run })],
      ["addContextMenuItem", (p) => p.addContextMenuItem({ id: "c", target: "session", label: "C", when: true, run })],
      ["addContextMenuItem", (p) => p.addContextMenuItem({ id: "c", target: "session", label: "C" })],
      ["addTheme", (p) => p.addTheme({ id: "t", label: "T", appearance: "dim", cssVars: {} })],
      ["addTheme", (p) => p.addTheme({ id: "t", label: "T", appearance: "dark", cssVars: [] })],
      ["addTheme", (p) => p.addTheme({ id: "t", label: "T", appearance: "dark", cssVars: { "--accent": 1 } })],
      ["addTheme", (p) => p.addTheme({ id: "t", label: "T", appearance: "dark" })],
    ];
    for (const [method, call] of cases) {
      const p = new Plugin(fakeApp(), m);
      let err: unknown;
      try { call(p); } catch (e) { err = e; }
      expect(err, method).toBeInstanceOf(TypeError);
      expect((err as Error).message, method).toContain(method);
      for (const pt of ["commands","pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) {
        expect(list(pt), `${method} -> ${pt}`).toEqual([]);
      }
    }
  });
  it("copies a theme's cssVars, so a later change by the plugin does not reach it", () => {
    const p = new Plugin(fakeApp(), m);
    const vars: Record<string, string> = { "--accent": "#f00" };
    p.addTheme({ id: "t", label: "T", appearance: "dark", cssVars: vars });
    vars["--accent"] = "#0f0";
    vars["--panel-bg"] = "#000";
    expect(list("themes")[0].cssVars).toEqual({ "--accent": "#f00" });
  });
});

describe("runOnunload", () => {
  it("is done when onunload finishes", async () => {
    expect(await runOnunload(new Plugin(fakeApp(), m), 10_000)).toBe("done");
  });
  it("reports a throw as an error", async () => {
    const err = new Error("boom");
    class Bad extends Plugin { onunload() { throw err; } }
    expect(await runOnunload(new Bad(fakeApp(), m), 10_000)).toEqual({ error: err });
  });
  it("is slow when onunload never settles", async () => {
    class Hung extends Plugin { onunload() { return new Promise<void>(() => {}); } }
    expect(await runOnunload(new Hung(fakeApp(), m), 5)).toBe("slow");
  });
  it("a rejection after slow is swallowed", async () => {
    let reject!: (e: unknown) => void;
    class Late extends Plugin { onunload() { return new Promise<void>((_, rj) => { reject = rj; }); } }
    const seen: unknown[] = [];
    const on = (e: unknown) => { seen.push(e); };
    const proc = (globalThis as unknown as { process: { on(e: string, f: (x: unknown) => void): void; off(e: string, f: (x: unknown) => void): void } }).process;
    proc.on("unhandledRejection", on);
    try {
      expect(await runOnunload(new Late(fakeApp(), m), 5)).toBe("slow");
      reject(new Error("late"));
      await new Promise((r) => setTimeout(r, 10));
      expect(seen).toEqual([]);
    } finally {
      proc.off("unhandledRejection", on);
    }
  });

  it("addTool sends the list and removes the tool on dispose", () => {
    const app = fakeApp();
    const p = new Plugin(app, m);
    p.addTool({ name: "count", description: "Counts.", run: () => "1" });
    expect(app.setTools).toHaveBeenLastCalledWith([{ name: "count", description: "Counts.", inputSchema: { type: "object" } }]);
    disposeAll(p);
    expect(app.setTools).toHaveBeenLastCalledWith([]);
  });

  it("a duplicate tool name throws and leaves the first", () => {
    const app = fakeApp();
    const p = new Plugin(app, m);
    p.addTool({ name: "count", description: "Counts.", run: () => "1" });
    expect(() => p.addTool({ name: "count", description: "Again.", run: () => "2" })).toThrow(/already/);
    expect(app.setTools).toHaveBeenLastCalledWith([expect.objectContaining({ name: "count" })]);
    expect(toolOf(p, "count")).toBeDefined();
    disposeAll(p);
  });

  it("a bad tool is a TypeError naming addTool and sends nothing", () => {
    const app = fakeApp();
    const p = new Plugin(app, m);
    expect(() => p.addTool({ name: "Bad", description: "x", run: () => "" })).toThrow(/addTool: name/);
    expect(app.setTools).not.toHaveBeenCalled();
  });

  it("accepts 32 tools and throws on the 33rd, keeping the first 32", () => {
    const app = fakeApp();
    const p = new Plugin(app, m);
    for (let i = 0; i < 32; i++) p.addTool({ name: `t${i}`, description: "d", run: () => "" });
    expect(() => p.addTool({ name: "extra", description: "d", run: () => "" })).toThrow(/addTool: .*32/);
    const last = (app.setTools as unknown as { mock: { calls: { name: string }[][][] } }).mock.calls.at(-1)![0];
    expect(last).toHaveLength(32);
  });

  it("a tool whose full name passes 64 characters is a TypeError naming addTool", () => {
    const p = new Plugin(fakeApp(), { id: "a".repeat(30), name: "N", version: "1" });
    expect(() => p.addTool({ name: "b".repeat(30), description: "d", run: () => "" })).toThrow(/addTool: .*64/);
    p.addTool({ name: "b".repeat(3), description: "d", run: () => "" });
  });
});
