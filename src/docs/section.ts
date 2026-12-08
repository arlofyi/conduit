// The part of a note an embed asks for: `![[Note#Heading]]` or `![[Note#^block]]`. Pure.

import type { Heading } from "./types";

/**
 * The text of one section. With neither a heading nor a block, the whole note. A heading
 * gives its section up to the next heading of the same or a higher level; a block id
 * gives the paragraph that ends with `^id`, without the id. Null when it is not there.
 */
export function sectionOf(text: string, headings: Heading[], heading: string | null, block: string | null): string | null {
  if (heading === null && block === null) return text;
  const lines = text.split("\n");
  if (heading !== null) {
    const want = heading.trim().toLowerCase();
    const at = headings.findIndex((h) => h.text.trim().toLowerCase() === want);
    if (at < 0) return null;
    const start = headings[at];
    const next = headings.slice(at + 1).find((h) => h.level <= start.level);
    return lines
      .slice(start.line, next ? next.line : lines.length)
      .join("\n")
      .replace(/\s+$/, "");
  }
  const marker = new RegExp(`(^|\\s)\\^${(block ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
  const end = lines.findIndex((l) => marker.test(l));
  if (end < 0) return null;
  let begin = end;
  // A paragraph ends at a blank line or at a heading above it.
  while (begin > 0 && lines[begin - 1].trim() !== "" && !/^ {0,3}#{1,6}(\s|$)/.test(lines[begin - 1])) begin--;
  const out = lines.slice(begin, end + 1);
  out[out.length - 1] = out[out.length - 1].replace(marker, "");
  return out.join("\n").replace(/\s+$/, "");
}
