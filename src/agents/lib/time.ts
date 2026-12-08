const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const dayLabelWithYear = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

/** "03:12", in local time (R-UI-22). */
export function formatClock(iso: string): string {
  return clock.format(new Date(iso));
}

/** The full date and time, shown on hover. */
export function formatFull(iso: string): string {
  return fullDate.format(new Date(iso));
}

/** A key that is equal for two timestamps on the same local day. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** "Today", "Yesterday", or the date, for the divider between days. */
export function formatDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (dayKey(iso) === dayKey(now.toISOString())) return "Today";
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return "Yesterday";
  return (date.getFullYear() === now.getFullYear() ? dayLabel : dayLabelWithYear).format(date);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A length of time in the fewest words that are still true: "a moment", "4 min", "2 h 10 min", "3 d". */
export function formatSpan(ms: number): string {
  if (ms < MINUTE) return "a moment";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`;
  if (ms < DAY) {
    const minutes = Math.floor((ms % HOUR) / MINUTE);
    return minutes === 0 ? `${Math.floor(ms / HOUR)} h` : `${Math.floor(ms / HOUR)} h ${minutes} min`;
  }
  return `${Math.floor(ms / DAY)} d`;
}

/** When something will happen: "in 12 min" while it is near, and the day and the time once it is not. */
export function formatUntil(iso: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(iso) - nowMs;
  if (ms <= 0) return "any moment";
  if (ms < 6 * HOUR) return `in ${formatSpan(ms)}`;
  return `${formatDay(iso, new Date(nowMs))} ${formatClock(iso)}`;
}
