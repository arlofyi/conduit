/**
 * Every decision the Now page makes: which sessions it lists and where, in what order, how
 * a duration is worded, what the summary and the tally say, who draws a held question on
 * which route, what a key press means and whether a reply may be sent.
 *
 * The caller passes the projects the sidebar shows (the profile filter is applied there,
 * once), so a hidden project's sessions are neither listed nor counted.
 *
 * Standalone for the same reason as `sidebarArrange.ts`: it must not import `store.ts`.
 * `usageRows.ts` is safe to import (it holds the same rule).
 */
import { rowHealth, visibleWindows, type URow, type UWindow, type WinKind } from "./usageRows";

export interface NowSession {
  id: string;
  name: string;
  agent: string;
  stopped?: boolean;
  /** The worktree branch, for a session that has its own worktree. */
  branch?: string | null;
}

export interface NowProject {
  id: string;
  name: string;
  color?: string | null;
  sessions: NowSession[];
}

/** The part of the store's `LiveState` this page reads. */
export interface NowLiveEntry {
  status: string;
  activity?: string;
  needsKind?: string;
  compacting?: boolean;
  permissionMode?: string;
  /** When the status was last asserted. For `done` it is when the turn ended. */
  updatedAt?: number;
  /** When the session ENTERED its status. Unlike `updatedAt` it does not move when the
   *  same status is asserted again (every tool call re-asserts `running`). */
  since?: number;
  /** The last turn ended on an error: its short kind (`rate_limit`, `unknown`, ...). */
  failed?: string;
  /** The agent's process exited; its terminal is at a shell prompt. */
  ended?: boolean;
}

export type NowLive = Record<string, NowLiveEntry | undefined>;

export interface NowRow {
  projectId: string;
  projectName: string;
  /** The colour the user CHOSE, or null. The view resolves the accent actually drawn. */
  projectColor: string | null;
  sessionId: string;
  sessionName: string;
  agent: string;
  branch: string | null;
  status: string;
  activity?: string;
  needsKind?: string;
  compacting?: boolean;
  permissionMode?: string;
  updatedAt?: number;
  since?: number;
  failed?: string;
  ended?: boolean;
}

/** A session with no process: stopped by hand (or by idle auto-stop), or parked at launch. */
export interface AsleepRow {
  projectId: string;
  projectName: string;
  projectColor: string | null;
  sessionId: string;
  sessionName: string;
  agent: string;
  why: "stopped" | "parked";
}

export interface NowBoard {
  /** At `needsInput`, or holding a question or permission. Longest wait first. */
  needsYou: NowRow[];
  /** At `running`. The one that has been at it longest first. */
  working: NowRow[];
  /** At `done` (finished unseen). Newest first. */
  finished: NowRow[];
  /** Loaded and idle, with something in the last 24 h. Newest first. */
  earlier: NowRow[];
  asleep: AsleepRow[];
}

export interface NowOpts {
  /** Sessions with a question or permission Conduit is holding. They need the user
   *  whatever their status says: a held question leaves its session at `running` for a
   *  minute before Claude's own notification arrives. */
  held?: ReadonlySet<string>;
  parked?: Readonly<Record<string, true | undefined>>;
  nowMs?: number;
}

/** How far back "Earlier" reaches. */
export const EARLIER_WITHIN_MS = 24 * 60 * 60_000;

const startOf = (r: { since?: number; updatedAt?: number }) => r.since ?? r.updatedAt;
const oldestFirst = (a: NowRow, b: NowRow) => (startOf(a) ?? Infinity) - (startOf(b) ?? Infinity);
const newestFirst = (a: NowRow, b: NowRow) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);

export function nowBoard(projects: readonly NowProject[], live: NowLive, opts: NowOpts = {}): NowBoard {
  const board: NowBoard = { needsYou: [], working: [], finished: [], earlier: [], asleep: [] };
  const nowMs = opts.nowMs ?? Date.now();
  for (const project of projects) {
    for (const session of project.sessions) {
      const who = {
        projectId: project.id,
        projectName: project.name,
        projectColor: project.color ?? null,
        sessionId: session.id,
        sessionName: session.name,
        agent: session.agent,
      };
      // A stopped session has no agent; a leftover entry says nothing about it.
      if (session.stopped) {
        board.asleep.push({ ...who, why: "stopped" });
        continue;
      }
      const state = live[session.id];
      const held = opts.held?.has(session.id) ?? false;
      if (!state && !held) {
        if (opts.parked?.[session.id]) board.asleep.push({ ...who, why: "parked" });
        continue;
      }
      const row: NowRow = {
        ...who,
        branch: session.branch ?? null,
        status: state?.status ?? "idle",
        activity: state?.activity,
        needsKind: state?.needsKind,
        compacting: state?.compacting,
        permissionMode: state?.permissionMode,
        updatedAt: state?.updatedAt,
        since: state?.since,
        failed: state?.failed,
        ended: state?.ended,
      };
      if (held || row.status === "needsInput") board.needsYou.push(row);
      else if (row.status === "running") board.working.push(row);
      else if (row.status === "done") board.finished.push(row);
      else if (row.updatedAt !== undefined && nowMs - row.updatedAt < EARLIER_WITHIN_MS) board.earlier.push(row);
    }
  }
  // Array.prototype.sort is stable, so ties keep project then session order.
  board.needsYou.sort(oldestFirst);
  board.working.sort(oldestFirst);
  board.finished.sort(newestFirst);
  board.earlier.sort(newestFirst);
  return board;
}

