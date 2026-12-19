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
