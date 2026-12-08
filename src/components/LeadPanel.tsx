import { useCallback } from "react";
import { LeadView } from "../agents/index";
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
    />
  );
}