/**
 * How many sessions are waiting on the user: the number beside "Now" in the sidebar, and
 * the number of session cards under "Needs you". One function so the two cannot differ.
 * Proposals from a room are listed in that section too but are NOT counted here: the
 * number counts sessions, which is what the sidebar's own rows show.
 */
export function needsYouCount(projects: readonly NowProject[], live: NowLive, held?: ReadonlySet<string>): number {
  return nowBoard(projects, live, { held }).needsYou.length;
}

/** The sessions that hold a question or a permission. An answered question still counts
 *  while its card is up saying where the answer went. */
export function heldSessions(
  asks: Iterable<{ session: string }>,
  permissions: Iterable<{ session: string }>,
): Set<string> {
  const out = new Set<string>();
  for (const a of asks) out.add(a.session);
  for (const p of permissions) out.add(p.session);
  return out;
}

// ---- Durations ----

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A length of time in plain words: "under a minute", "4 min", "2 h 5 min", "3 days". */
export function spanWords(ms: number): string {
  const t = Math.max(0, ms);
  if (t < MIN) return "under a minute";
  if (t < HOUR) return `${Math.floor(t / MIN)} min`;
  if (t < DAY) {
    const h = Math.floor(t / HOUR);
    const m = Math.floor((t % HOUR) / MIN);
    return m > 0 && h < 6 ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(t / DAY);
  return d === 1 ? "1 day" : `${d} days`;
}

/** How long ago something happened: "just now", "4 min ago". */
export function agoWords(ms: number): string {
  return Math.max(0, ms) < MIN ? "just now" : `${spanWords(ms)} ago`;
}

/** How far off something is: "due now", "in 12 min". */
export function inWords(ms: number): string {
  return ms <= 0 ? "due now" : `in ${spanWords(ms)}`;
}

/** "waiting 4 min" for a row, or null when nobody recorded when it began. */
export function waitedWords(row: { since?: number; updatedAt?: number }, nowMs: number): string | null {
  const from = startOf(row);
  return from === undefined ? null : spanWords(nowMs - from);
}

// ---- The header ----

export interface NowCounts {
  waiting: number;
  working: number;
  finished: number;
}

export function countsOf(board: NowBoard): NowCounts {
  return { waiting: board.needsYou.length, working: board.working.length, finished: board.finished.length };
}

/** The page in one sentence. What needs you is said first: it is what the page is for. */
export function summarySentence(c: NowCounts): string {
  const parts = [
    c.waiting > 0 && `${c.waiting} waiting on you`,
    c.working > 0 && `${c.working} working`,
    c.finished > 0 && `${c.finished} finished`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "All quiet";
}

export interface TallyCell {
  id: "needs" | "working" | "finished" | "tasks" | "earlier";
  label: string;
  count: number;
  /** The id of the section the cell scrolls to. */
  target: string;
  /** Drawn in the warning colour while its count is above zero. */
  warn: boolean;
}

export const SECTION_IDS = {
  needs: "now-needs",
  working: "now-working",
  finished: "now-finished",
  earlier: "now-earlier",
  tasks: "now-tasks",
} as const;

/** The four numbers above the page. The last is the user's open tasks where a task list
 *  is connected, and the idle sessions where it is not. A zero is still a cell. */
export function tallyCells(board: NowBoard, openTasks: number | null): TallyCell[] {
  return [
    { id: "needs", label: "Waiting on you", count: board.needsYou.length, target: SECTION_IDS.needs, warn: true },
    { id: "working", label: "Working", count: board.working.length, target: SECTION_IDS.working, warn: false },
    { id: "finished", label: "Finished", count: board.finished.length, target: SECTION_IDS.finished, warn: false },
    openTasks === null
      ? { id: "earlier", label: "Idle", count: board.earlier.length, target: SECTION_IDS.earlier, warn: false }
      : { id: "tasks", label: "Your tasks", count: openTasks, target: SECTION_IDS.tasks, warn: false },
  ];
}

// ---- Words ----

/** An agent's last message, cut to fit a card: whitespace collapsed, code fences and
 *  heading marks dropped, cut at a word with an ellipsis. Null when nothing is left. */
export function shortenWords(text: string | null | undefined, max = 280): string | null {
  if (!text) return null;
  const flat = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/\*{1,3}|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return null;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The `error` of a StopFailure hook body as a short, safe kind. The twin of
 *  `fleet::failure_kind`: only `[a-z0-9_]` up to 40 characters passes. */
export function failureKind(error: unknown): string {
  return typeof error === "string" && /^[a-z0-9_]{1,40}$/.test(error) ? error : "unknown";
}

const FAILURES: Record<string, string> = {
  rate_limit: "It hit a rate limit",
  overloaded: "The model service was overloaded",
  authentication_failed: "Its sign-in was refused",
  billing_error: "Its account has a billing problem",
  invalid_request: "The request was refused",
  server_error: "The model service had an error",
  max_output_tokens: "It ran out of output room",
};

/** What a failed turn says on its row. */
export function failureWords(kind: string): string {
  return FAILURES[kind] ?? (kind === "unknown" ? "The turn ended on an error" : `The turn ended on an error (${kind.replace(/_/g, " ")})`);
}

/** What a session at `needsInput` waits for when Conduit holds nothing for it, and
 *  whether text may be sent. A menu on screen (a permission, a question with choices) must
 *  never be sent text: text and Enter answer a menu. */
export function needsWhat(needsKind: string | undefined): { text: string; canReply: boolean } {
  switch (needsKind) {
    case "permission":
      return {
        text: "It wants to use a tool and is asking in its terminal. Conduit is not holding this one, so allow or deny it there.",
        canReply: false,
      };
    case "question":
      return {
        text: "It asked a question in its terminal. Conduit is not holding this one, so answer it there.",
        canReply: false,
      };
    default:
      return { text: "It is waiting for your input.", canReply: true };
  }
}

// ---- Who draws a held item ----

/**
 * The ONE place that decides who draws a held question, a held permission or a proposal:
 * the Now page's own card, or the app's floating dock. On Now an item whose session (or,
 * for a proposal, whose project) the page lists is drawn on its card and nowhere else; on
 * every other route, and for anything Now does not list, the docks draw it as before.
 */
export function heldOwner(routeName: string, listedOnNow: boolean): "now" | "dock" {
  return routeName === "now" && listedOnNow ? "now" : "dock";
}

// ---- Replying ----

export type ReplyPlan =
  | { kind: "send" }
  /** The process is not running: start it with the text as its first message. */
  | { kind: "start-and-send" }
  | { kind: "refuse"; reason: string; canStart: boolean };

/**
 * What sending text to a session does. A reply is never dropped: with no process it
 * either starts the session with the text as its first message (Claude takes one at
 * start, also when resuming) or it is refused with the reason.
 *
 * `running` is Rust's answer (`pty_is_running`); `spawning` is this window having asked for
 * a start that has not produced a process yet.
 */
export function replyPlan(i: {
  running: boolean;
  spawning: boolean;
  agent: string;
  agentLabel?: string;
  /** The agent exited and its terminal is at a shell prompt, where text would run as a command. */
  ended?: boolean;
}): ReplyPlan {
  if (i.ended) {
    return {
      kind: "refuse",
      reason: "Its agent has exited and the terminal is at a shell prompt, where a message would run as a command. Open the session to start the agent again.",
      canStart: false,
    };
  }
  if (i.running) return { kind: "send" };
  if (i.spawning) return { kind: "refuse", reason: "This session is still starting. Try again in a moment.", canStart: false };
  if (i.agent === "claude") return { kind: "start-and-send" };
  return {
    kind: "refuse",
    reason: `This session is not running, and ${i.agentLabel ?? i.agent} cannot be handed a message as it starts. Start it, then reply.`,
    canStart: true,
  };
}

// ---- Keyboard ----

export type NowKey =
  | { type: "move"; step: 1 | -1 }
  | { type: "open" }
  | { type: "peek" }
  | { type: "reply" }
  | { type: "seen" }
  | { type: "answer"; index: number };

export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
}

export interface KeyContext {
  /** The key was typed into a field, a menu or a dialog. */
  typing: boolean;
  /** Something covers the page (Settings, a palette, the welcome, the peek panel). */
  covered: boolean;
  /** The key landed on a card itself, not on a control inside one. */
  onCard: boolean;
  /** The key landed on a control inside a card (a button), which owns Enter and Space. */
  onControl: boolean;
}

/**
 * What a key press means on Now, or null when it is not the page's.
 *
 * Any modifier makes it some other shortcut (every app-wide shortcut has one), a key typed
 * into a field is the field's, and a covered page answers nothing. J, K and the up/down
 * arrows move whether or not a card has focus; the rest act on the focused card.
 */
export function nowKeyAction(e: KeyLike, ctx: KeyContext): NowKey | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (ctx.typing || ctx.covered) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === "j" || key === "ArrowDown") return { type: "move", step: 1 };
  if (key === "k" || key === "ArrowUp") return { type: "move", step: -1 };
  if (e.repeat) return null;
  if (!ctx.onCard && !ctx.onControl) return null;
  if (key === "Enter") return ctx.onCard ? { type: "open" } : null;
  if (key === "p") return { type: "peek" };
  if (key === "r") return { type: "reply" };
  if (key === "e") return { type: "seen" };
  if (/^[1-9]$/.test(key)) return { type: "answer", index: Number(key) - 1 };
  return null;
}

