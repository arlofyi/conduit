import { describe, expect, it } from "vitest";
import {
  arrangeSidebar,
  openReposStart,
  parseQuietOpen,
  productsToShow,
  projectStatus,
  quietSessionIds,
  type ArrangeProject,
  type LiveStatuses,
} from "./sidebarArrange";

/** A project whose sessions are named `<project id>-<n>`; `!` marks a stopped one. */
function p(id: string, ...sessions: string[]): ArrangeProject {
  return {
    id,
    sessions: sessions.map((s) =>
      s.endsWith("!") ? { id: s.slice(0, -1), stopped: true } : { id: s },
    ),
  };
}
const live = (m: Record<string, string>): LiveStatuses =>
  Object.fromEntries(Object.entries(m).map(([k, status]) => [k, { status }]));

describe("projectStatus", () => {
  it("rollup takes the most pressing session", () => {
    expect(projectStatus(p("a", "s1", "s2"), live({ s1: "running", s2: "needsInput" }))).toBe(
      "needs_you",
    );
    expect(projectStatus(p("a", "s1", "s2"), live({ s1: "running", s2: "done" }))).toBe("done");
    expect(projectStatus(p("a", "s1"), live({ s1: "running" }))).toBe("working");
    expect(projectStatus(p("a", "s1"), live({ s1: "idle" }))).toBe("idle");
  });

  it("a stopped session is idle even with a stale live entry", () => {
    expect(projectStatus(p("a", "s!"), live({ s: "running" }))).toBe("idle");
  });
});

