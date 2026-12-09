import { describe, expect, it } from "vitest";
import {
  chatAgentOf,
  chipLabel,
  effortChoices,
  emptyScope,
  mcpRows,
  modelChoices,
  offersMcps,
  projectsInScope,
  scopeIsEverything,
  scopeLabel,
  toggleMcp,
  toggleScopeProfile,
  toggleScopeProject,
  type ChatOptionLists,
} from "./rootChatOptions";

const lists: ChatOptionLists = {
  agents: [
    { id: "claude", label: "Claude", models: [{ id: "opus", label: "Opus" }], efforts: ["low", "high"] },
    { id: "antigravity", label: "Antigravity", models: [], efforts: ["low"] },
  ],
  mcps: [{ name: "github" }, { name: "linear" }],
};

describe("the room's agent", () => {
  it("is Claude for anything but antigravity, as Rust reads it", () => {
    expect(chatAgentOf({})).toBe("claude");
    expect(chatAgentOf({ agent: "codex" })).toBe("claude");
    expect(chatAgentOf({ agent: "antigravity" })).toBe("antigravity");
  });

  it("is what the composer chip says", () => {
    expect(chipLabel({})).toBe("read-only · claude");
    expect(chipLabel({ agent: "antigravity" })).toBe("read-only · antigravity");
    expect(chipLabel({ model: "opus", research: true })).toBe("read-only · claude · opus · deep research");
  });
});

describe("model and effort rows", () => {
  it("start with the default and list what Rust sent", () => {
    expect(modelChoices(lists, "claude", null).map((r) => r.value)).toEqual(["", "opus"]);
    expect(effortChoices(lists, "claude", "").map((r) => r.value)).toEqual(["", "low", "high"]);
  });

  it("keep a value that is set but not listed", () => {
    expect(modelChoices(lists, "claude", "claude-opus-4-9").at(-1)).toEqual({
      value: "claude-opus-4-9",
      label: "claude-opus-4-9",
    });
    expect(effortChoices(lists, "antigravity", "max").map((r) => r.value)).toEqual(["", "low", "max"]);
  });

  it("offer the default alone before the lists arrive", () => {
    expect(modelChoices(null, "antigravity", undefined)).toEqual([
      { value: "", label: "Antigravity's default" },
    ]);
  });
});

describe("MCP servers", () => {
  it("are a Claude room's only", () => {
    expect(offersMcps("claude")).toBe(true);
    expect(offersMcps("antigravity")).toBe(false);
  });

  it("show a chosen server the profile no longer lists, so it can be dropped", () => {
    expect(mcpRows(lists, ["linear", "gone"])).toEqual([
      { name: "github", on: false, known: true },
      { name: "linear", on: true, known: true },
      { name: "gone", on: true, known: false },
    ]);
  });

  it("never send a name the profile lacks", () => {
    expect(toggleMcp(lists, ["gone"], "github")).toEqual(["github"]);
    expect(toggleMcp(lists, ["github", "linear"], "github")).toEqual(["linear"]);
    expect(toggleMcp(lists, ["gone"], "gone")).toEqual([]);
  });
});

describe("scope", () => {
  const projects = [
    { id: "a", profileId: null },
    { id: "b", profileId: "work" },
    { id: "c", profileId: "deleted" },
  ];
  const known = new Set(["work"]);

  it("is everything when absent or all profiles", () => {
    expect(scopeIsEverything(null)).toBe(true);
    expect(scopeIsEverything({ allProfiles: true, profiles: [], projects: [] })).toBe(true);
    expect(scopeIsEverything(emptyScope())).toBe(false);
    expect(projectsInScope(undefined, projects, known)).toBe(3);
  });

  it("counts a project by its profile or by itself, a lost profile as Default", () => {
    expect(projectsInScope(emptyScope(), projects, known)).toBe(0);
    expect(projectsInScope(toggleScopeProfile(emptyScope(), null), projects, known)).toBe(2);
    expect(projectsInScope(toggleScopeProfile(emptyScope(), "work"), projects, known)).toBe(1);
    expect(projectsInScope(toggleScopeProject(emptyScope(), "b"), projects, known)).toBe(1);
  });

  it("toggles on and off", () => {
    const one = toggleScopeProject(emptyScope(), "a");
    expect(one.projects).toEqual(["a"]);
    expect(toggleScopeProject(one, "a").projects).toEqual([]);
    expect(toggleScopeProfile(toggleScopeProfile(emptyScope(), null), null).profiles).toEqual([]);
  });

  it("says what it covers", () => {
    expect(scopeLabel(null, 3)).toBe("every project");
    expect(scopeLabel(emptyScope(), 0)).toBe("no projects");
    expect(scopeLabel(emptyScope(), 1)).toBe("1 project");
    expect(scopeLabel(emptyScope(), 4)).toBe("4 projects");
  });
});
