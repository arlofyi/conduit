import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { fleetAge, fleetRows, MAX_PATHS_SHOWN, type FleetRecord } from "../fleetBoard";
import { openFileToken, sessionBases } from "../fileOpen";
import { Badge } from "./ui";

/**
 * The Activity tab's Fleet segment: the brief each started session was given, the result
 * each handed back, and the notes between sharing sessions. These were readable by agents
 * only; a person had to scroll a terminal or ask the orchestrator what a session concluded.
 * Read-only. Kept in memory by Conduit for this run, and the panel says so.
 */
export function FleetPanel({
  projectId,
  records,
  sessionNames,
}: {
  projectId: string;
  records: FleetRecord[];
  sessionNames: Record<string, string>;
}) {
  const rows = useMemo(() => fleetRows(records, sessionNames), [records, sessionNames]);
  const selectSession = useStore((s) => s.selectSession);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (rows.length === 0) {
    return (
      <p className="placeholder" style={{ padding: 12 }}>
        Nothing reported yet. A session's brief, its result and its notes to other sessions
        are listed here.
      </p>
    );
  }
  return (
    <div className="fleet-panel">
      <ul className="fleet-list" aria-label="What sessions reported">
        {rows.map((r) => (
          <li key={r.id} className={`fleet-row fleet-${r.kind}`}>
            <div className="fleet-row-head">
              <span className="fleet-label">{r.label}</span>
              {r.tag && <Badge tone={r.tone === "muted" ? "muted" : r.tone}>{r.tag}</Badge>}
              {r.sessionExists ? (
                <button
                  type="button"
                  className="fleet-who"
                  title="Open this session"
                  onClick={() => selectSession(projectId, r.sessionId)}
                >
                  {r.who}
                </button>
              ) : (
                <span className="fleet-who gone">{r.who}</span>
              )}
              <span className="fleet-age">{fleetAge(r.createdAt, now)}</span>
            </div>
            <div className="fleet-text">{r.text}</div>
            {r.paths.length > 0 && (
              <div className="fleet-paths">
                {r.paths.slice(0, MAX_PATHS_SHOWN).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="fleet-path"
                    title={r.sessionExists ? "Open this file" : "The session that named this file was removed"}
                    disabled={!r.sessionExists}
                    onClick={() => {
                      const at = sessionBases(r.sessionId);
                      if (at) void openFileToken(at.projectId, p, at.bases);
                    }}
                  >
                    {p}
                  </button>
                ))}
                {r.paths.length > MAX_PATHS_SHOWN && (
                  <span className="fleet-age">and {r.paths.length - MAX_PATHS_SHOWN} more</span>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="fleet-foot">Kept for this run of Conduit. It starts empty after a restart.</p>
    </div>
  );
}
