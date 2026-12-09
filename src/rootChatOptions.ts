/**
 * What a room (root chat) can be set to on the desktop: agent, model, effort, deep
 * research, the user's MCP servers and which projects it is about. The lists come from
 * Rust (`root_chat_options_list`, the same frame a phone is sent), and every change goes
 * through the same Rust check a phone's does (`root_chat_options::apply_settings`).
 *
 * Pure and standalone: `store.ts` cannot be imported under the node-env vitest.
 */

/** The two agents a room can run on. Fixed when the room is made. */
export type ChatAgent = "claude" | "antigravity";

export interface ChatAgentOptions {
  id: string;
  label: string;
  models: { id: string; label: string }[];
  efforts: string[];
}

/** `root_chat_options_list`'s answer. `mcps` carries NAMES only, by design. */
export interface ChatOptionLists {
  agents: ChatAgentOptions[];
  mcps: { name: string }[];
}

/** Which projects a room is about. Absent = every project. Mirrors Rust's `ChatScope`. */
export interface ChatScope {
  allProfiles: boolean;
  /** Profile ids; `null` is the Default profile. */
  profiles: (string | null)[];
  projects: string[];
}

export interface ChatSettings {
  agent?: string;
  model?: string | null;
  effort?: string | null;
  research?: boolean;
  mcps?: string[];
  scope?: ChatScope | null;
}

/** The agent a room really runs on. Anything but `antigravity` runs as Claude (Rust's rule). */
export function chatAgentOf(c: Pick<ChatSettings, "agent">): ChatAgent {
  return c.agent === "antigravity" ? "antigravity" : "claude";
}

const AGENT_NAME: Record<ChatAgent, string> = { claude: "Claude", antigravity: "Antigravity" };

export function chatAgentName(c: Pick<ChatSettings, "agent">): string {
  return AGENT_NAME[chatAgentOf(c)];
}

/**
 * The composer chip: the room's real agent and what it may do. A room reads and never
 * changes anything, whichever agent runs it, so "read-only" is fixed; the agent is not.
 */
export function chipLabel(c: Pick<ChatSettings, "agent" | "model" | "research">): string {
  const parts = ["read-only", chatAgentOf(c)];
  if (c.model) parts.push(c.model);
  if (c.research) parts.push("deep research");
  return parts.join(" · ");
}

export interface PickOption {
  value: string;
  label: string;
}

/**
 * The model rows for an agent: its default first, then what Rust listed. A model already
 * set that is not in the list (a full id, or one set from a phone) is kept as its own row,
 * or the control would show a value it could not name and drop it on the next change.
 */
export function modelChoices(
  lists: ChatOptionLists | null,
  agent: ChatAgent,
  current: string | null | undefined,
): PickOption[] {
  const listed = lists?.agents.find((a) => a.id === agent)?.models ?? [];
  const rows: PickOption[] = [{ value: "", label: `${AGENT_NAME[agent]}'s default` }];
  for (const m of listed) rows.push({ value: m.id, label: m.label });
  if (current && !rows.some((r) => r.value === current)) rows.push({ value: current, label: current });
  return rows;
}

export function effortChoices(
  lists: ChatOptionLists | null,
  agent: ChatAgent,
  current: string | null | undefined,
): PickOption[] {
  const listed = lists?.agents.find((a) => a.id === agent)?.efforts ?? [];
  const rows: PickOption[] = [{ value: "", label: "Default" }];
  for (const e of listed) rows.push({ value: e, label: e });
  if (current && !rows.some((r) => r.value === current)) rows.push({ value: current, label: current });
  return rows;
}

/** MCP servers are a Claude room's only: Rust refuses them for Antigravity. */
export function offersMcps(agent: ChatAgent): boolean {
  return agent === "claude";
}

/**
 * The server rows: what the profile lists, plus any name the room already holds that the
 * profile no longer lists (shown so it can be un-ticked; Rust refuses to ADD an unknown one).
 */
export function mcpRows(
  lists: ChatOptionLists | null,
  chosen: string[] | undefined,
): { name: string; on: boolean; known: boolean }[] {
  const known = (lists?.mcps ?? []).map((m) => m.name);
  const on = new Set(chosen ?? []);
  const rows = known.map((name) => ({ name, on: on.has(name), known: true }));
  for (const name of chosen ?? []) if (!known.includes(name)) rows.push({ name, on: true, known: false });
  return rows;
}

/** The list sent to Rust after one box changes. Never carries a name the profile lacks. */
export function toggleMcp(
  lists: ChatOptionLists | null,
  chosen: string[] | undefined,
  name: string,
): string[] {
  const known = new Set((lists?.mcps ?? []).map((m) => m.name));
  const next = new Set(chosen ?? []);
  if (!next.delete(name)) next.add(name);
  return [...next].filter((n) => known.has(n));
}

/** No scope, or one that says all profiles, is every project. */
export function scopeIsEverything(scope: ChatScope | null | undefined): boolean {
  return !scope || scope.allProfiles;
}

/** The scope a room starts from when "chosen projects" is first picked: nothing ticked. */
export function emptyScope(): ChatScope {
  return { allProfiles: false, profiles: [], projects: [] };
}

export function toggleScopeProfile(scope: ChatScope, profileId: string | null): ChatScope {
  const has = scope.profiles.includes(profileId);
  return {
    ...scope,
    allProfiles: false,
    profiles: has ? scope.profiles.filter((p) => p !== profileId) : [...scope.profiles, profileId],
  };
}

export function toggleScopeProject(scope: ChatScope, projectId: string): ChatScope {
  const has = scope.projects.includes(projectId);
  return {
    ...scope,
    allProfiles: false,
    projects: has ? scope.projects.filter((p) => p !== projectId) : [...scope.projects, projectId],
  };
}

/**
 * How many projects a scope covers, by Rust's own rule (`project_in_scope`): a project is in
 * when its profile is ticked or it is ticked itself; a project whose profile no longer
 * exists counts as Default.
 */
export function projectsInScope(
  scope: ChatScope | null | undefined,
  projects: { id: string; profileId?: string | null }[],
  knownProfileIds: Set<string>,
): number {
  if (scopeIsEverything(scope)) return projects.length;
  const s = scope!;
  const norm = (id: string | null | undefined) => (id && knownProfileIds.has(id) ? id : null);
  const profiles = s.profiles.map(norm);
  return projects.filter((p) => profiles.includes(norm(p.profileId)) || s.projects.includes(p.id))
    .length;
}

/** One line for the header and the options button. */
export function scopeLabel(scope: ChatScope | null | undefined, inScope: number): string {
  if (scopeIsEverything(scope)) return "every project";
  if (inScope === 0) return "no projects";
  return inScope === 1 ? "1 project" : `${inScope} projects`;
}
