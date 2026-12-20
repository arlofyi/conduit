import { describe, expect, it } from "vitest";
import type { NoteMeta, ResolvedLink, VaultIndex } from "../types";
import { asOf, buildGraph, colourFor, compileGroups, replayTimes, type GraphFilters } from "./build";
import { fit, nodeAt, toScreen, toWorld, zoomAbout } from "./hit";
import { neighbourhood } from "./local";
import { matches, parseQuery } from "./query";
import { DEFAULT_SETTINGS, forceParams, fromObsidian, fromStored, labelAlpha, localFromStored } from "./settings";
import { Sim } from "./sim";

function link(target: string, resolved: string | null): ResolvedLink {
  return { raw: `[[${target}]]`, target, heading: null, block: null, alias: null, embed: false, line: 0, resolved };
}

function note(path: string, links: ResolvedLink[] = [], tags: string[] = [], createdMs = 0): NoteMeta {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return { path, name, mtimeMs: 0, createdMs, size: 0, downloaded: true, scanned: true, aliases: [], tags, links, headings: [], properties: {} };
}

const ALL: GraphFilters = { query: "", showTags: false, showAttachments: false, existingOnly: false, showOrphans: true };

// A -> B (twice), B -> A, A -> missing "Ghost", A -> pic.png, C tagged, D alone.
const index: VaultIndex = {
  notes: [
    note("A.md", [link("B", "B.md"), link("b", "B.md"), link("Ghost", null), link("pic.png", "img/pic.png"), link("", null)], ["work/q3"], 5),
    note("B.md", [link("A", "A.md"), link("ghost.md", null)]),
    note("Projects/C.md", [link("A", "A.md")], ["idea"]),
    note("D.md"),
  ],
  files: [{ path: "img/pic.png", mtimeMs: 0, size: 1, downloaded: true }],
  folders: ["Projects", "img"],
};

const ids = (g: { nodes: { id: string }[] }) => g.nodes.map((n) => n.id);
const pairs = (g: { nodes: { id: string }[]; edges: { source: number; target: number; both: boolean }[] }) =>
  g.edges.map((e) => `${g.nodes[e.source].id}${e.both ? "<>" : ">"}${g.nodes[e.target].id}`).sort();

describe("buildGraph", () => {
  it("makes one node per note and per missing note, and one edge per pair", () => {
    const g = buildGraph(index, ALL);
    expect(ids(g)).toEqual(["A.md", "B.md", "Projects/C.md", "D.md", "?ghost"]);
    expect(pairs(g)).toEqual(["A.md<>B.md", "A.md>?ghost", "B.md>?ghost", "Projects/C.md>A.md"]);
    expect(g.nodes[0].degree).toBe(3);
    expect(g.nodes[4]).toMatchObject({ kind: "unresolved", label: "Ghost", target: "Ghost" });
    expect(g.nodes[0].createdMs).toBe(5);
  });

  it("hides missing notes when only existing files are wanted", () => {
    expect(ids(buildGraph(index, { ...ALL, existingOnly: true }))).toEqual(["A.md", "B.md", "Projects/C.md", "D.md"]);
  });

  it("shows attachments and tags only when asked", () => {
    const g = buildGraph(index, { ...ALL, showAttachments: true, showTags: true });
    expect(ids(g)).toContain("img/pic.png");
    expect(ids(g)).toContain("#work/q3");
    expect(ids(g)).toContain("#idea");
    expect(pairs(g)).toContain("A.md>img/pic.png");
    expect(pairs(g)).toContain("Projects/C.md>#idea");
  });

  it("drops notes with no link when orphans are hidden, after the other filters", () => {
    expect(ids(buildGraph(index, { ...ALL, showOrphans: false }))).not.toContain("D.md");
    // C's only neighbour is A; a query that drops A leaves C alone, so C goes too.
    const g = buildGraph(index, { ...ALL, showOrphans: false, query: "-file:A.md" });
    expect(ids(g)).toEqual(["B.md", "?ghost"]);
  });

  it("filters by the query", () => {
    expect(ids(buildGraph(index, { ...ALL, query: "path:projects" }))).toEqual(["Projects/C.md"]);
    expect(ids(buildGraph(index, { ...ALL, query: "tag:work" }))).toEqual(["A.md"]);
    expect(ids(buildGraph(index, { ...ALL, query: "#idea" }))).toEqual(["Projects/C.md"]);
  });

  it("colours a node by the first group it matches", () => {
    const groups = compileGroups([
      { query: "tag:work", colour: "#ff0000" },
      { query: "path:a", colour: "#00ff00" },
      { query: "  ", colour: "#0000ff" },
    ]);
    const g = buildGraph(index, ALL);
    expect(colourFor(g.nodes[0], groups)).toBe("#ff0000");
    expect(colourFor(g.nodes[3], groups)).toBeNull();
  });
});

