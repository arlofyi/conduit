import { useCallback, useMemo } from "react";
import { WorkHostContext, WorkView, type WorkHost } from "../agents/index";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { resolveProjectColor } from "../layout";
import { router } from "../router/history";
import { isGitRepo, useStore } from "../store";
import { hiddenIds, newSessionId, projectOfSession, statusKey, workSessionOf } from "../workSessions";

/**
 * The Work page as Conduit shows it: the task tracker from `src/agents` given what only
 * Conduit knows. Everything that crosses from Conduit's store into the tracker goes
 * through the one `WorkHostContext` built here (the pattern `LeadPanel` uses), because
 * nothing under `src/agents` may read the store.
 *
 * The open task is part of the route (`/work/t/<taskId>`), so Back, Forward and a reload
 * keep it. The tracker holds no terminal, so this is an ordinary conditionally mounted
 * view (the keep-alive rule does not apply to it).
 */
export function WorkPanel({ taskId }: { taskId: string | null }) {
  const allProjects = useStore((s) => s.projects);
  const visible = useVisibleProjects();
  // Only each session's STATUS, as one string: `live` itself changes on every hook event
  // (an activity label, a timestamp), and every card would redraw with it.
  const statuses = useStore((s) => statusKey(s.live));
  const autoColors = useStore((s) => s.autoProjectColors);
  const agentsEnabled = useStore((s) => s.agentsEnabled);
  const addAsked = useStore((s) => s.pendingCommand?.kind === "new-task");
  const clearAddAsked = useStore((s) => s.clearCommand);

  // Conduit's own names and colours: a project renamed or recoloured here reads the same
  // on a card at once, whatever copy the engine holds.
  const projects = useMemo(
    () => visible.map((p) => ({ id: p.id, name: p.name, color: resolveProjectColor(p.id, p.color, autoColors) })),
    [visible, autoColors],
  );
  const visibleIds = useMemo(() => new Set(visible.map((p) => p.id)), [visible]);
  const hiddenProjectIds = useMemo(() => hiddenIds(allProjects, visible), [allProjects, visible]);

  const sessionOf = useCallback(
    (sessionId: string) => workSessionOf(sessionId, allProjects, visibleIds, useStore.getState().live),
    // `statuses` is what makes this a new function when a status changes.
    [allProjects, visibleIds, statuses],
  );

  const openSession = useCallback((sessionId: string) => {
    const state = useStore.getState();
    const projectId = projectOfSession(sessionId, state.projects);
    // Selecting a session shows the workspace, which is what leaves this page.
    if (projectId) state.selectSession(projectId, sessionId);
  }, []);

  // Conduit's own "new session", so the session is made, named, briefed and shown exactly
  // as one made from the sidebar is. The id is read back from the store: `addSession`
  // answers nothing, and the engine needs the id to tie the task to the session.
  const startSession = useCallback(async (projectId: string, session: { name: string; brief: string }) => {
    const project = useStore.getState().projects.find((p) => p.id === projectId);
    if (!project) throw new Error("That project is no longer in Conduit.");

    const before = new Set(project.sessions.map((s) => s.id));
    // A worktree where the folder is a git repo, as the New Session dialog chooses by default.
    const useWorktree = await isGitRepo(project.path).catch(() => false);
    await useStore.getState().addSession(projectId, { name: session.name, useWorktree, prompt: session.brief });

    const after = useStore.getState().projects.find((p) => p.id === projectId)?.sessions ?? [];
    const started = newSessionId(before, after);
    if (!started) throw new Error("Conduit did not start the session.");
    return started;
  }, []);

  const openTask = useCallback((next: string | null, how?: { step?: boolean }) => {
    router.navigate(next ? { name: "work", taskId: next } : { name: "work" }, { replace: how?.step === true });
  }, []);

  const openAgentChat = useCallback((agentId: string) => router.navigate({ name: "agent", agentId }), []);
  const openLeadChat = useCallback((projectId: string) => router.navigate({ name: "lead", projectId }), []);

  const openSettings = useCallback(() => {
    const state = useStore.getState();
    state.setSettingsTab("general");
    state.setShowSettings(true);
  }, []);

  const host = useMemo<WorkHost>(
    () => ({
      projects,
      hiddenProjectIds,
      sessionOf,
      openSession,
      startSession,
      openTaskId: taskId,
      openTask,
      openAgentChat,
      openLeadChat,
      agentsEnabled,
      openSettings,
      addAsked,
      clearAddAsked,
    }),
    [projects, hiddenProjectIds, sessionOf, openSession, startSession, taskId, openTask, openAgentChat, openLeadChat, agentsEnabled, openSettings, addAsked, clearAddAsked],
  );

  return (
    <WorkHostContext value={host}>
      {/* The wrapper the agent screens share (LeadView): the scoped reset and Conduit's panel colours. */}
      <div className="agents-root tw:flex tw:h-full tw:min-w-0 tw:flex-1 tw:flex-col tw:bg-panel tw:text-ui tw:text-bright">
        <WorkView />
      </div>
    </WorkHostContext>
  );
}
