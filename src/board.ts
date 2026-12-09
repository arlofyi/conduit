/** The task board's rules, pure and store-free (store.ts cannot be imported under the
 *  node-env vitest). The components under `components/Board*.tsx` only draw what these
 *  decide. Rust (`src-tauri/src/tasks/mod.rs`) owns the files; nothing here is optimistic:
 *  the board shows the snapshot Rust returned and never a change that has not been saved. */

import { looksTechnical, plainReason } from "./plainError";
import type { BoardCard, BoardClaim, BoardColumn, BoardSnapshot, Presence, Stage } from "./store";

// ---- Errors ---------------------------------------------------------------------------

/** A board command's error, in plain words. Rust answers short codes
 *  (`claimed-by:<session>`, `card not found: <id>`, `invalid-card-id`). */
export function boardErrorText(e: unknown, nameOf: (sessionId: string) => string = (s) => s): string {
  const raw = (e instanceof Error ? e.message : String(e ?? "")).trim();
  if (raw.startsWith("claimed-by:")) return `${nameOf(raw.slice("claimed-by:".length))} holds this card.`;
  if (raw.startsWith("card not found")) return "This card no longer exists. It was deleted elsewhere.";
  if (raw === "invalid-card-id") return "This card's id is not one Conduit made, so it was left alone.";
  if (raw.startsWith("project not found")) return "This project no longer exists.";
  if (raw === "card already has a workflow") return "This card already has a staged workflow.";
  if (raw === "card is not at a human gate" || raw === "no workflow")
    return "This card is no longer waiting on you. It moved on elsewhere.";
  // Reachable from the gate buttons only when the card left its gate between two polls.
  if (raw.startsWith("illegal outcome")) return "This card is no longer waiting on you. It moved on elsewhere.";
  // A write that failed arrives as the system's own text (an error number, a path).
  const reason = plainReason(raw);
  if (reason) return `${reason[0].toUpperCase()}${reason.slice(1)}.`;
  if (!raw || looksTechnical(raw)) return "The board did not answer.";
  return raw;
}

// ---- Cards in columns -----------------------------------------------------------------

/** The id of the pseudo-column that shows cards whose column is not in the column list.
 *  Never written: a card cannot be moved INTO it. */
export const NO_COLUMN = "\u0000no-column";

/** Cards per column id, in the snapshot's order (Rust sorts by `order`). A card naming a
 *  column that is not in the list goes under `NO_COLUMN`, so it is never invisible: an
 *  agent's `task_move` takes any column string, and `task_add` defaults to `backlog` even
 *  after that column is removed. */
export function cardsByColumn(snap: BoardSnapshot): Record<string, BoardCard[]> {
  const known = new Set(snap.columns.map((c) => c.id));
  const m: Record<string, BoardCard[]> = {};
  for (const c of snap.cards) (m[known.has(c.column) ? c.column : NO_COLUMN] ??= []).push(c);
  return m;
}

/** Where a dropped card goes: the neighbours Rust orders it between. `beforeCardId` null =
 *  the end of the column. The dragged card itself is never one of its own neighbours. */
export function dropNeighbours(
  columnCards: Pick<BoardCard, "id">[],
  beforeCardId: string | null,
  draggedId: string,
): { after: string | null; before: string | null } {
  const others = columnCards.filter((c) => c.id !== draggedId);
  if (beforeCardId && beforeCardId !== draggedId) {
    const idx = others.findIndex((c) => c.id === beforeCardId);
    if (idx >= 0) return { after: idx > 0 ? others[idx - 1].id : null, before: beforeCardId };
  }
  if (beforeCardId === draggedId) {
    // Dropped on itself: stay between its current neighbours.
    const idx = columnCards.findIndex((c) => c.id === draggedId);
    return {
      after: idx > 0 ? columnCards[idx - 1].id : null,
      before: idx >= 0 && idx < columnCards.length - 1 ? columnCards[idx + 1].id : null,
    };
  }
  return { after: others.length ? others[others.length - 1].id : null, before: null };
}

// ---- The add-card input ---------------------------------------------------------------

export type AddState = { text: string; sending: boolean; failed: boolean; closed: boolean };
export type AddEvent = "enter" | "escape" | "blur";
export type AddIntent = "submit" | "close" | "ignore";

/** What a key or a blur does to the add-card input.
 *  - Anything after the input was closed, or while a send is running, is ignored. WebKit
 *    fires `blur` on an input as it is removed, so Enter (submit, then remove) and Escape
 *    (remove) were each followed by a second add.
 *  - Blur submits typed text, as before, but never RE-sends after a failure: the text
 *    stays in the input with its error until Enter or Escape. */
