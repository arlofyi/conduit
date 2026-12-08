import { describe, expect, it } from "vitest";
import { insightOf, windowFor } from "./insight";

let next = 0;
const record = (fields: object) => JSON.stringify({ uuid: `u${next++}`, ...fields });

const said = (text: string) => record({ type: "user", origin: { kind: "human" }, message: { content: text } });

const reply = (id: string, content: object[], usage: object = {}, model = "claude-opus-5-5") =>
  record({ type: "assistant", message: { id, model, content, usage: { input_tokens: 0, output_tokens: 0, ...usage } } });

const call = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });

const result = (id: string) =>
  record({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

describe("windowFor", () => {
  it("goes by the model's family, not its id", () => {
    expect(windowFor("claude-opus-4-8")).toBe(1_000_000);
    expect(windowFor("claude-haiku-4-5-1m")).toBe(200_000);
    expect(windowFor("some-model-1m")).toBe(1_000_000);
  });

  it("does not guess for a model it does not know", () => {
    expect(windowFor("some-future-model")).toBeNull();
    expect(windowFor("weird-model-11m")).toBeNull();
    expect(windowFor(null)).toBeNull();
  });
});

describe("insightOf", () => {
  it("fills the context from the latest reply: fresh input and everything cached", () => {
    const lines = [
      said("Go"),
      reply("m1", [{ type: "text", text: "Hi" }], { input_tokens: 10, cache_read_input_tokens: 1_000 }),
      reply("m2", [{ type: "text", text: "Done" }], { input_tokens: 500, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 9_500 }),
    ];

    expect(insightOf(lines)).toMatchObject({
      model: "claude-opus-5-5",
      context: { used: 100_000, window: 1_000_000, fraction: 0.1 },
    });
  });

  it("counts what one reply wrote once, however many records it is split across", () => {
    const usage = { output_tokens: 300 };
    const lines = [reply("m1", [{ type: "text", text: "a" }], usage), reply("m1", [call("t1", "Read", {})], usage), reply("m2", [], { output_tokens: 50 })];

    expect(insightOf(lines).outputTokens).toBe(350);
  });

  it("names the tool call that has not come back, and counts the tools of this turn", () => {
    const lines = [
      said("First"),
      reply("m1", [call("t1", "Read", { file_path: "a.ts" })]),
      result("t1"),
      said("Second"),
      reply("m2", [call("t2", "Grep", { pattern: "TODO" })]),
      result("t2"),
      reply("m3", [call("t3", "Bash", { command: "pnpm test", description: "Run the tests" })]),
    ];

    expect(insightOf(lines)).toMatchObject({ doing: { tool: "Bash", text: "Run the tests" }, toolsThisTurn: 2 });
  });

  it("is doing nothing once every call has come back", () => {
    expect(insightOf([said("Go"), reply("m1", [call("t1", "Read", { file_path: "a.ts" })]), result("t1")]).doing).toBeNull();
  });

  it("takes the to-do list as it was last written", () => {
    const first = { todos: [{ content: "Read the code", status: "in_progress" }, { content: "Fix it", status: "pending" }] };
    const second = { todos: [{ content: "Read the code", status: "completed" }, { content: "Fix it", status: "in_progress" }] };

    expect(insightOf([reply("m1", [call("t1", "TodoWrite", first)]), reply("m2", [call("t2", "TodoWrite", second)])]).todos).toEqual([
      { text: "Read the code", state: "done" },
      { text: "Fix it", state: "doing" },
    ]);
  });

  it("builds the list from tasks made and changed one at a time", () => {
    const lines = [
      reply("m1", [call("t1", "TaskCreate", { subject: "Read the code" }), call("t2", "TaskCreate", { subject: "Fix it" })]),
      reply("m2", [call("t3", "TaskUpdate", { taskId: "1", status: "completed" })]),
    ];

    expect(insightOf(lines).todos).toEqual([
      { text: "Read the code", state: "done" },
      { text: "Fix it", state: "pending" },
    ]);
  });

  it("leaves out what a subagent did, and says null where the transcript says nothing", () => {
    const sidechain = record({ type: "assistant", isSidechain: true, message: { id: "s1", model: "claude-haiku-4-5", content: [call("x", "Read", {})], usage: { input_tokens: 9 } } });

    expect(insightOf([sidechain, "{broken"])).toEqual({
      model: null,
      context: null,
      outputTokens: null,
      todos: null,
      doing: null,
      toolsThisTurn: 0,
    });
  });
});
