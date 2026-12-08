import { useEffect, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { AgentList } from "./AgentList";
import { McpMatrix } from "./McpMatrix";
import { TelemetryToggle } from "./TelemetryToggle";
import { TelemetryPreview } from "./TelemetryPreview";
import { AboutPanel } from "./AboutPanel";
import { AccountList } from "./AccountList";
import { UsagePrefsPanel } from "./UsagePrefsPanel";
import { FormatPrefsPanel } from "./FormatPrefsPanel";
import { GeneralSettings } from "./GeneralSettings";
import { SessionSettings } from "./SessionSettings";
import { DocsSettings } from "./DocsSettings";
import { TerminalSettings } from "./TerminalSettings";
import { TrustPanel } from "./TrustPanel";
import { OpenCodePanel } from "./OpenCodePanel";
import { EndpointsPanel } from "./EndpointsPanel";
import { CommandCodePanel } from "./CommandCodePanel";
import { RoutingPanel } from "./RoutingPanel";
import { OrchestrationPanel } from "./OrchestrationPanel";
import { PluginsPanel } from "./PluginsPanel";
import { MobilePanel } from "./MobilePanel";
import { MachinesPanel } from "./MachinesPanel";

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
  | "security"
  | "privacy"
  | "plugins"
  | "mobile"
  | "machines"
  | "about";

/** Grouped sidebar navigation — scales past the point where flat tabs got unwieldy. */
const NAV: Array<{ group: string; items: Array<{ id: SettingsTab; label: string }> }> = [
  {
    group: "",
    items: [
      { id: "general", label: "General" },
      { id: "sessions", label: "Sessions" },
      { id: "terminal", label: "Terminal" },
    ],
  },
  {
    group: "Coding agents",
    items: [
      { id: "agents", label: "Agents" },
      { id: "localmodels", label: "Local models" },
      { id: "endpoints", label: "Model endpoints" },
      { id: "commandcode", label: "Command Code" },
      { id: "routing", label: "Routing" },
      { id: "orchestration", label: "Orchestration" },
      { id: "mcp", label: "MCP servers" },
    ],
  },
  {
    group: "Accounts",
    items: [
      { id: "accounts", label: "Agent accounts" },
      { id: "usage", label: "Usage display" },
    ],
  },
  {
    group: "Editor",
    items: [
      { id: "formatting", label: "Formatting" },
      { id: "docs", label: "Docs" },
    ],
  },
  {
    group: "Privacy & security",
    items: [
      { id: "security", label: "Security" },
      { id: "privacy", label: "Privacy" },
    ],
  },
  { group: "Extensions", items: [{ id: "plugins", label: "Plugins" }] },
  {
    group: "Devices",
    items: [
      { id: "mobile", label: "Mobile" },
      { id: "machines", label: "Machines" },
    ],
  },
  { group: "", items: [{ id: "about", label: "About" }] },
];

export function Settings({
  onClose,
  initialTab,
}: {
  onClose: () => void;
  initialTab?: SettingsTab;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "agents");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = NAV.flatMap((g) => g.items).find((i) => i.id === tab)?.label ?? "Settings";

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog settings"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="settings-frame">
          {/* Plain nav buttons (not tablist roles): every item is in the Tab order and
              activates with Enter/Space, without promising arrow-key semantics. */}
          <nav className="settings-nav" aria-label="Settings sections">
            {NAV.map((g) => (
              <div key={g.group || "misc"} className="settings-nav-section">
                {g.group && <div className="settings-nav-group">{g.group}</div>}
                {g.items.map((item) => (
                  <button
                    key={item.id}
                    className={`settings-nav-item${tab === item.id ? " on" : ""}`}
                    aria-current={tab === item.id ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="settings-content">
            <div className="settings-content-head">
              <span className="settings-content-title">{title}</span>
              <button className="settings-close" onClick={onClose} aria-label="Close">
                ✕
              </button>
            </div>
            <div className="settings-body">
              {/* Keyed by tab: a crashed section recovers by switching away and back, and
                  never takes the rest of Settings (or the app) down with it. */}
              <ErrorBoundary key={tab} name={`settings:${tab}`}>
              {tab === "general" && (
                <>
                  <p className="settings-intro">Startup and session behavior.</p>
                  <GeneralSettings />
                </>
              )}
              {tab === "sessions" && (
                <>
                  <p className="settings-intro">
                    When sessions start and stop on their own. A stopped session keeps its
                    conversation and scrollback; opening it, clicking into it or pressing a key
                    there resumes it where it left off.
                  </p>
                  <SessionSettings />
                </>
              )}
              {tab === "terminal" && (
                <>
                  <p className="settings-intro">How terminal panes are drawn.</p>
                  <TerminalSettings />
                </>
              )}
              {tab === "agents" && (
                <>
                  <p className="settings-intro">
                    Conduit runs whichever of these are installed on your PATH. Pick the default
                    for new sessions.
                  </p>
                  <AgentList />
                </>
              )}
              {tab === "accounts" && <AccountList />}
              {tab === "usage" && <UsagePrefsPanel />}
              {tab === "mcp" && <McpMatrix />}
              {tab === "localmodels" && (
                <>
                  <p className="settings-intro">
                    Run OpenCode sessions on your own GPU — Ollama, LM Studio, vLLM, llama.cpp,
                    OpenWebUI, or any OpenAI-compatible endpoint. Conduit detects and configures
                    it for you.
                  </p>
                  <OpenCodePanel />
                </>
              )}
              {tab === "endpoints" && (
                <>
                  <p className="settings-intro">
                    Point an agent at the endpoint of your choice — a local server (Ollama, LM
                    Studio, vLLM, llama.cpp, OpenWebUI), OpenRouter, or any other
                    OpenAI-compatible URL. This is the default every new session on that agent
                    inherits; a single session's model and reasoning are set from the Model tab
                    beside Git. API keys are held in memory for this run only and never written
                    to disk.
                  </p>
                  <EndpointsPanel />
                </>
              )}
              {tab === "commandcode" && <CommandCodePanel />}
              {tab === "routing" && <RoutingPanel />}
              {tab === "orchestration" && <OrchestrationPanel openRouting={() => setTab("routing")} />}
              {tab === "formatting" && <FormatPrefsPanel />}
              {tab === "security" && (
                <>
                  <p className="settings-intro">
                    Multi-agent trust boundaries. Turn on private mode to run sensitive work in a
                    local silo that no other agent can read. Off by default; when off, every
                    agent behaves normally.
                  </p>
                  <TrustPanel />
                </>
              )}
              {tab === "privacy" && (
                <>
                  <p className="settings-intro">
                    Conduit can send <strong>anonymous</strong> usage statistics — app version,
                    OS, and a random ID — so we can see how many people use it. No code, prompts,
                    file paths, project names, or personal data are ever sent.
                  </p>
                  <TelemetryToggle />
                  <TelemetryPreview />
                </>
              )}
              {tab === "plugins" && (
                <>
                  <p className="settings-intro">Community extensions.</p>
                  <PluginsPanel />
                </>
              )}
              {tab === "mobile" && (
                <>
                  <p className="settings-intro">
                    Read and drive your sessions from your phone over your private Tailscale network.
                  </p>
                  <MobilePanel />
                </>
              )}
              {tab === "docs" && (
                <>
                  <p className="settings-intro">
                    Docs opens your Obsidian vault: a folder of plain markdown notes you own.
                  </p>
                  <DocsSettings />
                </>
              )}
              {tab === "machines" && (
                <>
                  <p className="settings-intro">
                    Computers your agents may run commands on. Conduit signs in; agents never see a key or password.
                  </p>
                  <MachinesPanel />
                </>
              )}
              {tab === "about" && <AboutPanel />}
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