export function addIntent(ev: AddEvent, s: AddState): AddIntent {
  if (s.closed || s.sending) return "ignore";
  if (ev === "escape") return "close";
  const typed = s.text.trim() !== "";
  if (ev === "enter") return typed ? "submit" : "close";
  if (!typed) return "close";
  return s.failed ? "ignore" : "submit";
}

// ---- Claims ---------------------------------------------------------------------------

/** Who a claim or a comment names: "you" for the person, a session's name when the id is
 *  one of this project's sessions, else the id shortened. */
export function whoLabel(by: string, sessions: { id: string; name: string }[]): string {
  if (by === "human") return "you";
  const s = sessions.find((x) => x.id === by);
  if (s) return s.name.trim() || shortId(by);
  return shortId(by);
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export type ClaimView = {
  /** True while another session's `task_claim` would be REFUSED: the lease has not run
   *  out. (Rust also lets a claim go when its holder is not running; the window cannot
   *  see that, so `live` below is what the person is shown.) */
  leaseHeld: boolean;
  /** Continuity's word on the holder, when it has one. */
  live: "active" | "idle" | "gone" | "unknown";
  /** One line for the detail panel. */
  line: string;
};

/** What the detail panel says about a claim. A claim means: one session said "this card is
 *  mine" (`task_claim`), no other session may claim it until the lease runs out
 *  (5 minutes) or the holder stops running, and only the holder may advance its stage. */
export function claimView(claim: BoardClaim, presence: Pick<Presence, "status"> | null, now: number): ClaimView {
  const leaseHeld = now < claim.leaseUntil;
  const live = presence ? presence.status : "unknown";
  const lease = leaseHeld
    ? `lease runs ${minutesLeft(claim.leaseUntil - now)} more`
    : "lease ran out, so another session may take it";
  const seen = live === "active" ? "working now" : live === "idle" ? "idle" : live === "gone" ? "not running" : null;
  return { leaseHeld, live, line: seen ? `${seen} · ${lease}` : lease };
}

function minutesLeft(ms: number): string {
  const m = Math.ceil(ms / 60000);
  return m <= 1 ? "under a minute" : `${m} minutes`;
}

/** Releasing takes the card away from a session that may still be working on it, so it
 *  asks first unless the claim is plainly dead (lease out and the holder not seen live). */
export function releaseNeedsConfirm(v: ClaimView): boolean {
  return v.leaseHeld || v.live === "active" || v.live === "idle";
}

// ---- Stage gate -----------------------------------------------------------------------

/** Stages that wait on the person. */
export const NEEDS_YOU: readonly Stage[] = ["business_clarification", "blocked", "verification"];

/** Stages `board_resolve_gate` accepts. `blocked` waits on the person too, but Rust has no
 *  gate answer for it (it errors "card is not at a human gate"), so no buttons are drawn. */
export function canResolveGate(stage: Stage): boolean {
  return stage === "business_clarification" || stage === "verification";
}

export function stageLabel(stage: Stage): string {
  return stage.replace(/_/g, " ");
}

// ---- Editing a card -------------------------------------------------------------------

export type CardText = { title: string; body: string; labels: string[] };

export function cardText(c: Pick<BoardCard, "title" | "body" | "labels">): CardText {
  return { title: c.title, body: c.body, labels: [...c.labels] };
}

/** "web, naming ,web" -> ["web", "naming"]: trimmed, empties and repeats dropped. */
export function parseLabels(input: string): string[] {
  const out: string[] = [];
  for (const part of input.split(",")) {
    const l = part.trim();
    if (l && !out.includes(l)) out.push(l);
  }
  return out;
}

const sameLabels = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export type CardPatch = { title: string | null; body: string | null; labels: string[] | null };

/** Only the fields the person changed, as `board_edit_card` takes them (null = leave it).
 *  Sending an unchanged field would overwrite an agent's edit to it with the old text. */
export function editPatch(base: CardText, draft: CardText): CardPatch | null {
  const title = draft.title.trim() !== base.title ? draft.title.trim() : null;
  const body = draft.body !== base.body ? draft.body : null;
  const labels = sameLabels(draft.labels, base.labels) ? null : draft.labels;
  return title === null && body === null && labels === null ? null : { title, body, labels };
}

/** Why a draft cannot be saved, or null. */
export function editProblem(draft: CardText): string | null {
  return draft.title.trim() === "" ? "A card needs a title." : null;
}

/** The fields of `patch` that someone else changed since the edit began (`base` is the
 *  card as it was then, `current` as the board has it now). `board_edit_card` has no
 *  check of its own, so saving over these replaces that other change. */
export function editConflicts(base: CardText, current: CardText, patch: CardPatch): ("title" | "body" | "labels")[] {
  const out: ("title" | "body" | "labels")[] = [];
  if (patch.title !== null && current.title !== base.title && current.title !== patch.title) out.push("title");
  if (patch.body !== null && current.body !== base.body && current.body !== patch.body) out.push("body");
  if (patch.labels !== null && !sameLabels(current.labels, base.labels) && !sameLabels(current.labels, patch.labels))
    out.push("labels");
  return out;
}

// ---- Columns --------------------------------------------------------------------------

/** One row of the column editor. `id` null = a column added in this edit. */
export type ColumnRow = {
  key: string;
  id: string | null;
  name: string;
  removed: boolean;
  /** For a removed column that holds cards: the row `key` its cards move to. */
  moveTo: string | null;
};

export function columnRows(columns: BoardColumn[]): ColumnRow[] {
  return columns.map((c) => ({ key: `c:${c.id}`, id: c.id, name: c.name, removed: false, moveTo: null }));
}

/** A column id made from its name: lowercase letters, digits and `_`, unique among
 *  `taken`. Agents name a column by this id (`task_move`, `task_add`), so it never changes
 *  when the column is renamed. */
export function newColumnId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "column";
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** How many cards each existing column id holds. */
export function cardCounts(snap: BoardSnapshot): Record<string, number> {
  const m: Record<string, number> = {};
  for (const c of snap.cards) m[c.column] = (m[c.column] ?? 0) + 1;
  return m;
}

/** Why the edited columns cannot be saved, or null. The rules are the window's:
 *  `board_set_columns` writes whatever list it is given. */
export function columnsProblem(rows: ColumnRow[], counts: Record<string, number>): string | null {
  const kept = rows.filter((r) => !r.removed);
  if (kept.length === 0) return "A board needs at least one column.";
  const seen = new Set<string>();
  for (const r of kept) {
    const n = r.name.trim();
    if (!n) return "Every column needs a name.";
    const k = n.toLowerCase();
    if (seen.has(k)) return `Two columns are named "${n}".`;
    seen.add(k);
  }
  for (const r of rows) {
    if (!r.removed || !r.id || !(counts[r.id] > 0)) continue;
    const dest = kept.find((k) => k.key === r.moveTo);
    if (!dest) return `Choose where the ${counts[r.id]} ${counts[r.id] === 1 ? "card" : "cards"} in "${r.name.trim() || r.id}" go.`;
  }
  return null;
}

export type ColumnPlan = {
  /** The list to save, new columns given their ids. */
  columns: BoardColumn[];
  /** Cards to move out of removed columns first, in board order, each to the END of its
   *  destination column id. */
  moves: { cardId: string; to: string }[];
};

/** What saving the editor does, against the board as it is NOW (an agent may have added a
 *  card to a column since the editor opened). Call only when `columnsProblem` is null. */
export function columnPlan(rows: ColumnRow[], snap: BoardSnapshot): ColumnPlan {
  const taken = new Set(rows.filter((r) => !r.removed && r.id).map((r) => r.id as string));
  const idOf = new Map<string, string>();
  const columns: BoardColumn[] = [];
  for (const r of rows) {
    if (r.removed) continue;
    let id = r.id;
    if (!id) {
      id = newColumnId(r.name, taken);
      taken.add(id);
    }
    idOf.set(r.key, id);
    columns.push({ id, name: r.name.trim() });
  }
  const moves: ColumnPlan["moves"] = [];
  for (const r of rows) {
    if (!r.removed || !r.id || !r.moveTo) continue;
    const to = idOf.get(r.moveTo);
    if (!to) continue;
    for (const c of snap.cards) if (c.column === r.id) moves.push({ cardId: c.id, to });
  }
  return { columns, moves };
}

/** True when the saved column list is no longer the one the editor started from (another
 *  window, or a hand edit of `columns.yaml`). Saving would replace that change whole. */
export function columnsMoved(base: BoardColumn[], current: BoardColumn[]): boolean {
  return base.length !== current.length || base.some((c, i) => c.id !== current[i].id || c.name !== current[i].name);
}

export function rowsDirty(rows: ColumnRow[], base: BoardColumn[]): boolean {
  if (rows.some((r) => r.removed || !r.id)) return true;
  return columnsMoved(
    base,
    rows.map((r) => ({ id: r.id as string, name: r.name.trim() })),
  );
}

/** `task_add` puts a card in this column id when the agent names none. */
export const AGENT_DEFAULT_COLUMN = "backlog";
