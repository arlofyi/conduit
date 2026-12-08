/**
 * Memory: what an agent you hired has learned, kept as claims. A claim is one
 * small fact with the message it came from and the time it was true: "Arlo's
 * landing site is not merged into staging", said by Arlo's lead on Monday.
 *
 * Nothing in it is edited. A fact that stopped being true is retracted, which
 * is itself recorded, so the agent can still say what it believed last week
 * and when that changed. Its notes are the page it reads every time. This is
 * everything else, searched when it needs it.
 *
 * Kept by open-graph-memory, in a file of its own beside rooms.db.
 */

import { API_PREFIX } from "./api";

/** One thing an agent holds to be true, as the app shows it. */
export interface MemoryClaim {
  id: string;
  /** A sentence that stands on its own. */
  text: string;
  subject: string;
  /** When it was true in the world, as far as the source said: a date, a month, a year. Null when it did not say. */
  validFrom: string | null;
  /** When the agent learned it. */
  recordedAt: string;
  /** The words it rests on: who said them, where, and a stretch of what was said. */
  sources: MemorySource[];
}

export interface MemorySource {
  id: string;
  /** What it was said in: "Morning review", "a reply in #projects". */
  where: string;
  at: string;
  /** The start of what was said. */
  excerpt: string;
}

/** Why an agent has no memory to show, when it has none. */
export type MemoryUnavailable =
  /** Memory needs a local embedding model, and that could not be reached. */
  | "no_embedder";

export interface AgentMemoryResponse {
  /** What it holds true now, most recently learned first. */
  claims: MemoryClaim[];
  /** How many it holds in all. `claims` is cut to the most recent few hundred. */
  total: number;
  unavailable: MemoryUnavailable | null;
}

export const memoryRoutes = {
  agentMemory: (agentId: string) => `${API_PREFIX}/agents/${agentId}/memory`,
  /** Marks a claim as wrong. It is kept, as something once believed. */
  agentMemoryRetract: (agentId: string, claimId: string) => `${API_PREFIX}/agents/${agentId}/memory/${encodeURIComponent(claimId)}/retract`,
} as const;
