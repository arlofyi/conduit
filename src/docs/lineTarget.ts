// Where a search hit's line is, in each way a note is drawn. Pure.
//
// A full-text search answers with a 0-based line number in the note's text. The editor
// (Live Preview and Source) has lines, so it goes to that one. Reading mode is HTML with
// no line numbers, so it looks for the drawn block that holds the line's words, and falls
// back to the nearest heading above the line.

import type { Heading } from "./types";

/** The 1-based CodeMirror line for a 0-based hit, kept inside the document as it is now
 *  (the note may have changed since the search ran). */
export function editorLine(line: number, docLines: number): number {
  if (!Number.isFinite(line) || docLines < 1) return 1;
  return Math.min(Math.max(Math.trunc(line) + 1, 1), docLines);
}

/** The last heading at or above a line, or null when the line is before every heading. */
export function headingAbove(headings: readonly Heading[], line: number): Heading | null {
  let found: Heading | null = null;
  for (const h of headings) {
    if (h.line <= line && (found === null || h.line >= found.line)) found = h;
  }
  return found;
}

/** Shortest needle worth looking for: fewer characters match too much of a page. */
const NEEDLE_MIN = 4;
const NEEDLE_MAX = 60;

/**
 * The words of one source line as they read once drawn: markers that Markdown turns into
 * structure (list bullets, quote marks, heading hashes, emphasis, code ticks, link
 * targets, wikilink brackets) are taken off, runs of space become one, and the result is
 * lowercased. Null when what is left is too short to find.
 */
export function needleOf(sourceLine: string): string | null {
  let s = sourceLine;
  // Block markers at the line start: quotes, a heading, a list item, a task box.
  s = s.replace(/^\s*(?:>\s*)*/, "");
  s = s.replace(/^#{1,6}\s+/, "");
  s = s.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
  s = s.replace(/^\[[ xX]\]\s+/, "");
  // A table row: the cells are drawn apart, so look for the longest one.
  if (/^\|.*\|\s*$/.test(s)) {
    const cells = s.split("|").map((c) => c.trim()).filter((c) => c !== "" && !/^:?-+:?$/.test(c));
    s = cells.sort((a, b) => b.length - a.length)[0] ?? "";
  }
  // Inline: images and links keep their text, wikilinks their alias or target.
  s = s.replace(/!\[\[[^\]]*\]\]/g, " ");
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2");
  s = s.replace(/\[\[([^\]]*)\]\]/g, "$1");
  s = s.replace(/[*_~`=]+/g, "");
  s = s.replace(/\s+\^[A-Za-z0-9-]+\s*$/, "");
  s = s.replace(/\s+/g, " ").trim().toLowerCase();
  if (s.length < NEEDLE_MIN) return null;
  // The start of a long line is enough, and a later inline construct cannot spoil it.
  return s.length > NEEDLE_MAX ? s.slice(0, NEEDLE_MAX).trim() : s;
}

/** A drawn block's text, compared the way `needleOf` reads a line. */
export function drawnText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Which drawn block to scroll to. `blocks` are the page's blocks in order (their text as
 * `drawnText`), `headingAt` the index of the block that is the heading above the line (or
 * -1). The first block at or after that heading holding the needle wins, then any block
 * holding it, then the heading itself. -1: nothing to go to, stay at the top.
 */
export function pickBlock(blocks: readonly string[], needle: string | null, headingAt: number): number {
  if (needle !== null) {
    const from = Math.max(headingAt, 0);
    for (let i = from; i < blocks.length; i++) if (blocks[i].includes(needle)) return i;
    for (let i = 0; i < from; i++) if (blocks[i].includes(needle)) return i;
  }
  return headingAt;
}
