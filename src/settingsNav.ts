/**
 * The pages of Settings, how the nav groups them, and what the search box matches.
 * Pure and standalone so it runs under the node-env vitest (see settingsNav.test.ts).
 */

// Exported for the native menu integration (menu → open Settings at a specific tab).
export type SettingsTab =
  | "general"
  | "sessions"
  | "terminal"
  | "agents"
  | "accounts"
  | "usage"
  | "mcp"
  | "localmodels"
  | "endpoints"
  | "commandcode"
  | "routing"
  | "orchestration"
  | "formatting"
  | "docs"
  | "memory"
  | "security"
  | "privacy"
  | "plugins"
  | "mobile"
  | "machines"
  | "about";

/** A page a plugin added: `plugin:<registry id>`. */
export type PluginSettingsTab = `plugin:${string}`;
export type AnySettingsTab = SettingsTab | PluginSettingsTab;

export interface SettingsSection<Id extends string = SettingsTab> {
  id: Id;
  label: string;
  /** The heading it is listed under. Null comes under no heading. */
  group: string | null;
  /** Words someone might search for that are not in the label: what the page holds. */
  keywords: string;
}

export const SECTIONS: readonly SettingsSection[] = [
  {
    id: "general",
    label: "General",
    group: null,
    keywords:
      "startup launch reopen last project welcome show again first steps now ide diagnostics typescript cargo language server completion hover definition rust tmux persist keep running quit markdown preview rich session view chat continuity canvas task board project colors profile windows workspace root folder cli command conduit shim hired agents services engine schedules switch off in-app browser chrome driver browse web install",
  },
  {
    id: "sessions",
    label: "Sessions",
    group: null,
    keywords:
      "start launch stop resume idle auto-stop minutes waiting hibernate keep running restore park project folder worktree nul files sudo password root linux",
  },
  {
    id: "terminal",
    label: "Terminal",
    group: null,
    // No "font": there is no font control here (text size is View -> Zoom).
    keywords: "renderer webgl canvas gpu draw short prompt shell shells zsh bash",
  },
  {
    id: "agents",
    label: "Agents",
    group: "Coding agents",
    keywords:
      "default agent claude codex gemini opencode antigravity agy command code hermes conduit code install path rescan",
  },
  {
    id: "localmodels",
    label: "Local models",
    group: "Coding agents",
    keywords: "ollama lm studio vllm llama.cpp openwebui gpu opencode detect scan openrouter custom base url model id tool calling test context tokens max output api key use only this endpoint",
  },
  {
    id: "endpoints",
    label: "Model endpoints",
    group: "Coding agents",
    keywords: "openrouter api key base url provider openai-compatible model pool hermes opencode",
  },
  {
    id: "commandcode",
    label: "Command Code",
    group: "Coding agents",
    keywords: "cmd cmdc config feature models session defaults built-in task models provider reasoning account",
  },
  {
    id: "routing",
    label: "Routing",
    group: "Coding agents",
    keywords: "task kind planning implementation review research bulk fallback chain quota",
  },
  {
    id: "orchestration",
    label: "Orchestration",
    group: "Coding agents",
    keywords: "conductor fleet workers cap limits policy context readings ring global project override import export json review portability writers readers critics quota",
  },
  {
    id: "mcp",
    label: "MCP servers",
    group: "Coding agents",
    keywords: "model context protocol tools servers matrix services connect disconnect sentry linear stdio http command url env add remove",
  },
  {
    id: "accounts",
    label: "Agent accounts",
    group: "Accounts",
    keywords: "login profile config dir default account subscription detect add by path remove claude antigravity command code hermes per-project",
  },
  {
    id: "usage",
    label: "Usage display",
    group: "Accounts",
    keywords: "meter quota limits used remaining percent windows weekly session bar",
  },
  {
    id: "formatting",
    label: "Formatting",
    group: "Editor",
    keywords: "format on save prettier editor indent autosave auto save automatically trim trailing whitespace print width tab width use tabs semicolons single quotes bracket spacing trailing commas end of line",
  },
  {
    id: "docs",
    label: "Docs",
    group: "Editor",
    keywords: "obsidian vault notes markdown folder wikilinks graph agents access tools read write hired agents rooms restore recent writes change vault",
  },
  {
    id: "memory",
    label: "Memory",
    group: "Privacy & security",
    keywords: "memory ledger scopes project profile global vault folder pages conduit promotion proposals auto accept readers size record read sessions extract consolidate transcript find search purge delete secret documents pdf word excel dropped enrich model haiku sonnet opus",
  },
  {
    id: "security",
    label: "Security",
    group: "Privacy & security",
    keywords: "private mode silo local only trust clearance",
  },
  {
    id: "privacy",
    label: "Privacy",
    group: "Privacy & security",
    keywords: "telemetry anonymous usage statistics opt out do not track",
  },
  { id: "plugins", label: "Plugins", group: "Extensions", keywords: "community extensions install safe mode developer trusted rescan remove approve open folder disable all restart without plugins" },
  {
    id: "mobile",
    label: "Mobile",
    group: "Devices",
    keywords: "phone tailscale pair qr android iphone port mirroring devices revoke local web apps localhost mobile access",
  },
  {
    id: "machines",
    label: "Machines",
    group: "Devices",
    keywords: "ssh remote computers hosts password key ask first tailnet user port check run log projects",
  },
  {
    id: "about",
    label: "About",
    group: null,
    keywords: "version update diagnostics logs changelog license",
  },
];

