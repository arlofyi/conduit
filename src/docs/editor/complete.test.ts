import { describe, expect, it } from "vitest";
import type { NoteMeta } from "../types";
import { completionAt, noteOptions, tagOptions } from "./complete";

function note(path: string, extra: Partial<NoteMeta> = {}): NoteMeta {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return { path, name, mtimeMs: 0, createdMs: 0, size: 0, downloaded: true, scanned: true, aliases: [], tags: [], links: [], headings: [], properties: {}, ...extra };
}

describe("completionAt", () => {
  it("finds an open wikilink", () => {
    expect(completionAt("see [[Roa")).toEqual({ kind: "note", query: "Roa", from: 6 });
    expect(completionAt("see [[")).toEqual({ kind: "note", query: "", from: 6 });
    expect(completionAt("![[pic")).toEqual({ kind: "note", query: "pic", from: 3 });
  });
  it("finds a heading being picked", () => {
    expect(completionAt("[[Roadmap#Q")).toEqual({ kind: "heading", note: "Roadmap", query: "Q", from: 10 });
  });
  it("finds a tag at a word start", () => {
    expect(completionAt("work #pla")).toEqual({ kind: "tag", query: "pla", from: 6 });
    expect(completionAt("#")).toEqual({ kind: "tag", query: "", from: 1 });
  });
  it("offers nothing where none applies", () => {
    expect(completionAt("plain text")).toBeNull();
    expect(completionAt("a#b")).toBeNull();
    expect(completionAt("[[done]] and")).toBeNull();
    expect(completionAt("[[a|alias")).toBeNull();
    expect(completionAt("# ")).toBeNull();
    expect(completionAt("## Head")).toBeNull();
  });
});

describe("options", () => {
  const notes = [
    note("a/Roadmap.md", { aliases: ["The Plan"], tags: ["work", "area/x"] }),
    note("b/Road trip.md", { tags: ["work"] }),
    note("c/Roadmap.md"),
  ];
  it("offers notes by name, inserting the shortest unambiguous link text", () => {
    const opts = noteOptions(notes, "road", []);
    expect(opts.map((o) => o.insert)).toEqual(["a/Roadmap", "c/Roadmap", "Road trip"]);
    expect(opts[0].label).toBe("Roadmap");
    expect(opts[0].detail).toBe("a");
  });
  it("offers an alias as the alias form", () => {
    const opts = noteOptions(notes, "the pl", []);
    expect(opts[0]).toMatchObject({ insert: "a/Roadmap|The Plan", label: "The Plan" });
  });
  it("offers tags by how often they are used", () => {
    expect(tagOptions(notes, "").map((t) => `${t.insert}:${t.detail}`)).toEqual(["work:2", "area/x:1"]);
    expect(tagOptions(notes, "ar").map((t) => t.insert)).toEqual(["area/x"]);
  });
});
