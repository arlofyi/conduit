import { useEffect, useMemo, useRef } from "react";
import {
  useStore,
  activeSessionIdOf,
  findSession,
  WINDOWED,
} from "../store";
import type { ProjectMode } from "../router/routes";
import { isMixedLayout } from "../layout";
import { mountedInWindow } from "../profiles";
import { workspaceSessionIds } from "../pageSessions";
import { placePaneSession } from "../placement";
import { TerminalStack, type StackEntry } from "../components/TerminalStack";
import { RightColumn } from "../components/RightColumn";
import {
  EmptyState,
  GroupDividers,
  PaneGroupChromes,
  PaneStackLayers,
  ProjectViewOverlay,
  TabContextMenu,
  focusGroupHandler,
  usePaneDrag,
  usePaneGeometry,
  useTabMenu,
} from "../components/workspaceParts";
import { useRightColumnWidth } from "../hooks/useRightColumnWidth";

/**
 * One project's workspace: its panes, their terminals, its editor panes, the task board or
 * Continuity view by `mode`, and the right column. The route is `/project/<projectId>`
 * (+ `/s/<sessionId>`, `/board`, `/continuity`).
 *
 * Meant to be keyed by project id, so a project change is a real unmount and mount.
 * Inside the page the keep-alive rule is unchanged: terminals are placed by CSS in stable
 * id order and a hidden one stays mounted. Only the sessions with a tab in this layout
 * (borrowed ones included) get a terminal, each mounted the first time it is placed
 * visible during this visit. NOT wired into App yet; the live shell is WorkspaceCenter.
 */
export function WorkspacePage({
  projectId,
  mode,
  sessionId,
}: {
  projectId: string;
  mode: ProjectMode;
  sessionId?: string;
}) {
  const projects = useStore((s) => s.projects);
  const home = useStore((s) => s.homeDir);
  const rightCollapsed = useStore((s) => s.rightCollapsed);
  const profiles = useStore((s) => s.profiles);
  const windowProfile = useStore((s) => s.windowProfile);
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const focusSessionInPlace = useStore((s) => s.focusSessionInPlace);

  const pane = usePaneGeometry(projectId);
  const { layout, ag, maxIdx } = pane;
  const drag = usePaneDrag();
  const { tabMenu, setTabMenu, onTabContext } = useTabMenu();
  const wsRef = useRef<HTMLDivElement>(null);
  const right = useRightColumnWidth();

  const activeProject = projects.find((p) => p.id === projectId) ?? null;

  // Apply the route's session once on entry and again whenever it changes (back/forward
  // to /project/p/s/x is how x gets focused): open/focus its tab, clear "needs you",
  // unpark, start if stopped -- selectSession's body, without navigating, since the route
  // is already here. Waits for the layout to exist. A later change to the session the
  // layout already has active (the URL following a tab click) is not re-applied.
  const hasLayout = !!layout;
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (!hasLayout) return;
    const key = `${projectId}\u0000${sessionId ?? ""}`;
    const first = applied.current === null;
    if (applied.current === key) return;
    applied.current = key;
    if (!sessionId) return;
    if (!first && activeSessionIdOf(useStore.getState().layouts[projectId]) === sessionId) return;
    // A session neither in this project nor in its layout (deleted) is ignored.
    focusSessionInPlace(projectId, sessionId);
  }, [projectId, sessionId, hasLayout, focusSessionInPlace]);

  const placeSession = (id: string) =>
    placePaneSession(id, { layout, activeGroupId: ag?.id, maxIdx, geom: pane.geom });

  // Only this layout's sessions, and only those whose project this window mounts (another
  // profile's session gets the placeholder in PaneStackLayers instead).
  const sessions: StackEntry[] = workspaceSessionIds(layout).flatMap((id) => {
    const found = findSession(projects, id);
    return found &&
      mountedInWindow(found.project, WINDOWED, windowProfile.profileId, knownProfileIds)
      ? [{ project: found.project, session: found.session }]
      : [];
  });

  const nothingVisible = !layout || layout.groups.every((g) => g.tabs.length === 0);
  const mixed = !!layout && isMixedLayout(layout, projectId);

  return (
    <div style={{ display: "contents", ["--right-w" as string]: `${right.width}px` }}>
      <div className="center">
        <div className="workspace" ref={wsRef} {...drag.workspaceDragProps}>
          {layout && activeProject && (
            <PaneGroupChromes
              projectId={projectId}
              projects={projects}
              home={home}
              mixed={mixed}
              pane={{ ...pane, layout }}
              drag={drag}
              onTabContext={onTabContext}
            />
          )}

          <GroupDividers projectId={projectId} pane={pane} wsRef={wsRef} />

          {/* No error boundary around the stack: its "Reload panel" would remount the
              terminals mid-turn. */}
          <TerminalStack
            sessions={sessions}
            place={placeSession}
            className=""
            onFocusGroupFor={(id) => focusGroupHandler(projectId, layout, id)}
          >
            <PaneStackLayers
              projectId={projectId}
              projects={projects}
              pane={pane}
              drag={drag}
              canvasMode={false}
            />
          </TerminalStack>

          {nothingVisible && <EmptyState />}

          {/* The board and the Continuity view paint over the still-mounted stack. */}
          {mode === "board" && <ProjectViewOverlay projectId={projectId} view="board" />}
          {mode === "continuity" && <ProjectViewOverlay projectId={projectId} view="continuity" />}

          {tabMenu && activeProject && (
            <TabContextMenu
              projectId={projectId}
              project={activeProject}
              menu={tabMenu}
              onClose={() => setTabMenu(null)}
            />
          )}
        </div>
      </div>

      {!rightCollapsed && (
        <div
          className={`resizer ${right.dragging ? "dragging" : ""}`}
          onMouseDown={right.startResize}
        />
      )}
      {/* The column holds keep-alive companion shells: collapsing hides it with CSS and
          never unmounts it. */}
      <div style={rightCollapsed ? { display: "none" } : { display: "contents" }}>
        <RightColumn projects={projects} projectId={projectId} shellScope="project" />
      </div>
    </div>
  );
}
