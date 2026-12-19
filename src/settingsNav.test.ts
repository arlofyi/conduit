import { describe, expect, it } from "vitest";
import {
  FIRST_SETTINGS_TAB,
  SECTIONS,
  groupSections,
  matchSections,
  paletteSettingsRows,
  sectionLabel,
  withPluginSections,
} from "./settingsNav";

const ids = (typed: string) => matchSections(typed).map((s) => s.id);

describe("settings nav", () => {
  it("has one section per id", () => {
    expect(new Set(SECTIONS.map((s) => s.id)).size).toBe(SECTIONS.length);
  });

  it("returns every section for an empty search", () => {
    expect(matchSections("")).toBe(SECTIONS);
    expect(matchSections("   ")).toBe(SECTIONS);
  });

  it("finds a section by what its page holds", () => {
    expect(ids("tmux")).toEqual(["general"]);
    expect(ids("telemetry")).toEqual(["privacy"]);
    expect(ids("ssh")).toEqual(["machines"]);
  });

  it("finds Memory by what it holds", () => {
    expect(ids("promotion")).toContain("memory");
    expect(ids("auto accept")).toContain("memory");
  });

  it("needs every typed word, in any order and case", () => {
    // Both pages hold an OpenRouter preset and an API key field.
    expect(ids("KEY openrouter")).toEqual(["localmodels", "endpoints"]);
    expect(ids("POOL openrouter")).toEqual(["endpoints"]);
    expect(ids("openrouter zebra")).toEqual([]);
  });

  it("puts a label match above a keyword match", () => {
    expect(ids("agents")[0]).toBe("agents");
    expect(ids("model")[0]).toBe("localmodels");
  });

  it("matches a heading", () => {
    expect(ids("devices")).toEqual(["mobile", "machines"]);
  });

  it("groups neighbours under one heading and keeps the order", () => {
    const groups = groupSections(SECTIONS);
    expect(groups.map((g) => g.title)).toEqual([
      null,
      "Coding agents",
      "Accounts",
      "Editor",
      "Privacy & security",
      "Extensions",
      "Devices",
      null,
    ]);
    expect(groups.flatMap((g) => g.items)).toEqual([...SECTIONS]);
  });

  it("names a section, and falls back for an unknown id", () => {
    expect(sectionLabel("mcp")).toBe("MCP servers");
    expect(sectionLabel("nope" as never)).toBe("Settings");
  });

  it("plugin pages sit in Extensions, right after Plugins, and the group order is unchanged", () => {
    const out = withPluginSections([{ id: "a:g", label: "Linear", keywords: "issues" }]);
    const i = out.findIndex((s) => s.id === "plugins");
    expect(out[i + 1]).toMatchObject({ id: "plugin:a:g", label: "Linear", group: "Extensions", keywords: "issues" });
    expect(groupSections(out).map((g) => g.title)).toEqual(groupSections(SECTIONS).map((g) => g.title));
  });

  it("search finds a plugin page by keyword", () => {
    const out = withPluginSections([{ id: "a:g", label: "Linear", keywords: "issues" }]);
    expect(matchSections("issues", out).map((s) => s.id)).toContain("plugin:a:g");
  });

  it("no pages means the list is SECTIONS", () => {
    expect(withPluginSections([])).toEqual([...SECTIONS]);
  });

  it("an empty label falls back to the registry id", () => {
    expect(withPluginSections([{ id: "a:g", label: " ", keywords: "" }]).find((s) => s.id === "plugin:a:g")?.label).toBe("a:g");
  });
});

describe("words that are on the pages", () => {
  it("finds the short prompt, and no font control that is not there", () => {
    expect(ids("prompt")).toContain("terminal");
    expect(ids("zsh")).toEqual(["terminal"]);
    expect(ids("font")).toEqual([]);
  });

  it("finds launch and sudo under Sessions", () => {
    expect(ids("launch")).toContain("sessions");
    expect(ids("sudo")).toEqual(["sessions"]);
  });

  it("finds the welcome and the markdown preview under General", () => {
    expect(ids("welcome")).toEqual(["general"]);
    expect(ids("first steps")).toEqual(["general"]);
    expect(ids("markdown preview")).toEqual(["general"]);
  });
});

describe("the palette's Settings rows", () => {
  it("are every section, in nav order", () => {
    const rows = paletteSettingsRows();
    expect(rows.map((r) => r.tab)).toEqual(SECTIONS.map((s) => s.id));
    expect(rows.find((r) => r.tab === "machines")?.label).toBe("Settings: Machines");
  });

  it("opens on the first page in the nav", () => {
    expect(FIRST_SETTINGS_TAB).toBe(SECTIONS[0].id);
  });
});
