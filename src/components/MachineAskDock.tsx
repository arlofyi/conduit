import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { useWaitingMachineRuns } from "../hooks/useMachines";
import { askSecondsLeft, clock, type MachineRun } from "../machines";

/**
 * A command an agent wants to run on a machine that asks first. Mounted in App's
 * `.hold-dock`, never inside the terminal tree.
 *
 * Its own card, not a permission card: a permission for the terminal in front of you is
 * hidden because Claude's own dialog is asking there. Nothing else asks about a machine
 * command, so this one is always shown. Buttons only, and no window-wide keys: a yes runs
 * a command on another computer.
 */
export function MachineAskDock() {
  const waiting = useWaitingMachineRuns();
  const projects = useStore((s) => s.projects);
  const sessionNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const p of projects) for (const s of p.sessions) names[s.id] = s.name;
    return names;
  }, [projects]);

  if (waiting.length === 0) return null;
  const first = waiting[0];
  return (
    <div className="perm-dock">
      <MachineAskCard key={first.id} run={first} sessionName={(first.sessionId && sessionNames[first.sessionId]) || "A session"} />
      {waiting.length > 1 && <div className="ask-dock-more">+{waiting.length - 1} more waiting</div>}
    </div>
  );
}

function MachineAskCard({ run, sessionName }: { run: MachineRun; sessionName: string }) {
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const answer = async (allow: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      // The card goes when `machines-changed` drops this run from the waiting list. A
      // refusal here means it was already answered or timed out, which ends the same way.
      await invoke("machine_answer", { runId: run.id, allow });
    } catch {
      /* already answered */
    }
  };

  return (
    <div className="ask-card perm-card" role="group" aria-label={`${sessionName} wants to run a command on ${run.machineName}`}>
      <p className="ask-card-q">
        Run this on <span className="perm-card-tool">{run.machineName}</span>?
      </p>
      <div className="ask-card-who">
        <span className="ask-card-dot" aria-hidden />
        <span className="ask-card-name">{sessionName}</span>
        <span className="ask-card-sep" aria-hidden>
          ·
        </span>
        <span className="ask-card-t">dropped in {clock(askSecondsLeft(run, now))}</span>
      </div>
      <pre className="perm-card-cmd">{run.command}</pre>
      <div className="ask-card-ft">
        <span className="ask-card-hint">Runs on that computer, for real</span>
        <span className="ask-card-grow" />
        <button type="button" className="perm-card-deny" disabled={sending} onClick={() => answer(false)}>
          Don't run
        </button>
        <button type="button" className="ask-card-send" disabled={sending} onClick={() => answer(true)}>
          Run it
        </button>
      </div>
    </div>
  );
}
