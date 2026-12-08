/**
 * A doc's Markdown as the plain words in it, for an excerpt, a word count or
 * a search result. It is not a parser. It only has to leave something a
 * person can read in a list.
 */
export function plainText(markdown: string): string {
  return (
    markdown
      // A fenced block keeps its contents and loses its fence.
      .replace(/^```.*$/gm, "")
      // Images go entirely. Links keep their words.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Marks at the start of a line: headings, quotes, list bullets, numbers, checkboxes.
      .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, "")
      // Table rules and the bars between cells.
      .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "")
      .replace(/\|/g, " ")
      // Emphasis and code marks.
      .replace(/[*_~`]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

export function wordCount(text: string): number {
  return text ? text.split(" ").length : 0;
}

const EXCERPT_CHARS = 160;

/** The first words of some plain text, cut at a word where it can be. */
export function excerptOf(text: string, length = EXCERPT_CHARS): string {
  if (text.length <= length) return text;

  const cut = text.slice(0, length);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > length / 2 ? lastSpace : length)}...`;
}

/** The stretch of plain text around the first place some words appear, or null when they do not. */
export function excerptAround(text: string, words: string, length = EXCERPT_CHARS): string | null {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  if (at === -1) return null;

  const from = Math.max(0, at - Math.floor(length / 3));
  const stretch = text.slice(from, from + length);
  return `${from > 0 ? "..." : ""}${stretch}${from + length < text.length ? "..." : ""}`;
}
