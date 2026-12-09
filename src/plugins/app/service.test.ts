import { describe, expect, it, vi } from "vitest";
import {
  checkLine, serviceEnvNames, serviceLabel, serviceLine, serviceRouter, OFF_STATUS, type ServiceStatus,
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

describe("serviceEnvNames", () => {
  it("sorts the names and never shows values", () => {
    expect(serviceEnvNames({ env: { B: "secret", A: "x" } })).toBe("A, B");
  });
  it("is null when empty or absent", () => {
    expect(serviceEnvNames({ env: {} })).toBeNull();
    expect(serviceEnvNames({})).toBeNull();
    expect(serviceEnvNames(undefined)).toBeNull();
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
