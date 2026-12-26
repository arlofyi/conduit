import type { AgentMemoryResponse, Project } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import type { AgentMemory } from "../memory/agentMemory";
import { onLedger } from "./ledgerMemory";

const agent = { id: "a1", kind: "hired", handle: "planner", displayName: "Planner", repoPath: null, productId: null, color: "" } as Project;

function ogm(): AgentMemory & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    heard: () => calls.push("heard"),
    recall: async () => (calls.push("recall"), "from ogm"),
    history: () => (calls.push("history"), "ogm history"),
    view: async () => (calls.push("view"), { claims: [], total: 0, unavailable: null }) as AgentMemoryResponse,
    retract: () => void calls.push("retract"),
    start: () => () => {},
    settled: async () => {},
  };
}

describe("hired agents' memory on Conduit's ledger", () => {
  it("answers from the door, for the agent by its id, while Conduit says ledger", async () => {
    const asked: [string, string, Record<string, unknown>][] = [];
    const door = async (id: string, tool: string, args: Record<string, unknown>) => {
      asked.push([id, tool, args]);
      if (tool === "memory_claims") return JSON.stringify({ claims: [{ id: "r1", text: "Ana moved to Lisbon" }], total: 1, unavailable: null });
      return `${tool} answer`;
    };
    const old = ogm();
    const memory = onLedger(old, door, () => true);
    expect(await memory.recall(agent, "Where did Ana move?", "2026-12-01T23:59:59.999Z")).toBe("memory_recall answer");
    expect(await memory.history(agent, "Ana")).toBe("memory_subject answer");
    expect((await memory.view(agent)).total).toBe(1);
    memory.retract(agent, "r1");
    await memory.settled();
    expect(asked.map(([id, tool]) => `${id}:${tool}`)).toEqual([
      "a1:memory_recall",
      "a1:memory_subject",
      "a1:memory_claims",
      "a1:memory_mark_wrong",
    ]);
    expect(asked[0]![2]).toEqual({ question: "Where did Ana move?", as_of: "2026-12-01" });
    expect(old.calls).toEqual([]);
  });

  it("stays on Open Graph Memory while Conduit says ogm", async () => {
    const old = ogm();
    const memory = onLedger(old, async () => "never", () => false);
    expect(await memory.recall(agent, "q")).toBe("from ogm");
    expect(await memory.history(agent, "s")).toBe("ogm history");
    expect(old.calls).toEqual(["recall", "history"]);
  });

  it("says plainly when the ledger cannot be reached", async () => {
    const memory = onLedger(ogm(), async () => { throw new Error("down"); }, () => true);
    expect(await memory.recall(agent, "q")).toContain("cannot be searched right now");
    expect((await memory.view(agent)).unavailable).toBe("no_embedder");
  });
});
