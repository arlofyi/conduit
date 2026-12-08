// What to offer while typing a link or a tag. Pure: NoteEditor adapts these to
// CodeMirror's completion source.

import { rankNotes } from "../quickSwitch";
import type { NoteMeta } from "../types";
import { folderOf } from "../vaultTree";
import { shortestName } from "./commands";

export type CompletionAt =
  | { kind: "note"; query: string; from: number }
  | { kind: "heading"; note: string; query: string; from: number }
  | { kind: "tag"; query: string; from: number };

/**
 * What is being typed at the end of `before` (the line up to the cursor): a note name
 * after `[[`, a heading after `[[Note#`, or a tag after `#` at a word start. `from` is
 * where the completed text starts.
 */
export function completionAt(before: string): CompletionAt | null {
  const open = before.lastIndexOf("[[");
  if (open >= 0) {
    const inner = before.slice(open + 2);
    if (!inner.includes("]]") && !inner.includes("|") && !inner.includes("[")) {
      const hash = inner.indexOf("#");
      if (hash < 0) return { kind: "note", query: inner, from: open + 2 };
      return { kind: "heading", note: inner.slice(0, hash), query: inner.slice(hash + 1), from: open + 2 + hash + 1 };
    }
  }
  const tag = /(^|\s)#([\p{Alphabetic}\p{N}_\-/]*)$/u.exec(before);
  if (tag) return { kind: "tag", query: tag[2], from: before.length - tag[2].length };
  return null;
}

export interface Option {
  /** What the list shows. */
  label: string;
  /** Shown beside it: a folder, or a count. */
  detail: string;
  /** What goes into the note. */
  insert: string;
}

/** Notes for a `[[` query: best match first, each as the shortest link text that works. */
export function noteOptions(notes: NoteMeta[], query: string, recent: string[], limit = 30): Option[] {
  const files = notes.map((n) => n.path);
  return rankNotes(notes, query, recent, limit).map((hit) => {
    const short = shortestName(hit.path, files);
    return {
      label: hit.label,
      detail: folderOf(hit.path),
      insert: hit.via === "alias" ? `${short}|${hit.label}` : short,
    };
  });
}

/** Tags in use, most used first, narrowed by what has been typed. */
export function tagOptions(notes: NoteMeta[], query: string, limit = 30): Option[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const n of notes) {
    for (const t of n.tags) {
      const key = t.toLowerCase();
      const known = counts.get(key);
      if (known) known.count++;
      else counts.set(key, { tag: t, count: 1 });
    }
  }
  const q = query.toLowerCase();
  return Array.from(counts.values())
    .filter((t) => t.tag.toLowerCase().includes(q))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
    .slice(0, limit)
    .map((t) => ({ label: `#${t.tag}`, detail: String(t.count), insert: t.tag }));
}
