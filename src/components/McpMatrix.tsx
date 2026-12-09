import { explain } from "../tell";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";
import { useStore } from "../store";
import type { McpServer } from "../agents";
import { Dropdown } from "./Dropdown";
import { agentMeta, type AgentId } from "../agents";
import { AgentGlyph } from "./AgentGlyph";
import { PlusIcon } from "./Icons";
import { Button, ButtonRow, Notice, SettingsSection } from "./ui";
// "../agents/index", not "../agents": that name is src/agents.ts, the agent CLI list.
import { checkService, ConnectDialog, disconnectService, signInService, useConnectedServices } from "../agents/index";
import { disconnectQuestion, outcomeLine, serviceRowState, unlistedServices } from "../serviceRows";
import { confirmDialog } from "../confirmDialog";

/**
 * MCP server registry matrix.
 * Rows = registered servers; columns = installed agents (found = true).
 * Each cell is a toggle: off / on (✓) / pending (…) / error (red, title=msg).
 * Arrow keys implement ARIA grid roving tabindex.
 */
export function McpMatrix() {
  const mcpServers   = useStore((s) => s.mcpServers);
  const mcpEnabled   = useStore((s) => s.mcpEnabled);
  const mcpBusy      = useStore((s) => s.mcpBusy);
  const agents       = useStore((s) => s.agents);
  const addMcpServer    = useStore((s) => s.addMcpServer);
  const removeMcpServer = useStore((s) => s.removeMcpServer);
  const setMcpEnabled   = useStore((s) => s.setMcpEnabled);

  // Only show columns for agents that are installed AND support MCP management.
  const cols: AgentId[] = (agents ?? [])
    .filter((a) => a.found && agentMeta(a.id).supportsMcp)
    .map((a) => a.id);

  // Installed agents Conduit can't manage MCP for yet (e.g. OpenCode) — surfaced as a note.
  const mcpUnsupported: string[] = (agents ?? [])
    .filter((a) => a.found && !agentMeta(a.id).supportsMcp)
    .map((a) => agentMeta(a.id).label);

  // Roving tabindex: [rowIdx (1-based data rows), colIdx (0 = name, 1..n = agents, n+1 = remove)]
  const [focusPos, setFocusPos] = useState<[number, number]>([1, 0]);

  // totalCols = name + agent-cols + remove
  const totalCols = cols.length + 2;

  const moveFocus = (ri: number, ci: number) => {
    const nr = Math.max(1, Math.min(ri, mcpServers.length));
    const nc = Math.max(0, Math.min(ci, totalCols - 1));
    setFocusPos([nr, nc]);
    // Imperatively focus after React updates the DOM tabIndex values.
    requestAnimationFrame(() => {
      const grid = document.querySelector<HTMLElement>(".mcp-grid");
      if (!grid) return;
      const rows = grid.querySelectorAll<HTMLElement>('[role="row"]');
      const row  = rows[nr]; // row[0]=header, row[1+]=data
      if (!row) return;
      const cells = row.querySelectorAll<HTMLElement>('[role="gridcell"]');
      const cell  = cells[nc];
      if (!cell) return;
      const tgt = cell.querySelector<HTMLElement>("button") ?? cell;
      tgt.focus();
    });
  };

  const onCellKey = (
    e: React.KeyboardEvent,
    ri: number,
    ci: number,
  ) => {
    const dir: Record<string, [number, number]> = {
      ArrowDown:  [ri + 1, ci],
      ArrowUp:    [ri - 1, ci],
      ArrowRight: [ri, ci + 1],
      ArrowLeft:  [ri, ci - 1],
    };
    if (!(e.key in dir)) return;
    e.preventDefault();
    const [nr, nc] = dir[e.key];
    moveFocus(nr, nc);
  };

  // ---- Add-form state ----
  const [formOpen, setFormOpen] = useState(false);
  const [fname,      setFname]      = useState("");
  const [ftransport, setFtransport] = useState<"stdio" | "http">("stdio");
  const [fcmd,       setFcmd]       = useState("");
  const [fargs,      setFargs]      = useState("");
  const [furl,       setFurl]       = useState("");
  const [fenv,       setFenv]       = useState(""); // KEY=value lines
  const [ferr,       setFerr]       = useState<string | null>(null);

  const resetForm = () => {
    setFname(""); setFtransport("stdio"); setFcmd(""); setFargs("");
    setFurl(""); setFenv(""); setFerr(null);
  };

  const handleSubmit = () => {
    const name = fname.trim();
    if (!name) { setFerr("Name is required"); return; }
    if (ftransport === "stdio" && !fcmd.trim()) { setFerr("Command is required for stdio"); return; }
    if (ftransport === "http"  && !furl.trim()) { setFerr("URL is required for http"); return; }

    const envPairs: [string, string][] = fenv.trim()
      ? fenv.trim().split("\n")
          .map((line): [string, string] => {
            const eq = line.indexOf("=");
            return eq < 0
              ? [line.trim(), ""]
              : [line.slice(0, eq).trim(), line.slice(eq + 1).trim()];
          })
          .filter(([k]) => k.length > 0)
      : [];

    const server: McpServer = {
      name,
      transport: ftransport,
      ...(ftransport === "stdio"
        ? { command: fcmd.trim(), args: fargs.trim() ? fargs.trim().split(/\s+/) : [] }
        : { url: furl.trim() }),
      env: envPairs,
    };

    const err = addMcpServer(server);
    if (err) { setFerr(err); return; }
    resetForm();
    setFormOpen(false);
  };

  // Removing a server takes it out of every agent it was switched on for, and its
  // definition (command, address, environment) is not kept anywhere to put back.
  const removeServer = async (name: string) => {
    const on = (mcpEnabled[name] ?? []).length;
    const ok = await confirmDialog(
      `Remove the MCP server "${name}"?\n\n${
        on > 0 ? `It is taken out of ${on === 1 ? "1 agent" : `${on} agents`}. ` : ""
      }Its command or address is not kept: to use it again you add it again.`,
    );
    if (ok) await removeMcpServer(name);
  };

  // ---- Services: connected in the agents engine, listed here as servers ----
  // The list is kept in step by `useServiceSync` (always mounted, App.tsx); this page only
  // draws it. What each row says and offers is `serviceRows.ts`.
  const pushToast = useStore((s) => s.pushToast);
  const agentsEnabled = useStore((s) => s.agentsEnabled);
  const { services, awayFromHome, error: servicesError } = useConnectedServices();
  const [connecting, setConnecting] = useState(false);
  const unlisted = useMemo(() => unlistedServices(mcpServers, services), [mcpServers, services]);
  // Which service is being signed in to, checked or disconnected right now.
  const [serviceBusy, setServiceBusy] = useState<Record<string, "sign-in" | "check" | "disconnect">>({});

  const serviceDo = async (connectorId: string, name: string, what: "sign-in" | "check" | "disconnect") => {
    if (serviceBusy[connectorId]) return;
    if (what === "disconnect") {
      const on = mcpServers.find((x) => x.serviceId === connectorId);
      const agentsOn = on ? (mcpEnabled[on.name] ?? []).length : 0;
      if (!(await confirmDialog(disconnectQuestion(name, agentsOn)))) return;
    }
    setServiceBusy((b) => ({ ...b, [connectorId]: what }));
    try {
      if (what === "sign-in") pushToast(outcomeLine(what, name, await signInService(connectorId)));
      else if (what === "check") pushToast(outcomeLine(what, name, await checkService(connectorId)));
      // A service is removed where it lives, in the engine. Its row then goes by the sync,
      // which also takes it out of every agent it was on. Removing only the row would see
      // it listed again a moment later.
      else await disconnectService(connectorId);
    } catch (e) {
      const verb = what === "sign-in" ? "start signing in to" : what === "check" ? "check" : "disconnect";
      pushToast(explain(`${verb} ${name}`, e, "service"), "error");
    } finally {
      setServiceBusy((b) => {
        const next = { ...b };
        delete next[connectorId];
        return next;
      });
    }
  };

  const serviceAction = (connectorId: string, name: string, action: "sign-in" | "check" | null) => {
    if (!action) return null;
    const busy = serviceBusy[connectorId];
    return (
      <Button
        className="mcp-service-action"
        disabled={busy !== undefined}
        onClick={() => void serviceDo(connectorId, name, action)}
      >
        {action === "sign-in"
          ? busy === "sign-in" ? "Opening your browser…" : "Sign in"
          : busy === "check" ? "Checking…" : "Check again"}
      </Button>
    );
  };

  const rowStyle: CSSProperties = {
    gridTemplateColumns: `1fr repeat(${cols.length}, 52px) 34px`,
  };

  return (
    <div className="mcp-matrix-wrap">
      {/* Scope disclaimer */}
      <p className="mcp-scope-note">
        Writing user-scope MCP — the agent may still prompt to approve a server on first use.
      </p>
      {mcpUnsupported.length > 0 && (
        <p className="mcp-scope-note">
          MCP management for {mcpUnsupported.join(", ")} is coming soon.
        </p>
      )}

      {/* With agents switched off the reads answer "switched off": said once, plainly,
          since services already on for an agent stop answering until it is back on. */}
      {servicesError && <p className="mcp-scope-note">Services: {servicesError}</p>}
      {awayFromHome && (
        <p className="mcp-scope-note">
          The agents engine is not on its usual port, so a newly connected service cannot
          be switched on for an agent until Conduit is restarted.
        </p>
      )}
      {/* The catalogue and its sign-in are the engine's (src/agents). Once a service is
          connected it appears below as a row, by the sync above. */}
      <ConnectDialog open={connecting} onClose={() => setConnecting(false)} onConnected={() => setConnecting(false)} />

      {/* ARIA grid */}
      <div role="grid" aria-label="MCP server enable matrix" className="mcp-grid">

        {/* Header row */}
        <div role="row" className="mcp-row mcp-header-row" style={rowStyle}>
          <div role="columnheader" className="mcp-cell mcp-name-cell mcp-col-header">
            Server
          </div>
          {cols.map((agId) => (
            <div key={agId} role="columnheader" className="mcp-cell mcp-agent-cell mcp-col-header">
              <AgentGlyph id={agId} size={16} />
              <span className="mcp-col-label">{agentMeta(agId).label.split(" ")[0]}</span>
            </div>
          ))}
          <div role="columnheader" className="mcp-cell mcp-remove-cell mcp-col-header" />
        </div>

        {/* Data rows */}
        {mcpServers.map((server, ri) => {
          const svc = server.serviceId ? serviceRowState(server.serviceId, services) : null;
          return (
          <div
            key={server.name}
            role="row"
            className={"mcp-row mcp-data-row" + (svc && svc.tone !== "ok" ? " mcp-row-trouble" : "")}
            style={rowStyle}
          >

            {/* Name cell */}
            <div
              role="gridcell"
              className="mcp-cell mcp-name-cell"
              tabIndex={focusPos[0] === ri + 1 && focusPos[1] === 0 ? 0 : -1}
              onFocus={() => setFocusPos([ri + 1, 0])}
              onKeyDown={(e) => onCellKey(e, ri + 1, 0)}
            >
              <span className="mcp-server-name">{server.name}</span>
              <span className={"mcp-server-desc" + (svc ? ` mcp-service-${svc.tone}` : "")} title={svc ? svc.line : undefined}>
                {/* A service's address carries its key: say what it is, never show it. */}
                {svc
                  ? svc.line
                  : server.transport === "stdio"
                    ? server.command
                    : server.url}
              </span>
              {svc && server.serviceId && serviceAction(server.serviceId, server.name, svc.action)}
            </div>

            {/* Agent toggle cells */}
            {cols.map((agId, ci) => {
              const bkey    = `${server.name}:${agId}`;
              const busy    = mcpBusy[bkey];
              const enabled = (mcpEnabled[server.name] ?? []).includes(agId);
              const isPending = busy === "pending";
              const errEntry  = typeof busy === "object" && busy !== null ? busy : null;
              // A service that cannot answer now is not switched ON for an agent (the agent
              // would store an address that does nothing). Switching off always works.
              const blocked = !enabled && svc !== null && !svc.canSwitchOn;
              return (
                <div
                  key={agId}
                  role="gridcell"
                  className="mcp-cell mcp-agent-cell"
                  tabIndex={focusPos[0] === ri + 1 && focusPos[1] === ci + 1 ? 0 : -1}
                  title={errEntry ? errEntry.error : blocked ? `${server.name} is not working now, so it cannot be switched on for an agent` : undefined}
                  onFocus={() => setFocusPos([ri + 1, ci + 1])}
                  onKeyDown={(e) => onCellKey(e, ri + 1, ci + 1)}
                >
                  <button
                    className={
                      "mcp-toggle" +
                      (enabled ? " on" : "") +
                      (isPending ? " pending" : "") +
                      (errEntry  ? " error"   : "")
                    }
                    disabled={isPending || blocked}
                    role="checkbox"
                    aria-checked={enabled}
                    aria-label={`${enabled ? "Disable" : "Enable"} ${server.name} for ${agentMeta(agId).label}`}
                    onClick={() => void setMcpEnabled(server.name, agId, !enabled)}
                  >
                    {isPending ? <span className="mcp-spin">⟳</span> : enabled ? "✓" : ""}
                  </button>
                </div>
              );
            })}

            {/* Remove cell */}
            <div
              role="gridcell"
              className="mcp-cell mcp-remove-cell"
              tabIndex={focusPos[0] === ri + 1 && focusPos[1] === cols.length + 1 ? 0 : -1}
              onFocus={() => setFocusPos([ri + 1, cols.length + 1])}
              onKeyDown={(e) => onCellKey(e, ri + 1, cols.length + 1)}
            >
              <button
                className="mcp-remove-btn"
                aria-label={`${server.serviceId ? "Disconnect" : "Remove"} ${server.name}`}
                title={
                  server.serviceId
                    ? `Disconnect ${server.name}: its sign-in is forgotten and it leaves every agent`
                    : `Remove ${server.name}`
                }
                disabled={server.serviceId ? serviceBusy[server.serviceId] !== undefined : false}
                onClick={() =>
                  void (server.serviceId
                    ? serviceDo(server.serviceId, server.name, "disconnect")
                    : removeServer(server.name))
                }
              >
                ✕
              </button>
            </div>
          </div>
          );
        })}

        {/* Connected services with no row in the list (serviceRows.ts `unlistedServices`):
            drawn so each still has its state and a way out. No switches: there is no
            address to hand an agent for them now. */}
        {unlisted.map((service) => {
          const st = serviceRowState(service.connectorId, services);
          return (
            <div key={service.connectorId} role="row" className="mcp-row mcp-data-row mcp-row-trouble" style={rowStyle}>
              <div role="gridcell" className="mcp-cell mcp-name-cell">
                <span className="mcp-server-name">{service.name}</span>
                <span className={`mcp-server-desc mcp-service-${st.tone}`} title={st.line}>
                  {st.line}
                  {st.tone === "ok" && awayFromHome ? " · no agent can be given it until Conduit is restarted" : ""}
                </span>
                {serviceAction(service.connectorId, service.name, st.action)}
              </div>
              {cols.map((agId) => (
                <div key={agId} role="gridcell" className="mcp-cell mcp-agent-cell" aria-label="Not available" />
              ))}
              <div role="gridcell" className="mcp-cell mcp-remove-cell">
                <button
                  className="mcp-remove-btn"
                  aria-label={`Disconnect ${service.name}`}
                  title={`Disconnect ${service.name}: its sign-in is forgotten`}
                  disabled={serviceBusy[service.connectorId] !== undefined}
                  onClick={() => void serviceDo(service.connectorId, service.name, "disconnect")}
                >
                  ✕
                </button>
              </div>
            </div>
          );
        })}

        {/* Empty state */}
        {mcpServers.length === 0 && unlisted.length === 0 && (
          <div role="row" className="mcp-row" style={rowStyle}>
            <div role="gridcell" className="mcp-cell mcp-empty">
              Nothing here yet. Connect a service, or add a local server.
            </div>
          </div>
        )}
      </div>

      {/* Add-server form */}
      {!formOpen ? (
        <ButtonRow>
          {agentsEnabled && (
            <Button variant="secondary" onClick={() => setConnecting(true)}>
              <PlusIcon size={11} />
              Connect a service
            </Button>
          )}
          <Button variant="secondary" onClick={() => setFormOpen(true)}>
            <PlusIcon size={11} />
            Add a local server
          </Button>
        </ButtonRow>
      ) : (
        <SettingsSection title="Add MCP server" flush>
          <div className="mcp-form">
            <div className="mcp-form-field">
              <label className="mcp-form-label">Name</label>
              <input
                className="ui-input"
                value={fname}
                onChange={(e) => { setFname(e.target.value); setFerr(null); }}
                placeholder="context7"
                autoFocus
              />
            </div>
            <div className="mcp-form-field">
              <label className="mcp-form-label">Transport</label>
              <Dropdown
                className="dd-dialog"
                value={ftransport}
                options={[
                  { value: "stdio", label: "stdio" },
                  { value: "http", label: "http" },
                ]}
                onChange={(v) => setFtransport(v as "stdio" | "http")}
              />
            </div>
            {ftransport === "stdio" ? (
              <>
                <div className="mcp-form-field">
                  <label className="mcp-form-label">Command</label>
                  <input
                    className="ui-input mono"
                    value={fcmd}
                    onChange={(e) => { setFcmd(e.target.value); setFerr(null); }}
                    placeholder="npx"
                  />
                </div>
                <div className="mcp-form-field">
                  <label className="mcp-form-label">Args</label>
                  <input
                    className="ui-input mono"
                    value={fargs}
                    onChange={(e) => setFargs(e.target.value)}
                    placeholder="-y @upstash/context7-mcp"
                  />
                </div>
              </>
            ) : (
              <div className="mcp-form-field">
                <label className="mcp-form-label">URL</label>
                <input
                  className="ui-input mono"
                  value={furl}
                  onChange={(e) => { setFurl(e.target.value); setFerr(null); }}
                  placeholder="https://example.com/mcp"
                />
              </div>
            )}
            <div className="mcp-form-field">
              <label className="mcp-form-label">Env vars</label>
              <textarea
                className="ui-textarea"
                value={fenv}
                onChange={(e) => setFenv(e.target.value)}
                placeholder={"KEY=value\nANOTHER=value"}
                rows={2}
              />
            </div>
            {ferr && <Notice tone="error">{ferr}</Notice>}
            <ButtonRow align="end">
              <Button variant="ghost" onClick={() => { resetForm(); setFormOpen(false); }}>Cancel</Button>
              <Button variant="primary" onClick={handleSubmit}>Add</Button>
            </ButtonRow>
          </div>
        </SettingsSection>
      )}
    </div>
  );
}
