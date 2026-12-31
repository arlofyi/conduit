import { MemorySettings } from "./MemorySettings";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CloseIcon, SearchIcon } from "./Icons";
import {
  FIRST_SETTINGS_TAB,
  SECTIONS,
  groupSections,
  matchSections,
  withPluginSections,
  type AnySettingsTab,
  type SettingsSection,
} from "../settingsNav";
import { useStore } from "../store";
import { usePoint } from "../extensions/usePoint";
import { activeTabOr } from "../extensions/select";
import { PluginSlot } from "../plugins/app/PluginSlot";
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
import { DocsSettings } from "./DocsSettings";

export type { SettingsTab } from "../settingsNav";

/**
 * Settings: sections on the left under a search box, one page on the right under its
 * title. The look is Conduit Rooms' settings pane, written in Tailwind (`tw:` prefix,
 * see tailwind.css). The pages themselves are unchanged components.
 */
export function Settings({
  onClose,
  initialTab,
}: {
  onClose: () => void;
  initialTab?: AnySettingsTab;
}) {
  const [tabState, setTabState] = useState<AnySettingsTab>(initialTab ?? FIRST_SETTINGS_TAB);
  // The store remembers the page, so closing and reopening Settings comes back to the
  // page that was showing. It used to remember only pages opened by a command, and the
  // sidebar's clicks were forgotten.
  const rememberTab = useStore((s) => s.setSettingsTab);
  const setTab = (id: AnySettingsTab) => {
    setTabState(id);
    rememberTab(id);
  };
  // A command that names a page while Settings is already open (Conduit -> About).
  useEffect(() => {
    if (initialTab) setTabState(initialTab);
  }, [initialTab]);
  const pages = usePoint("settingsPages");
  const sections = useMemo(() => withPluginSections(pages), [pages]);
  // A stored tab naming a plugin page that is gone falls back to the default.
  const tab = activeTabOr(tabState, SECTIONS.map((s) => s.id), pages, FIRST_SETTINGS_TAB) as AnySettingsTab;
  useEffect(() => {
    if (tab !== tabState) setTabState(tab);
  }, [tab, tabState]);
  const pluginPage = tab.startsWith("plugin:")
    ? pages.find((p) => `plugin:${p.id}` === tab)
    : undefined;
  const [typed, setTyped] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const typedRef = useRef(typed);
  typedRef.current = typed;

  const shown = matchSections(typed, sections);
  const searching = typed.trim().length > 0;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target;
      const inField =
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        (t instanceof HTMLElement && t.isContentEditable);
      if (e.key === "Escape") {
        // Escape clears a search first, and closes Settings only when there is none.
        if (typedRef.current) setTyped("");
        else onClose();
      } else if (e.key === "/" && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Settings takes the keyboard while it is open and gives it back after. Left where it was,
  // Escape and everything typed went to the agent in the terminal behind.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!dialogRef.current?.contains(before)) dialogRef.current?.focus();
    return () => before?.focus();
  }, []);

  const pick = (id: AnySettingsTab) => {
    setTyped("");
    setTab(id);
  };

  return (
    <div
      className="tw:fixed tw:inset-0 tw:z-[1000] tw:flex tw:items-center tw:justify-center tw:bg-scrim tw:p-6 tw:backdrop-blur-[2px] tw:animate-fade-in"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="tw:outline-none tw:flex tw:h-[min(88vh,760px)] tw:w-full tw:max-w-[860px] tw:overflow-hidden tw:rounded-modal tw:border tw:border-line-strong/60 tw:bg-panel tw:font-sans tw:shadow-modal tw:animate-dialog-in"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <aside className="tw:flex tw:w-[196px] tw:shrink-0 tw:flex-col tw:border-r tw:border-line tw:bg-sidebar">
          <SearchBox
            inputRef={searchRef}
            value={typed}
            onChange={setTyped}
            onEnter={() => shown[0] && pick(shown[0].id)}
          />
          <NavList sections={shown} current={tab} searching={searching} typed={typed.trim()} onPick={pick} />
        </aside>

        <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
          <header className="tw:flex tw:h-12 tw:shrink-0 tw:items-center tw:gap-3 tw:border-b tw:border-line/70 tw:pl-6 tw:pr-3">
            <h2 className="tw:truncate tw:text-heading tw:font-semibold tw:text-bright">
              {sections.find((s) => s.id === tab)?.label ?? "Settings"}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              title="Close"
              className="tw:ml-auto tw:inline-flex tw:size-7 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-control tw:text-dim tw:transition-colors tw:duration-100 tw:hover:bg-selection tw:hover:text-bright"
            >
              <CloseIcon size={13} />
            </button>
          </header>

          {/* Keyed by tab, so each page starts at its top and fades in. */}
          <div
            key={tab}
            className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-2.5 tw:overflow-y-auto tw:px-6 tw:pb-6 tw:pt-4 tw:animate-fade-in"
          >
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
                  inherits; a single session's model and reasoning are set in the right
                  column, under Session, in its Model section. API keys are held in memory
                  for this run only and never written to disk.
                </p>
                <EndpointsPanel />
              </>
            )}
            {tab === "commandcode" && <CommandCodePanel />}
            {tab === "routing" && <RoutingPanel />}
            {tab === "orchestration" && <OrchestrationPanel openRouting={() => setTab("routing")} />}
            {tab === "formatting" && <FormatPrefsPanel />}
            {tab === "docs" && (
              <>
                <p className="settings-intro">
                  Docs opens your Obsidian vault: a folder of plain markdown notes you own.
                </p>
                <DocsSettings />
              </>
            )}
            {tab === "memory" && (
              <>
                <p className="settings-intro">
                  What Conduit remembers, per scope: a session, its project, the project&rsquo;s
                  profile, and your notes. Agents record into their own session; wider scopes
                  receive only what you accept.
                </p>
                <MemorySettings />
              </>
            )}
            {tab === "security" && (
              <>
                <p className="settings-intro">
                  Multi-agent trust boundaries. A session marked sensitive runs in a silo no
                  other agent can read, whether or not private mode is on. Private mode adds
                  clearance levels; it is off by default.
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
            {tab === "machines" && (
              <>
                <p className="settings-intro">
                  Computers your agents may run commands on. Conduit signs in; agents never see a key or password.
                </p>
                <MachinesPanel />
              </>
            )}
            {tab === "about" && <AboutPanel />}
            {pluginPage && (
              <PluginSlot pluginId={pluginPage.pluginId} what={"settings:" + pluginPage.id}>
                <pluginPage.component />
              </PluginSlot>
            )}
            </ErrorBoundary>
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchBox({
  inputRef,
  value,
  onChange,
  onEnter,
}: {
  inputRef: React.Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
}) {
  return (
    <label className="tw:m-2.5 tw:mb-1.5 tw:flex tw:h-7 tw:shrink-0 tw:items-center tw:gap-1.5 tw:rounded-control tw:border tw:border-line tw:bg-panel tw:px-2 tw:text-dim tw:transition-colors tw:duration-100 tw:hover:border-accent-line tw:focus-within:border-accent tw:focus-within:text-mid">
      <SearchIcon size={12} />
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnter();
        }}
        placeholder="Search settings"
        aria-label="Search settings"
        spellCheck={false}
        autoComplete="off"
        className="tw:peer tw:min-w-0 tw:flex-1 tw:border-0 tw:bg-transparent tw:font-sans tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim"
      />
      {!value && (
        <kbd className="tw:inline-flex tw:h-4 tw:min-w-4 tw:items-center tw:justify-center tw:rounded-[4px] tw:border tw:border-line tw:px-1 tw:font-sans tw:text-micro tw:text-dim tw:peer-focus:hidden">
          /
        </kbd>
      )}
    </label>
  );
}