/** The card a step lands on. With nothing in focus (`at` -1) any step lands on the first. */
export function stepIndex(at: number, step: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (at < 0) return 0;
  return Math.min(Math.max(at + step, 0), count - 1);
}

// ---- The side column ----

export interface ScheduleLike {
  id: string;
  agentId: string;
  title: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastOutcome: string | null;
}

export interface UpcomingRun {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  /** Epoch ms. */
  at: number;
  lastOutcome: string | null;
}

/** The schedules that will fire next, soonest first. A paused one never comes due. */
export function upcomingRuns(
  schedules: readonly ScheduleLike[],
  agentNames: Readonly<Record<string, string | undefined>>,
  max = 5,
): UpcomingRun[] {
  return schedules
    .flatMap((s): UpcomingRun[] => {
      if (!s.enabled || !s.nextRunAt) return [];
      const at = Date.parse(s.nextRunAt);
      if (Number.isNaN(at)) return [];
      return [{ id: s.id, agentId: s.agentId, agentName: agentNames[s.agentId] ?? "An agent", title: s.title, at, lastOutcome: s.lastOutcome }];
    })
    .sort((a, b) => a.at - b.at)
    .slice(0, max);
}

export interface UsageLine {
  key: string;
  agent: string;
  account: string;
  window: UWindow;
  stale: boolean;
}

