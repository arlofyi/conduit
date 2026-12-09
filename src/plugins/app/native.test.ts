import { describe, expect, it } from "vitest";
import {
  ProcRouter, ProcSink, argsOf, bytesArg, fromBase64, httpRequest, nonEmpty, removeRecursive, runOpts, spawnOpts, text, toBase64,
  EARLY_OUTPUT_MAX, isNoSuchProcess, quietKill, type ProcEvent,
} from "./native";

const ev = (plugin: string, proc: string, kind: ProcEvent["kind"], data?: string, code?: number | null): ProcEvent =>
  ({ plugin, proc, kind, data, code });

describe("ProcRouter", () => {
  it("routes chunks to the right process and forgets it on exit", () => {
    const r = new ProcRouter();
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => got.push(`o:${c}`), stderr: (c) => got.push(`e:${c}`), exit: (c) => got.push(`x:${c}`) });
    r.add("a", "p2", { stdout: (c) => got.push(`other:${c}`) });
    r.dispatch(ev("a", "p1", "stdout", "x"), () => {});
    r.dispatch(ev("a", "p1", "stderr", "y"), () => {});
    r.dispatch(ev("a", "p1", "exit", undefined, 0), () => {});
    expect(got).toEqual(["o:x", "e:y", "x:0"]);
    expect(r.size()).toBe(1);
    expect(r.procsOf("a")).toEqual(["p2"]);
  });

  it("replays output that arrived before the handle registered, in order, and an early exit", () => {
    const r = new ProcRouter();
    r.dispatch(ev("a", "p1", "stdout", "1"), () => {});
    r.dispatch(ev("a", "p2", "stdout", "z"), () => {});
    r.dispatch(ev("a", "p1", "stdout", "2"), () => {});
    r.dispatch(ev("a", "p1", "exit", undefined, 3), () => {});
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => got.push(c), exit: (c) => got.push(`x${c}`) });
    expect(got).toEqual(["1", "2", "x3"]);
    expect(r.size()).toBe(0);
    const other: string[] = [];
    r.add("a", "p2", { stdout: (c) => other.push(c) });
    expect(other).toEqual(["z"]);
  });

  it("drops held output older than 2 s on the next dispatch", () => {
    let t = 0;
    const r = new ProcRouter(() => t);
    r.dispatch(ev("a", "p1", "stdout", "old"), () => {});
    t = 2500;
    r.dispatch(ev("a", "p9", "stdout", "new"), () => {});
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => got.push(c) });
    expect(got).toEqual([]);
    r.add("a", "p9", { stdout: (c) => got.push(c) });
    expect(got).toEqual(["new"]);
  });

  it("holds an exit for 60 s while output is dropped after 2 s", () => {
    let t = 0;
    const r = new ProcRouter(() => t);
    r.dispatch(ev("a", "p1", "stdout", "out"), () => {});
    r.dispatch(ev("a", "p1", "exit", undefined, 4), () => {});
    r.dispatch(ev("a", "p2", "exit", undefined, 5), () => {});
    t = 10_000;
    r.dispatch(ev("a", "p3", "stdout", "tick"), () => {});
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => got.push(c), exit: (c) => got.push(`x${c}`) });
    expect(got).toEqual(["x4"]);
    expect(r.procsOf("a")).toEqual([]);
    t = 61_000;
    r.dispatch(ev("a", "p4", "stdout", "tick"), () => {});
    r.add("a", "p2", { exit: (c) => got.push(`late${c}`) });
    expect(got).toEqual(["x4"]);
  });

  it("holds at most 256 events per plugin, keeping the newest", () => {
    const r = new ProcRouter();
    for (let i = 0; i < EARLY_OUTPUT_MAX + 10; i++) r.dispatch(ev("a", "p1", "stdout", String(i)), () => {});
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => got.push(c) });
    expect(got).toHaveLength(EARLY_OUTPUT_MAX);
    expect(got[0]).toBe("10");
  });

  it("a throwing handler is reported and does not stop the next event", () => {
    const r = new ProcRouter();
    const got: string[] = [];
    r.add("a", "p1", { stdout: (c) => { if (c === "bad") throw new Error("boom"); got.push(c); } });
    const errs: string[] = [];
    r.dispatch(ev("a", "p1", "stdout", "bad"), (p) => errs.push(p));
    r.dispatch(ev("a", "p1", "stdout", "ok"), (p) => errs.push(p));
    expect(errs).toEqual(["a"]);
    expect(got).toEqual(["ok"]);
  });

  it("dropPlugin forgets only that plugin's processes and its buffered output", () => {
    const r = new ProcRouter();
    r.add("a", "p1", {});
    r.add("ab", "p2", {});
    r.dispatch(ev("a", "p7", "stdout", "held"), () => {});
    r.dispatch(ev("ab", "p8", "stdout", "kept"), () => {});
    r.dropPlugin("a");
    expect(r.size()).toBe(1);
    expect(r.procsOf("a")).toEqual([]);
    expect(r.procsOf("ab")).toEqual(["p2"]);
    const got: string[] = [];
    r.add("a", "p7", { stdout: (c) => got.push(c) });
    r.add("ab", "p8", { stdout: (c) => got.push(c) });
    expect(got).toEqual(["kept"]);
  });

  it("procsOf lists ids added and not yet exited", () => {
    const r = new ProcRouter();
    r.add("a", "p1", {});
    r.add("a", "p2", {});
    r.dispatch(ev("a", "p1", "exit", undefined, 0), () => {});
    expect(r.procsOf("a")).toEqual(["p2"]);
    expect(r.procsOf("none")).toEqual([]);
  });
});

