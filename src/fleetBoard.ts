// src/fleetBoard.ts -- what a project's sessions reported to each other, for a person to
// read (the Activity tab's Fleet segment). Pure.
//
// The records come from Rust's in-memory board (`fleet_board`): the brief each started
// session was given, each `fleet_result` handed back, and the `fleet_note`s between sharing
// sessions. Their payloads are written by agents, so every field is read defensively and a
// record that says nothing readable is still listed, with what it is.

export type FleetKind = "mission" | "result" | "note";

/** One record as Rust serializes `BoardRecord`. */
export interface FleetRecord {
  id: string;
  projectId: string;
  authorSession: string;
  kind: string;
  payload?: unknown;
  createdAt: number;
}

export type FleetTone = "good" | "bad" | "warn" | "muted";

export interface FleetRow {
  id: string;
  kind: FleetKind;
  /** The session the record is about: the one that was briefed, reported, or wrote. */
  sessionId: string;
  /** Its name, or what to call a session that no longer exists. */
  who: string;
  /** False when the session is gone: nothing can be opened from the row. */
  sessionExists: boolean;
  /** "Brief", "Result", "Note". */
  label: string;
  /** A short word beside the label: a result's outcome, a note's channel. */
  tag: string | null;
  tone: FleetTone;
  text: string;
  /** Files a result names. Opened against the reporting session's folder. */
  paths: string[];
  createdAt: number;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** At most this many file names are drawn on one result. */
export const MAX_PATHS_SHOWN = 12;

function pathsOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const p of v) {
    const s = str(p);
    // One line, no control bytes: this becomes a button's text.
    // eslint-disable-next-line no-control-regex
    if (s && !/[\u0000-\u001f]/.test(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

function resultTag(status: string): { tag: string | null; tone: FleetTone } {
  if (status === "success") return { tag: "done", tone: "good" };
  if (status === "failure") return { tag: "failed", tone: "bad" };
  if (status === "partial") return { tag: "partly done", tone: "warn" };
  return { tag: null, tone: "muted" };
}

/** One record as a row, or null for a kind this build does not know. */
export function fleetRow(r: FleetRecord, names: Record<string, string>): FleetRow | null {
  if (r.kind !== "mission" && r.kind !== "result" && r.kind !== "note") return null;
  const p = obj(r.payload);
  const name = names[r.authorSession];
  const base = {
    id: r.id,
    sessionId: r.authorSession,
    who: name ?? "A session that was removed",
    sessionExists: name !== undefined,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : 0,
    paths: [] as string[],
  };
  if (r.kind === "mission") {
    return {
      ...base,
      kind: "mission",
      label: "Brief",
      tag: str(p.agent) || null,
      tone: "muted",
      text: str(p.objective) || "Started with no written brief.",
    };
  }
  if (r.kind === "result") {
    const { tag, tone } = resultTag(str(p.status));
    return {
      ...base,
      kind: "result",
      label: "Result",
      tag,
      tone,
      text: str(p.summary) || "Reported a result with no summary.",
      paths: pathsOf(p.artifactPaths),
    };
  }
  return {
    ...base,
    kind: "note",
    label: "Note",
    tag: str(p.channel) || null,
    tone: "muted",
    text: str(p.text) || "An empty note.",
  };
}

/** Rows for the panel, newest first. */
export function fleetRows(records: readonly FleetRecord[], names: Record<string, string>): FleetRow[] {
  const rows: FleetRow[] = [];
  for (const r of records) {
    const row = fleetRow(r, names);
    if (row) rows.push(row);
  }
  return rows.reverse();
}

/** The latest result each session handed back, by session id (for a row or tab mark). */
export function latestResults(rows: readonly FleetRow[]): Record<string, FleetRow> {
  const out: Record<string, FleetRow> = {};
  // `rows` is newest first, so the first result seen per session is its latest.
  for (const r of rows) if (r.kind === "result" && !out[r.sessionId]) out[r.sessionId] = r;
  return out;
}

/** Whether two reads of the board are the same list, so a poll that changed nothing does
 *  not re-render the panel. Records are append-only and ids are unique. */
export function sameBoard(a: readonly FleetRecord[], b: readonly FleetRecord[]): boolean {
  return a.length === b.length && (a.length === 0 || (a[0].id === b[0].id && a[a.length - 1].id === b[b.length - 1].id));
}

/** "now", "5m", "2h", "3d" since `at` (ms). */
export function fleetAge(at: number, now: number): string {
  const secs = Math.max(0, Math.round((now - at) / 1000));
  if (secs < 60) return "now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
