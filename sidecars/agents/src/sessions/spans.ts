import type { SessionStatus, TimelineSpan } from "@rooms/shared";

/**
 * Turns the moments an agent wrote something down into stretches of time:
 * when it was working, when it sat idle between turns, and what it is doing
 * at this moment. Nothing is read here. It is arithmetic on timestamps.
 */

/** One thing an agent recorded, and whether it was the person giving it something to do. */
export interface Moment {
  at: number;
  /** True for a message from the person, which is what starts a turn. */
  prompt: boolean;
}

/** A quiet stretch longer than this, with nothing recorded, means the turn had ended. */
export const TURN_GAP_MS = 5 * 60_000;

export interface Window {
  from: number;
  now: number;
}

export interface LiveEdge {
  status: SessionStatus;
  /** When it came to be in that status, where anyone knows. */
  since: number | null;
}

interface Turn {
  from: number;
  to: number;
}

/**
 * The turns in a run of moments. A turn starts at a prompt and runs to the
 * last thing recorded before the next prompt or the next long silence. Work
 * recorded with no prompt before it, at the cut edge of a file, is a turn too.
 */
export function turnsOf(moments: readonly Moment[]): Turn[] {
  const turns: Turn[] = [];

  for (const moment of moments) {
    const current = turns.at(-1);
    const continues = current && !moment.prompt && moment.at - current.to <= TURN_GAP_MS;

    if (continues) current.to = moment.at;
    else turns.push({ from: moment.at, to: moment.at });
  }

  return turns;
}

/**
 * A session's spans within a window: its turns as working spans, the quiet
 * between them as idle, and its present state carried to the window's edge.
 */
export function spansOf(moments: readonly Moment[], live: LiveEdge, window: Window): TimelineSpan[] {
  const turns = turnsOf(moments);
  const spans: Array<{ from: number; to: number | null; state: TimelineSpan["state"] }> = [];

  turns.forEach((turn, index) => {
    const previous = turns[index - 1];
    if (previous) spans.push({ from: previous.to, to: turn.from, state: "idle" });
    spans.push({ from: turn.from, to: turn.to, state: "working" });
  });

  const last = spans.at(-1);

  if (live.status === "working") {
    // It is working now. If its last turn is fresh this is that turn, still going. Otherwise a new one has begun.
    if (last && window.now - (last.to ?? window.now) <= TURN_GAP_MS) last.to = null;
    else spans.push({ from: live.since ?? last?.to ?? window.now, to: null, state: "working" });
  }

  if (live.status === "needs_you") {
    spans.push({ from: latest(live.since, last?.to) ?? window.now, to: null, state: "needs_you" });
  }

  return spans.flatMap((span) => cut(span, window));
}

/** The later of two moments, either of which may be unknown. */
function latest(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.max(a, b);
}

/** Keeps the part of a span that falls inside the window, or nothing when none of it does. */
function cut(span: { from: number; to: number | null; state: TimelineSpan["state"] }, window: Window): TimelineSpan[] {
  if (span.to !== null && span.to < window.from) return [];

  return [
    {
      from: new Date(Math.max(span.from, window.from)).toISOString(),
      to: span.to === null ? null : new Date(span.to).toISOString(),
      state: span.state,
    },
  ];
}