/** SECTIONS with one section per plugin page, right after the built-in Plugins section. */
export function withPluginSections(
  pages: readonly { id: string; label: string; keywords: string }[],
): SettingsSection<AnySettingsTab>[] {
  const added: SettingsSection<AnySettingsTab>[] = pages.map((p) => ({
    id: `plugin:${p.id}` as PluginSettingsTab,
    label: p.label.trim() || p.id,
    group: "Extensions",
    keywords: p.keywords,
  }));
  const out: SettingsSection<AnySettingsTab>[] = [];
  for (const s of SECTIONS) {
    out.push(s);
    if (s.id === "plugins") out.push(...added);
  }
  return out;
}

/**
 * The command palette's "Settings: ..." rows: one per section, from the same list the nav
 * draws, so a new Settings page cannot be left out of the palette. (It used to be a second,
 * hand-kept list of 11 of the 20.)
 */
export function paletteSettingsRows(): { tab: SettingsTab; label: string }[] {
  return SECTIONS.map((s) => ({ tab: s.id, label: `Settings: ${s.label}` }));
}

/** The page Settings opens on the first time: the first one in the nav. */
export const FIRST_SETTINGS_TAB: SettingsTab = "general";

export const sectionLabel = (id: SettingsTab): string =>
  SECTIONS.find((s) => s.id === id)?.label ?? "Settings";

/**
 * The sections a search leaves in the nav. Every typed word must appear somewhere in
 * the section's label, heading or keywords, so "model key" finds Model endpoints.
 * Label matches come first: typing "agents" should not put Routing above Agents.
 */
export function matchSections<Id extends string = SettingsTab>(
  typed: string,
  sections: readonly SettingsSection<Id>[] = SECTIONS as unknown as readonly SettingsSection<Id>[],
): readonly SettingsSection<Id>[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sections;
  const inLabel: SettingsSection<Id>[] = [];
  const elsewhere: SettingsSection<Id>[] = [];
  for (const s of sections) {
    const label = s.label.toLowerCase();
    const all = `${label} ${(s.group ?? "").toLowerCase()} ${s.keywords}`;
    if (!words.every((w) => all.includes(w))) continue;
    (words.every((w) => label.includes(w)) ? inLabel : elsewhere).push(s);
  }
  return [...inLabel, ...elsewhere];
}

/** Sections under their headings, in the order given. Neighbours with one heading share it. */
export function groupSections<Id extends string = SettingsTab>(
  sections: readonly SettingsSection<Id>[],
): Array<{ title: string | null; items: SettingsSection<Id>[] }> {
  const groups: Array<{ title: string | null; items: SettingsSection<Id>[] }> = [];
  for (const s of sections) {
    const last = groups[groups.length - 1];
    if (last && last.title === s.group) last.items.push(s);
    else groups.push({ title: s.group, items: [s] });
  }
  return groups;
}