describe("arrangeSidebar", () => {
  const ids = (xs: ReturnType<typeof arrangeSidebar>["entries"]) =>
    xs.map((x) => (x.kind === "project" ? x.project.id : `[${x.product.id}]`));

  it("keeps the user's order whatever each project is doing", () => {
    const projects = [
      p("w1", "a"),
      p("idleStarted", "b"),
      p("n1", "c"),
      p("d1", "d"),
      p("w2", "e"),
      p("n2", "f"),
    ];
    const l = live({ a: "running", b: "idle", c: "needsInput", d: "done", e: "running", f: "needsInput" });
    const { entries, quiet } = arrangeSidebar(projects, l, null);
    expect(ids(entries)).toEqual(["w1", "idleStarted", "n1", "d1", "w2", "n2"]);
    expect(quiet).toEqual([]);
  });

  it("a project with only stopped or never-started sessions is quiet", () => {
    const projects = [p("a", "s1!", "s2")];
    const { entries, quiet } = arrangeSidebar(projects, live({ s1: "running" }), null);
    expect(entries).toEqual([]);
    expect(quiet.map((q) => q.id)).toEqual(["a"]);
  });

  it("the selected project is never quiet", () => {
    const { entries, quiet } = arrangeSidebar([p("a", "s1!")], {}, "a");
    expect(entries).toEqual([{ kind: "project", project: p("a", "s1!"), status: "idle" }]);
    expect(quiet).toEqual([]);
  });

  it("a started idle session keeps its project, as idle", () => {
    const { entries } = arrangeSidebar([p("a", "s")], live({ s: "idle" }), null);
    expect(ids(entries)).toEqual(["a"]);
    expect(entries[0].status).toBe("idle");
  });

  it("a project with no sessions is quiet", () => {
    expect(arrangeSidebar([p("a")], {}, null).quiet.map((q) => q.id)).toEqual(["a"]);
  });

  it("every project appears exactly once", () => {
    const projects = [
      p("1", "a"), p("2"), p("3", "c!"), p("4", "d"), p("5", "e"), p("6", "f"), p("7"), p("8", "h"),
    ];
    const l = live({ a: "running", c: "running", d: "needsInput", e: "idle", f: "done" });
    const { entries, quiet } = arrangeSidebar(projects, l, "7");
    const all = [...ids(entries), ...quiet.map((q) => q.id)];
    expect([...all].sort()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(new Set(all).size).toBe(8);
  });

  it("does not reorder its input", () => {
    const projects = [p("w", "a"), p("n", "b")];
    arrangeSidebar(projects, live({ a: "running", b: "needsInput" }), null);
    expect(projects.map((x) => x.id)).toEqual(["w", "n"]);
  });
});

describe("arrangeSidebar with products", () => {
  /** A project under product `product`. */
  const m = (product: string, id: string, ...sessions: string[]): ArrangeProject => ({
    ...p(id, ...sessions),
    productId: product,
  });
  const arlo = { id: "arlo" };
  const fc = { id: "fc" };
  const top = (xs: ReturnType<typeof arrangeSidebar>["entries"]) =>
    xs.map((e) => (e.kind === "product" ? `[${e.product.id}]` : e.project.id));

  it("groups members under their product and takes the most pressing status", () => {
    const projects = [m("arlo", "a1", "s1"), p("loose", "s2"), m("arlo", "a2", "s3")];
    const l = live({ s1: "running", s2: "idle", s3: "needsInput" });
    const { entries, quiet } = arrangeSidebar(projects, l, null, [arlo]);
    expect(top(entries)).toEqual(["[arlo]", "loose"]);
    const product = entries[0];
    if (product.kind !== "product") throw new Error("expected a product");
    expect(product.status).toBe("needs_you");
    expect(product.repos.map((r) => [r.project.id, r.status])).toEqual([
      ["a1", "working"],
      ["a2", "needs_you"],
    ]);
    expect(product.quietRepos).toEqual([]);
    expect(quiet).toEqual([]);
  });

  it("a project whose product is not known is loose", () => {
    const { entries } = arrangeSidebar([m("gone", "x", "s")], live({ s: "running" }), null, [arlo]);
    expect(top(entries)).toEqual(["[arlo]", "x"]);
  });

  it("folds a product's idle members into its quiet repos, never the top-level quiet", () => {
    const projects = [m("arlo", "busy", "s1"), m("arlo", "dead"), m("arlo", "stopped", "s2!")];
    const { entries, quiet } = arrangeSidebar(projects, live({ s1: "running" }), null, [arlo]);
    const product = entries[0];
    if (product.kind !== "product") throw new Error("expected a product");
    expect(product.repos.map((r) => r.project.id)).toEqual(["busy"]);
    expect(product.quietRepos.map((r) => r.id)).toEqual(["dead", "stopped"]);
    expect(quiet).toEqual([]);
  });

  it("a product with only quiet repos, or none, is still an entry", () => {
    const { entries, quiet } = arrangeSidebar([m("arlo", "dead"), p("lonely")], {}, null, [arlo, fc]);
    expect(top(entries)).toEqual(["[arlo]", "[fc]"]);
    expect(entries.map((e) => e.status)).toEqual(["idle", "idle"]);
    expect(quiet.map((q) => q.id)).toEqual(["lonely"]);
  });

  it("the selected member is listed, not folded", () => {
    const { entries } = arrangeSidebar([m("arlo", "dead")], {}, "dead", [arlo]);
    const product = entries[0];
    if (product.kind !== "product") throw new Error("expected a product");
    expect(product.repos.map((r) => r.project.id)).toEqual(["dead"]);
  });

  it("products first, then loose repos, each by the user's order", () => {
    const projects = [
      p("l1", "a"), // idle, started
      m("fc", "f1", "b"), // working
      p("l2", "c"), // working
      m("arlo", "a1", "d"), // idle, started
      m("fc", "f2", "e"), // idle
      p("l3", "f"), // needs you
    ];
    const l = live({ a: "idle", b: "running", c: "running", d: "idle", e: "idle", f: "needsInput" });
    // An empty product goes last.
    const empty = { id: "empty" };
    const { entries } = arrangeSidebar(projects, l, null, [empty, arlo, fc]);
    expect(top(entries)).toEqual(["[fc]", "[arlo]", "[empty]", "l1", "l2", "l3"]);
    expect(openReposStart(entries)).toBe(3);
  });

  it("a busy loose repo never moves up among the products", () => {
    const projects = [p("busy", "s1"), m("arlo", "a1", "s2"), p("calm", "s3")];
    const { entries } = arrangeSidebar(projects, live({ s1: "needsInput", s2: "idle", s3: "idle" }), null, [arlo]);
    expect(top(entries)).toEqual(["[arlo]", "busy", "calm"]);
  });

  it("no line when there are no products, or no loose repos", () => {
    const l = live({ a: "idle", b: "running" });
    expect(openReposStart(arrangeSidebar([p("o", "a"), p("busy", "b")], l, null).entries)).toBe(-1);
    expect(openReposStart(arrangeSidebar([m("arlo", "x", "b")], l, null, [arlo]).entries)).toBe(-1);
  });

  it("a status change never moves a row", () => {
    const projects = [p("a", "s1"), m("arlo", "a1", "s2"), p("b", "s3")];
    const before = arrangeSidebar(projects, live({ s1: "running", s2: "running", s3: "running" }), null, [arlo]);
    const after = arrangeSidebar(projects, live({ s1: "done", s2: "needsInput", s3: "running" }), null, [arlo]);
    expect(top(after.entries)).toEqual(top(before.entries));
  });

  it("every project appears exactly once across entries, repos, quiet repos and quiet", () => {
    const projects = [m("arlo", "1", "a"), m("arlo", "2"), p("3", "c"), p("4"), m("gone", "5")];
    const { entries, quiet } = arrangeSidebar(projects, live({ a: "running", c: "done" }), null, [arlo]);
    const all = [
      ...entries.flatMap((e) =>
        e.kind === "product"
          ? [...e.repos.map((r) => r.project.id), ...e.quietRepos.map((r) => r.id)]
          : [e.project.id],
      ),
      ...quiet.map((q) => q.id),
    ];
    expect([...all].sort()).toEqual(["1", "2", "3", "4", "5"]);
  });
});

describe("productsToShow", () => {
  const products = [
    { id: "here", profileId: "work" },
    { id: "elsewhere", profileId: "work" },
    { id: "emptyMine", profileId: "work" },
    { id: "emptyOther", profileId: "home" },
  ];
  const all = [{ productId: "here" }, { productId: "elsewhere" }, {}];
  const visible = [{ productId: "here" }, {}];
  const inWork = (profileId: string | null | undefined) => profileId === "work";

  it("shows a product with a visible member, and an empty one made in this profile", () => {
    expect(productsToShow(products, all, visible, inWork).map((x) => x.id)).toEqual([
      "here",
      "emptyMine",
    ]);
  });
});

describe("parseQuietOpen", () => {
  it("is open only for the exact stored flag", () => {
    expect(parseQuietOpen("1")).toBe(true);
    for (const raw of [null, "", "true", "{", "0"]) expect(parseQuietOpen(raw)).toBe(false);
  });
});

describe("quietSessionIds", () => {
  const sessions = p("a", "s1", "s2!", "s3", "s4", "s5!").sessions;

  it("folds stopped and never-started sessions, keeps any started this run", () => {
    expect(quietSessionIds(sessions, live({ s3: "idle", s4: "running" }), null)).toEqual([
      "s1",
      "s2",
      "s5",
    ]);
  });

  it("a stopped session with a stale live entry is still quiet", () => {
    expect(quietSessionIds(sessions, live({ s2: "running" }), null)).toContain("s2");
  });

  it("never folds the session the user is looking at", () => {
    expect(quietSessionIds(sessions, {}, "s2")).toEqual(["s1", "s3", "s4", "s5"]);
  });
});
