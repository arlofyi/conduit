/**
 * Schedules: work an agent does on its own, on a clock. "Every morning, go
 * through every project and bring the board up to date." When one comes due
 * the agent is woken in its own room with what you asked for, does it with
 * the tools it has, and reports there.
 *
 * A schedule runs only while Rooms is open. One that came due while it was
 * closed runs once when it opens, not once for every time it was missed.
 */

import { API_PREFIX } from "./api";

/** How often. Times are this Mac's local time. */
export type Cadence =
  /** Again and again, this many minutes apart. */
  | { kind: "every"; minutes: number }
  /** At one time of day, on the days of the week you pick. */
  | { kind: "daily"; time: ClockTime; weekdays: Weekday[] };

/** "09:00", 24 hour. */
export type ClockTime = string;

/** 0 is Sunday, as JavaScript counts. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];
export const EVERY_DAY: Weekday[] = [0, 1, 2, 3, 4, 5, 6];
export const WORKDAYS: Weekday[] = [1, 2, 3, 4, 5];
export const WEEKDAY_NAMES: Record<Weekday, string> = { 0: "Sun", 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat" };

/** A run uses a model for minutes, so nothing runs more often than this. */
export const CADENCE_MIN_MINUTES = 15;
export const CADENCE_MAX_MINUTES = 7 * 24 * 60;

/** How a run ended. */
export type RunOutcome = "done" | "failed" | "stopped";

export interface Schedule {
  id: string;
  /** Whose work it is: a hired agent, or the lead of a project or product. */
  agentId: string;
  /** What you call it: "Morning review". */
  title: string;
  /** What the agent is asked to do each time, in your words. */
  prompt: string;
  cadence: Cadence;
  /** False while paused. A paused schedule keeps its place and never comes due. */
  enabled: boolean;
  /** When it next comes due. Null while paused. */
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastOutcome: RunOutcome | null;
  createdAt: string;
}

export const SCHEDULE_TITLE_MAX_LENGTH = 60;
export const SCHEDULE_PROMPT_MAX_LENGTH = 2_000;
/** Each one is a long model run every time it fires, so an agent has a handful, not a crontab. */
export const SCHEDULES_PER_AGENT = 8;

/** What a new schedule needs. Also what a draft of an agent suggests, when the job calls for one. */
export interface ScheduleDraft {
  title: string;
  prompt: string;
  cadence: Cadence;
}

/** "Every day at 09:00", "Weekdays at 18:30", "Every 4 hours". */
export function describeCadence(cadence: Cadence): string {
  if (cadence.kind === "every") {
    const { minutes } = cadence;
    if (minutes % 1440 === 0) return minutes === 1440 ? "Every day" : `Every ${minutes / 1440} days`;
    if (minutes % 60 === 0) return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
    return `Every ${minutes} minutes`;
  }

  const days = [...cadence.weekdays].sort();
  const same = (other: Weekday[]) => days.length === other.length && other.every((day) => days.includes(day));
  const which = same(EVERY_DAY)
    ? "Every day"
    : same(WORKDAYS)
      ? "Weekdays"
      : WEEKDAYS.filter((day) => days.includes(day))
          .map((day) => WEEKDAY_NAMES[day])
          .join(", ");
  return `${which} at ${cadence.time}`;
}

// ---- Routes ----

export const scheduleRoutes = {
  /** One agent's schedules. */
  schedules: (agentId: string) => `${API_PREFIX}/schedules?agent=${encodeURIComponent(agentId)}`,
  /** Every schedule there is. Also where a new one is posted. */
  allSchedules: () => `${API_PREFIX}/schedules`,
  schedule: (scheduleId: string) => `${API_PREFIX}/schedules/${scheduleId}`,
  /** Runs it now, whatever the clock says. Its next time is unchanged. */
  scheduleRun: (scheduleId: string) => `${API_PREFIX}/schedules/${scheduleId}/run`,
} as const;

export interface SchedulesResponse {
  /** Oldest first. */
  schedules: Schedule[];
}

export interface ScheduleResponse {
  schedule: Schedule;
}

export type CreateScheduleRequest = ScheduleDraft & { agentId: string };

/** Send only what changes. */
export type UpdateScheduleRequest = Partial<ScheduleDraft> & { enabled?: boolean };
