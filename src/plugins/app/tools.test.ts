import { describe, expect, it } from "vitest";
import { agentGifts, answer, checkTool, toSpec } from "./tools";

const good = { name: "word_count", description: "Counts words.", run: () => "3" };

function bad(over: Record<string, unknown>, field: string): void {
  let err: unknown;
  try { checkTool({ ...good, ...over }); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(TypeError);
  expect((err as Error).message).toContain("addTool");
  expect((err as Error).message).toContain(field);
}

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
    expect(agentGifts({ contributes: { mcpServers: { a: {}, b: {} } } })).toEqual(["2 MCP servers: a, b"]);
    expect(agentGifts({})).toEqual([]);
    expect(agentGifts({ contributes: { skills: [], mcpServers: {} } })).toEqual([]);
  });
});
