import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore, type Account } from "../store";
import { agentMeta, type AgentId } from "../agents";
import { Dropdown } from "./Dropdown";
import { confirmDialog } from "../confirmDialog";
import { accountRemovalPrompt, accountUse } from "../accountRemoval";
import { accountOptionLabel } from "../accountHealth";
import { Badge, Button, ButtonRow, Notice, SettingRow, SettingsSection } from "./ui";

/** Agents that support multi-account today. The rest is deferred, so they are
 *  intentionally not offered here — see the multi-account design doc.
 *
 *  The bar for membership is a working `account_env` on the Rust adapter, i.e. the agent
 *  can actually be pointed at a different profile. Claude and agy redirect HOME to a
 *  profile root; Command Code does the same, because it resolves its config root from
 *  HOME/USERPROFILE and ships no config-dir override to use instead. Hermes qualifies for
 *  the opposite reason: it DOES ship one (`HERMES_HOME`), so it is pointed at a profile
 *  without touching HOME at all. */
const MANAGED_AGENTS: AgentId[] = ["claude", "antigravity", "commandcode", "hermes"];

/** Turn a picked path into a short label ("...\.claude-personal\.claude" -> "Personal"). */
function labelFromPath(picked: string): string {
  const clean = picked.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  let base = parts[parts.length - 1] || "Account";
  // A profile is named by the directory ABOVE its config dir, so step up out of any of
  // them. Without `.commandcode` here every Command Code account would be labelled
  // "Commandcode" instead of the profile it belongs to.
  if (base === ".claude" || base === ".commandcode" || base === ".hermes") {
    base = parts[parts.length - 2] || "Account";
  }
  base = base.replace(/^\./, "").replace(/^claude-?/, "") || "Account";
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Settings > Accounts: register agent accounts, tag which agents each is signed in for,
 *  and choose the default account per agent (globally and per project). Off by default —
 *  with no accounts registered, every session inherits your normal agent config. */
export function AccountList() {
  const accounts = useStore((s) => s.accounts);
  const defaultAccounts = useStore((s) => s.defaultAccounts);
  const missingAccounts = useStore((s) => s.missingAccounts);
  const projects = useStore((s) => s.projects);
  const loadAccounts = useStore((s) => s.loadAccounts);
  const discoverAccounts = useStore((s) => s.discoverAccounts);
  const addAccount = useStore((s) => s.addAccount);
  const removeAccount = useStore((s) => s.removeAccount);
  const setDefaultAccount = useStore((s) => s.setDefaultAccount);
  const setProjectDefaultAccount = useStore((s) => s.setProjectDefaultAccount);
  const setAccountAgents = useStore((s) => s.setAccountAgents);

  const [candidates, setCandidates] = useState<Account[]>([]);
  // True once "Detect accounts" has answered, so finding nothing new can be said.
  const [detected, setDetected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const registeredDirs = new Set(accounts.map((a) => a.configDir));
  const freshCandidates = candidates.filter((c) => !registeredDirs.has(c.configDir));
  const eligible = (agent: AgentId) => accounts.filter((a) => a.agents.includes(agent));
  const isMissing = (id: string) => missingAccounts.includes(id);
  /** A picker row: a missing account is named as such and cannot be newly chosen. One
   *  that is ALREADY the value stays listed, so the control shows what is stored. */
  const option = (a: Account) => ({
    value: a.id,
    label: accountOptionLabel(a.label, isMissing(a.id)),
    disabled: isMissing(a.id),
    hint: isMissing(a.id) ? `${a.configDir} was not found` : undefined,
  });

  const add = async (label: string, configDir: string) => {
    setError(await addAccount(label, configDir));
  };
  const detect = async () => {
    setError(null);
    setCandidates(await discoverAccounts());
    setDetected(true);
  };
  // One click used to unpin every session from the account with no word about it. Those
  // sessions then start fresh: their conversations stay in the removed account's folder.
  const remove = async (a: Account) => {
    const st = useStore.getState();
    const use = accountUse(a.id, st.projects, st.defaultAccounts, st.rootChats);
    if (!(await confirmDialog(accountRemovalPrompt(a.label, use)))) return;
    await removeAccount(a.id);
  };
  const pickAndAdd = async () => {
    setError(null);
    const picked = await open({ directory: true, title: "Select an account config folder" });
    if (typeof picked === "string") await add(labelFromPath(picked), picked);
  };

  const toggleAgentTag = (a: Account, agent: AgentId, on: boolean) => {
    const next = on ? [...a.agents, agent] : a.agents.filter((x) => x !== agent);
    void setAccountAgents(a.id, next);
  };

  return (
    <div className="account-list">
      <p className="settings-intro">
        Register additional agent accounts so sessions can run under different logins — for
        example two Claude accounts to spread token usage. Tag which agents each account is
        signed in for, then pick a default per agent (globally and per project). Leave this
        empty and every session uses your normal config.
      </p>

      {/* ---- Registry: one row per account, with editable agent tags ---- */}
      <div className="agent-list">
        {accounts.length === 0 && (
          <div className="agent-list-row">
            <div className="agent-list-main">
              <div className="agent-list-meta">
                No extra accounts yet. Detect or add one below.
              </div>
            </div>
          </div>
        )}
        {accounts.map((a) => (
          <div key={a.id} className="agent-list-row">
            <div className="agent-list-main">
              <div className="agent-list-name">
                {a.label}{" "}
                {isMissing(a.id) && (
                  <Badge tone="bad" title="This folder is not on disk right now">
                    folder not found
                  </Badge>
                )}
              </div>
              <div className="agent-list-meta">{a.configDir}</div>
              {isMissing(a.id) && (
                <div className="agent-list-meta account-missing-note">
                  Sessions set to this account run on your normal login until the folder is
                  back. If it moved, remove this account and add it again from its new place.
                </div>
              )}
              <div className="account-tags">
                {MANAGED_AGENTS.map((agent) => (
                  <label key={agent} className="account-tag-check">
                    <input
                      type="checkbox"
                      checked={a.agents.includes(agent)}
                      onChange={(e) => toggleAgentTag(a, agent, e.target.checked)}
                    />
                    {agentMeta(agent).label}
                  </label>
                ))}
              </div>
            </div>
            <Button
              variant="danger"
              aria-label={`Remove ${a.label}`}
              onClick={() => void remove(a)}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <ButtonRow align="start">
        <Button onClick={() => void detect()}>Detect accounts</Button>
        <Button variant="ghost" onClick={() => void pickAndAdd()}>
          Add by path…
        </Button>
      </ButtonRow>

      {detected && freshCandidates.length === 0 && (
        <Notice>No other account folders were found. Use "Add by path" for one kept elsewhere.</Notice>
      )}

      {freshCandidates.length > 0 && (
        <div className="account-candidates">
          <div className="account-candidates-title">Detected (not yet added)</div>
          <div className="agent-list">
            {freshCandidates.map((c) => (
              <div key={c.configDir} className="agent-list-row">
                <div className="agent-list-main">
                  <div className="agent-list-name">{c.label}</div>
                  <div className="agent-list-meta">{c.configDir}</div>
                </div>
                <Button onClick={() => void add(c.label, c.configDir)}>Add</Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ---- Global default per agent ---- */}
      {accounts.length > 0 && (
        <SettingsSection title="Default account per agent">
          {MANAGED_AGENTS.map((agent) => {
            const opts = eligible(agent);
            if (opts.length === 0) return null;
            return (
              <SettingRow
                key={agent}
                title={agentMeta(agent).label}
                trailing={
                  <Dropdown
                    className="dd-account"
                    value={defaultAccounts[agent] ?? ""}
                    options={[
                      { value: "", label: "Default (your normal config)" },
                      ...opts.map(option),
                    ]}
                    onChange={(v) => void setDefaultAccount(agent, v || null)}
                  />
                }
              />
            );
          })}
        </SettingsSection>
      )}

      {/* ---- Per-project defaults (beat the global default) ---- */}
      {accounts.length > 0 && projects.length > 0 && (
        <SettingsSection
          title="Per-project defaults"
          description="Override the global default for one project. Blank = use the global default."
          flush
        >
          {projects.map((p) => {
            const rows = MANAGED_AGENTS.map((agent) => {
              const opts = eligible(agent);
              if (opts.length === 0) return null;
              return (
                <SettingRow
                  key={agent}
                  title={agentMeta(agent).label}
                  trailing={
                    <Dropdown
                      className="dd-account"
                      value={p.defaultAccounts?.[agent] ?? ""}
                      options={[
                        { value: "", label: "Use global default" },
                        ...opts.map(option),
                      ]}
                      onChange={(v) => void setProjectDefaultAccount(p.id, agent, v || null)}
                    />
                  }
                />
              );
            }).filter(Boolean);
            if (rows.length === 0) return null;
            return (
              <div key={p.id} className="account-project-block">
                <div className="account-project-name">{p.name}</div>
                <div className="ui-section-body">{rows}</div>
              </div>
            );
          })}
        </SettingsSection>
      )}
    </div>
  );
}