describe("replay", () => {
  it("shows the notes made by a moment and what they point at", () => {
    const g = buildGraph(index, { ...ALL, showAttachments: true });
    expect(replayTimes(g)).toEqual([0, 0, 0, 5]);
    // A (made at 5) is not there yet, so neither is the picture only A links to.
    expect(ids(asOf(g, 0))).toEqual(["B.md", "Projects/C.md", "D.md", "?ghost"]);
    expect(ids(asOf(g, 5))).toEqual(ids(g));
  });
});

describe("query", () => {
  const s = { path: "Work/Plan 2026.md", label: "Plan 2026", tags: ["work/q3"] };
  it("reads operators, phrases and exclusions", () => {
    expect(parseQuery('tag:#Work -path:"old stuff" file:plan  word')).toEqual([
      { field: "tag", value: "work", negate: false },
      { field: "path", value: "old stuff", negate: true },
      { field: "file", value: "plan", negate: false },
      { field: "word", value: "word", negate: false },
    ]);
  });
  it("matches every term", () => {
    expect(matches(parseQuery("tag:work file:plan"), s)).toBe(true);
    expect(matches(parseQuery("tag:wor"), s)).toBe(false);
    expect(matches(parseQuery('"plan 2026" -path:archive'), s)).toBe(true);
    expect(matches(parseQuery("-tag:work"), s)).toBe(false);
    expect(matches(parseQuery("file:work"), s)).toBe(false);
    expect(matches([], s)).toBe(true);
  });
});

describe("neighbourhood", () => {
  // A chain a -> b -> c -> d, plus b -> x and c -> x.
  const chain: VaultIndex = {
    notes: [
      note("a.md", [link("b", "b.md")]),
      note("b.md", [link("c", "c.md"), link("x", "x.md")]),
      note("c.md", [link("d", "d.md"), link("x", "x.md")]),
      note("d.md"),
      note("x.md"),
    ],
    files: [],
    folders: [],
  };
  const g = buildGraph(chain, ALL);
  const both = { depth: 1, incoming: true, outgoing: true, neighbourLinks: true };

  it("takes the notes within the depth", () => {
    expect(ids(neighbourhood(g, "b.md", both))).toEqual(["a.md", "b.md", "c.md", "x.md"]);
    expect(ids(neighbourhood(g, "a.md", { ...both, depth: 2 }))).toEqual(["a.md", "b.md", "c.md", "x.md"]);
    expect(ids(neighbourhood(g, "a.md", { ...both, depth: 9 }))).toHaveLength(5);
  });

  it("follows only the directions asked for", () => {
    expect(ids(neighbourhood(g, "b.md", { ...both, incoming: false }))).toEqual(["b.md", "c.md", "x.md"]);
    expect(ids(neighbourhood(g, "b.md", { ...both, outgoing: false }))).toEqual(["a.md", "b.md"]);
  });

  it("drops links between neighbours when asked", () => {
    expect(pairs(neighbourhood(g, "b.md", both))).toContain("c.md>x.md");
    const bare = neighbourhood(g, "b.md", { ...both, neighbourLinks: false });
    expect(pairs(bare)).toEqual(["a.md>b.md", "b.md>c.md", "b.md>x.md"]);
    expect(bare.nodes.find((n) => n.id === "x.md")?.degree).toBe(1);
  });

  it("is empty for a note that is not in the graph", () => {
    expect(neighbourhood(g, "nope.md", both).nodes).toEqual([]);
  });
});

describe("settings", () => {
  it("reads Obsidian's graph.json", () => {
    const s = fromObsidian({
      search: "tag:x",
      showTags: true,
      hideUnresolved: true,
      showOrphans: false,
      showArrow: true,
      colorGroups: [{ query: "path:a", color: { a: 1, rgb: 255 } }, { query: 5 }, { query: "x", color: { rgb: -1 } }],
      textFadeMultiplier: -1.5,
      nodeSizeMultiplier: 99,
      linkDistance: 100,
      repelStrength: "lots",
    });
    expect(s).toMatchObject({ query: "tag:x", showTags: true, existingOnly: true, showOrphans: false, arrows: true });
    expect(s.groups).toEqual([{ query: "path:a", colour: "#0000ff" }]);
    expect(s.textFade).toBe(-1.5);
    expect(s.nodeSize).toBe(5);
    expect(s.linkDistance).toBe(100);
    expect(s.repelForce).toBe(DEFAULT_SETTINGS.repelForce);
  });

  it("gives the defaults for anything that is not a settings object", () => {
    for (const bad of [null, undefined, [], "x", 3]) expect(fromObsidian(bad)).toEqual(DEFAULT_SETTINGS);
  });

  it("lets what Conduit stored win, field by field", () => {
    const base = fromObsidian({ showTags: true, linkDistance: 100 });
    const s = fromStored({ showTags: false, linkDistance: "far", groups: [{ query: "a", colour: "#ABCDEF" }] }, base);
    expect(s.showTags).toBe(false);
    expect(s.linkDistance).toBe(100);
    expect(s.groups).toEqual([{ query: "a", colour: "#abcdef" }]);
    expect(fromStored(null, base)).toBe(base);
  });

  it("clamps the local graph's depth", () => {
    expect(localFromStored({ depth: 12, incoming: false }).depth).toBe(5);
    expect(localFromStored({ depth: 12, incoming: false }).incoming).toBe(false);
    expect(localFromStored("x").depth).toBe(1);
  });

  it("turns sliders into forces in the right direction", () => {
    const weak = forceParams({ ...DEFAULT_SETTINGS, repelForce: 1, linkDistance: 30, centreForce: 0 });
    const strong = forceParams({ ...DEFAULT_SETTINGS, repelForce: 20, linkDistance: 500, centreForce: 1 });
    expect(strong.charge).toBeLessThan(weak.charge);
    expect(strong.distance).toBeGreaterThan(weak.distance);
    expect(weak.centre).toBe(0);
    expect(labelAlpha(0.2, 0)).toBe(0);
    expect(labelAlpha(3, 0)).toBe(1);
    expect(labelAlpha(0.8, 2)).toBeGreaterThan(labelAlpha(0.8, 0));
  });
});

