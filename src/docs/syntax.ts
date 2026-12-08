// Links and tags in a note's text, for the screen.
//
// This is the TypeScript twin of `src-tauri/src/vault_scan.rs` (the scanner behind the
// index) and of the resolver in `vault_index.rs`. Both sides are tested against
// `src-tauri/src/vault_syntax_cases.json`; a new syntax case goes there first. The rules:
// skip frontmatter, fenced code, inline code and HTML comments, then read what is left.

import type { Link } from "./types";

export interface FoundLink extends Link {
  /** Offsets of `raw` in the text (UTF-16, as String.slice and CodeMirror count). */
  from: number;
  to: number;
}

export interface FoundTag {
  /** Without the `#`. */
  tag: string;
  /** Offsets of `#tag`. */
  from: number;
  to: number;
}

const TAG_CHAR = /[\p{Alphabetic}\p{N}_\-/]/u;
const TAG_LETTER = /[\p{Alphabetic}_]/u;
const SPACE = /\s/u;

/** The line index of the closing `---`, when line 0 opens a frontmatter block. */
function frontmatterEnd(lines: string[]): number | null {
  if (lines.length === 0 || lines[0].trimEnd() !== "---") return null;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trimEnd();
    if (t === "---" || t === "...") return i;
  }
  return null;
}

function fenceMarker(line: string): { ch: string; run: number; bare: boolean } | null {
  let indent = 0;
  while (indent < line.length && line[indent] === " ") indent++;
  if (indent > 3) return null;
  const ch = line[indent];
  if (ch !== "`" && ch !== "~") return null;
  let run = 0;
  while (line[indent + run] === ch) run++;
  if (run < 3) return null;
  const after = line.slice(indent + run);
  // "```code```" on one line is inline code, not a fence.
  if (ch === "`" && after.includes("`")) return null;
  return { ch, run, bare: after.trim() === "" };
}

function startsWithAt(chars: string[], at: number, pat: string): boolean {
  for (let i = 0; i < pat.length; i++) if (chars[at + i] !== pat[i]) return false;
  return true;
}

function blank(chars: string[], from: number, to: number): void {
  for (let i = from; i < to && i < chars.length; i++) chars[i] = " ";
}

/** Replace HTML comments and inline code with spaces, keeping every index where it was. */
function mask(original: string[], state: { inComment: boolean }): string[] {
  const chars = original.slice();
  const len = chars.length;
  let i = 0;
  while (i < len) {
    if (state.inComment) {
      if (startsWithAt(chars, i, "-->")) {
        blank(chars, i, i + 3);
        state.inComment = false;
        i += 3;
      } else {
        chars[i] = " ";
        i += 1;
      }
    } else if (startsWithAt(chars, i, "<!--")) {
      blank(chars, i, i + 4);
      state.inComment = true;
      i += 4;
    } else {
      i += 1;
    }
  }
  i = 0;
  while (i < len) {
    if (chars[i] !== "`") {
      i += 1;
      continue;
    }
    let run = 0;
    while (i + run < len && chars[i + run] === "`") run++;
    // The closing run is the next run of exactly the same length.
    let j = i + run;
    let close = -1;
    while (j < len) {
      if (chars[j] !== "`") {
        j += 1;
        continue;
      }
      let r = 0;
      while (j + r < len && chars[j + r] === "`") r++;
      if (r === run) {
        close = j;
        break;
      }
      j += r;
    }
    if (close >= 0) {
      blank(chars, i, close + run);
      i = close + run;
    } else {
      i += run;
    }
  }
  return chars;
}

function splitOnce(s: string, sep: string): [string, string | null] {
  const at = s.indexOf(sep);
  return at < 0 ? [s, null] : [s.slice(0, at), s.slice(at + sep.length)];
}

/** Split `target#heading` / `target#^block`. */
function splitFragment(s: string): { target: string; heading: string | null; block: string | null } {
  const [target, frag] = splitOnce(s, "#");
  if (frag === null) return { target: target.trim(), heading: null, block: null };
  const f = frag.trim();
  if (f.startsWith("^")) return { target: target.trim(), heading: null, block: f.slice(1) || null };
  return { target: target.trim(), heading: f || null, block: null };
}

function hasScheme(dest: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(dest);
}