/** The sections, under their headings. Up and Down move through them, and the page follows. */
function NavList({
  sections,
  current,
  searching,
  typed,
  onPick,
}: {
  sections: readonly SettingsSection<AnySettingsTab>[];
  current: AnySettingsTab;
  searching: boolean;
  typed: string;
  onPick: (id: AnySettingsTab) => void;
}) {
  const step = (e: KeyboardEvent<HTMLElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (by === 0 || sections.length === 0) return;
    e.preventDefault();
    const at = sections.findIndex((s) => s.id === current);
    const next = sections[Math.min(sections.length - 1, Math.max(0, at + by))];
    onPick(next.id);
    // The pick clears a search, which redraws the list: focus once it has.
    const nav = e.currentTarget;
    requestAnimationFrame(() =>
      nav.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus(),
    );
  };

  // While searching the matches are one flat list, best first: a heading over one row is noise.
  const groups = searching ? [{ title: null, items: [...sections] }] : groupSections(sections);

  return (
    <nav
      aria-label="Settings sections"
      onKeyDown={step}
      className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:px-1.5 tw:pb-2"
    >
      {sections.length === 0 && (
        <p className="tw:px-2 tw:pt-3 tw:text-note tw:leading-relaxed tw:text-mid">
          No section mentions &ldquo;{typed}&rdquo;. Try a plainer word, like &ldquo;tmux&rdquo; or
          &ldquo;key&rdquo;.
        </p>
      )}
      {groups.map((g, i) => (
        <div key={g.title ?? `top-${i}`} className="tw:pt-1.5">
          {g.title && (
            <p className="tw:px-2 tw:pb-1 tw:pt-1.5 tw:text-micro tw:font-medium tw:uppercase tw:tracking-[0.06em] tw:text-dim">
              {g.title}
            </p>
          )}
          {g.items.map((item) => {
            const on = item.id === current;
            return (
              <button
                key={item.id}
                type="button"
                data-section={item.id}
                aria-current={on ? "page" : undefined}
                onClick={() => onPick(item.id)}
                // `settings-nav-item` carries no style: the e2e specs find the rows by it.
                className={
                  "settings-nav-item tw:flex tw:h-[26px] tw:w-full tw:cursor-pointer tw:items-center tw:rounded-row tw:px-2 tw:text-left tw:text-ui tw:transition-colors tw:duration-100 " +
                  (on ? "tw:bg-selection tw:text-bright" : "tw:text-mid tw:hover:bg-hover tw:hover:text-bright")
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
