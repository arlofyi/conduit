import type { Terminal as Xterm, ITheme } from "@xterm/xterm";
import type { CSSProperties } from "react";
import type { ThemeEntry } from "./extensions/points";

export type ThemeId = "warm-near-black" | "warm-dim" | "warm-light";
/** A theme a plugin registered: `plugin:<registry id>` (the registry id is `<pluginId>:<localId>`). */
export type PluginThemeId = `plugin:${string}`;
export type AnyThemeId = ThemeId | PluginThemeId;
export type ThemePref = ThemeId | "auto" | PluginThemeId;

export interface Theme {
  id: AnyThemeId;
  /** The built-in theme a plugin theme was composed over. Absent on a built-in (its own id). */
  base?: ThemeId;
  label: string;
  appearance: "dark" | "light";
  /** CSS custom properties written onto :root. Keys include the leading "--". */
  cssVars: Record<string, string>;
  /** xterm.js theme object. */
  terminal: ITheme;
  /** react-syntax-highlighter Prism stylesheet. */
  prism: Record<string, CSSProperties>;
  /** Git-graph lane colors, in order. */
  gitLanes: string[];
}

// ---- Prism builder: palette -> full Prism stylesheet (matches FileViewer's map) ----
interface SynPalette {
  base: string; comment: string; punct: string; prop: string;
  tag: string; num: string; str: string; builtin: string; keyword: string;
}
function makePrism(p: SynPalette): Record<string, CSSProperties> {
  return {
    'code[class*="language-"]': {
      color: p.base, background: "none",
      fontFamily: '"SF Mono", SFMono-Regular, Menlo, monospace',
      fontSize: "12px", lineHeight: "1.5", whiteSpace: "pre", tabSize: 4,
    },
    'pre[class*="language-"]': { color: p.base, background: "none", margin: 0 },
    comment: { color: p.comment, fontStyle: "italic" },
    prolog: { color: p.comment },
    doctype: { color: p.comment },
    cdata: { color: p.comment },
    punctuation: { color: p.punct },
    property: { color: p.prop },
    tag: { color: p.tag },
    boolean: { color: p.num },
    number: { color: p.num },
    constant: { color: p.num },
    symbol: { color: p.num },
    deleted: { color: p.tag },
    selector: { color: p.str },
    "attr-name": { color: p.num },
    string: { color: p.str },
    char: { color: p.str },
    builtin: { color: p.builtin },
    inserted: { color: p.str },
    operator: { color: p.punct },
    entity: { color: p.builtin },
    url: { color: p.builtin },
    variable: { color: p.base },
    atrule: { color: p.keyword },
    "attr-value": { color: p.str },
    keyword: { color: p.keyword },
    function: { color: p.prop },
    "class-name": { color: p.builtin },
    regex: { color: p.num },
    important: { color: p.tag, fontWeight: "bold" },
  };
}

