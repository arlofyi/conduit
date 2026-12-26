import { describe, expect, it } from "vitest";
import { patchFor, readerSummary, scopeKind } from "./memorySettings";

describe("memory settings", () => {
  it("knows what a scope key is", () => {
    expect(scopeKind("global")).toBe("global");
    expect(scopeKind("profile:work")).toBe("profile");
    expect(scopeKind("project:p1")).toBe("project");
    expect(scopeKind("nonsense")).toBe(null);
  });

  it("says which projects may read a scope", () => {
    const names = { p1: "App", p2: "Site", p3: "Docs" };
    expect(readerSummary({ allProjects: true, projectIds: [] }, names)).toBe("Every project");
    expect(readerSummary({ allProjects: false, projectIds: [] }, names)).toBe("No project");
    expect(readerSummary({ allProjects: false, projectIds: ["p2", "p1"] }, names)).toBe("App and Site");
    expect(readerSummary({ allProjects: false, projectIds: ["p1", "p2", "p3", "gone"] }, names)).toBe("App, Docs, Site");
  });

  it("turns one change into a patch that names only that field", () => {
    expect(patchFor({ kind: "on", value: false })).toEqual({ on: false });
    expect(patchFor({ kind: "folder", path: "/x" })).toEqual({ vaultPath: "/x" });
    expect(patchFor({ kind: "folder", path: null })).toEqual({ clearVaultPath: true });
    expect(patchFor({ kind: "pages", value: true })).toEqual({ writePages: true });
    expect(patchFor({ kind: "autoAccept", value: true })).toEqual({ autoAccept: true });
    expect(patchFor({ kind: "reader", readers: { allProjects: false, projectIds: [] }, projectId: "p1", on: true })).toEqual({
      readers: { allProjects: false, projectIds: ["p1"] },
    });
    expect(patchFor({ kind: "reader", readers: { allProjects: false, projectIds: ["p1", "p2"] }, projectId: "p1", on: false })).toEqual({
      readers: { allProjects: false, projectIds: ["p2"] },
    });
  });
});

describe("reading ended sessions into proposals", () => {
  it("is one switch per project", () => {
    expect(patchFor({ kind: "consolidate", value: false })).toEqual({ consolidate: false });
    expect(patchFor({ kind: "consolidate", value: true })).toEqual({ consolidate: true });
  });
});

describe("reading dropped documents into proposals", () => {
  it("is one switch per scope", () => {
    expect(patchFor({ kind: "enrich", value: true })).toEqual({ enrich: true });
    expect(patchFor({ kind: "enrich", value: false })).toEqual({ enrich: false });
    expect(patchFor({ kind: "documents", value: true })).toEqual({ documents: true });
  });
});