/** Percent-decode, or return the text as written when any escape is not valid. */
function percentDecode(s: string): string {
  if (!s.includes("%")) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

interface Raw {
  start: number;
  end: number;
  link: Link;
}

function wikilinks(masked: string[], original: string[], line: number, out: Raw[]): void {
  const len = masked.length;
  let i = 0;
  while (i + 1 < len) {
    if (!(masked[i] === "[" && masked[i + 1] === "[")) {
      i += 1;
      continue;
    }
    let j = i + 2;
    let end = -1;
    while (j < len) {
      if (masked[j] === "[") break;
      if (masked[j] === "]") {
        if (masked[j + 1] === "]") end = j;
        break;
      }
      j += 1;
    }
    if (end < 0) {
      i += 1;
      continue;
    }
    const inner = masked.slice(i + 2, end).join("");
    const [left, aliasRaw] = splitOnce(inner, "|");
    const alias = aliasRaw === null ? null : aliasRaw.trim() || null;
    const { target, heading, block } = splitFragment(left);
    if (target === "" && heading === null && block === null) {
      i += 1;
      continue;
    }
    const embed = i > 0 && masked[i - 1] === "!";
    const start = embed ? i - 1 : i;
    out.push({
      start,
      end: end + 2,
      link: { raw: original.slice(start, end + 2).join(""), target, heading, block, alias, embed, line },
    });
    blank(masked, start, end + 2);
    i = end + 2;
  }
}

/** Every `[text](dest)` is blanked, vault link or not, so a URL's `#fragment` is never a tag. */
function markdownLinks(masked: string[], original: string[], line: number, out: Raw[]): void {
  const len = masked.length;
  let i = 0;
  while (i < len) {
    if (masked[i] !== "[") {
      i += 1;
      continue;
    }
    let k = i + 1;
    let labelEnd = -1;
    while (k < len) {
      if (masked[k] === "[") break;
      if (masked[k] === "]") {
        labelEnd = k;
        break;
      }
      k += 1;
    }
    if (labelEnd < 0 || masked[labelEnd + 1] !== "(") {
      i += 1;
      continue;
    }
    k = labelEnd;
    const open = k + 1;
    let p = open + 1;
    while (p < len && masked[p] === " ") p++;
    let close = -1;
    if (masked[p] === "<") {
      let gt = -1;
      for (let x = p; x < len; x++) {
        if (masked[x] === ">") {
          gt = x;
          break;
        }
      }
      if (gt >= 0) {
        for (let x = gt; x < len; x++) {
          if (masked[x] === ")") {
            close = x;
            break;
          }
        }
      }
    } else {
      let depth = 0;
      for (let x = open + 1; x < len; x++) {
        if (masked[x] === "(") depth++;
        else if (masked[x] === ")") {
          if (depth === 0) {
            close = x;
            break;
          }
          depth--;
        }
      }
    }
    if (close < 0) {
      i += 1;
      continue;
    }
    const embed = i > 0 && masked[i - 1] === "!";
    const start = embed ? i - 1 : i;
    const destRaw = masked.slice(open + 1, close).join("").trim();
    let dest: string;
    if (destRaw.startsWith("<")) {
      dest = destRaw.slice(1).split(">")[0];
    } else {
      const cuts = [destRaw.indexOf(' "'), destRaw.indexOf(" '")].filter((n) => n >= 0);
      dest = destRaw.slice(0, cuts.length ? Math.min(...cuts) : destRaw.length).trim();
    }
    if (dest !== "" && !hasScheme(dest)) {
      const { target, heading, block } = splitFragment(percentDecode(dest));
      if (!(target === "" && heading === null && block === null)) {
        const label = original.slice(i + 1, k).join("").trim();
        out.push({
          start,
          end: close + 1,
          link: {
            raw: original.slice(start, close + 1).join(""),
            target,
            heading,
            block,
            alias: label || null,
            embed,
            line,
          },
        });
      }
    }
    blank(masked, start, close + 1);
    i = close + 1;
  }
}

interface RawTag {
  start: number;
  end: number;
  tag: string;
}

function tagsIn(masked: string[], out: RawTag[]): void {
  const len = masked.length;
  let i = 0;
  while (i < len) {
    if (masked[i] === "#" && (i === 0 || SPACE.test(masked[i - 1]))) {
      let j = i + 1;
      while (j < len && TAG_CHAR.test(masked[j])) j++;
      const body = masked.slice(i + 1, j);
      if (body.some((c) => TAG_LETTER.test(c))) out.push({ start: i, end: j, tag: body.join("") });
      i = Math.max(j, i + 1);
    } else {
      i += 1;
    }
  }
}

function analyze(text: string, blocks = true): { links: FoundLink[]; tags: FoundTag[] } {
  const links: FoundLink[] = [];
  const tags: FoundTag[] = [];
  const bom = text.startsWith("﻿") ? 1 : 0;
  const body = bom ? text.slice(1) : text;
  const rawLines = body.split("\n");
  const lines = rawLines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  // Offset in `text` where each line starts.
  const starts: number[] = [];
  let at = bom;
  for (const l of rawLines) {
    starts.push(at);
    at += l.length + 1;
  }
  const fmEnd = blocks ? frontmatterEnd(lines) : null;
  const first = fmEnd === null ? 0 : fmEnd + 1;
  let fence: { ch: string; run: number } | null = null;
  const state = { inComment: false };
  for (let n = first; n < lines.length; n++) {
    const line = lines[n];
    if (blocks && !state.inComment) {
      const marker = fenceMarker(line);
      if (marker) {
        if (fence === null) fence = { ch: marker.ch, run: marker.run };
        else if (marker.ch === fence.ch && marker.run >= fence.run && marker.bare) fence = null;
        continue;
      }
      if (fence !== null) continue;
    }
    // Code points, so indices agree with the Rust scanner's `char`s; `offs` maps each
    // back to a UTF-16 offset in the text.
    const original = Array.from(line);
    const offs: number[] = new Array(original.length + 1);
    let o = starts[n];
    for (let c = 0; c < original.length; c++) {
      offs[c] = o;
      o += original[c].length;
    }
    offs[original.length] = o;
    const masked = mask(original, state);
    const found: Raw[] = [];
    wikilinks(masked, original, n, found);
    markdownLinks(masked, original, n, found);
    found.sort((a, b) => a.start - b.start);
    for (const f of found) links.push({ ...f.link, from: offs[f.start], to: offs[f.end] });
    const lineTags: RawTag[] = [];
    tagsIn(masked, lineTags);
    for (const t of lineTags) tags.push({ tag: t.tag, from: offs[t.start], to: offs[t.end] });
  }
  return { links, tags };
}

/**
 * Links and tags in a run of lines taken from the MIDDLE of a note (the editor's visible
 * range). No frontmatter or code-fence state is assumed: the caller knows where those
 * are from the syntax tree and drops what falls inside them. Inline code and HTML
 * comments on a line are still skipped.
 */
export function findInline(text: string): { links: FoundLink[]; tags: FoundTag[] } {
  return analyze(text, false);
}

/** Every vault link in the text, in document order. */
export function findLinks(text: string): FoundLink[] {
  return analyze(text).links;
}

/** Every inline `#tag` in the text, in document order (frontmatter tags are not here). */
export function findTags(text: string): FoundTag[] {
  return analyze(text).tags;
}

function depthOf(path: string): number {
  return path.split("/").length - 1;
}

function nameOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? path : path.slice(at + 1);
}