export const THEMES: Record<ThemeId, Theme> = {
  "warm-near-black": {
    id: "warm-near-black",
    label: "Warm Near-Black",
    appearance: "dark",
    cssVars: {
      "--accent": "#ce8a6e",
      "--sidebar-bg": "#1b1917",
      "--selection-bg": "#272523",
      "--panel-bg": "#151110",
      "--text-bright": "#ece8e4",
      "--text-mid": "#968d86",
      "--text-dim": "#5e574f",
      "--border": "#2a2522",
      "--green": "#88b07c",
      "--red": "#c97a72",
      "--amber": "#c2a063",
      "--pill-needs-bg": "#2a1c13",
      "--pill-needs-text": "#e0a580",
      "--chip-bg": "#241a13",
      "--chip-text": "#c99b86",
      "--term-bg": "#151110",
      "--term-fg": "#d2ccc4",
      "--hover": "rgba(255,255,255,0.03)",
      "--tag-chip-bg": "#20271a",
      "--tag-chip-text": "#88b07c",
    },
    terminal: {
      background: "#151110", foreground: "#d2ccc4", cursor: "#ce8a6e",
      cursorAccent: "#151110", selectionBackground: "#33302c",
      black: "#15161e", red: "#c97a72", green: "#88b07c", yellow: "#c2a063",
      blue: "#ce8a6e", magenta: "#b98ba6", cyan: "#7fa6a0", white: "#a9a199",
      brightBlack: "#4a4540", brightRed: "#c97a72", brightGreen: "#88b07c",
      brightYellow: "#c2a063", brightBlue: "#ce8a6e", brightMagenta: "#b98ba6",
      brightCyan: "#7fa6a0", brightWhite: "#d2ccc4",
    },
    prism: makePrism({
      base: "#d2ccc4", comment: "#5e574f", punct: "#968d86", prop: "#ce8a6e",
      tag: "#c97a72", num: "#c2a063", str: "#88b07c", builtin: "#7fa6a0", keyword: "#b98ba6",
    }),
    gitLanes: ["#ce8a6e", "#88b07c", "#c2a063", "#b98ba6", "#7fa6a0", "#c97a72", "#9c8bd0", "#d2ccc4"],
  },

  "warm-dim": {
    id: "warm-dim",
    label: "Warm Dim",
    appearance: "dark",
    cssVars: {
      "--accent": "#d2906f",
      "--sidebar-bg": "#2a2420",
      "--selection-bg": "#383029",
      "--panel-bg": "#211d1a",
      "--text-bright": "#ece6df",
      "--text-mid": "#ab9f95",
      "--text-dim": "#75695f",
      "--border": "#3b332c",
      "--green": "#8fb37f",
      "--red": "#ce8079",
      "--amber": "#c8a667",
      "--pill-needs-bg": "#3a2818",
      "--pill-needs-text": "#e7ab83",
      "--chip-bg": "#342618",
      "--chip-text": "#d2a78f",
      "--term-bg": "#211d1a",
      "--term-fg": "#d8d2ca",
      "--hover": "rgba(255,255,255,0.03)",
      "--tag-chip-bg": "#28321d",
      "--tag-chip-text": "#8fb37f",
    },
    terminal: {
      background: "#211d1a", foreground: "#d8d2ca", cursor: "#d2906f",
      cursorAccent: "#211d1a", selectionBackground: "#3f372f",
      black: "#2a2420", red: "#ce8079", green: "#8fb37f", yellow: "#c8a667",
      blue: "#d2906f", magenta: "#c093ad", cyan: "#86ada6", white: "#ab9f95",
      brightBlack: "#5b5249", brightRed: "#ce8079", brightGreen: "#8fb37f",
      brightYellow: "#c8a667", brightBlue: "#d2906f", brightMagenta: "#c093ad",
      brightCyan: "#86ada6", brightWhite: "#ece6df",
    },
    prism: makePrism({
      base: "#d8d2ca", comment: "#75695f", punct: "#ab9f95", prop: "#d2906f",
      tag: "#ce8079", num: "#c8a667", str: "#8fb37f", builtin: "#86ada6", keyword: "#c093ad",
    }),
    gitLanes: ["#d2906f", "#8fb37f", "#c8a667", "#c093ad", "#86ada6", "#ce8079", "#a796d8", "#d8d2ca"],
  },

  "warm-light": {
    id: "warm-light",
    label: "Warm Light",
    appearance: "light",
    cssVars: {
      "--accent": "#b5613f",
      "--sidebar-bg": "#efe7da",
      "--selection-bg": "#e4d8c6",
      "--panel-bg": "#f6f1e9",
      "--text-bright": "#2c2622",
      "--text-mid": "#6f655a",
      "--text-dim": "#9c9286",
      "--border": "#ddd2c2",
      "--green": "#5d7c4d",
      "--red": "#b04a42",
      "--amber": "#8f6a25",
      "--pill-needs-bg": "#f0dcc8",
      "--pill-needs-text": "#9a4f2c",
      "--chip-bg": "#ece0cf",
      "--chip-text": "#8a5a3f",
      "--term-bg": "#f6f1e9",
      "--term-fg": "#41382f",
      "--hover": "rgba(0,0,0,0.04)",
      "--tag-chip-bg": "#dfe7d2",
      "--tag-chip-text": "#4f6a3f",
    },
    terminal: {
      background: "#f6f1e9", foreground: "#41382f", cursor: "#b5613f",
      cursorAccent: "#f6f1e9", selectionBackground: "#e0d2bd",
      black: "#41382f", red: "#b04a42", green: "#5d7c4d", yellow: "#8f6a25",
      blue: "#b5613f", magenta: "#8c5878", cyan: "#3f7a72", white: "#6f655a",
      brightBlack: "#9c9286", brightRed: "#b04a42", brightGreen: "#5d7c4d",
      brightYellow: "#8f6a25", brightBlue: "#b5613f", brightMagenta: "#8c5878",
      brightCyan: "#3f7a72", brightWhite: "#2c2622",
    },
    prism: makePrism({
      base: "#41382f", comment: "#9c9286", punct: "#6f655a", prop: "#b5613f",
      tag: "#b04a42", num: "#8f6a25", str: "#5d7c4d", builtin: "#3f7a72", keyword: "#8c5878",
    }),
    gitLanes: ["#b5613f", "#5d7c4d", "#8f6a25", "#8c5878", "#3f7a72", "#b04a42", "#6a55b0", "#2c2622"],
  },
};

