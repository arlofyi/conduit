import { describe, expect, it, vi } from "vitest";
import {
  makeService, checkLine, envPairs, ENV_VALUE_MAX, serviceLabel, serviceLine, serviceRouter, OFF_STATUS, type ServiceStatus,
} from "./service";

const st = (o: Partial<ServiceStatus> = {}): ServiceStatus => ({ ...OFF_STATUS, ...o });

describe("serviceRouter", () => {
  it("delivers a line only to that plugin's listeners", () => {
    const r = serviceRouter(() => {});
    const a = vi.fn(); const b = vi.fn();
    r.onLine("a", a); r.onLine("b", b);
    r.deliver({ id: "a", kind: "line", line: "hi" });
    expect(a).toHaveBeenCalledWith("hi");
    expect(b).not.toHaveBeenCalled();
  });
  it("delivers a status to status listeners only", () => {
    const r = serviceRouter(() => {});
    const l = vi.fn(); const s = vi.fn();
    r.onLine("a", l); r.onStatus("a", s);
    r.deliver({ id: "a", kind: "status", status: st({ state: "running" }) });
    expect(s).toHaveBeenCalledWith(expect.objectContaining({ state: "running" }));
    expect(l).not.toHaveBeenCalled();
  });
  it("reports a throwing listener and still runs the next", () => {
    const errs: unknown[] = [];
    const r = serviceRouter((_id, e) => errs.push(e));
    const next = vi.fn();
    r.onLine("a", () => { throw new Error("boom"); });
    r.onLine("a", next);
    r.deliver({ id: "a", kind: "line", line: "x" });
    expect(errs).toHaveLength(1);
    expect(next).toHaveBeenCalledWith("x");
  });
  it("a disposer removes one listener", () => {
    const r = serviceRouter(() => {});
    const a = vi.fn(); const b = vi.fn();
    const off = r.onLine("p", a); r.onLine("p", b);
    off();
    r.deliver({ id: "p", kind: "line", line: "x" });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalled();
  });
  it("dropPlugin removes all of a plugin's listeners", () => {
    const r = serviceRouter(() => {});
    const a = vi.fn(); const b = vi.fn(); const c = vi.fn();
    r.onLine("p", a); r.onStatus("p", b); r.onLine("q", c);
    r.dropPlugin("p");
    r.deliver({ id: "p", kind: "line", line: "x" });
    r.deliver({ id: "p", kind: "status", status: st() });
    r.deliver({ id: "q", kind: "line", line: "y" });
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    expect(c).toHaveBeenCalledWith("y");
  });
});

describe("serviceLine", () => {
  it("joins command and args, leaving ${pluginDir} as written", () => {
    expect(serviceLine({ command: "node", args: ["${pluginDir}/s.js", "--x"] })).toBe("node ${pluginDir}/s.js --x");
  });
  it("is the command alone without args", () => {
    expect(serviceLine({ command: "tool" })).toBe("tool");
  });
  it("is null without a service", () => {
    expect(serviceLine(undefined)).toBeNull();
  });
});

describe("envPairs", () => {
  it("shows NAME=value sorted by name, ${pluginDir} as written", () => {
    expect(envPairs({ B: "two", A: "${pluginDir}/c.json" })).toBe("A=${pluginDir}/c.json, B=two");
  });
  it("cuts a value at 80 characters", () => {
    expect(ENV_VALUE_MAX).toBe(80);
    const v = "x".repeat(81);
    expect(envPairs({ K: v })).toBe(`K=${"x".repeat(80)}…`);
    expect(envPairs({ K: "y".repeat(80) })).toBe(`K=${"y".repeat(80)}`);
    // Characters, not UTF-16 units: an emoji is not split.
    expect(envPairs({ K: "é".repeat(81) })).toBe(`K=${"é".repeat(80)}…`);
  });
  it("is null when empty, absent or not an object, and skips non-string values", () => {
    expect(envPairs({})).toBeNull();
    expect(envPairs(undefined)).toBeNull();
    expect(envPairs(null)).toBeNull();
    expect(envPairs(["a"])).toBeNull();
    expect(envPairs({ A: 3, B: "b" })).toBe("B=b");
  });
});

describe("serviceLabel", () => {
  it("maps each state", () => {
    expect(serviceLabel(st({ state: "running" })).text).toBe("Service: running");
    expect(serviceLabel(st({ state: "starting" })).text).toBe("Service: starting");
    expect(serviceLabel(st({ state: "backoff" })).text).toBe("Service: restarting");
    expect(serviceLabel(st({ state: "failed" })).text).toBe("Service: failed");
    expect(serviceLabel(st({ state: "off" })).text).toBe("Service: off");
  });
  it("shows lastExit only when failed", () => {
    expect(serviceLabel(st({ state: "failed", lastExit: "exit code 2" })).detail).toBe("exit code 2");
    expect(serviceLabel(st({ state: "failed" })).detail).toBeNull();
    expect(serviceLabel(st({ state: "backoff", lastExit: "exit code 2" })).detail).toBeNull();
  });
});

describe("checkLine", () => {
  it("accepts a plain line", () => {
    expect(checkLine("hello")).toBe("hello");
  });
  it("rejects a newline", () => {
    expect(() => checkLine("a\nb")).toThrow(/service\.send/);
    expect(() => checkLine("a\rb")).toThrow(/service\.send/);
  });
  it("rejects over 1 MiB", () => {
    expect(() => checkLine("x".repeat(1024 * 1024 + 1))).toThrow(/service\.send/);
    expect(checkLine("x".repeat(1024 * 1024))).toHaveLength(1024 * 1024);
  });
  it("rejects a non-string", () => {
    expect(() => checkLine(5)).toThrow(/service\.send/);
  });
});

describe("makeService", () => {
  const mk = (o: { hasService?: boolean; stopped?: boolean } = {}) => {
    const call = vi.fn(async () => undefined);
    const router = serviceRouter(() => {});
    const api = makeService({ id: "p", hasService: o.hasService ?? true, stopped: () => o.stopped ?? false, call, router });
    return { call, router, api };
  };
  it("without a service, status is off with all six fields and calls nothing", async () => {
    const { api, call } = mk({ hasService: false });
    expect(await api.status()).toEqual({ state: "off", pid: null, restarts: 0, sinceMs: 0, lastExit: null, droppedLines: 0 });
    expect(await api.recent()).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });
  it("without a service, send and restart reject", async () => {
    const { api, call } = mk({ hasService: false });
    await expect(api.send("x")).rejects.toThrow("This plugin has no service.");
    await expect(api.restart()).rejects.toThrow("This plugin has no service.");
    expect(call).not.toHaveBeenCalled();
  });
  it("once stopped, the four methods reject and listeners register nothing", async () => {
    const { api, call, router } = mk({ stopped: true });
    await expect(api.status()).rejects.toThrow();
    await expect(api.recent()).rejects.toThrow();
    await expect(api.send("x")).rejects.toThrow();
    await expect(api.restart()).rejects.toThrow();
    const cb = vi.fn();
    const off = api.onMessage(cb); api.onStatus(cb);
    expect(() => off()).not.toThrow();
    router.deliver({ id: "p", kind: "line", line: "x" });
    router.deliver({ id: "p", kind: "status", status: st() });
    expect(cb).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });
  it("a good send calls plugin_service_send with id and line", async () => {
    const { api, call } = mk();
    await api.send("ping");
    expect(call).toHaveBeenCalledWith("plugin_service_send", { id: "p", line: "ping" });
  });
});
