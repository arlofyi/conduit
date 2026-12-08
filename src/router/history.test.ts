import { describe, expect, it, vi } from "vitest";
import { createRouter, PENDING_MS, type Env } from "./history";
import type { Route } from "./routes";

function fakeEnv(initialHash = "", initialState: unknown = null, opts: { deferred?: boolean } = {}) {
  const stack: string[] = [initialHash];
  const states: unknown[] = [initialState];
  let i = 0;
  const l: Record<string, Array<() => void>> = {};
  const location = { hash: initialHash };
  const fire = (t: string) => (l[t] ?? []).slice().forEach((f) => f());
  const land = (n: number) => { i = n; location.hash = stack[i]; history.state = states[i]; fire("popstate"); };
  // Fake clock for setTimeout/clearTimeout.
  let now = 0;
  let tid = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
  };
  // Deferred mode: go() only records; flush() applies each relative to the index THEN.
  const queue: number[] = [];
  const flush = () => { while (queue.length) { const n = i + queue.shift()!; if (n >= 0 && n < stack.length) land(n); } };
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
      if (opts.deferred) { queue.push(d); return; }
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
    setTimeout: (fn: () => void, ms: number) => { const id = ++tid; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
  return { env: env as unknown as Env, stack, states, idx: () => i, fire, location, history, advance, flush, timers };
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
    // Entries are home, a, b, dead and we are on a: forward goes to b, then only dead is left.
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
  it("skips an alive entry equal to the current route", () => {
    const f = fakeEnv();
    const r = createRouter(f.env, { alive: (x) => !(x.name === "project" && x.projectId === "dead") });
    r.navigate(proj("a")); r.navigate(proj("dead")); r.navigate(proj("a"));
    f.history.go.mockClear();
    r.back(); // [home, a, dead, a] at a: the earlier a is a no-op, so land on home
    expect(f.history.go).toHaveBeenCalledWith(-3);
    expect(r.current()).toEqual({ name: "home" });
  });
  it("resets on a stored index out of range or negative, without throwing", () => {
    for (const bad of [{ i: 99 }, { i: -1 }, { i: 1.5 }]) {
      const f = fakeEnv();
      const r = createRouter(f.env);
      r.navigate(proj("a"));
      f.location.hash = "#/docs";
      f.history.state = bad;
      expect(() => f.fire("popstate")).not.toThrow();
      expect(r.current()).toEqual({ name: "docs" });
      expect(r.canGoBack()).toBe(false);
      expect(f.history.state).toEqual({ i: 0 });
    }
  });
  it("marks the first entry at creation and keeps the hash exactly", () => {
    const e = fakeEnv("");
    createRouter(e.env);
    expect(e.stack).toEqual([""]);
    expect(e.states).toEqual([{ i: 0 }]);
    const n = fakeEnv("#/project/a/board");
    createRouter(n.env);
    expect(n.stack).toEqual(["#/project/a/board"]);
    expect(n.states).toEqual([{ i: 0 }]);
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

describe("a traversal in flight", () => {
  const deadD = (x: Route) => !(x.name === "project" && x.projectId === "dead");
  const setup = () => {
    const f = fakeEnv("", null, { deferred: true });
    const r = createRouter(f.env, { alive: deadD });
    r.navigate(proj("a")); r.navigate(proj("dead")); r.navigate(proj("c")); r.navigate(proj("d"));
    f.history.go.mockClear();
    return { f, r };
  };
  it("drops a second back before the first lands, then works after", () => {
    const { f, r } = setup();
    r.back(); r.back();
    expect(f.history.go).toHaveBeenCalledTimes(1);
    expect(f.history.go).toHaveBeenCalledWith(-1);
    f.flush();
    expect(r.current()).toEqual(proj("c"));
    r.back();
    expect(f.history.go).toHaveBeenLastCalledWith(-2);
    f.flush();
    expect(r.current()).toEqual(proj("a"));
  });
  it("clears after the timeout when no popstate comes", () => {
    const { f, r } = setup();
    r.back();
    f.advance(PENDING_MS - 1);
    r.back();
    expect(f.history.go).toHaveBeenCalledTimes(1);
    f.advance(1);
    r.back();
    expect(f.history.go).toHaveBeenCalledTimes(2);
  });
  it("a navigate while pending clears it and its timer", () => {
    const { f, r } = setup();
    r.back();
    expect(f.timers.size).toBe(1);
    r.navigate(proj("e"));
    expect(f.timers.size).toBe(0);
    r.back();
    expect(f.history.go).toHaveBeenCalledTimes(2);
  });
  it("canGoBack keeps answering from the list while pending", () => {
    const { r } = setup();
    r.back();
    expect(r.canGoBack()).toBe(true);
  });
});

describe("module import", () => {
  it("does not touch window in node", async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    await expect(import("./history")).resolves.toBeDefined();
  });
});

describe("subscribers", () => {
  it("a throwing subscriber does not stop the next one", () => {
    const r = createRouter(fakeEnv("").env);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const second = vi.fn();
    r.subscribe(() => {
      throw new Error("boom");
    });
    r.subscribe(second);
    expect(() => r.navigate(proj("a"))).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
    expect(r.current()).toEqual(proj("a"));
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
