// The Search tab's rules. Pure: no store, no Tauri, so vitest runs it in node.
// The engine is `text_search.rs`; these types mirror what it sends.

export interface SearchQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
}

export interface SearchHit {
  line: number;
  col: number;
  /** Byte offset in the file: names the match for "replace this one". */
  start: number;
  end: number;
  before: string;
  matched: string;
  after: string;
  replaced: string | null;
}

export interface FileHits {
  /** Relative to the searched folder. */
  path: string;
  mtimeMs: number;
  size: number;
  /** Searched as the window's unsaved buffer, not from disk. */
  buffer: boolean;
  hits: SearchHit[];
  total: number;
}

export interface SearchOutcome {
  files: FileHits[];
  matches: number;
  truncated: boolean;
  searched: number;
}

export interface ReplaceTarget {
  path: string;
  mtimeMs: number;
  size: number;
  only: number | null;
}

export interface Replaced {
  path: string;
  replaced: number;
  skipped: string | null;
  mtimeMs: number;
  size: number;
}

export const EMPTY_QUERY: SearchQuery = {
  text: "",
  matchCase: false,
  wholeWord: false,
  regex: false,
  include: "",
  exclude: "",
};

/** How long typing must pause before a search starts. */
export const SEARCH_DEBOUNCE_MS = 300;

/** One character matches nearly every line of every file; a regular expression may be
 *  one character on purpose. */
export function queryReady(q: SearchQuery): boolean {
  return q.regex ? q.text.length >= 1 : q.text.trim().length >= 2;
}

export type Row =
  | { kind: "file"; file: number }
  | { kind: "hit"; file: number; hit: number };

/** The list as drawn: each file's header, then its hits unless the file is folded. */
export function rowsOf(outcome: SearchOutcome | null, folded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  outcome?.files.forEach((f, file) => {
    rows.push({ kind: "file", file });
    if (!folded.has(f.path)) f.hits.forEach((_, hit) => rows.push({ kind: "hit", file, hit }));
  });
  return rows;
}

/** The next hit row from `from` in direction `delta` (1 or -1), skipping file headers.
 *  Stays put at either end; -1 when there is no hit at all. */
export function stepHit(rows: Row[], from: number, delta: 1 | -1): number {
  for (let i = from + delta; i >= 0 && i < rows.length; i += delta) {
    if (rows[i].kind === "hit") return i;
  }
  if (rows[from]?.kind === "hit") return from;
  return rows.findIndex((r) => r.kind === "hit");
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function summaryOf(o: SearchOutcome): string {
  if (o.files.length === 0) return "No matches";
  const every = o.files.reduce((n, f) => n + f.total, 0);
  const base = `${plural(every, "match", "matches")} in ${plural(o.files.length, "file", "files")}`;
  return o.truncated ? `${base}, not all listed. Narrow the search to see the rest.` : base;
}

/** "Replace All" acts on the files that are LISTED. When the list was cut short that is
 *  not "all", so the button is off and the person narrows the search first. */
export function canReplaceAll(o: SearchOutcome | null, replacement: string | null): boolean {
  return !!o && replacement !== null && o.files.length > 0 && !o.truncated;
}

export function targetsFor(files: FileHits[], only?: { file: FileHits; hit: SearchHit }): ReplaceTarget[] {
  if (only) {
    const f = only.file;
    return [{ path: f.path, mtimeMs: f.mtimeMs, size: f.size, only: only.hit.start }];
  }
  return files.map((f) => ({ path: f.path, mtimeMs: f.mtimeMs, size: f.size, only: null }));
}

/** What a replace did, in one sentence, naming up to three files that were left alone. */
export function replaceSummary(results: Replaced[]): string {
  const done = results.filter((r) => r.replaced > 0);
  const skipped = results.filter((r) => r.skipped);
  const count = done.reduce((n, r) => n + r.replaced, 0);
  const parts: string[] = [];
  if (count > 0) {
    parts.push(`Replaced ${plural(count, "match", "matches")} in ${plural(done.length, "file", "files")}.`);
  } else if (skipped.length === 0) {
    parts.push("Nothing to replace.");
  }
  if (skipped.length > 0) {
    const names = skipped
      .slice(0, 3)
      .map((r) => `${r.path} (${r.skipped})`)
      .join(", ");
    const more = skipped.length > 3 ? `, and ${skipped.length - 3} more` : "";
    parts.push(`Left alone: ${names}${more}.`);
  }
  return parts.join(" ");
}

/** The question asked before a replace that touches more than one match. */
export function replaceQuestion(files: FileHits[], replacement: string): string {
  const matches = files.reduce((n, f) => n + f.total, 0);
  const into = replacement === "" ? "nothing (delete them)" : `"${replacement}"`;
  return `Replace ${plural(matches, "match", "matches")} in ${plural(files.length, "file", "files")} with ${into}?`;
}