/**
 * The account windows closest to their limit, worst first: for each account the window
 * its own health number reports (`rowHealth` over the windows the user has not hidden).
 * An account nothing could be read for is left out, never drawn as healthy.
 */
export function usageLines(rows: readonly URow[], show: Partial<Record<WinKind, boolean>>, max = 3): UsageLine[] {
  return rows
    .flatMap((row): UsageLine[] => {
      const worst = rowHealth(visibleWindows(row.windows, show)).worst;
      if (!worst || worst.money) return [];
      return [{ key: `${row.agent}:${row.key}`, agent: row.agent, account: row.label, window: worst, stale: !!row.stale }];
    })
    .sort((a, b) => b.window.used - a.window.used)
    .slice(0, max);
}

/** A task as the Now page needs it. The Work page's own type is wider. */
export interface NowTask {
  id: string;
  key: string;
  title: string;
  dueOn: string | null;
  priority: string | null;
  status: string;
}

/** When a task is due, in the words its row shows, and whether that is in the past.
 *  `dueOn` is a calendar day (`2026-12-09`); it is compared with the local day. */
export function dueWords(dueOn: string | null, nowMs: number): { text: string; late: boolean } | null {
  if (!dueOn) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dueOn);
  if (!m) return null;
  const due = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const now = new Date(nowMs);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((due - today) / DAY);
  if (days < 0) return { text: days === -1 ? "due yesterday" : `${-days} days late`, late: true };
  if (days === 0) return { text: "due today", late: false };
  if (days === 1) return { text: "due tomorrow", late: false };
  return { text: `due in ${days} days`, late: false };
}

// ---- Jobs ----

export interface JobLike {
  id: string;
  name: string;
  owner: string | null;
  running: boolean;
  startedMs: number;
}

/**
 * The running jobs the page may show, oldest first: a job started by a session this
 * window lists, or by no session at all (it is then nobody's, and must not run unseen).
 * A job owned by a session the profile hides is left out, like the session itself.
 */
export function shownJobs<J extends JobLike>(jobs: readonly J[], listed: ReadonlySet<string>): J[] {
  return jobs
    .filter((j) => j.running && (j.owner === null || listed.has(j.owner)))
    .sort((a, b) => a.startedMs - b.startedMs);
}

/** Each session's running job names, joined for one line: `{ s1: "build, test" }`. */
export function jobsBySession(jobs: readonly JobLike[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const j of jobs) {
    if (!j.running || !j.owner) continue;
    out[j.owner] = out[j.owner] ? `${out[j.owner]}, ${j.name}` : j.name;
  }
  return out;
}
