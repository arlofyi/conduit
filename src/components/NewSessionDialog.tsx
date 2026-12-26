import { ISOLATED_NEEDS_WORKTREE, ISOLATION_CAVEAT } from "../isolation";
import { useEffect, useMemo, useState } from "react";
import { isGitRepo, useStore, type SessionRole } from "../store";
import { AGENTS, agentForNewSession, agentMeta, type AgentId } from "../agents";
import { accountOptionLabel } from "../accountHealth";
import { AgentGlyph } from "./AgentGlyph";
import { Dropdown } from "./Dropdown";
import { presetMeta } from "./EndpointEditor";
import { effortRows, endpointRows, typedModel } from "../newSessionOptions";
import { pickTarget, routedModelFor, routeOverridden, type TaskKind } from "../routing";
import { agyRow, availabilityFrom, claudeRow, codexAvailabilityRows, commandCodeRow } from "../usageRows";

export function NewSessionDialog({
  projectId,
  projectPath,
  hasConductor,
  initialConductor = false,
  offerConductor = true,
  onCancel,
  onCreate,
}: {
  projectId: string;
  projectPath: string;
  hasConductor: boolean;
  /** Open with the Conductor option already chosen (ignored when the project has one). */
  initialConductor?: boolean;
  /** Whether the Conductor option is drawn at all. False where the project has a Lead to
   *  open instead: a Conductor session would leave that Lead read-only (leadClick.ts). */
  offerConductor?: boolean;
  onCancel: () => void;
  onCreate: (opts: {
    name?: string;
    useWorktree: boolean;
    agent: AgentId;
    role: SessionRole;
    account?: string | null;
    /** MCP servers this session may load. null = inherit every configured server. */
    mcpServers?: string[] | null;
    /** Start as an Agent Teams lead (Claude only). */
    agentTeams?: boolean;
    model?: string | null;
    /** Reasoning effort, for agents that take the flag. */
    effort?: string | null;
    /** The pooled endpoint to start on (a provider slug). Absent = the agent's active one. */
    provider?: string | null;
    /** Start it marked sensitive (the session menu's "Mark sensitive"), before its first spawn. */
    sensitive?: boolean;
    /** Start it isolated (memory addendum 1): it reads nothing but its own work. */
    isolated?: boolean;
  }) => void;
}) {
  const defaultAgent = useStore((s) => s.defaultAgent);
  const accounts = useStore((s) => s.accounts);
  const missingAccounts = useStore((s) => s.missingAccounts);
  const mcpServers = useStore((s) => s.mcpServers);
  const mcpEnabled = useStore((s) => s.mcpEnabled);
  /** Names the user UNCHECKED. Storing the exclusions (rather than the inclusions) means a
   *  server added to the registry later is on by default, and an empty set unambiguously
   *  means "inherit" — which is not the same as an allowlist naming everything. */
  const [mcpOff, setMcpOff] = useState<string[]>([]);
  const routes = useStore((s) => s.routes);
  const taskKinds = useStore((s) => s.taskKinds);
  const loadRouting = useStore((s) => s.loadRouting);
  const claudeUsage = useStore((s) => s.claudeUsage);
  const agyMap = useStore((s) => s.agyUsageByAccount);
  const commandCodeUsage = useStore((s) => s.commandCodeUsage);
  const codexUsage = useStore((s) => s.codexUsage);
  const lowThresholdPct = useStore((s) => s.usagePrefs.lowThresholdPct);
  /** "" = pick the agent by hand, which is what this dialog did before routing existed. */
  const [task, setTask] = useState<TaskKind | "">("");
  /** A model id typed by hand. It wins over the routed one; empty = routed, else default. */
  const [typedModelText, setTypedModelText] = useState("");
  const [effort, setEffort] = useState("");
  const [provider, setProvider] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const [isolated, setIsolated] = useState(false);
  const endpointPools = useStore((s) => s.endpointPools);
  const loadEndpointPools = useStore((s) => s.loadEndpointPools);
  useEffect(() => {
    void loadEndpointPools();
  }, [loadEndpointPools]);
  const [name, setName] = useState("");
  const [useWorktree, setUseWorktree] = useState(false);
  const [gitOk, setGitOk] = useState(false);
  const [agent, setAgent] = useState<AgentId>(
    initialConductor && !hasConductor ? "claude" : defaultAgent,
  );
  const [account, setAccount] = useState<string>("");
  // A Conductor is a Claude session in the project root that orchestrates the fleet.
  const [conductor, setConductor] = useState(initialConductor && !hasConductor);
  // Agent Teams: Claude Code's own experimental teams, switched on for this one session.
  // Independent of the Conductor box -- a Conductor may lead a team too.
  const [agentTeams, setAgentTeams] = useState(false);
  // Detection is loaded once at startup (store.loadAgents) and cached, so opening
  // this dialog is instant — no per-open login-shell PATH scan.
  const detected = useStore((s) => s.agents);

  useEffect(() => {
    let alive = true;
    void isGitRepo(projectPath).then((ok) => alive && setGitOk(ok));
    return () => {
      alive = false;
    };
  }, [projectPath]);

  // Pre-select the default if it's installed, else the first installed agent.
  useEffect(() => {
    // One rule with `addSession` (`agentForNewSession`), so the dialog and Cmd+T agree.
    const pick = agentForNewSession(defaultAgent, detected);
    if (pick !== defaultAgent) setAgent(pick);
  }, [detected, defaultAgent]);

  useEffect(() => {
    void loadRouting(projectId);
  }, [projectId, loadRouting]);

  // The same account-health numbers the usage bar draws, collapsed per agent — so a route
  // can never decide an agent is too low while its meter still reads green.
  const availability = useMemo(
    () =>
      availabilityFrom(detected, [
        ...claudeUsage.map(claudeRow),
        ...Object.values(agyMap).map(agyRow),
        ...commandCodeUsage.filter((u) => u.usage.windows?.length).map(commandCodeRow),
        ...codexAvailabilityRows(codexUsage),
      ]),
    [detected, claudeUsage, agyMap, commandCodeUsage, codexUsage],
  );

  const decision = useMemo(
    () =>
      task && routes
        ? pickTarget(routes.effective[task], availability, Math.max(0, Math.min(1, lowThresholdPct / 100)))
        : null,
    [task, routes, availability, lowThresholdPct],
  );

  // Applying the decision is an effect, not render-time state, because the user must stay
  // able to override the agent afterwards — a render-time override would fight them.
  useEffect(() => {
    if (!decision?.target) return;
    setAgent(decision.target.agent);
  }, [decision]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const isReady = (id: AgentId) => !detected || detected.find((a) => a.id === id)?.found === true;
  const anyReady = !detected || detected.some((a) => a.found);
  // The Conductor never isolates in a worktree (it runs in the project root).
  const worktreeAllowed = gitOk && agentMeta(agent).supportsWorktree && !conductor;
  // Account picker: the effective agent is Claude when the Conductor box is ticked. Only
  // accounts tagged for that agent are eligible; blank = inherit the project/global default.
  const effectiveAgent: AgentId = conductor ? "claude" : agent;
  // The model the route contributes, for the agent this session will really be: derived
  // on every render, so no way of changing the agent (a tile, Agent Teams, Conductor) can
  // leave another CLI's model id behind. See `routedModelFor`.
  const routedModel = routedModelFor(effectiveAgent, decision);
  const eligibleAccounts = accounts.filter((a) => a.agents.includes(effectiveAgent));
  // Drop a stale pick when switching to an agent that account isn't tagged for.
  useEffect(() => {
    if (account && !eligibleAccounts.some((a) => a.id === account)) setAccount("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveAgent]);
  // Claude is the only agent whose CLI can be restricted to a given MCP set
  // (`--strict-mcp-config`, verified in `claude --help`), and a server not enabled for
  // Claude wouldn't load here anyway.
  const mcpCandidates =
    effectiveAgent === "claude"
      ? mcpServers.filter((s) => (mcpEnabled[s.name] ?? []).includes("claude"))
      : [];
  // Model, effort and endpoint exist only where the agent takes them; a value left over
  // from another agent is never sent (each is read through these lists at submit).
  const takes = agentMeta(effectiveAgent);
  const efforts = effortRows(takes);
  const endpoints = endpointRows(takes, endpointPools[effectiveAgent], (preset) => presetMeta(preset)?.label ?? preset);
  const typed = typedModel(typedModelText);
  const submit = () => {
    if (typed.problem) return;
    const acct = account || null;
    const extras = {
      effort: efforts.some((r) => r.value === effort) && effort ? effort : null,
      provider: endpoints.some((r) => r.value === provider) && provider ? provider : null,
      sensitive,
    };
    const model = takes.supportsModelFlags ? (typed.model ?? routedModel) : routedModel;
    // Nothing unchecked -> null (inherit). An explicit allowlist naming every server is
    // NOT equivalent: it turns on strict mode, which also suppresses the repo's own
    // .mcp.json and any plugin-provided servers.
    const mcp =
      mcpCandidates.length === 0 || mcpOff.length === 0
        ? null
        : mcpCandidates.filter((s) => !mcpOff.includes(s.name)).map((s) => s.name);
    if (conductor) {
      onCreate({ name: name.trim() || undefined, useWorktree: false, agent: "claude", role: "conductor", account: acct, mcpServers: mcp, agentTeams, model, ...extras });
      return;
    }
    if (!isReady(agent)) return;
    // An isolated session always has its own worktree (Rust refuses one without).
    const alone = isolated && worktreeAllowed;
    onCreate({
      name: name.trim() || undefined,
      useWorktree: (useWorktree || alone) && worktreeAllowed,
      isolated: alone,
      agent,
      role: "worker",
      account: acct,
      mcpServers: mcp,
      // The box forces the agent to Claude when ticked; picking another agent unticks it.
      agentTeams: agentTeams && agent === "claude",
      // Only send a model the route actually picked FOR this agent. Picking a different
      // agent by hand clears it (below), so a Claude model can never reach Codex. A model
      // typed by hand wins: it was typed for the agent now chosen.
      model,
      ...extras,
    });
  };

  return (
    <div className="dialog-overlay" onClick={onCancel}>
      <div className="dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-title">New session</div>

        {offerConductor && (
        <label
          className={`dialog-toggle ${hasConductor ? "disabled" : ""}`}
          title={
            hasConductor
              ? "This project already has a Conductor"
              : "A Claude session that observes and orchestrates this project's sessions"
          }
        >
          <input
            type="checkbox"
            checked={conductor}
            disabled={hasConductor}
            onChange={(e) => {
              const on = e.target.checked;
              setConductor(on);
              if (on) setAgent("claude");
            }}
          />
          <span>Conductor (orchestrates this project)</span>
        </label>
        )}

        <label
          className={`dialog-toggle ${isReady("claude") ? "" : "disabled"}`}
          title="Starts Claude with its experimental agent teams on. Ask it for teammates and it leads them: they share a task list and message each other. Teammates run inside this session's terminal and share its folder; they are not separate Conduit sessions, and they do not come back if the session is stopped."
        >
          <input
            type="checkbox"
            // Picking another agent unticks it: the switch means nothing outside Claude.
            checked={agentTeams && agent === "claude"}
            disabled={!isReady("claude")}
            onChange={(e) => {
              const on = e.target.checked;
              setAgentTeams(on);
              if (on) setAgent("claude");
            }}
          />
          <span>Agent Teams (Claude only)</span>
        </label>

        {taskKinds.length > 0 && !conductor && (
          <>
            <div className="dialog-label">What is this session for?</div>
            <Dropdown
              className="dd-dialog"
              value={task}
              options={[
                { value: "", label: "Let me choose the agent" },
                ...taskKinds.map((t) => ({ value: t.id, label: t.label, hint: t.hint })),
              ]}
              onChange={(v) => {
                const next = v as TaskKind | "";
                setTask(next);
              }}
            />
            {decision && (
              // Always shown, never only on a fallback: a router that explains itself only
              // when it deviates teaches you to distrust it the rest of the time.
              <div
                className={`route-note${decision.exhausted ? " warn" : ""}`}
                role="status"
              >
                {decision.reason}
                {routeOverridden(effectiveAgent, decision) &&
                  ` This session will be ${agentMeta(effectiveAgent).label} instead, so the route's model is not used.`}
              </div>
            )}
          </>
        )}

        <div className="dialog-label">Agent</div>
        <div className="agent-tiles" role="radiogroup" aria-label="Agent">
          {AGENTS.map((a) => {
            const ready = isReady(a.id);
            return (
              <button
                key={a.id}
                role="radio"
                aria-checked={agent === a.id}
                aria-label={`${a.label}${ready ? "" : " (not installed)"}`}
                className={`agent-tile ${agent === a.id ? "sel" : ""} ${ready && !conductor ? "" : "disabled"}`}
                disabled={!ready || conductor}
                onClick={() => {
                  if (!ready || conductor) return;
                  setAgent(a.id);
                  // A hand-picked agent overrides the route; the routed model goes with it
                  // by derivation (`routedModelFor`), and comes back with the routed agent.
                  // A typed model, an effort and an endpoint were chosen for the other agent.
                  if (a.id !== agent) {
                    setTypedModelText("");
                    setEffort("");
                    setProvider("");
                  }
                }}
              >
                <AgentGlyph id={a.id} size={20} />
                <span className="nm">{a.label}</span>
                {a.id === defaultAgent && <span className="df">default</span>}
                {!ready && <span className="off">not installed</span>}
              </button>
            );
          })}
        </div>

        {eligibleAccounts.length > 0 && (
          <>
            <div className="dialog-label">Account</div>
            <Dropdown
              className="dd-dialog"
              value={account}
              options={[
                { value: "", label: `Default account for ${agentMeta(effectiveAgent).label}` },
                // An account whose folder is gone would silently run on the normal login.
                ...eligibleAccounts.map((a) => ({
                  value: a.id,
                  label: accountOptionLabel(a.label, missingAccounts.includes(a.id)),
                  disabled: missingAccounts.includes(a.id),
                })),
              ]}
              onChange={setAccount}
            />
          </>
        )}

        {(takes.supportsModelFlags || efforts.length > 0 || endpoints.length > 0) && (
          <>
            <div className="dialog-label">Model and effort</div>
            {endpoints.length > 0 && (
              <Dropdown
                className="dd-dialog"
                title="The endpoint this session starts on"
                value={endpoints.some((r) => r.value === provider) ? provider : ""}
                options={endpoints}
                onChange={setProvider}
              />
            )}
            {takes.supportsModelFlags && (
              <input
                className="dialog-input"
                aria-label="Model"
                aria-invalid={!!typed.problem}
                placeholder={
                  routedModel
                    ? `Model (${routedModel}, picked by the route)`
                    : `Model (optional, ${takes.label}'s default)`
                }
                spellCheck={false}
                value={typedModelText}
                onChange={(e) => setTypedModelText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            )}
            {typed.problem && (
              <div className="dialog-note" role="alert">
                {typed.problem}
              </div>
            )}
            {efforts.length > 0 && (
              <Dropdown
                className="dd-dialog"
                title="Reasoning effort"
                value={efforts.some((r) => r.value === effort) ? effort : ""}
                options={efforts}
                onChange={setEffort}
              />
            )}
          </>
        )}

        <input
          className="dialog-input"
          placeholder="Name (optional)"
          autoFocus
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />

        <label
          className={`dialog-toggle ${worktreeAllowed ? "" : "disabled"}`}
          title={
            !gitOk
              ? "Not a git repository"
              : agentMeta(agent).supportsWorktree
                ? ""
                : `Worktrees aren't supported for ${agentMeta(agent).label} yet`
          }
        >
          <input
            type="checkbox"
            checked={(useWorktree || isolated) && worktreeAllowed}
            disabled={!worktreeAllowed || isolated}
            onChange={(e) => setUseWorktree(e.target.checked)}
          />
          <span>Run in its own git worktree</span>
        </label>

        {!conductor && (
          <label
            className={`dialog-toggle ${worktreeAllowed ? "" : "disabled"}`}
            title={
              worktreeAllowed
                ? `It reads nothing but its own work: no other session, no project, profile or global memory, no vault, no app control, machines, services or plugin tools. ${ISOLATION_CAVEAT}`
                : ISOLATED_NEEDS_WORKTREE
            }
          >
            <input
              type="checkbox"
              checked={isolated && worktreeAllowed}
              disabled={!worktreeAllowed}
              onChange={(e) => setIsolated(e.target.checked)}
            />
            <span>Isolated (reads only its own work)</span>
          </label>
        )}

        <label
          className="dialog-toggle"
          title="The same marks as the session menu's Mark sensitive, set before the session first starts: no other agent, room or phone reads it, and it stays on local endpoints where its agent has one."
        >
          <input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />
          <span>Sensitive (no other agent or phone can read it)</span>
        </label>

        {mcpCandidates.length > 0 && (
          <fieldset className="mcp-picker">
            <legend>MCP servers</legend>
            {mcpCandidates.map((s) => (
              <label key={s.name} className="dialog-toggle">
                <input
                  type="checkbox"
                  checked={!mcpOff.includes(s.name)}
                  onChange={(e) =>
                    setMcpOff((prev) =>
                      e.target.checked ? prev.filter((n) => n !== s.name) : [...prev, s.name],
                    )
                  }
                />
                <span>{s.name}</span>
              </label>
            ))}
            <div className="dialog-note">
              Every server loads into every session that allows it, so each one costs memory
              per session. Unchecking any server restricts this session to exactly those left
              checked — including servers this repo configures itself.
            </div>
          </fieldset>
        )}

        {!anyReady && (
          <div className="dialog-note">No agents installed — install one to start.</div>
        )}

        <div className="dialog-actions">
          <button onClick={onCancel}>Cancel</button>
          <button
            className="primary"
            onClick={submit}
            disabled={(conductor ? !isReady("claude") : !isReady(agent)) || !!typed.problem}
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
