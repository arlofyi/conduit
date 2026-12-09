import { useCallback, useMemo } from "react";
import { LeadView } from "../agents/index";
import { leadSessions } from "../leadClick";
import { useStore } from "../store";

/**
 * A project's Lead, as Conduit shows it: the screen from `src/agents` given what only
 * Conduit's store knows. The Lead itself is not a session and has no terminal, so this is
 * an ordinary conditionally mounted view (the keep-alive rule does not apply to it).
 *
 * The Conductor is read live from the store on every render, never remembered from when
 * the chat opened: it is what decides whether the Lead may act, and it can be added or
 * removed while this is on screen.
 */
export function LeadPanel({ projectId }: { projectId: string }) {
  const projectName = useStore((s) => s.projects.find((p) => p.id === projectId)?.name ?? null);
  const conductor = useStore(
    (s) => s.projects.find((p) => p.id === projectId)?.sessions.find((x) => x.role === "conductor") ?? null,
  );
  const removeSession = useStore((s) => s.removeSession);
  // The raw pieces and a memo: a selector that builds a fresh array loops in Zustand v5.
  const projectSessions = useStore((s) => s.projects.find((p) => p.id === projectId)?.sessions);
  const live = useStore((s) => s.live);
  const sessions = useMemo(() => leadSessions(projectSessions ?? [], live), [projectSessions, live]);
  const selectSession = useStore((s) => s.selectSession);
  // Selecting a session shows the workspace, which is what closes this view.
  const openSession = useCallback((sessionId: string) => selectSession(projectId, sessionId), [projectId, selectSession]);

  // The project's own page (its panes, or the board it was left on). The name in the
  // sidebar opens this Lead, so the Lead is where the way to the workspace has to be.
  const selectProject = useStore((s) => s.selectProject);
  const openWorkspace = useCallback(() => selectProject(projectId), [projectId, selectProject]);

  const conductorId = conductor?.id ?? null;
  const removeConductor = useCallback(async () => {
    if (conductorId !== null) await removeSession(projectId, conductorId);
  }, [conductorId, projectId, removeSession]);

  return (
    <LeadView
      projectId={projectId}
      projectName={projectName}
      conductorName={conductor?.name ?? null}
      onRemoveConductor={removeConductor}
      sessions={sessions}
      onOpenSession={openSession}
      onOpenWorkspace={openWorkspace}
    />
  );
}
