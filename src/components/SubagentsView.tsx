import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { liveState, useStore } from "../store";

/** Mirrors Rust `subagents::Subagent`. */
interface Subagent {
  id: string;
  toolUseId: string | null;
  lines: string[];
  updatedAt: number;
}

/** How often the list is read while the parent is working. */
const POLL_MS = 2_000;
/** And while it is not. A background subagent keeps working after the parent's turn ends
 *  (see "Where the session lifecycle lives"), so the list is still read, only less often.
 *  It used to be read once, and a background fan-out then looked frozen at its first line. */
const IDLE_POLL_MS = 10_000;

/**
 * What a session's Task subagents are doing.
 *
 * A fan-out used to be invisible: one busy dot for what might be five agents working in
 * parallel. Claude writes each subagent's transcript beside the parent's, so this is a read
 * — rendered as an activity log (prose, `$ Tool arg`, `↳ result`) rather than raw JSON.
 */
export function SubagentsView({ sessionId }: { sessionId: string }) {
  // Kept with the session it was read for: a read that fails for the next session must not
  // leave the last session's subagents on screen under the new name.
  const [read, setRead] = useState<{ sessionId: string; agents: Subagent[] }>({
    sessionId,
    agents: [],
  });
  const agents = read.sessionId === sessionId ? read.agents : [];
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const status = useStore((s) => liveState(s.live, sessionId).status);

  useEffect(() => {
    let alive = true;
    const readNow = () => {
      void invoke<Subagent[]>("session_subagents", { sessionId })
        .then((v) => {
          if (alive) setRead({ sessionId, agents: v });
        })
        .catch(() => {});
    };
    readNow();
    const t = setInterval(readNow, status === "running" ? POLL_MS : IDLE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [sessionId, status]);

  if (agents.length === 0) {
    return <p className="placeholder">No subagents for this session.</p>;
  }

  return (
    <div className="subagents">
      {agents.map((a, i) => {
        // Newest first from the backend, so the first row is the one most likely being
        // watched; the rest start collapsed to keep the panel scannable.
        const open = expanded[a.id] ?? i === 0;
        const last = a.lines[a.lines.length - 1] ?? "";
        return (
          <div key={a.id} className={`subagent ${open ? "open" : ""}`}>
            <button
              className="subagent-head"
              onClick={() => setExpanded((e) => ({ ...e, [a.id]: !open }))}
            >
              <span className="subagent-caret">{open ? "▾" : "▸"}</span>
              <span className="subagent-id">agent {a.id.slice(0, 8)}</span>
              {!open && <span className="subagent-last">{last}</span>}
            </button>
            {open && (
              <div className="subagent-log">
                {a.lines.map((l, j) => (
                  <div
                    key={j}
                    className={`subagent-line ${
                      l.startsWith("$ ") ? "tool" : l.startsWith("  ↳") ? "result" : ""
                    }`}
                  >
                    {l}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