function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

/** Collapse `.` and `..`; null when the path climbs above the vault root. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join("/");
}

function byShortest(a: string, b: string): number {
  return depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Resolves link targets against one file list. Build once per index, ask once per link. */
export type LinkResolver = (target: string, from: string) => string | null;

/**
 * A resolver over one set of files, by Obsidian's rules: a path from the vault root,
 * then from the linking note's folder, then a file name anywhere (shortest path wins),
 * then a note's alias. `.md` may be left off a note; any other file needs its extension.
 * Comparison ignores case.
 *
 * The lookup tables are built here, ONCE. A note is drawn on the thread that also
 * carries every terminal keystroke, and a resolver that walked the file list per link
 * made that O(links x files) on every index change.
 */
export function createResolver(files: string[], aliases: Record<string, string[]>): LinkResolver {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  const byAlias = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const f of files) {
    const lower = f.toLowerCase();
    if (!byPath.has(lower)) byPath.set(lower, f);
    push(byName, nameOf(lower), f);
    for (const a of aliases[f] ?? []) push(byAlias, a.toLowerCase(), f);
  }
  for (const list of byName.values()) list.sort(byShortest);
  for (const list of byAlias.values()) list.sort(byShortest);

  return (target, from) => {
    const t = target.trim().replace(/\\/g, "/");
    if (t === "") return from;
    const rooted = t.startsWith("/");
    const lower = t.replace(/^\/+/, "").toLowerCase();
    const forms = lower.endsWith(".md") ? [lower] : [lower, `${lower}.md`];
    for (const f of forms) {
      const n = normalize(f);
      const hit = n === null ? undefined : byPath.get(n);
      if (hit !== undefined) return hit;
    }
    if (!rooted) {
      const base = parentOf(from).toLowerCase();
      for (const f of forms) {
        const n = normalize(`${base}/${f}`);
        const hit = n === null ? undefined : byPath.get(n);
        if (hit !== undefined) return hit;
      }
    }
    for (const f of forms) {
      const candidates = byName.get(nameOf(f));
      if (!candidates) continue;
      if (!f.includes("/")) return candidates[0];
      const suffix = `/${f}`;
      const hit = candidates.find((c) => c.toLowerCase().endsWith(suffix));
      if (hit !== undefined) return hit;
    }
    if (!lower.includes("/")) {
      const hit = byAlias.get(lower);
      if (hit) return hit[0];
    }
    return null;
  };
}

/** Resolve one link target. For many links over one index, keep a `createResolver`. */
export function resolveLink(
  target: string,
  from: string,
  files: string[],
  aliases: Record<string, string[]>,
): string | null {
  return createResolver(files, aliases)(target, from);
}
