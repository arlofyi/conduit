import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { copyText, explain, openExternal } from "../tell";
import type { AgentId, AgentInfo } from "../agents";
import { desktopOs } from "../platform";
import { StateMark } from "./StateMark";
import { Btn, Check, Copy, External, Step, StepFooter } from "./StepParts";
import {
  claudeReady,
  machineLead,
  machineTitle,
  setupRows,
  type FixStep,
  type SetupFacts,
  type SetupRow,
} from "./setupRows";

interface MachineStepProps {
  onBack: () => void;
  onNext: () => void;
}

const OS = desktopOs(typeof navigator === "undefined" ? "" : navigator.userAgent);

/**
 * What Conduit needs on this computer, and what it found. Anything missing comes with the
 * button or the line to paste that puts it right, and the page checks again by itself when
 * you come back from your terminal.
 *
 * Nothing here stops you going on: Conduit opens without any of it, and says where each
 * thing is missed.
 */
export function MachineStep({ onBack, onNext }: MachineStepProps) {
  const agents = useStore((s) => s.agents);
  const installAgent = useStore((s) => s.installAgent);

  const [facts, setFacts] = useState<SetupFacts>();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** The agent whose installer is running. One at a time: they share a package manager. */
  const [installing, setInstalling] = useState<AgentId | null>(null);
  const [installError, setInstallError] = useState<{ id: AgentId; says: string } | null>(null);
  const [browserInstalling, setBrowserInstalling] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const alive = useRef(true);
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    // One read at a time: a focus event during a check would only ask the same question.
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    try {
      const found = await invoke<SetupFacts>("setup_facts");
      if (!alive.current) return;
      setFacts(found);
      setError(null);
    } catch (e) {
      if (alive.current) setError(explain("check this computer", e, "setup-facts"));
    } finally {
      inFlight.current = false;
      if (alive.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void check();
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [check]);

  const install = async (id: AgentId) => {
    setInstalling(id);
    setInstallError(null);
    const failed = await installAgent(id);
    if (!alive.current) return;
    setInstalling(null);
    setInstallError(failed ? { id, says: failed } : null);
    void check();
  };

  /** The browser's driver: a download Conduit makes and checks itself. */
  const installBrowser = async () => {
    setBrowserInstalling(true);
    setBrowserError(null);
    try {
      await invoke("browser_lib_install");
    } catch (e) {
      if (alive.current) setBrowserError(String(e));
    }
    if (!alive.current) return;
    setBrowserInstalling(false);
    void check();
  };

  const claudeInstall = agents?.find((a) => a.id === "claude")?.installCommand ?? null;
  const ready = facts ? claudeReady(facts) : true;

  return (
    <Step
      title={machineTitle(OS)}
      lead={machineLead(facts)}
      footer={
        <StepFooter onBack={onBack} note={facts && "Rechecks when you come back."}>
          <Btn disabled={checking} onClick={() => void check()}>
            {checking && facts ? "Checking" : "Check again"}
          </Btn>
          <Btn variant={ready ? "primary" : "secondary"} autoFocus onClick={onNext}>
            {ready ? "Continue" : "Continue anyway"}
          </Btn>
        </StepFooter>
      }
    >
      {facts ? (
        <Found
          facts={facts}
          agents={agents ?? []}
          claudeInstall={claudeInstall}
          installing={installing}
          installError={installError}
          onInstall={(id) => void install(id)}
          browserInstalling={browserInstalling}
          browserError={browserError}
          onInstallBrowser={() => void installBrowser()}
        />
      ) : error ? (
        <div className="welcome-notice" role="alert">
          <p>
            Conduit could not look at this computer. {error} You can go on, and check later
            in Settings.
          </p>
          <Btn small onClick={() => void check()}>
            Try again
          </Btn>
        </div>
      ) : (
        <Looking />
      )}
    </Step>
  );
}

interface FoundProps {
  facts: SetupFacts;
  /** Every agent Conduit can run, found or not (the store's own scan). */
  agents: AgentInfo[];
  claudeInstall: string | null;
  installing: AgentId | null;
  installError: { id: AgentId; says: string } | null;
  onInstall: (id: AgentId) => void;
  browserInstalling: boolean;
  browserError: string | null;
  onInstallBrowser: () => void;
}

/** One list, what Conduit does little without first. Only a row that is not ready says which kind it is. */
function Found({ facts, agents, claudeInstall, installing, installError, onInstall, browserInstalling, browserError, onInstallBrowser }: FoundProps) {
  const { needed, optional } = setupRows(facts, claudeInstall);
  const others = facts.otherAgents.map((a) => a.label);
  const more = agents.filter((a) => a.id !== "claude");
  const [showMore, setShowMore] = useState(false);

  return (
    <>
      <ul className="welcome-rows">
        {needed.map((row) => (
          <CheckRow
            key={row.id}
            row={row}
            needed
            installing={installing !== null}
            installError={row.id === "claude" && installError?.id === "claude" ? installError.says : null}
            onInstall={() => onInstall("claude")}
          />
        ))}
        {optional.map((row) => (
          <CheckRow
            key={row.id}
            row={row}
            needed={false}
            installing={row.id === "browser" && browserInstalling}
            installError={row.id === "browser" ? browserError : null}
            onInstall={row.id === "browser" ? onInstallBrowser : () => {}}
          />
        ))}
      </ul>

      <div className="welcome-also">
        <p>
          {others.length > 0
            ? `Also found: ${others.join(", ")}. A session can run any of them. `
            : "Conduit runs other agents too. "}
          {more.length > 0 && (
            <button
              type="button"
              className="welcome-link"
              aria-expanded={showMore}
              onClick={() => setShowMore((shown) => !shown)}
            >
              {showMore ? "Fewer agents" : "More agents"}
            </button>
          )}
        </p>

        {showMore && (
          <ul className="welcome-agents">
            {more.map((agent) => (
              <li key={agent.id} className="welcome-agent">
                <StateMark state={agent.found ? "ready" : "missing"} />
                <h3 className="welcome-name">{agent.label}</h3>
                {agent.found ? (
                  <span className="welcome-agent-found yes">Found</span>
                ) : agent.installCommand ? (
                  <Btn small disabled={installing !== null} onClick={() => onInstall(agent.id)}>
                    {installing === agent.id ? "Installing" : "Install"}
                  </Btn>
                ) : (
                  <span className="welcome-agent-found">Not found</span>
                )}
              </li>
            ))}
            {installError && installError.id !== "claude" && (
              <li className="welcome-agent">
                <p className="welcome-note bad" role="alert">
                  The install did not finish. {installError.says}
                </p>
              </li>
            )}
          </ul>
        )}
      </div>
    </>
  );
}

interface CheckRowProps {
  row: SetupRow;
  needed: boolean;
  installing: boolean;
  installError: string | null;
  onInstall: () => void;
}

function CheckRow({ row, needed, installing, installError, onInstall }: CheckRowProps) {
  const ready = row.state === "ready";

  return (
    <li className="welcome-row">
      <StateMark state={row.state} urgent={needed} />

      <div className="welcome-row-main">
        <div className="welcome-row-head">
          <h3 className="welcome-name">{row.name}</h3>
          <span className={`welcome-row-found ${ready ? "" : needed ? "needed" : "optional"}`}>
            {row.found ?? (needed ? "Needed, not found" : "Optional, not found")}
          </span>
        </div>
        <p className="welcome-note">{row.purpose}</p>

        {!ready && (
          <div className="welcome-fix">
            {row.fix.map((step) => (
              <Fix key={step.say} step={step} installing={installing} onInstall={onInstall} />
            ))}
            {installError && (
              <p className="welcome-note bad" role="alert">
                The install did not finish. {installError}
              </p>
            )}
            {row.without && <p className="welcome-note dim">{row.without}</p>}
          </div>
        )}
      </div>
    </li>
  );
}

function Fix({ step, installing, onInstall }: { step: FixStep; installing: boolean; onInstall: () => void }) {
  const { command, link } = step;

  return (
    <div className="welcome-fix-step">
      <p>{step.say}</p>

      {command && (
        <div className="welcome-fix-do">
          <div className="welcome-command">
            <span aria-hidden>$</span>
            <code>{command}</code>
            <CopyLine text={command} />
          </div>
          {step.install && (
            <Btn small variant="primary" disabled={installing} onClick={onInstall}>
              {installing ? "Installing" : "Install"}
            </Btn>
          )}
        </div>
      )}

      {/* A step Conduit runs that has no line to paste: the browser's driver. */}
      {!command && step.install && (
        <Btn small variant="primary" disabled={installing} onClick={onInstall}>
          {installing ? "Installing" : "Install"}
        </Btn>
      )}

      {link && (
        <Btn small onClick={() => openExternal(link.url)}>
          {link.label}
          <External />
        </Btn>
      )}
    </div>
  );
}

/** Copies through Rust: the webview refuses a clipboard write it does not see as a gesture. */
function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="welcome-btn icon"
      aria-label={copied ? "Copied" : "Copy this line"}
      title={copied ? "Copied" : "Copy this line"}
      onClick={() =>
        void copyText(text, "that line").then((ok) => ok && setCopied(true))
      }
    >
      {copied ? <Check size={12} /> : <Copy />}
    </button>
  );
}

/** Stands where the rows will be while the computer is looked at, at their size, so nothing jumps when they land. */
function Looking() {
  return (
    <div aria-busy aria-label="Looking at this computer">
      {["25%", "17%", "17%"].map((width, index) => (
        <div key={index} className="welcome-row">
          <span className="welcome-skeleton" style={{ width: 16, height: 16, borderRadius: 999 }} />
          <div className="welcome-looking-words">
            <span className="welcome-skeleton" style={{ width, height: 10 }} />
            <span className="welcome-skeleton" style={{ width: "60%", height: 8 }} />
          </div>
        </div>
      ))}
    </div>
  );
}