describe("ProcSink", () => {
  it("delivers output that came before the handler was attached", () => {
    const s = new ProcSink(() => {});
    const h = s.routes();
    h.stdout?.("a");
    h.stdout?.("b");
    h.stderr?.("e");
    const out: string[] = [];
    s.onStdout((c) => out.push(c));
    expect(out).toEqual(["a", "b"]);
    h.stdout?.("c");
    expect(out).toEqual(["a", "b", "c"]);
    const err: string[] = [];
    s.onStderr((c) => err.push(c));
    expect(err).toEqual(["e"]);
  });

  it("a second handler is added: only the first gets the held chunks, both get later ones", () => {
    const s = new ProcSink(() => {});
    const h = s.routes();
    h.stdout?.("held");
    const a: string[] = [];
    const b: string[] = [];
    s.onStdout((c) => a.push(c));
    s.onStdout((c) => b.push(c));
    h.stdout?.("later");
    expect(a).toEqual(["held", "later"]);
    expect(b).toEqual(["later"]);
  });

  it("onExit fires at once when the process already exited", () => {
    const s = new ProcSink(() => {});
    s.routes().exit?.(7);
    const got: (number | null)[] = [];
    s.onExit((c) => got.push(c));
    expect(got).toEqual([7]);
  });

  it("reports a throwing handler and rejects a non-function", () => {
    const errs: unknown[] = [];
    const s = new ProcSink((e) => errs.push(e));
    s.onStdout(() => { throw new Error("x"); });
    s.routes().stdout?.("a");
    expect(errs).toHaveLength(1);
    expect(() => s.onExit(3 as never)).toThrow(/onExit/);
  });
});

