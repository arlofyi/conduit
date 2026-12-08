import { describe, expect, it, vi } from "vitest";
import { createRouter, type Env } from "./history";
import type { Route } from "./routes";

function fakeEnv(initialHash = "") {
  const stack: string[] = [initialHash];
  let i = 0;
  const l: Record<string, Array<() => void>> = {};
  const location = { hash: initialHash };
  const fire = (t: string) => (l[t] ?? []).slice().forEach((f) => f());
  const env = {
    location,
    addEventListener: (t: string, f: () => void) => { (l[t] ??= []).push(f); },
    removeEventListener: (t: string, f: () => void) => { l[t] = (l[t] ?? []).filter((x) => x !== f); },
    history: {
      pushState: (_s: unknown, _t: string, url: string) => {
        stack.splice(i + 1); stack.push(url); i++; location.hash = url;
      },
      replaceState: (_s: unknown, _t: string, url: string) => { stack[i] = url; location.hash = url; },
      back: () => { if (i > 0) { i--; location.hash = stack[i]; fire("popstate"); } },
      forward: () => { if (i < stack.length - 1) { i++; location.hash = stack[i]; fire("popstate"); } },
    },
  };
  return { env: env as unknown as Env, stack, idx: () => i, fire, location };
}

const proj = (id: string): Route => ({ name: "project", projectId: id, mode: "panes" });

describe("createRouter", () => {
  it("starts from the initial hash", () => {
    const f = fakeEnv("#/project/abc");
    expect(createRouter(f.env).current()).toEqual(proj("abc"));
  });
  it("treats empty, # and #/ as home", () => {
    for (const h of ["", "#", "#/"]) expect(createRouter(fakeEnv(h).env).current()).toEqual({ name: "home" });
  });
  it("pushes and replaces", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate(proj("a"));
    expect(f.stack).toEqual(["", "#/project/a"]);
    r.navigate(proj("b"), { replace: true });
    expect(f.stack).toEqual(["", "#/project/b"]);
    expect(r.current()).toEqual(proj("b"));
  });
  it("is a no-op for an equal route", () => {
    const f = fakeEnv("#/project/a");
    const r = createRouter(f.env);
    const fn = vi.fn();
    r.subscribe(fn);
    r.navigate(proj("a"));
    r.navigate(proj("a"), { replace: true });
    expect(f.stack).toEqual(["#/project/a"]);
    expect(fn).not.toHaveBeenCalled();
  });
  it("notifies on navigate and returns a stable current()", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    const fn = vi.fn();
    const off = r.subscribe(fn);
    const c0 = r.current();
    expect(r.current()).toBe(c0);
    r.navigate({ name: "canvas" });
    expect(fn).toHaveBeenCalledTimes(1);
    const c1 = r.current();
    expect(c1).not.toBe(c0);
    expect(r.current()).toBe(c1);
    off();
    r.navigate({ name: "now" });
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("notifies once when popstate and hashchange both fire", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate(proj("a"));
    const fn = vi.fn();
    r.subscribe(fn);
    f.env.history.back();
    f.fire("hashchange");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.current()).toEqual({ name: "home" });
  });
  it("hashchange alone (external edit) updates the route", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    const fn = vi.fn();
    r.subscribe(fn);
    f.location.hash = "#/docs";
    f.fire("hashchange");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.current()).toEqual({ name: "docs" });
  });
  it("back and forward walk the stack", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate(proj("a")); r.navigate(proj("b"));
    r.back();
    expect(r.current()).toEqual(proj("a"));
    r.back();
    expect(r.current()).toEqual({ name: "home" });
    r.forward();
    expect(r.current()).toEqual(proj("a"));
  });
  it("encodes ids in the hash", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate({ name: "room", chatId: "a/b c" });
    expect(f.location.hash).toBe("#/rooms/a%2Fb%20c");
    expect(r.current()).toEqual({ name: "room", chatId: "a/b c" });
  });
});

describe("module import", () => {
  it("does not touch window in node", async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    await expect(import("./history")).resolves.toBeDefined();
  });
});
