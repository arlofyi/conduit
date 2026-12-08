/** The few words Docs says about a doc that are worked out, not stored: how long ago, how long, and by whom. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const dayOf = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayWithYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** How long ago something happened, in the fewest words that are still true: "just now", "5 min ago", "Nov 3". */
export function ago(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const passed = now.getTime() - then.getTime();

  if (passed < MINUTE) return "just now";
  if (passed < HOUR) return `${Math.floor(passed / MINUTE)} min ago`;
  if (passed < DAY) return plural(Math.floor(passed / HOUR), "hour") + " ago";
  if (passed < 2 * DAY) return "yesterday";
  if (passed < 7 * DAY) return `${Math.floor(passed / DAY)} days ago`;

  return (then.getFullYear() === now.getFullYear() ? dayOf : dayWithYear).format(then);
}

/** "1 word", "240 words", and "Empty" for a doc nobody has written in yet. */
export function wordCount(words: number): string {
  return words === 0 ? "Empty" : plural(words, "word");
}

/** How many words a piece of Markdown holds, counted the way a person would: marks and symbols are not words. */
export function countWords(markdown: string): number {
  return markdown.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

/** Who last changed a doc and when, as one phrase: "You, 5 min ago", "Strategist, yesterday". */
export function changedBy(name: string, iso: string, now?: Date): string {
  return `${name}, ${ago(iso, now)}`;
}

/** What deleting a doc takes with it, for the confirmation: nothing said when it holds no docs. */
export function alsoDeletes(under: number): string | null {
  if (under === 0) return null;
  return `${plural(under, "doc")} under it ${under === 1 ? "goes" : "go"} too.`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
