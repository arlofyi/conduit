import { beforeEach, describe, expect, it, vi } from "vitest";
import { list, register, resetForTests, subscribe } from "./registry";

beforeEach(() => resetForTests());

describe("extension registry", () => {
  it("lists what was registered, in order, then registration order", () => {
    register("commands", { id: "b", label: "B", run() {}, order: 2 });
    register("commands", { id: "a", label: "A", run() {}, order: 1 });
    register("commands", { id: "c", label: "C", run() {} });
    expect(list("commands").map((c) => c.id)).toEqual(["a", "b", "c"]);
  });
  it("a disposer removes exactly its entry and is safe to call twice", () => {
    const off = register("commands", { id: "a", label: "A", run() {} });
    register("commands", { id: "b", label: "B", run() {} });
    off();
    off();
    expect(list("commands").map((c) => c.id)).toEqual(["b"]);
  });
  it("refuses a duplicate id", () => {
    register("commands", { id: "a", label: "A", run() {} });
    expect(() => register("commands", { id: "a", label: "A2", run() {} })).toThrow(/already registered/);
  });
  it("keeps the same array until something changes, and tells subscribers", () => {
    const seen = vi.fn();
    const off = subscribe("commands", seen);
    const before = list("commands");
    expect(list("commands")).toBe(before);
    register("commands", { id: "a", label: "A", run() {} });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(list("commands")).not.toBe(before);
    off();
  });
  it("has a slot for every point", () => {
    for (const p of ["commands", "pages", "sidebarItems", "rightTabs", "settingsPages", "statusItems", "contextMenuItems", "themes"] as const) {
      expect(list(p)).toEqual([]);
    }
  });
  it("points do not share ids", () => {
    const C = () => null;
    register("pages", { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C });
    expect(() => register("statusItems", { id: "a:x", pluginId: "a", component: C })).not.toThrow();
    expect(() => register("pages", { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C })).toThrow(/already registered/);
  });
  it("a throwing subscriber does not stop the next one, and register still returns a disposer", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const second = vi.fn();
    subscribe("commands", () => { throw new Error("listener boom"); });
    subscribe("commands", second);
    const off = register("commands", { id: "a", label: "A", run() {} });
    expect(second).toHaveBeenCalledTimes(1);
    expect(typeof off).toBe("function");
    off();
    expect(second).toHaveBeenCalledTimes(2);
    expect(list("commands")).toEqual([]);
    err.mockRestore();
  });
});