export const DEFAULT_THEME_ID: ThemeId = "warm-near-black";
const STORAGE_KEY = "conduit.theme";
const VALID_PREFS: ThemePref[] = ["warm-near-black", "warm-dim", "warm-light", "auto"];

// ---- system appearance (synchronous via matchMedia → enables no-flash boot) ----
export function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Calls `cb` whenever the OS light/dark appearance changes. Returns an unsubscribe fn. */
export function watchSystemTheme(cb: (dark: boolean) => void): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = (e: MediaQueryListEvent) => cb(e.matches);
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}

export function resolveThemeId(pref: ThemeId | "auto", systemDark: boolean): ThemeId {
  if (pref === "auto") return systemDark ? "warm-near-black" : "warm-light";
  return pref;
}

// ---- plugin themes (pure) ----
const PLUGIN_PREFIX = "plugin:";

export function isPluginThemeId(id: string): id is PluginThemeId {
  return id.startsWith(PLUGIN_PREFIX) && id.length > PLUGIN_PREFIX.length;
}

function isBuiltinId(id: string): id is ThemeId {
  return Object.prototype.hasOwnProperty.call(THEMES, id);
}

/** The built-in id a theme stands on: its base for a plugin theme, else itself. */
export function baseThemeId(theme: Theme): ThemeId {
  return theme.base ?? (theme.id as ThemeId);
}

/**
 * A plugin theme over its base built-in (an unknown base is the default theme). Only the
 * cssVars the base defines are taken, so applying another theme afterwards resets every
 * variable this one set and nothing stray is left on :root. Terminal, Prism and git lanes
 * are the base's, except that an overridden `--term-bg`/`--term-fg` also reaches the
 * terminal, so the xterm canvas matches the pane around it.
 */
export function composeTheme(entry: ThemeEntry): Theme {
  const baseId: ThemeId = isBuiltinId(entry.base) ? entry.base : DEFAULT_THEME_ID;
  const base = THEMES[baseId];
  const cssVars: Record<string, string> = { ...base.cssVars };
  for (const [k, v] of Object.entries(entry.cssVars)) {
    if (Object.prototype.hasOwnProperty.call(base.cssVars, k) && typeof v === "string") cssVars[k] = v;
  }
  const terminal: ITheme = { ...base.terminal };
  if (cssVars["--term-bg"] !== base.cssVars["--term-bg"]) {
    terminal.background = cssVars["--term-bg"];
    terminal.cursorAccent = cssVars["--term-bg"];
  }
  if (cssVars["--term-fg"] !== base.cssVars["--term-fg"]) terminal.foreground = cssVars["--term-fg"];
  return {
    id: `${PLUGIN_PREFIX}${entry.id}`,
    base: baseId,
    label: entry.label,
    appearance: entry.appearance,
    cssVars,
    terminal,
    prism: base.prism,
    gitLanes: base.gitLanes,
  };
}

