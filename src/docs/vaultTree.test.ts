import { describe, expect, it } from "vitest";
import type { NoteMeta, VaultIndex } from "./types";
import { backlinks, buildTagTree, buildTree, displayName, folderOf } from "./vaultTree";

function note(path: string, extra: Partial<NoteMeta> = {}): NoteMeta {
  return {
    path,
    name: displayName(path),
    mtimeMs: 0,
    size: 0,
    downloaded: true,
    scanned: true,
    aliases: [],
    tags: [],
    links: [],
    headings: [],
    ...extra,
  };
}

function link(target: string, resolved: string | null, line = 0) {
  return { raw: `[[${target}]]`, target, heading: null, block: null, alias: null, embed: false, line, resolved };
}

describe("buildTree", () => {
  const index: VaultIndex = {
    notes: [note("Zed.md"), note("Projects/Note 10.md"), note("Projects/Note 2.md"), note("alpha.md", { downloaded: false })],
    files: [{ path: "Projects/pic.png", mtimeMs: 0, size: 1, downloaded: true }],
    folders: ["Projects", "Projects/Sub", "Empty"],
  };
  const tree = buildTree(index);

  it("puts folders before files, each sorted by name", () => {
    expect(tree.map((n) => n.name)).toEqual(["Empty", "Projects", "alpha", "Zed"]);
    expect(tree.map((n) => n.kind)).toEqual(["folder", "folder", "note", "note"]);
  });

  it("sorts numbers as numbers", () => {
    const projects = tree[1];
    expect(projects.children.map((n) => n.name)).toEqual(["Sub", "Note 2", "Note 10", "pic.png"]);
    expect(projects.children[3].kind).toBe("file");
  });

  it("keeps an empty folder", () => {
    expect(tree[0]).toMatchObject({ path: "Empty", kind: "folder", children: [] });
  });

  it("marks a note that is not downloaded", () => {
    expect(tree[2].downloaded).toBe(false);
  });

  it("builds a folder the index did not list", () => {
    const t = buildTree({ notes: [note("a/b/c.md")], files: [], folders: [] });
    expect(t[0].path).toBe("a");
    expect(t[0].children[0].path).toBe("a/b");
    expect(t[0].children[0].children[0].path).toBe("a/b/c.md");
  });
});

describe("buildTagTree", () => {
  it("nests tags and rolls counts up", () => {
    const tree = buildTagTree([
      note("1.md", { tags: ["a/b", "z"] }),
      note("2.md", { tags: ["a/b"] }),
      note("3.md", { tags: ["a"] }),
    ]);
    expect(tree.map((t) => t.label)).toEqual(["a", "z"]);
    expect(tree[0]).toMatchObject({ tag: "a", count: 3 });
    expect(tree[0].children[0]).toMatchObject({ tag: "a/b", label: "b", count: 2 });
    expect(tree[1].count).toBe(1);
  });

  it("merges tags that differ only by case", () => {
    const tree = buildTagTree([note("1.md", { tags: ["Work"] }), note("2.md", { tags: ["work"] })]);
    expect(tree).toHaveLength(1);
    expect(tree[0].count).toBe(2);
  });
});

describe("backlinks", () => {
  const index: VaultIndex = {
    notes: [
      note("a.md", { links: [link("b", "b.md", 2), link("b", "b.md", 5), link("a", "a.md", 7)] }),
      note("b.md", { links: [link("b", "b.md", 0), link("nope", null, 1)] }),
      note("c.md", { links: [link("b", "b.md", 3), link("b", "b.md", 3)] }),
    ],
    files: [],
    folders: [],
  };

  it("lists one entry per linking line, without self-links", () => {
    expect(backlinks(index, "b.md")).toEqual([
      { from: "a.md", line: 2 },
      { from: "a.md", line: 5 },
      { from: "c.md", line: 3 },
    ]);
    expect(backlinks(index, "a.md")).toEqual([]);
  });
});

describe("names", () => {
  it("drops only the md extension", () => {
    expect(displayName("a/B.md")).toBe("B");
    expect(displayName("a/B.MD")).toBe("B");
    expect(displayName("a/p.png")).toBe("p.png");
    expect(displayName("v1.2 notes.md")).toBe("v1.2 notes");
  });
  it("gives the folder of a path", () => {
    expect(folderOf("a/b/c.md")).toBe("a/b");
    expect(folderOf("c.md")).toBe("");
  });
});
