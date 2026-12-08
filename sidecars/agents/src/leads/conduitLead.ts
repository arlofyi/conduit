import type { WakeLimits } from "./runtime";

/**
 * A project's Lead inside Conduit: what ties it to the app that hosts it.
 *
 * In Rooms a lead drives sessions through tmux. Inside Conduit that is switched off
 * (config.ts `embedded`), and a Lead reaches sessions the way Conduit's own Conductor
 * does: through Conduit's fleet server, which applies Conduit's rules (one project only,
 * a cap on workers, never typing over the person, no private sessions). Conduit hands
 * over two addresses when the Lead's chat is opened, and they live here.
 */

/** What the fleet server's tools are grouped under. The model sees mcp__conduit-fleet__<tool>. */
export const FLEET_SERVER = "conduit-fleet";

export interface LeadLink {
  /** Conduit's fleet server, as this project's Lead. */
  fleetUrl: string;
  /** Where news of the sessions the Lead is driving is asked for. */
  newsUrl: string;
}

/**
 * The addresses Conduit gave for each project, kept in memory only. Each carries a key
 * that lets its holder start and message that project's sessions, so they are never
 * written to the database, a file or a log. After a restart there are none until the
 * chat is opened again, and Conduit keeps the news until then.
 */
export interface LeadLinks {
  set(projectId: string, link: LeadLink): void;
  get(projectId: string): LeadLink | null;
  all(): Array<{ projectId: string; link: LeadLink }>;
  drop(projectId: string): void;
}

export function createLeadLinks(): LeadLinks {
  // A closure, not a field: nothing that prints or serializes the object can reach it.
  const links = new Map<string, LeadLink>();

  return {
    set: (projectId, link) => void links.set(projectId, { ...link }),
    get: (projectId) => links.get(projectId) ?? null,
    all: () => [...links].map(([projectId, link]) => ({ projectId, link })),
    drop: (projectId) => void links.delete(projectId),
  };
}

/** Only Conduit's own server on this computer may be given to a Lead. */
export function isConduitAddress(url: string): boolean {
  return /^http:\/\/127\.0\.0\.1:\d{2,5}\//.test(url);
}

/**
 * What a Lead's reply may spend. It is not Rooms' quick reply: starting a session and
 * checking on three others is a dozen calls before a word is written.
 */
export const LEAD_REPLY: { limits: WakeLimits; lookups: number; fleetCalls: number } = {
  limits: { effort: "thorough", firstTextTimeoutMs: 180_000 },
  lookups: 40,
  fleetCalls: 30,
};
