import type { AgentMemoryResponse } from "@rooms/shared";
import type { AgentMemory } from "../memory/agentMemory";
import type { MemoryCall } from "./vaultDocs";

/**
 * Hired agents' memory, on Conduit's ledger (Conduit's memory addendum, Part 2).
 *
 * Inside Conduit, once Conduit has imported an agent's Open Graph Memory into the agent's
 * own scope (`hiredMemory: "ledger"` in its endpoint file), `recall`, `history`, the Memory
 * tab and "mark as wrong" answer from that scope through Conduit's docs server, by the
 * agent's id. Conduit's search and purge then reach it like any other memory. Until then,
 * or if the import missed its bar, everything stays on Open Graph Memory, as in Rooms.
 * Reading new exchanges in goes the same way: see `agentMemory.ts`'s `elsewhere`.
 */
export function onLedger(ogm: AgentMemory, door: MemoryCall, onLedgerNow: () => boolean): AgentMemory {
  /** Marks are sent one after another; `settled` waits for them. */
  let marking: Promise<void> = Promise.resolve();

  return {
    heard: (agent, from, question, answer) => ogm.heard(agent, from, question, answer),

    async recall(agent, question, asOf) {
      if (!onLedgerNow()) return ogm.recall(agent, question, asOf);
      try {
        return await door(agent.id, "memory_recall", { question, ...(asOf ? { as_of: asOf.slice(0, 10) } : {}) });
      } catch {
        return "Your memory cannot be searched right now. Answer from your notes and say that you could not check.";
      }
    },

    async history(agent, subject) {
      if (!onLedgerNow()) return ogm.history(agent, subject);
      try {
        return await door(agent.id, "memory_subject", { subject });
      } catch {
        return "Your memory cannot be read right now.";
      }
    },

    async view(agent) {
      if (!onLedgerNow()) return ogm.view(agent);
      try {
        return JSON.parse(await door(agent.id, "memory_claims", {})) as AgentMemoryResponse;
      } catch {
        return { claims: [], total: 0, unavailable: "no_embedder" };
      }
    },

    retract(agent, claimId) {
      if (!onLedgerNow()) return ogm.retract(agent, claimId);
      marking = marking
        .then(() => door(agent.id, "memory_mark_wrong", { id: claimId }))
        .then(
          () => {},
          (error) => console.error(`[sidecar] ${agent.handle}: a claim could not be marked wrong:`, error),
        );
    },

    start: () => ogm.start(),
    settled: () => Promise.all([ogm.settled(), marking]).then(() => {}),
  };
}
