import { describe, expect, it, vi } from "vitest";
import { createRouter, type Env } from "./history";
import type { Route } from "./routes";

function fakeEnv(initialHash = "", initialState: unknown = null) {
  const stack: string[] = [initialHash];
  const states: unknown[] = [initialState];
  let i = 0;
  const l: Record<string, Array<() => void>> = {};
  const location = { hash: initialHash };
  const fire = (t: string) => (l[t] ?? []).slice().forEach((f) => f());
  const land = (n: number) => { i = n; location.hash = stack[i]; history.state = states[i]; fire("popstate"); };
  const history = {
    state: initialState as unknown,
    pushState: (s: unknown, _t: string, url: string) => {
      stack.splice(i + 1); states.splice(i + 1); stack.push(url); states.push(s); i++;
      location.hash = url; history.state = s;
    },
    replaceState: (s: unknown, _t: string, url: string) => {
      stack[i] = url; states[i] = s; location.hash = url; history.state = s;
    },
    go: vi.fn((d: number) => {
      const n = i + d;
      if (n >= 0 && n < stack.length) land(n);
    }),
    back: () => { if (i > 0) land(i - 1); },
    forward: () => { if (i < stack.length - 1) land(i + 1); },
  };
  const env = {
    location,
    addEventListener: (t: string, f: () => void) => { (l[t] ??= []).push(f); },
    removeEventListener: (t: string, f: () => void) => { l[t] = (l[t] ?? []).filter((x) => x !== f); },
    history,
  };
  return { env: env as unknown as Env, stack, states, idx: () => i, fire, location, history };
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

describe("back and forward with dead entries", () => {
  const dead = (id: string) => proj(id);
  const make = (aliveFn: (r: Route) => boolean) => {
    const f = fakeEnv();
    const r = createRouter(f.env, { alive: aliveFn });
    return { f, r };
  };

  it("back lands on the previous live entry in ONE go(-2)", () => {
    const { f, r } = make((x) => !(x.name === "project" && x.projectId === "dead"));
    r.navigate(proj("a")); r.navigate(dead("dead")); r.navigate(proj("b"));
    f.history.go.mockClear();
    r.back();
    expect(f.history.go).toHaveBeenCalledTimes(1);
    expect(f.history.go).toHaveBeenCalledWith(-2);
    expect(r.current()).toEqual(proj("a"));
  });
  it("forward skips a dead entry", () => {
    const { f, r } = make((x) => !(x.name === "project" && x.projectId === "dead"));
    r.navigate(proj("a")); r.navigate(proj("b")); r.navigate(dead("dead"));
    r.back(); r.back();
    expect(r.current()).toEqual(proj("a"));
    // dead entry is now ahead, behind b? list: home,a,b,dead; at a. forward -> b (alive).
    r.forward();
    expect(r.current()).toEqual(proj("b"));
    f.history.go.mockClear();
    r.forward(); // only dead ahead
    expect(f.history.go).not.toHaveBeenCalled();
    expect(r.canGoForward()).toBe(false);
  });
  it("forward jumps over a dead entry to the live one past it", () => {
    const { f, r } = make((x) => !(x.name === "project" && x.projectId === "dead"));
    r.navigate(proj("a")); r.navigate(dead("dead")); r.navigate(proj("b"));
    r.back(); // lands a (skipping dead)
    f.history.go.mockClear();
    r.forward();
    expect(f.history.go).toHaveBeenCalledWith(2);
    expect(r.current()).toEqual(proj("b"));
  });
  it("does nothing when every earlier entry is dead", () => {
    const { f, r } = make((x) => x.name === "home" ? false : true);
    r.navigate(proj("a"));
    f.history.go.mockClear();
    expect(r.canGoBack()).toBe(false);
    r.back();
    expect(f.history.go).not.toHaveBeenCalled();
    expect(r.current()).toEqual(proj("a"));
  });
  it("defaults to every route alive", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    expect(r.canGoBack()).toBe(false);
    expect(r.canGoForward()).toBe(false);
    r.navigate(proj("a"));
    expect(r.canGoBack()).toBe(true);
    r.back();
    expect(r.canGoForward()).toBe(true);
    r.forward();
    expect(r.current()).toEqual(proj("a"));
  });
  it("setAlive swaps the predicate", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate(proj("a"));
    r.setAlive(() => false);
    expect(r.canGoBack()).toBe(false);
  });
  it("a push after going back truncates the forward entries", () => {
    const f = fakeEnv();
    const r = createRouter(f.env);
    r.navigate(proj("a")); r.navigate(proj("b"));
    r.back();
    r.navigate(proj("c"));
    expect(r.canGoForward()).toBe(false);
    r.back();
    expect(r.current()).toEqual(proj("a"));
  });
  it("a replace updates the slot, so back skips on the new route", () => {
    const f = fakeEnv();
    const r = createRouter(f.env, { alive: (x) => !(x.name === "project" && x.projectId === "gone") });
    r.navigate(proj("a")); r.navigate(proj("b"));
    r.navigate(proj("gone"), { replace: true }); // slot of b now "gone"
    r.navigate(proj("c"));
    r.back(); // b-slot is dead -> lands on a
    expect(r.current()).toEqual(proj("a"));
  });
  it("a popstate with no index resets the list", () => {
    // state left over from before a reload: no index.
    const f = fakeEnv("#/project/x", { foreign: true });
    const r = createRouter(f.env);
    expect(r.canGoBack()).toBe(false);
    r.navigate(proj("a"));
    f.location.hash = "#/docs";
    f.history.state = null;
    f.fire("popstate");
    expect(r.current()).toEqual({ name: "docs" });
    expect(r.canGoBack()).toBe(false);
    expect(r.canGoForward()).toBe(false);
  });
  it("notifies once per real change on a skipping back", () => {
    const f = fakeEnv();
    const r = createRouter(f.env, { alive: (x) => !(x.name === "project" && x.projectId === "dead") });
    r.navigate(proj("a")); r.navigate(proj("dead")); r.navigate(proj("b"));
    const fn = vi.fn();
    r.subscribe(fn);
    r.back();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("module import", () => {
  it("does not touch window in node", async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    await expect(import("./history")).resolves.toBeDefined();
  });
});
