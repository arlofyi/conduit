import { describe, expect, it } from "vitest";
import { agentGifts, answer, checkTool, fullToolName, serveCall, toSpec, toolMirror, type ToolSpec } from "./tools";

const good = { name: "word_count", description: "Counts words.", run: () => "3" };

function bad(over: Record<string, unknown>, field: string): void {
  let err: unknown;
  try { checkTool({ ...good, ...over }); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(TypeError);
  expect((err as Error).message).toContain("addTool");
  expect((err as Error).message).toContain(field);
}

describe("checkTool control characters", () => {
  it("refuses C1 controls in a description, as Rust's is_control does", () => {
    for (const c of ["\u0080", "\u0085", "\u009f"]) {
      expect(() => checkTool({ name: "a", description: `x${c}y`, run: () => "" })).toThrow(/description/);
    }
    expect(() => checkTool({ name: "a", description: "x\ny\tz", run: () => "" })).not.toThrow();
  });
});

describe("checkTool", () => {
  it("enforces the name, description and schema limits", () => {
    expect(checkTool(good).name).toBe("word_count");
    bad({ name: "Bad" }, "name");
    bad({ name: "" }, "name");
    bad({ name: "a".repeat(49) }, "name");
    expect(checkTool({ ...good, name: "a".repeat(48) }).name).toHaveLength(48);
    bad({ description: undefined }, "description");
    bad({ description: "" }, "description");
    bad({ description: "x".repeat(2049) }, "description");
    bad({ inputSchema: { type: "object", pad: "x".repeat(16 * 1024) } }, "inputSchema");
    bad({ inputSchema: { type: "string" } }, "inputSchema");
    bad({ inputSchema: "nope" }, "inputSchema");
    bad({ run: "nope" }, "run");
    expect(() => checkTool(null)).toThrow(/addTool/);
  });
  it("defaults the schema", () => {
    expect(toSpec(checkTool(good))).toEqual({ name: "word_count", description: "Counts words.", inputSchema: { type: "object" } });
  });
});

describe("answer", () => {
  const ctx = { sessionId: "s" };
  it("turns every outcome into ok/text", async () => {
    expect(await answer(() => "hi", {}, ctx, 1000)).toEqual({ ok: true, text: "hi" });
    expect(await answer(async () => ({ a: 1 }), {}, ctx, 1000)).toEqual({ ok: true, text: '{\n  "a": 1\n}' });
    expect(await answer(() => undefined, {}, ctx, 1000)).toEqual({ ok: true, text: "" });
    expect(await answer(() => { throw new Error("boom"); }, {}, ctx, 1000)).toEqual({ ok: false, text: "boom" });
    expect(await answer(() => Promise.reject("nope"), {}, ctx, 1000)).toEqual({ ok: false, text: "nope" });
    expect(await answer(() => new Promise(() => {}), {}, ctx, 5)).toEqual({ ok: false, text: "The tool did not finish in time." });
  });
  it("survives a result that cannot be serialised", async () => {
    const a: Record<string, unknown> = {}; a.a = a;
    const r = await answer(() => a, {}, ctx, 1000);
    expect(r.ok).toBe(false);
  });
});

describe("agentGifts", () => {
  it("lists skills and servers", () => {
    expect(agentGifts({ contributes: { skills: ["notes", "review"], mcpServers: { api: {} } } }))
      .toEqual(["2 skills: notes, review", "1 MCP server: api"]);
    expect(agentGifts({ contributes: { skills: ["notes"] } })).toEqual(["1 skill: notes"]);
    expect(agentGifts({ contributes: { mcpServers: { a: {}, b: {} } } })).toEqual(["2 MCP servers: a; b"]);
  });

  it("names what each server runs, as the manifest writes it", () => {
    expect(agentGifts({ contributes: { mcpServers: { api: { command: "node", args: ["${pluginDir}/server.js"] } } } }))
      .toEqual(["1 MCP server: api — node ${pluginDir}/server.js"]);
    expect(agentGifts({ contributes: { mcpServers: {
      api: { command: "bin", args: [], env: { TOKEN: "t" } },
      docs: { url: "https://example.com/mcp" },
    } } })).toEqual(["2 MCP servers: api — bin (environment: TOKEN=t); docs — https://example.com/mcp"]);
    // Odd values never throw and never print as code.
    expect(agentGifts({ contributes: { mcpServers: { x: null, y: { command: 3 }, z: { command: "c", args: "nope" } } } }))
      .toEqual(["3 MCP servers: x; y; z — c"]);
    expect(agentGifts({})).toEqual([]);
    expect(agentGifts({ contributes: { skills: [], mcpServers: {} } })).toEqual([]);
  });
});

describe("name rules", () => {
  it("refuses __ and control characters", () => {
    bad({ name: "a__b" }, "name");
    bad({ description: "x\u0007y" }, "description");
    expect(checkTool({ ...good, description: "a\nb\tc" }).description).toBe("a\nb\tc");
  });
  it("fullToolName maps . and - and has a 64 character boundary", () => {
    expect(fullToolName("my.plug-in", "go")).toBe("mcp__conduit-plugins__my_plug_in__go");
    const prefix = fullToolName("p", "").length;
    expect(fullToolName("p", "a".repeat(64 - prefix))).toHaveLength(64);
    expect(fullToolName("p", "a".repeat(65 - prefix))).toHaveLength(65);
  });
});

describe("serveCall", () => {
  const call = { callId: "c1", plugin: "p", tool: "t", args: { x: 1 }, session: "s9" };
  it("answers a found tool, passing args and the session", async () => {
    let seen: unknown[] = [];
    const tool = { name: "t", description: "d", run(this: unknown, a: unknown, c: unknown) { seen = [a, c, this]; return "ok"; } };
    const r = await serveCall(() => tool, call, 1000);
    expect(r).toEqual({ callId: "c1", ok: true, text: "ok" });
    expect(seen[0]).toEqual({ x: 1 });
    expect(seen[1]).toEqual({ sessionId: "s9" });
    expect(seen[2]).toBeUndefined();
  });
  it("an unknown tool and a throwing one", async () => {
    expect(await serveCall(() => undefined, call, 1000)).toEqual({ callId: "c1", ok: false, text: "No such tool." });
    const r = await serveCall(() => ({ name: "t", description: "d", run: () => { throw new Error("no"); } }), call, 1000);
    expect(r).toEqual({ callId: "c1", ok: false, text: "no" });
  });
});

describe("toolMirror", () => {
  const spec = (n: string): ToolSpec => ({ name: n, description: "d", inputSchema: { type: "object" } });
  function rig() {
    const sent: string[][] = [];
    const gates: (() => void)[] = [];
    let rust: string[] = [];
    let failNext = false;
    const errors: string[] = [];
    const m = toolMirror(
      (specs) => new Promise<void>((res, rej) => {
        sent.push(specs.map((s) => s.name));
        gates.push(() => { if (failNext) { failNext = false; rej(new Error("x")); } else { rust = specs.map((s) => s.name); res(); } });
      }),
      async () => { rust = []; },
      (what) => errors.push(what),
    );
    const tick = () => new Promise((r) => setTimeout(r, 0));
    return { m, sent, gates, errors, tick, rust: () => rust, fail: () => { failNext = true; } };
  }
  it("coalesces to the latest list", async () => {
    const r = rig();
    r.m.set([spec("a")]); r.m.set([spec("b")]); r.m.set([spec("c")]);
    r.gates[0](); await r.tick(); r.gates[1](); await r.tick();
    expect(r.sent).toEqual([["a"], ["c"]]);
    expect(r.rust()).toEqual(["c"]);
  });
  it("close waits for the in-flight send, drops the queued list, then clears", async () => {
    const r = rig();
    r.m.set([spec("a")]); r.m.set([spec("b")]);
    let closed = false;
    const c = r.m.close().then(() => { closed = true; });
    await r.tick();
    expect(closed).toBe(false);
    r.gates[0](); await c;
    expect(r.sent).toEqual([["a"]]);
    expect(r.rust()).toEqual([]);
  });
  it("set after close sends nothing", async () => {
    const r = rig();
    await r.m.close();
    r.m.set([spec("a")]);
    expect(r.sent).toEqual([]);
  });
  it("a rejected send is reported and the next set works", async () => {
    const r = rig();
    r.fail(); r.m.set([spec("a")]); r.gates[0](); await r.tick();
    expect(r.errors).toEqual(["tools were refused"]);
    r.m.set([spec("b")]); r.gates[1](); await r.tick();
    expect(r.rust()).toEqual(["b"]);
  });
});
