import { EVERY_DAY, type Cadence, type RunOutcome, type Schedule, type ScheduleDraft } from "@rooms/shared";

/** The few words the app says about a schedule that are worked out, not stored. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/** How long until something, in the fewest words that are still true: "any moment", "in 5 min", "tomorrow at 09:00". */
export function until(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const ahead = then.getTime() - now.getTime();

  if (ahead < MINUTE) return "any moment";
  if (ahead < HOUR) return `in ${Math.round(ahead / MINUTE)} min`;
  if (ahead < 6 * HOUR) return `in ${Math.round(ahead / HOUR)} ${Math.round(ahead / HOUR) === 1 ? "hour" : "hours"}`;

  const days = daysBetween(now, then);
  if (days === 0) return `today at ${clock.format(then)}`;
  if (days === 1) return `tomorrow at ${clock.format(then)}`;
  return `${weekday.format(then)} at ${clock.format(then)}`;
}

/** Whole calendar days from one moment to another, by the local calendar. */
function daysBetween(from: Date, to: Date): number {
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((startOf(to) - startOf(from)) / (24 * HOUR));
}

const OUTCOME_WORDS: Record<RunOutcome, string> = { done: "done", failed: "failed", stopped: "stopped" };

/** What the last run came to. Null for one that has never run. A run with no outcome yet is still going. */
export function lastRunWords(schedule: Schedule, agoWords: string): string | null {
  if (!schedule.lastRunAt) return null;
  return schedule.lastOutcome ? `Ran ${agoWords}, ${OUTCOME_WORDS[schedule.lastOutcome]}` : "Running now";
}

export const isRunning = (schedule: Schedule) => schedule.lastRunAt !== null && schedule.lastOutcome === null;

export const DEFAULT_CADENCE: Cadence = { kind: "daily", time: "09:00", weekdays: EVERY_DAY };

export const BLANK_SCHEDULE: ScheduleDraft = { title: "", prompt: "", cadence: DEFAULT_CADENCE };

/** A schedule can be saved once it says what, and how often. */
export function isComplete(draft: ScheduleDraft): boolean {
  const hasDays = draft.cadence.kind === "every" || draft.cadence.weekdays.length > 0;
  return draft.title.trim().length > 0 && draft.prompt.trim().length > 0 && hasDays;
}

/**
 * Places to start from, so an empty form is not the first thing you meet.
 *
 * Reworded from Rooms' (src/agents/README.md). Inside Conduit a hired agent has its
 * notes, its memory, the tasks in Work and, where Docs lets it in, the vault. It cannot
 * list projects, read or start sessions, or ask a lead, so a prompt that names those is
 * a run that spends the plan on a job it cannot do. A test keeps those words out.
 */
export const STARTERS: ScheduleDraft[] = [
  {
    title: "Morning review",
    prompt:
      "Go through the open tasks in Work. Find what moved since your last review, what is stuck, and what is waiting on me. " +
      "Bring each task's status in line with what you find, update your notes, and tell me what needs me today.",
    cadence: { kind: "daily", time: "09:00", weekdays: EVERY_DAY },
  },
  {
    title: "Drift check",
    prompt:
      "Compare the open tasks in Work with what my docs say the plan is. Where they disagree, add a comment to the task saying how. " +
      "Report only the differences that are new since your last check, and ask me where you are unsure.",
    cadence: { kind: "daily", time: "18:00", weekdays: [1, 2, 3, 4, 5] },
  },
  {
    title: "Weekly summary",
    prompt:
      "Summarise the week from the tasks in Work and your notes: what was finished, what slipped, what is planned next. " +
      "Save it as a doc if you can write docs. Then tell me the three things that matter most.",
    cadence: { kind: "daily", time: "17:00", weekdays: [5] },
  },
];
