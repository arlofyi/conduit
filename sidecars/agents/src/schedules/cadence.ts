import type { Cadence } from "@rooms/shared";

/**
 * When a schedule next comes due after a given moment, in this Mac's local
 * time. "Every N minutes" counts from that moment. "Daily" is the next of
 * its days on which its time of day is still ahead.
 */
export function nextRun(cadence: Cadence, after: Date): Date {
  if (cadence.kind === "every") return new Date(after.getTime() + cadence.minutes * 60_000);

  const [hours = 0, minutes = 0] = cadence.time.split(":").map(Number);

  // Today, then each of the next seven days: one of them is a day it runs on.
  for (let ahead = 0; ahead <= 7; ahead++) {
    // Built from local parts, so a clock change in between still lands on the wall-clock time.
    const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + ahead, hours, minutes);
    if (candidate > after && cadence.weekdays.includes(candidate.getDay() as 0)) return candidate;
  }

  throw new Error("A daily schedule needs at least one day of the week.");
}
