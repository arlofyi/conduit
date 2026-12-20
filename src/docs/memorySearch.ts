/**
 * The person's search over what Conduit remembers, and the purge dialog's words (memory
 * stage 4). Pure: no store, no Tauri.
 */

/** Rust's `PersonHit`. */
export interface PersonHit {
  scope: string;
  sealed: boolean;
  id: string;
  kind: string;
  type: string;
  title: string;
  at: number;
  closed: boolean;
}

/** Rust's `PURGE_REASONS`, worded. The ledger keeps the class, never the content. */
export const PURGE_REASONS: { value: string; label: string }[] = [
  { value: "secret", label: "It holds a secret" },
  { value: "private", label: "It is private and was shared by mistake" },
  { value: "wrong", label: "It is wrong" },
  { value: "other", label: "Another reason" },
];

function scopeLabel(h: PersonHit, projects: Record<string, string>): string {
  if (h.scope === "global") return "Global";
  const [kind, id] = h.scope.split(":");
  if (kind === "session") return h.sealed ? "Private session" : "Session";
  if (kind === "project") return `Project ${projects[id] ?? id}`;
  if (kind === "profile") return "Profile";
  if (kind === "agent") return "Hired agent";
  return h.scope;
}

/** One result line. */
export function hitLine(h: PersonHit, projects: Record<string, string>): string {
  const day = new Date(h.at).toISOString().slice(0, 10);
  return `${scopeLabel(h, projects)} · ${day} · ${h.type}: ${h.title}${h.closed ? " (replaced)" : ""}`;
}

/** The purge dialog's words. A session's record may take its transcript copy with it. */
export function purgeQuestion(h: PersonHit): { title: string; body: string; offerMirror: boolean } {
  return {
    title: "Purge this record for good?",
    body:
      "It is removed from memory, with the copies Conduit made of it: proposals that carried it, the same record accepted into a project, the search index and the pages. Only the date, who purged it and why are kept. This cannot be undone. It does not reach an agent's own transcripts, the Continuity database, a provider's logs, git history, or the store where a hired agent kept its memory before it moved here.",
    offerMirror: h.scope.startsWith("session:"),
  };
}
