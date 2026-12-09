import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { AGENTS, agentMeta, type AgentId } from "../agents";
import { AgentGlyph } from "./AgentGlyph";
import { Dropdown } from "./Dropdown";
import { Button, Badge } from "./ui";
import { pickTarget, targetHealth, type Chain, type RouteTarget, type TaskKind } from "../routing";
import { useDecisionRouting } from "./PendingDecisions";
import { useVisibleProjects } from "../hooks/useVisibleProjects";

/**
 * Settings → Routing: which agent and model takes which kind of work.
 *
 * Each task kind owns an ORDERED chain. The order is the fallback: session creation walks
 * it and takes the first target that is installed and not out of quota, so one list answers
 * "what do I prefer", "what if it isn't installed", and "what if I've hit my limit".
 *
 * Two scopes. Global applies everywhere; a project overlays it. Overrides are per task
 * kind and sparse, so pinning `review` for one project leaves the other four inheriting —
 * including later improvements to the built-in defaults. The header for each kind says
 * which of the three it is currently getting, because a settings page that cannot tell you
 * where a value came from cannot offer a meaningful Reset.
 */

interface CcModel {
  id: string;
  description: string;
  category: string;
}

/** Models to offer for an agent: static for Claude, fetched for Command Code, none for the
 *  agents whose CLI takes no `--model` at all. */
function modelsFor(agent: AgentId, ccModels: CcModel[]): string[] {
  if (agent === "commandcode") return ccModels.map((m) => m.id);
  return agentMeta(agent).models ?? [];
}