describe("argument checks", () => {
  it("runOpts keeps the four keys and rejects wrong types", () => {
    expect(runOpts({ cwd: "/x", env: { A: "1" }, stdin: "s", timeoutMs: 5, extra: 1 })).toEqual({ cwd: "/x", env: { A: "1" }, stdin: "s", timeoutMs: 5 });
    expect(runOpts(undefined)).toEqual({});
    expect(() => runOpts({ cwd: 3 })).toThrow(/cwd/);
    expect(() => runOpts({ env: { A: 1 } })).toThrow(/env/);
    expect(() => runOpts({ timeoutMs: "5" })).toThrow(/timeoutMs/);
    expect(() => runOpts({ stdin: 1 })).toThrow(/stdin/);
    expect(() => runOpts({ timeoutMs: -1 })).toThrow(/timeoutMs/);
    expect(() => runOpts({ timeoutMs: 1.5 })).toThrow(/timeoutMs/);
    expect(runOpts({ timeoutMs: 0 })).toEqual({ timeoutMs: 0 });
  });

  it("spawnOpts keeps cwd and env and refuses stdin and timeoutMs by name", () => {
    expect(spawnOpts({ cwd: "/x", env: { A: "1" }, extra: 1 })).toEqual({ cwd: "/x", env: { A: "1" } });
    expect(spawnOpts(undefined)).toEqual({});
    expect(spawnOpts(null)).toEqual({});
    expect(() => spawnOpts({ stdin: "s" })).toThrow(TypeError);
    expect(() => spawnOpts({ stdin: "s" })).toThrow("spawn: stdin is not supported; write to the process instead");
    expect(() => spawnOpts({ timeoutMs: 5 })).toThrow(TypeError);
    expect(() => spawnOpts({ timeoutMs: 5 })).toThrow("spawn: timeoutMs is not supported; call kill()");
    // Its other errors name spawn, not exec.
    expect(() => spawnOpts({ cwd: 3 })).toThrow("spawn: cwd must be a non-empty string");
    expect(() => spawnOpts("nope")).toThrow("spawn: opts must be an object");
  });

  it("names the method and field", () => {
    expect(() => nonEmpty("fs.readText", "path", "")).toThrow("fs.readText: path must be a non-empty string");
    expect(() => nonEmpty("exec", "command", 4)).toThrow(TypeError);
    expect(() => text("fs.writeText", "text", 1)).toThrow(/text must be a string/);
    expect(() => bytesArg("fs.writeBytes", "bytes", [1])).toThrow(/bytes must be a Uint8Array/);
    expect(bytesArg("m", "b", new Uint8Array(1))).toBeInstanceOf(Uint8Array);
  });

  it("argsOf defaults to [] and wants strings", () => {
    expect(argsOf("exec", undefined)).toEqual([]);
    expect(argsOf("exec", ["a"])).toEqual(["a"]);
    expect(() => argsOf("exec", "a")).toThrow(/args/);
    expect(() => argsOf("exec", ["a", 1])).toThrow(/args/);
  });

  it("removeRecursive defaults to false", () => {
    expect(removeRecursive(undefined)).toBe(false);
    expect(removeRecursive({ recursive: true })).toBe(true);
    expect(() => removeRecursive({ recursive: "yes" })).toThrow(/recursive/);
  });

  it("httpRequest copies only its keys, type-checked", () => {
    expect(httpRequest("https://x", undefined)).toEqual({ url: "https://x" });
    expect(
      httpRequest("https://x", { method: "POST", headers: { A: "1" }, body: "b", timeoutMs: 9, responseType: "base64", extra: 1 }),
    ).toEqual({ url: "https://x", method: "POST", headers: { A: "1" }, body: "b", timeoutMs: 9, responseType: "base64" });
    expect(() => httpRequest("", {})).toThrow(/url/);
    expect(() => httpRequest("u", { headers: { A: 1 } })).toThrow(/headers/);
    expect(() => httpRequest("u", { body: 1 })).toThrow(/body/);
    expect(() => httpRequest("u", { timeoutMs: "1" })).toThrow(/timeoutMs/);
    expect(() => httpRequest("u", { timeoutMs: -5 })).toThrow(/timeoutMs/);
    expect(() => httpRequest("u", { timeoutMs: 0.5 })).toThrow(/timeoutMs/);
    expect(() => httpRequest("u", { responseType: "json" })).toThrow(/responseType/);
  });
});

describe("base64", () => {
  it("round-trips every byte value", () => {
    const b = new Uint8Array(256).map((_, i) => i);
    expect(Array.from(fromBase64(toBase64(b)))).toEqual(Array.from(b));
    expect(toBase64(new Uint8Array([104, 105]))).toBe("aGk=");
    expect(fromBase64("")).toEqual(new Uint8Array());
  });

  it("round-trips an array larger than 100 KiB", () => {
    const b = new Uint8Array(300_000).map((_, i) => (i * 7) % 256);
    const back = fromBase64(toBase64(b));
    expect(back.length).toBe(b.length);
    expect(back.every((v, i) => v === b[i])).toBe(true);
  });
});

describe("quietKill", () => {
  it("treats a process that already exited as success and rethrows anything else", async () => {
    expect(isNoSuchProcess(new Error("no such process: p1"))).toBe(true);
    expect(isNoSuchProcess("no such process: p1")).toBe(true);
    await expect(quietKill(() => Promise.reject("no such process: p1"))).resolves.toBeUndefined();
    await expect(quietKill(() => Promise.reject(new Error("denied")))).rejects.toThrow("denied");
  });
});
