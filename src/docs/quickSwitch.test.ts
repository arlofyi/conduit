import { describe, expect, it } from "vitest";
import type { NoteMeta } from "./types";
import { rankNotes } from "./quickSwitch";

function note(path: string, aliases: string[] = []): NoteMeta {
  const file = path.split("/").pop() ?? path;
  return {
    path,
    name: file.replace(/\.md$/i, ""),
    mtimeMs: 0,
    createdMs: 0,
    size: 0,
    downloaded: true,
    scanned: true,
    aliases,
    tags: [],
    links: [],
    headings: [],
    properties: {},
  };
}

describe("rankNotes", () => {
  const notes = [
    note("deep/path/plan/other.md"), // path only
    note("z/aliased.md", ["Plan B"]), // alias
    note("p-l-a-n.md"), // name subsequence
    note("My Plan.md"), // name word start
    note("Planning.md"), // name prefix
    note("plan.md"), // exact
    note("unrelated.md"),
  ];

  it("orders exact, prefix, word start, subsequence, alias, path", () => {
    expect(rankNotes(notes, "plan", []).map((h) => h.path)).toEqual([
      "plan.md",
      "Planning.md",
      "My Plan.md",
      "p-l-a-n.md",
      "z/aliased.md",
      "deep/path/plan/other.md",
    ]);
  });

  it("says how a note matched and labels an alias hit with the alias", () => {
    const hits = rankNotes(notes, "plan", []);
    expect(hits[0].via).toBe("name");
    const alias = hits.find((h) => h.path === "z/aliased.md");
    expect(alias).toMatchObject({ via: "alias", label: "Plan B" });
    expect(hits[hits.length - 1].via).toBe("path");
  });

  it("is case-insensitive and ignores surrounding space", () => {
    expect(rankNotes(notes, "  PLAN ", [])[0].path).toBe("plan.md");
  });

  it("breaks ties by shorter name, then path", () => {
    const tie = [note("b/Note long.md"), note("b/Note.md"), note("a/Note.md")];
    expect(rankNotes(tie, "not", []).map((h) => h.path)).toEqual(["a/Note.md", "b/Note.md", "b/Note long.md"]);
  });

  it("with no query lists recent notes first, then the rest by name", () => {
    const hits = rankNotes(notes, "", ["unrelated.md", "gone.md", "plan.md"]);
    expect(hits.slice(0, 2).map((h) => h.path)).toEqual(["unrelated.md", "plan.md"]);
    expect(hits).toHaveLength(notes.length);
    expect(hits[2].path).toBe("z/aliased.md");
  });

  it("respects the limit", () => {
    expect(rankNotes(notes, "", [], 3)).toHaveLength(3);
    expect(rankNotes(notes, "n", [], 2)).toHaveLength(2);
  });
});