/** A built-in theme, or the composed plugin theme for `plugin:<registry id>`, else null. */
export function themeById(id: string, plugin: readonly ThemeEntry[]): Theme | null {
  if (isBuiltinId(id)) return THEMES[id];
  if (!isPluginThemeId(id)) return null;
  const regId = id.slice(PLUGIN_PREFIX.length);
  const e = plugin.find((x) => x.id === regId);
  return e ? composeTheme(e) : null;
}

/**
 * What a pref shows. Built-ins and "auto" resolve exactly as `resolveThemeId`; a plugin
 * theme that is not registered (its plugin not loaded yet, or turned off) and any
 * unrecognised value resolve to the default built-in. Never rewrites the stored pref.
 */
export function resolveActiveTheme(
  pref: string,
  systemDark: boolean,
  plugin: readonly ThemeEntry[],
): { id: AnyThemeId; theme: Theme } {
  if (pref === "auto" || isBuiltinId(pref)) {
    const id = resolveThemeId(pref, systemDark);
    return { id, theme: THEMES[id] };
  }
  const t = isPluginThemeId(pref) ? themeById(pref, plugin) : null;
  if (t) return { id: pref as PluginThemeId, theme: t };
  return { id: DEFAULT_THEME_ID, theme: THEMES[DEFAULT_THEME_ID] };
}

/** Cheap identity of what applying `theme` would paint, to skip a no-op re-apply. */
export function themeSignature(theme: Theme): string {
  return `${theme.id}|${JSON.stringify(theme.cssVars)}|${theme.terminal.background}|${theme.terminal.foreground}`;
}

// ---- persistence ----
export function readStoredPref(): ThemePref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && isPluginThemeId(v)) return v;
    return v && (VALID_PREFS as string[]).includes(v) ? (v as ThemePref) : DEFAULT_THEME_ID;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function writeStoredPref(pref: ThemePref): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* private mode / quota — non-fatal */
  }
}

// ---- live terminal registry ----
const liveTerminals = new Set<Xterm>();
let current: Theme = THEMES[DEFAULT_THEME_ID];

/** Register a terminal so applyTheme can recolor it live. Returns an unregister fn. */
export function registerTerminal(term: Xterm): () => void {
  liveTerminals.add(term);
  term.options.theme = current.terminal;
  return () => {
    liveTerminals.delete(term);
  };
}

export function currentTerminalTheme(): ITheme {
  return current.terminal;
}

// ---- Monaco theme bridge ----
// Registered lazily by monaco/setup.ts initMonaco so themes.ts never imports monaco
// (avoids a themes.ts -> monaco cycle at boot). Null until Monaco is loaded.
let monacoThemeSetter: ((id: ThemeId) => void) | null = null;

export function registerMonacoThemeSetter(fn: (id: ThemeId) => void): void {
  monacoThemeSetter = fn;
}

/** The BUILT-IN id of the applied theme (a plugin theme's base): Monaco has one theme per
 *  built-in, and initMonaco uses this to set it at boot. */
export function currentThemeId(): ThemeId {
  return baseThemeId(current);
}

/** `themeSignature` of the applied theme. */
export function currentThemeSignature(): string {
  return themeSignature(current);
}

// ---- the one mutation that recolors the whole app ----
/** Built-in ids are still accepted; a plugin theme is passed as its composed `Theme`. */
export function applyTheme(idOrTheme: ThemeId | Theme): void {
  const theme = typeof idOrTheme === "string" ? THEMES[idOrTheme] : idOrTheme;
  const id = baseThemeId(theme);
  current = theme;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.cssVars)) {
    root.style.setProperty(name, value);
  }
  // data-theme stays a BUILT-IN id so CSS keyed on it (theme.css's warm-light rule) keeps
  // working under a plugin theme; the plugin theme's own id rides a second attribute.
  root.dataset.theme = id;
  if (theme.id !== id) root.dataset.pluginTheme = theme.id;
  else delete root.dataset.pluginTheme;
  for (const term of liveTerminals) {
    term.options.theme = theme.terminal;
    term.refresh(0, term.rows - 1);
  }
  // Recolor the Monaco editors too — one global setTheme, guarded until Monaco loads.
  monacoThemeSetter?.(id);
}
