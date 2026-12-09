import { describe, expect, it } from "vitest";
import {
  EMPTY_QUERY,
  canReplaceAll,
  queryReady,
  replaceQuestion,
  replaceSummary,
  rowsOf,
  stepHit,
  summaryOf,
  targetsFor,
  type FileHits,
  type SearchHit,
  type SearchOutcome,
} from "./searchModel";

const hit = (start: number): SearchHit => ({
  line: 1,
  col: 1,
  start,
  end: start + 3,
  before: "",
  matched: "cat",
  after: "",
  replaced: null,
});
const file = (path: string, n: number, total = n): FileHits => ({
  path,
  mtimeMs: 5,
  size: 9,
  buffer: false,
  hits: Array.from({ length: n }, (_, i) => hit(i * 10)),
  total,
});
const outcome = (files: FileHits[], truncated = false): SearchOutcome => ({
  files,
  matches: files.reduce((n, f) => n + f.hits.length, 0),
  truncated,
  searched: 10,
});

describe("queryReady", () => {
  it("wants two characters of plain text but takes a one-character pattern", () => {
    expect(queryReady({ ...EMPTY_QUERY, text: "a" })).toBe(false);
    expect(queryReady({ ...EMPTY_QUERY, text: " a " })).toBe(false);
    expect(queryReady({ ...EMPTY_QUERY, text: "ab" })).toBe(true);
    expect(queryReady({ ...EMPTY_QUERY, text: ".", regex: true })).toBe(true);
    expect(queryReady({ ...EMPTY_QUERY, text: "", regex: true })).toBe(false);
  });
});

describe("rowsOf and stepHit", () => {
  const o = outcome([file("a", 2), file("b", 1)]);
  it("lists a header per file and hides a folded file's hits", () => {
    expect(rowsOf(o, new Set()).map((r) => r.kind)).toEqual(["file", "hit", "hit", "file", "hit"]);
    expect(rowsOf(o, new Set(["a"])).map((r) => r.kind)).toEqual(["file", "file", "hit"]);
    expect(rowsOf(null, new Set())).toEqual([]);
  });
  it("steps from hit to hit over the headers and stops at the ends", () => {
    const rows = rowsOf(o, new Set());
    expect(stepHit(rows, -1, 1)).toBe(1);
    expect(stepHit(rows, 1, 1)).toBe(2);
    expect(stepHit(rows, 2, 1)).toBe(4);
    expect(stepHit(rows, 4, 1)).toBe(4);
    expect(stepHit(rows, 4, -1)).toBe(2);
    expect(stepHit(rows, 1, -1)).toBe(1);
  });
  it("answers -1 when nothing can be selected", () => {
    expect(stepHit([], 0, 1)).toBe(-1);
    expect(stepHit(rowsOf(o, new Set(["a", "b"])), 0, 1)).toBe(-1);
  });
});

describe("summaryOf", () => {
  it("counts every match, listed or not", () => {
    expect(summaryOf(outcome([]))).toBe("No matches");
    expect(summaryOf(outcome([file("a", 1)]))).toBe("1 match in 1 file");
    expect(summaryOf(outcome([file("a", 2, 40), file("b", 1)], true))).toBe(
      "41 matches in 2 files, not all listed. Narrow the search to see the rest.",
    );
  });
});

describe("replace", () => {
  it("offers Replace All only for a complete list and a replacement", () => {
    expect(canReplaceAll(outcome([file("a", 1)]), "x")).toBe(true);
    expect(canReplaceAll(outcome([file("a", 1)]), "")).toBe(true);
    expect(canReplaceAll(outcome([file("a", 1)]), null)).toBe(false);
    expect(canReplaceAll(outcome([file("a", 1)], true), "x")).toBe(false);
    expect(canReplaceAll(outcome([]), "x")).toBe(false);
    expect(canReplaceAll(null, "x")).toBe(false);
  });
  it("sends back the stat the search read, and one offset for a single match", () => {
    const f = file("a", 2);
    expect(targetsFor([f])).toEqual([{ path: "a", mtimeMs: 5, size: 9, only: null }]);
    expect(targetsFor([f], { file: f, hit: f.hits[1] })).toEqual([
      { path: "a", mtimeMs: 5, size: 9, only: 10 },
    ]);
  });
  it("says what happened and names what was left alone", () => {
    const ok = (path: string, replaced: number) => ({ path, replaced, skipped: null, mtimeMs: 1, size: 1 });
    const no = (path: string) => ({ path, replaced: 0, skipped: "changed since the search", mtimeMs: 1, size: 1 });
    expect(replaceSummary([ok("a", 2), ok("b", 1)])).toBe("Replaced 3 matches in 2 files.");
    expect(replaceSummary([ok("a", 1), no("b")])).toBe(
      "Replaced 1 match in 1 file. Left alone: b (changed since the search).",
    );
    expect(replaceSummary([no("a"), no("b"), no("c"), no("d"), no("e")])).toBe(
      "Left alone: a (changed since the search), b (changed since the search), c (changed since the search), and 2 more.",
    );
    expect(replaceSummary([])).toBe("Nothing to replace.");
  });
  it("asks with the real numbers", () => {
    expect(replaceQuestion([file("a", 2, 7), file("b", 1)], "dog")).toBe(
      'Replace 8 matches in 2 files with "dog"?',
    );
    expect(replaceQuestion([file("a", 1)], "")).toBe(
      "Replace 1 match in 1 file with nothing (delete them)?",
    );
  });
});
