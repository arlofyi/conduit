// Ranking for the quick switcher (the note-by-name jump). Pure.

import type { NoteMeta } from "./types";

export interface SwitchHit {
  path: string;
  /** What the row shows: the note's name, or the alias that matched. */
  label: string;
  via: "name" | "alias" | "path";
}

function isSubsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) if (hay[j] === needle[i]) i++;
  return i === needle.length;
}

/** 0 exact, 1 prefix, 2 at the start of a word, 3 letters in order, -1 no match. */
function tier(query: string, text: string): number {
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  if (new RegExp(`(^|[^\\p{Alphabetic}\\p{N}])${escapeRegExp(query)}`, "u").test(text)) return 2;
  return isSubsequence(query, text) ? 3 : -1;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Notes for a query, best first: a name match (exact, prefix, word start, letters in
 * order), then an alias match by the same tiers, then a match on the path. With no
 * query: recently opened notes first, then the rest by name.
 */
export function rankNotes(notes: NoteMeta[], query: string, recent: string[], limit = 50): SwitchHit[] {
  const q = query.trim().toLowerCase();
  if (q === "") {
    const byPath = new Map(notes.map((n) => [n.path, n]));
    const out: SwitchHit[] = [];
    const used = new Set<string>();
    for (const p of recent) {
      const n = byPath.get(p);
      if (n && !used.has(p)) {
        used.add(p);
        out.push({ path: n.path, label: n.name, via: "name" });
      }
    }
    const rest = notes
      .filter((n) => !used.has(n.path))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || (a.path < b.path ? -1 : 1));
    for (const n of rest) out.push({ path: n.path, label: n.name, via: "name" });
    return out.slice(0, limit);
  }
  const scored: { hit: SwitchHit; score: number; len: number }[] = [];
  for (const n of notes) {
    const nameTier = tier(q, n.name.toLowerCase());
    if (nameTier >= 0) {
      scored.push({ hit: { path: n.path, label: n.name, via: "name" }, score: nameTier, len: n.name.length });
      continue;
    }
    let best = -1;
    let bestAlias = "";
    for (const a of n.aliases) {
      const t = tier(q, a.toLowerCase());
      if (t >= 0 && (best < 0 || t < best)) {
        best = t;
        bestAlias = a;
      }
    }
    if (best >= 0) {
      scored.push({ hit: { path: n.path, label: bestAlias, via: "alias" }, score: 10 + best, len: n.name.length });
      continue;
    }
    if (isSubsequence(q, n.path.toLowerCase())) {
      scored.push({ hit: { path: n.path, label: n.name, via: "path" }, score: 20, len: n.name.length });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.len - b.len || (a.hit.path < b.hit.path ? -1 : a.hit.path > b.hit.path ? 1 : 0));
  return scored.slice(0, limit).map((s) => s.hit);
}
