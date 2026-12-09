// The editor's git tools, as rules. Pure. A hunk is one change against HEAD in NEW-file
// line numbers (`git::Hunk`); these decide which hunk a line belongs to, where the next
// one is, and what edit puts HEAD's text back.

export interface Hunk {
  kind: "added" | "modified" | "deleted" | string;
  /** First changed line (1-based). For a deletion: the line it happened AFTER (0 = top). */
  start: number;
  /** Changed lines in the file as it is now; 0 for a deletion. */
  count: number;
  /** The lines HEAD had here. */
  removed: string[];
}

/** The line a hunk is drawn at. */
export const anchorOf = (h: Hunk): number => Math.max(h.start, 1);

export function hunkAt(hunks: Hunk[], line: number): Hunk | null {
  return (
    hunks.find((h) =>
      h.count === 0 ? anchorOf(h) === line : line >= h.start && line < h.start + h.count,
    ) ?? null
  );
}

/** The next (1) or previous (-1) change from `line`, wrapping round. Null with no changes. */
export function stepChange(hunks: Hunk[], line: number, delta: 1 | -1): Hunk | null {
  if (hunks.length === 0) return null;
  const sorted = [...hunks].sort((a, b) => anchorOf(a) - anchorOf(b));
  if (delta === 1) return sorted.find((h) => anchorOf(h) > line) ?? sorted[0];
  const before = sorted.filter((h) => anchorOf(h) + Math.max(h.count, 1) - 1 < line);
  return before[before.length - 1] ?? sorted[sorted.length - 1];
}

export interface TextEdit {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  text: string;
}

/**
 * The edit that puts HEAD's text back for one hunk. `endColOf(n)` is the column just past
 * line n's last character. Line breaks are "\n"; the model turns them into the file's own.
 */
export function revertEdit(h: Hunk, lineCount: number, endColOf: (line: number) => number): TextEdit {
  const old = h.removed.join("\n");
  if (h.count === 0) {
    // Lines were deleted after `start`: put them back there.
    if (h.start <= 0) return { startLine: 1, startCol: 1, endLine: 1, endCol: 1, text: `${old}\n` };
    const at = Math.min(h.start, lineCount);
    const col = endColOf(at);
    return { startLine: at, startCol: col, endLine: at, endCol: col, text: `\n${old}` };
  }
  const first = h.start;
  const last = Math.min(h.start + h.count - 1, lineCount);
  if (h.removed.length > 0) {
    return { startLine: first, startCol: 1, endLine: last, endCol: endColOf(last), text: old };
  }
  // Lines were added: take them out, with one of the line breaks around them.
  if (last < lineCount) return { startLine: first, startCol: 1, endLine: last + 1, endCol: 1, text: "" };
  if (first > 1) {
    return { startLine: first - 1, startCol: endColOf(first - 1), endLine: last, endCol: endColOf(last), text: "" };
  }
  return { startLine: 1, startCol: 1, endLine: last, endCol: endColOf(last), text: "" };
}

/** "lines 4 to 9", "line 4", "after line 4", "at the top". */
export function whereOf(h: Hunk): string {
  if (h.count === 0) return h.start <= 0 ? "at the top" : `after line ${h.start}`;
  return h.count === 1 ? `line ${h.start}` : `lines ${h.start} to ${h.start + h.count - 1}`;
}

export function titleOf(h: Hunk): string {
  const n = h.removed.length;
  const lines = (k: number) => `${k} line${k === 1 ? "" : "s"}`;
  if (h.count === 0) return `${lines(n)} removed ${whereOf(h)}`;
  if (n === 0) return `${lines(h.count)} added, ${whereOf(h)}`;
  return `Changed, ${whereOf(h)}`;
}

export interface Blame {
  sha: string;
  author: string;
  /** Seconds since the epoch. */
  time: number;
  summary: string;
  uncommitted: boolean;
}

export function ago(timeSecs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000) - timeSecs);
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (s < 60) return "just now";
  if (s < 3600) return unit(Math.floor(s / 60), "minute");
  if (s < 86400) return unit(Math.floor(s / 3600), "hour");
  if (s < 86400 * 30) return unit(Math.floor(s / 86400), "day");
  if (s < 86400 * 365) return unit(Math.floor(s / (86400 * 30)), "month");
  return unit(Math.floor(s / (86400 * 365)), "year");
}

export function blameText(b: Blame, nowMs: number): string {
  if (b.uncommitted) return "Not committed yet";
  return `${b.author}, ${ago(b.time, nowMs)} · ${b.sha} ${b.summary}`;
}