describe("hit", () => {
  it("turns screen into world and back", () => {
    const v = { x: 40, y: -10, k: 2.5 };
    const [wx, wy] = toWorld(v, 120, 300);
    const [sx, sy] = toScreen(v, wx, wy);
    expect(sx).toBeCloseTo(120);
    expect(sy).toBeCloseTo(300);
  });

  it("zooms about the pointer, within limits", () => {
    const v = { x: 40, y: -10, k: 1 };
    const before = toWorld(v, 200, 150);
    const z = zoomAbout(v, 200, 150, 1.7);
    const after = toWorld(z, 200, 150);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
    expect(zoomAbout(v, 0, 0, 1e9).k).toBe(8);
    expect(zoomAbout(v, 0, 0, 1e-9).k).toBe(0.05);
  });

  it("finds the nearest node under a point and nothing outside one", () => {
    const pos = new Float32Array([0, 0, 6, 0, 100, 100]);
    const r = () => 5;
    expect(nodeAt(pos, r, 4, 0, 0)).toBe(1);
    expect(nodeAt(pos, r, 1, 0, 0)).toBe(0);
    expect(nodeAt(pos, r, 50, 50, 2)).toBe(-1);
    expect(nodeAt(pos, r, 107, 100, 2)).toBe(2);
  });

  it("fits every node in the canvas", () => {
    const pos = new Float32Array([-500, -100, 500, 100]);
    const v = fit(pos, 800, 600);
    const [x0] = toScreen(v, -500, 0);
    const [x1] = toScreen(v, 500, 0);
    expect(x0).toBeGreaterThan(0);
    expect(x1).toBeLessThan(800);
    expect(fit(new Float32Array(), 800, 600)).toEqual({ x: 400, y: 300, k: 1 });
  });
});

describe("Sim", () => {
  const params = forceParams(DEFAULT_SETTINGS);
  const at = (sim: Sim, i: number) => Array.from(sim.positions().slice(i * 2, i * 2 + 2));

  it("settles a small graph", () => {
    const sim = new Sim();
    sim.set({ ids: ["a", "b", "c"], links: [0, 1, 1, 2] }, params);
    expect(sim.idle).toBe(false);
    sim.tick(2000);
    expect(sim.idle).toBe(true);
    const p = sim.positions();
    expect(p).toHaveLength(6);
    expect(Array.from(p).every(Number.isFinite)).toBe(true);
    // Linked notes end nearer each other than the two ends of the chain.
    const d = (i: number, j: number) => Math.hypot(p[i * 2] - p[j * 2], p[i * 2 + 1] - p[j * 2 + 1]);
    expect(d(0, 1)).toBeLessThan(d(0, 2));
  });

  it("keeps placed notes where they are when the graph changes", () => {
    const sim = new Sim();
    sim.set({ ids: ["a", "b", "c"], links: [0, 1, 1, 2] }, params);
    sim.tick(2000);
    const a = at(sim, 0);
    const c = at(sim, 2);
    // b is removed, n arrives linked to c, and the order changes.
    sim.set({ ids: ["n", "c", "a"], links: [0, 1] }, params);
    expect(sim.size).toBe(3);
    expect(at(sim, 2)).toEqual(a);
    expect(at(sim, 1)).toEqual(c);
    const n = at(sim, 0);
    expect(Math.hypot(n[0] - c[0], n[1] - c[1])).toBeLessThan(25);
    expect(sim.idle).toBe(false);
  });

  it("does not warm up when nothing new arrived", () => {
    const sim = new Sim();
    sim.set({ ids: ["a", "b"], links: [0, 1] }, params);
    sim.tick(2000);
    sim.set({ ids: ["a", "b"], links: [0, 1] }, params);
    expect(sim.idle).toBe(true);
  });

  it("holds a pinned note still", () => {
    const sim = new Sim();
    sim.set({ ids: ["a", "b"], links: [0, 1] }, params);
    sim.pin(0, 300, -40);
    sim.tick(50);
    expect(at(sim, 0)).toEqual([300, -40]);
    sim.release(0);
    sim.reheat();
    sim.tick(50);
    expect(at(sim, 0)).not.toEqual([300, -40]);
  });
});
