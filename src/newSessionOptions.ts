/**
 * The New Session dialog's optional choices beyond agent and name: model, effort, endpoint
 * and "sensitive". Each is offered only where the session's agent really takes it, and each
 * is stored BEFORE the session's first spawn (the spawn reads them once).
 *
 * Pure and standalone: `store.ts` cannot be imported under the node-env vitest.
 */

/** What an agent's entry in `AGENTS` says it takes. */
export interface AgentTakes {
  supportsModelFlags?: boolean;
  supportsEndpoint?: boolean;
  effortLevels?: readonly string[];
}

/** A typed model id: trimmed; empty is "the agent's default". A model id has no spaces. */
export function typedModel(text: string): { model: string | null; problem: string | null } {
  const clean = text.trim();
  if (!clean) return { model: null, problem: null };
  if (/\s/.test(clean)) return { model: null, problem: "A model id has no spaces." };
  return { model: clean, problem: null };
}

/** The effort rows for an agent, default first; empty when it takes no effort flag. */
export function effortRows(meta: AgentTakes): { value: string; label: string }[] {
  if (!meta.supportsModelFlags || !meta.effortLevels?.length) return [];
  return [{ value: "", label: "Default effort" }, ...meta.effortLevels.map((e) => ({ value: e, label: e }))];
}

/** An endpoint a new session can be started on: only ones the agent has a name for. */
export interface EndpointRow {
  providerSlug?: string | null;
  active: boolean;
  settings: { preset: string; baseUrl: string };
}

/**
 * The endpoint rows: the agent's active endpoint first (as "the default"), then every other
 * pooled endpoint the agent can be pointed at by name. Empty unless there is a real choice:
 * one endpoint, or an agent with no named endpoints, has nothing to pick.
 */
export function endpointRows(
  meta: AgentTakes,
  pool: readonly EndpointRow[] | undefined,
  presetLabel: (preset: string) => string,
): { value: string; label: string }[] {
  if (!meta.supportsEndpoint) return [];
  const named = (pool ?? []).filter((r) => !!r.providerSlug);
  if (named.length < 2) return [];
  const active = named.find((r) => r.active);
  return [
    { value: "", label: active ? `${presetLabel(active.settings.preset)} (the default)` : "The default endpoint" },
    ...named
      .filter((r) => r !== active)
      .map((r) => ({ value: r.providerSlug as string, label: presetLabel(r.settings.preset) })),
  ];
}

/**
 * What "sensitive" stores, the same marks the session menu's "Mark sensitive (silo)" sets:
 * no other agent, chat or phone reads the session, and under private mode it stays on local
 * endpoints. Set before the first spawn, so the spawn itself is already private.
 */
export function sensitiveTrust(effort: string | null): {
  clearance: "confidential";
  silo: true;
  localOnly: true;
  channels: string[];
  modelTier: null;
  seedMemory: null;
  effort: string | null;
} {
  return {
    clearance: "confidential",
    silo: true,
    localOnly: true,
    channels: [],
    modelTier: null,
    seedMemory: null,
    effort,
  };
}
