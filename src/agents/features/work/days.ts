/**
 * Calendar days, as the YYYY-MM-DD strings a task's due date is stored in.
 * Everything here works in local time: "tomorrow" means your tomorrow.
 */

export type Day = string;

export function toDay(date: Date): Day {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Noon, so adding days never lands on the wrong side of a clock change. */
export function fromDay(day: Day): Date {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12);
}

export function addDays(day: Day, count: number): Day {
  const date = fromDay(day);
  date.setDate(date.getDate() + count);
  return toDay(date);
}

/** How many days from one day to another. Negative when `to` is earlier. */
export function daysBetween(from: Day, to: Day): number {
  return Math.round((fromDay(to).getTime() - fromDay(from).getTime()) / 86_400_000);
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** The next day with this weekday, never today: on a Friday, "fri" is next week's. */
export function nextWeekday(today: Day, weekday: number): Day {
  const ahead = (weekday - fromDay(today).getDay() + 7) % 7 || 7;
  return addDays(today, ahead);
}

/**
 * Reads a day the way you would type one: "today", "tomorrow", "fri",
 * "3d", "2w", or a full date. Null when it is none of those.
 */
export function parseDayWord(word: string, today: Day): Day | null {
  const text = word.trim().toLowerCase();

  if (text === "today" || text === "tod") return today;
  if (text === "tomorrow" || text === "tmr" || text === "tom") return addDays(today, 1);

  const weekday = WEEKDAYS.indexOf(text.slice(0, 3));
  if (weekday !== -1 && text.length >= 3 && "sunday monday tuesday wednesday thursday friday saturday".includes(text)) {
    return nextWeekday(today, weekday);
  }

  const span = /^(\d{1,3})([dw])$/.exec(text);
  if (span) return addDays(today, Number(span[1]) * (span[2] === "w" ? 7 : 1));

  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && toDay(fromDay(text)) === text) return text;
  return null;
}

const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const shortDateWithYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const weekdayName = new Intl.DateTimeFormat(undefined, { weekday: "short" });

export type DueTone = "late" | "soon" | "plain";

export interface DueReading {
  /** "Today", "Tomorrow", "Fri", "12 Mar", "3 days late". */
  label: string;
  tone: DueTone;
}

/** A due date within this many days is drawn as coming up. */
const SOON_DAYS = 2;

/** How a due date reads on a card, and how urgent it should look. A closed task is never late. */
export function readDue(dueOn: Day, today: Day, closed = false): DueReading {
  const away = daysBetween(today, dueOn);

  if (away < 0 && !closed) {
    return { label: away === -1 ? "Yesterday" : `${-away} days late`, tone: "late" };
  }

  const tone: DueTone = !closed && away <= SOON_DAYS ? "soon" : "plain";
  if (away === 0) return { label: "Today", tone };
  if (away === 1) return { label: "Tomorrow", tone };
  if (away > 1 && away < 7) return { label: weekdayName.format(fromDay(dueOn)), tone };

  const sameYear = dueOn.slice(0, 4) === today.slice(0, 4);
  return { label: (sameYear ? shortDate : shortDateWithYear).format(fromDay(dueOn)), tone };
}
