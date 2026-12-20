// The rules of the "What changed" screen in Docs. Pure: the screen only draws them.
//
// A row is one agent write the global ledger recorded (`memory_changes`). Settled rows
// (kept or undone) leave both lists. An agent's write needs a look when it replaced text no
// agent wrote: a `vault_write` or `vault_edit` whose earlier text is not the text an earlier
// agent write left on that note. Creating, appending and editing its own text are routine.

export interface ChangeRow {
  seq: number;
  id: string;
  /** Unix milliseconds. */
  at: number;
  who: string;
  tool: string;
  path: string;
  /** SHA-256 of the note before the write; null when the write made the note. */
  before: string | null;
  after: string;
  settled: "kept" | "undone" | null;
}

export interface ChangeTexts {
  before: string | null;
  after: string | null;
}

const REPLACING = new Set(["vault_write", "vault_edit"]);

export function groupChanges(rows: ChangeRow[]): { needsLook: ChangeRow[]; routine: ChangeRow[] } {
  const needsLook: ChangeRow[] = [];
  const routine: ChangeRow[] = [];
  for (const r of rows) {
    if (r.settled) continue;
    const ownText = rows.some((e) => e.seq < r.seq && e.path === r.path && e.after === r.before);
    if (REPLACING.has(r.tool) && !ownText) needsLook.push(r);
    else routine.push(r);
  }
  return { needsLook, routine };
}

/** Unsettled rows newer than the last one the person saw. */
export function unseenCount(rows: ChangeRow[], seenSeq: number): number {
  return rows.filter((r) => !r.settled && r.seq > seenSeq).length;
}

/** The tool in words, for a row. */
export function toolWords(tool: string): string {
  switch (tool) {
    case "vault_create":
      return "created";
    case "vault_write":
      return "rewrote";
    case "vault_append":
      return "added to";
    case "vault_edit":
      return "edited";
    default:
      return "changed";
  }
}

/** One proposal waiting for the person (`memory_proposals`). */
export interface Proposal {
  scope: string;
  id: string;
  seq: number;
  at: number;
  from: string;
  /** `statements`, `note` or `correction`. */
  kind: string;
  items: Record<string, unknown>[];
}

export interface ProposalRow extends Proposal {
  title: string;
}

/** A scope key in words, with project names. */
export function scopeWords(scope: string, projects: Record<string, string>): string {
  if (scope === "global") return "your notes";
  const [kind, id] = scope.split(":");
  if (kind === "project") return projects[id] ?? "a project";
  if (kind === "profile") return "a profile";
  return "a session";
}

function itemData(item: Record<string, unknown> | undefined): Record<string, unknown> {
  const d = item?.data;
  return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
}

/** Each proposal with its title, newest first. */
export function proposalRows(proposals: Proposal[], projects: Record<string, string>): ProposalRow[] {
  return [...proposals]
    .sort((a, b) => b.at - a.at || b.seq - a.seq)
    .map((p) => {
      const where = scopeWords(p.scope, projects);
      let title: string;
      if (p.kind === "note") {
        title = `${p.from} proposes a change to ${String(itemData(p.items[0]).path ?? "a note")} in ${where}`;
      } else if (p.kind === "correction") {
        title = `Your edit to ${String(itemData(p.items[0]).page ?? "a page")} in ${where}`;
      } else {
        const n = p.items.length;
        const who = p.from.startsWith("session:") ? "a session" : p.from;
        title = `${n === 1 ? "1 record" : `${n} records`} from ${who} for ${where}`;
      }
      return { ...p, title };
    });
}

/** The badge beside "What changed": unseen agent writes plus every open proposal. */
export function needsLookCount(rows: ChangeRow[], seenSeq: number, proposals: Proposal[]): number {
  return unseenCount(rows, seenSeq) + proposals.length;
}

/** A decision in force that a proposed item may conflict with (Rust's `contradicts`). */
export interface Conflict {
  id: string;
  title: string;
}

/** The decisions a proposed item was flagged against, read defensively from its data. */
export function conflictsOf(item: Record<string, unknown>): Conflict[] {
  const data = item.data as Record<string, unknown> | undefined;
  const list = data && Array.isArray(data.contradicts) ? data.contradicts : [];
  return list.flatMap((c: unknown) => {
    const o = c as Record<string, unknown> | null;
    return o && typeof o.id === "string" && typeof o.title === "string"
      ? [{ id: o.id, title: o.title }]
      : [];
  });
}
