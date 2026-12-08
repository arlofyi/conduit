import { useMemo } from "react";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { nowGroups, type NowRow } from "../nowList";
import { resolveProjectColor } from "../layout";
import { needsLabel, type NeedsKind } from "../statusRules";
import { AgentGlyph } from "./AgentGlyph";
import type { AgentId } from "../agents";
import { FirstSteps } from "../welcome/FirstSteps";

/**
 * Now: every session that needs the user, has finished unseen, or is working, across the
 * projects the sidebar shows. One list; a click goes to the session.
 *
 * It covers the workspace as a root chat does (see App.tsx): it is a sibling of the
 * terminals, never a wrapper around them, so nothing here can unmount one.
 */
export function NowView() {
  const projects = useVisibleProjects();
  const live = useStore((s) => s.live);
  const groups = useMemo(() => nowGroups(projects, live), [projects, live]);
  const empty =
    groups.needsYou.length + groups.done.length + groups.working.length === 0;

  return (
    <div className="global-view now-view">
      <h2>Now</h2>
      <FirstSteps />
      {empty ? (
        <p className="now-empty">Nothing needs you. Nothing is running.</p>
      ) : (
        <>
          <NowGroup title="Needs you" kind="needs_you" rows={groups.needsYou} />
          <NowGroup title="Done" kind="done" rows={groups.done} />
          <NowGroup title="Working" kind="working" rows={groups.working} />
        </>
      )}
    </div>
  );
}

function NowGroup({
  title,
  kind,
  rows,
}: {
  title: string;
  kind: "needs_you" | "done" | "working";
  rows: NowRow[];
}) {
  const selectSession = useStore((s) => s.selectSession);
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  if (rows.length === 0) return null;
  return (
    <section className="now-group">
      <h3>
        <span className={`project-status-dot ${kind}`} />
        {title}
        <span className="now-count">{rows.length}</span>
      </h3>
      {rows.map((row) => {
        const accent = resolveProjectColor(row.projectId, row.projectColor, autoProjectColors);
        const detail =
          kind === "needs_you"
            ? needsLabel(row.needsKind as NeedsKind | undefined).text
            : kind === "working"
              ? row.activity
              : undefined;
        return (
          <button
            key={row.sessionId}
            className="now-row"
            onClick={() => selectSession(row.projectId, row.sessionId)}
          >
            <span
              className="now-swatch"
              style={accent ? { background: accent } : undefined}
            />
            <span className="now-project">{row.projectName}</span>
            <AgentGlyph id={row.agent as AgentId} size={13} />
            <span className="now-session">{row.sessionName}</span>
            {detail && <span className="now-detail">{detail}</span>}
          </button>
        );
      })}
    </section>
  );
}
