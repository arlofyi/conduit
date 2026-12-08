import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "./extensions/points";
import { DEFAULT_THEME_ID, THEMES, composeTheme, resolveActiveTheme, themeById } from "./themes";

const entry = (over: Partial<ThemeEntry> = {}): ThemeEntry => ({
  id: "a:t",
  pluginId: "a",
  label: "Mine",
  appearance: "dark",
  base: "warm-near-black",
  cssVars: { "--accent": "#ff0000", "--not-a-theme-var": "1" },
  ...over,
});

describe("plugin themes", () => {
  it("composes over the base and drops unknown variables", () => {
    const t = composeTheme(entry());
    expect(t.cssVars["--accent"]).toBe("#ff0000");
    expect("--not-a-theme-var" in t.cssVars).toBe(false);
    expect(Object.keys(t.cssVars).sort()).toEqual(Object.keys(THEMES["warm-near-black"].cssVars).sort());
    expect(t.label).toBe("Mine");
  });
  it("an unknown base uses the default theme", () => {
    expect(Object.keys(composeTheme(entry({ base: "nope" })).cssVars).sort()).toEqual(
      Object.keys(THEMES[DEFAULT_THEME_ID].cssVars).sort(),
    );
  });
  it("a stored plugin theme resolves to the default until it is registered", () => {
    expect(resolveActiveTheme("plugin:a:t", true, []).id).toBe(DEFAULT_THEME_ID);
    expect(resolveActiveTheme("plugin:a:t", true, [entry()]).id).toBe("plugin:a:t");
    expect(resolveActiveTheme("plugin:a:t", true, [entry()]).theme.cssVars["--accent"]).toBe("#ff0000");
  });
  it("built-in prefs and auto are unchanged", () => {
    expect(resolveActiveTheme("warm-light", true, []).id).toBe("warm-light");
    expect(["warm-near-black", "warm-dim", "warm-light"]).toContain(resolveActiveTheme("auto", true, []).id);
  });
  it("themeById answers null for nonsense", () => {
    expect(themeById("plugin:zz", [])).toBeNull();
  });

  // Beyond the brief: the parts the rulings pin.
  it("auto resolves exactly as resolveThemeId does", () => {
    expect(resolveActiveTheme("auto", true, []).id).toBe("warm-near-black");
    expect(resolveActiveTheme("auto", false, []).id).toBe("warm-light");
  });
  it("an unrecognised pref falls back to the default, as an invalid stored value did", () => {
    expect(resolveActiveTheme("garbage", false, []).id).toBe(DEFAULT_THEME_ID);
  });
  it("a composed theme keeps its base id and the base's terminal, prism and lanes", () => {
    const t = composeTheme(entry({ base: "warm-light", appearance: "light" }));
    expect(t.id).toBe("plugin:a:t");
    expect(t.base).toBe("warm-light");
    expect(t.gitLanes).toBe(THEMES["warm-light"].gitLanes);
    expect(t.prism).toBe(THEMES["warm-light"].prism);
    expect(t.appearance).toBe("light");
  });
  it("an overridden terminal background and foreground reach the terminal theme", () => {
    const t = composeTheme(entry({ cssVars: { "--term-bg": "#000001", "--term-fg": "#fffffe" } }));
    expect(t.terminal.background).toBe("#000001");
    expect(t.terminal.foreground).toBe("#fffffe");
    expect(THEMES["warm-near-black"].terminal.background).not.toBe("#000001");
  });
  it("themeById answers built-ins and registered plugin themes", () => {
    expect(themeById("warm-dim", [])).toBe(THEMES["warm-dim"]);
    expect(themeById("plugin:a:t", [entry()])?.label).toBe("Mine");
    expect(themeById("auto", [])).toBeNull();
  });
});