function TargetRow({
  target,
  index,
  count,
  ccModels,
  health,
  onChange,
  onMove,
  onRemove,
}: {
  target: RouteTarget;
  index: number;
  count: number;
  ccModels: CcModel[];
  /** This link as session creation sees it right now (`targetHealth`). */
  health: "ok" | "missing" | "low";
  onChange: (t: RouteTarget) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const meta = agentMeta(target.agent);
  const models = modelsFor(target.agent, ccModels);
  return (
    <div className="route-target">
      <span className="route-rank">{index === 0 ? "1st" : index === 1 ? "2nd" : `${index + 1}th`}</span>
      <AgentGlyph id={target.agent} size={14} />
      <Dropdown
        className="dd-route"
        value={target.agent}
        options={AGENTS.map((a) => ({ value: a.id, label: a.label }))}
        onChange={(v) => {
          const agent = v as AgentId;
          // Drop the model when the agent changes: model ids are per-CLI, and carrying
          // "sonnet" onto Codex would either fail the spawn or mean something else.
          onChange({ agent });
        }}
      />

      {meta.supportsModelFlags ? (
        <Dropdown
          className="dd-route"
          value={target.model ?? ""}
          /* The empty value means "leave the agent's own configured model alone", which is
             the right answer for an agent whose model choice lives in its own settings. */
          options={[
            { value: "", label: "Agent’s own model" },
            ...models.map((m) => ({ value: m, label: m })),
          ]}
          onChange={(v) => onChange({ agent: target.agent, model: v || undefined })}
        />
      ) : (
        <span className="route-nomodel" title={`${meta.label} has no per-run --model flag`}>
          agent’s own model
        </span>
      )}

      {health === "missing" && (
        <Badge tone="bad" title={`${meta.label} was not found on this computer, so this link is skipped`}>
          not installed
        </Badge>
      )}
      {health === "low" && (
        <Badge tone="warn" title={`${meta.label} is at or under your low-usage mark, so this link is skipped while another one is usable`}>
          low on quota
        </Badge>
      )}

      <Button
        variant="ghost"
        size="sm"
        disabled={index === 0}
        onClick={() => onMove(-1)}
        aria-label="Move up"
        title="Move up"
      >
        ↑
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={index === count - 1}
        onClick={() => onMove(1)}
        aria-label="Move down"
        title="Move down"
      >
        ↓
      </Button>
      <Button
        variant="danger"
        size="sm"
        onClick={onRemove}
        aria-label="Remove"
        title="Remove"
      >
        ×
      </Button>
    </div>
  );
}

export function RoutingPanel() {
  const routes = useStore((s) => s.routes);
  const taskKinds = useStore((s) => s.taskKinds);
  const loadRouting = useStore((s) => s.loadRouting);
  const setAgentRoute = useStore((s) => s.setAgentRoute);
  // The projects this window lists, the same filter as the sidebar: a project another
  // profile owns is not offered here.
  const projects = useVisibleProjects();
  // The installed/quota reading the New Session dialog and a decision card route by, so
  // this page cannot show a healthy row that creation will skip.
  const { availability, threshold } = useDecisionRouting();

  /** null = the global scope. */
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [ccModels, setCcModels] = useState<CcModel[]>([]);

  useEffect(() => {
    void loadRouting(scopeId);
  }, [scopeId, loadRouting]);

  useEffect(() => {
    // Best-effort: with Command Code absent this stays empty and its model box simply
    // offers only "agent's own model".
    void invoke<CcModel[]>("command_code_models")
      .then(setCcModels)
      .catch(() => setCcModels([]));
  }, []);

  // A project removed (or hidden by a profile switch) while it was the scope: back to Global.
  useEffect(() => {
    if (scopeId && !projects.some((p) => p.id === scopeId)) setScopeId(null);
  }, [scopeId, projects]);

  const scopeOptions = useMemo(
    () => [
      { value: "", label: "Global (every project)" },
      ...projects.map((p) => ({ value: p.id, label: p.name, group: "Only in one project" })),
    ],
    [projects],
  );

  if (!routes) return <p className="settings-intro">Loading routing…</p>;

  /** Where the chain currently in force came from, for this scope. */
  const originOf = (task: TaskKind): "project" | "global" | "default" => {
    if (scopeId && routes.project[task]) return "project";
    if (routes.global[task]) return "global";
    return "default";
  };

  const chainOf = (task: TaskKind): Chain => routes.effective[task] ?? [];

  const write = (task: TaskKind, chain: Chain | null) =>
    void setAgentRoute(scopeId, task, chain);

  return (
    <div className="routing-panel">
      <p className="settings-intro">
        Which agent takes which kind of work, and what to fall back to. Each list is tried in
        order — session creation takes the first agent that’s installed and isn’t out of
        quota, so the same list covers your preference, a missing CLI, and a spent limit.
      </p>

      <div className="route-scope">
        <span className="route-scope-label">Applies to</span>
        <Dropdown
          className="dd-route"
          title="Choose where these lists apply"
          value={scopeId ?? ""}
          options={scopeOptions}
          onChange={(v) => setScopeId(v || null)}
        />
        {projects.length === 0 && (
          <span className="route-hint">Add a project to give it its own lists.</span>
        )}
      </div>

      {taskKinds.map((t) => {
        const chain = chainOf(t.id);
        const origin = originOf(t.id);
        const overridden = (scopeId ? origin === "project" : origin === "global");
        // What creating a session of this kind would pick at this moment, in the same
        // words the New Session dialog prints.
        const now = pickTarget(chain, availability, threshold);
        return (
          <div className="route-task" key={t.id}>
            <div className="route-task-head">
              <span className="route-task-name">{t.label}</span>
              <Badge
                tone={
                  origin === "default"
                    ? "muted"
                    : origin === (scopeId === null ? "global" : "project")
                      ? "accent"
                      : "neutral"
                }
              >
                {origin === "default"
                  ? "built-in default"
                  : origin === "global"
                    ? scopeId
                      ? "inherited from Global"
                      : "set here"
                    : "set here"}
              </Badge>
              {overridden && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => write(t.id, null)}
                  title="Go back to inheriting"
                >
                  Reset
                </Button>
              )}
            </div>
            <p className="route-hint">{t.hint}</p>
            {chain.length > 0 && (
              <p className={`route-now${now.target && !now.fellBack && !now.exhausted ? "" : " warn"}`}>
                Right now: {now.reason}
              </p>
            )}

            {chain.map((target, i) => (
              <TargetRow
                key={`${target.agent}-${i}`}
                target={target}
                index={i}
                count={chain.length}
                ccModels={ccModels}
                health={targetHealth(target, availability, threshold)}
                onChange={(next) => write(t.id, chain.map((x, j) => (j === i ? next : x)))}
                onMove={(delta) => {
                  const next = [...chain];
                  const [moved] = next.splice(i, 1);
                  next.splice(i + delta, 0, moved);
                  write(t.id, next);
                }}
                onRemove={() => write(t.id, chain.filter((_, j) => j !== i))}
              />
            ))}

            {chain.length === 0 && (
              <p className="route-hint">
                Nothing routed — sessions for this kind fall back to picking an agent by
                hand.
              </p>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                // Default the new link to an agent not already in the chain, since a
                // fallback onto the same agent shares the same quota and buys nothing.
                const used = new Set(chain.map((x) => x.agent));
                const fresh = AGENTS.find((a) => !used.has(a.id)) ?? AGENTS[0];
                write(t.id, [...chain, { agent: fresh.id }]);
              }}
            >
              + Add fallback
            </Button>
          </div>
        );
      })}
    </div>
  );
}
