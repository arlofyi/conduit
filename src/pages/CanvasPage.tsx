import { useMemo, useRef, useState } from "react";
import { useStore, findSession, WINDOWED } from "../store";
import { isMixedLayout } from "../layout";
import { mountedInWindow } from "../profiles";
import { canvasSessionIds } from "../pageSessions";
import { canvasStackStyle, placeCanvasSession } from "../placement";
import { useCanvas } from "../hooks/useCanvas";
import { TerminalStack, type StackEntry } from "../components/TerminalStack";
import { CanvasUnderlay } from "../components/CanvasView";
import { CanvasRail } from "../components/CanvasRail";
import { PageRightColumn } from "../components/PageRightColumn";
import {
  CanvasChromeStrip,
  TabContextMenu,
  usePaneDrag,
  useTabMenu,
} from "../components/workspaceParts";

/**
 * The global orchestration board. Route `/canvas`.
 *
 * Mounts a terminal only for sessions with a node on the board, each the first time it is
 * placed visible during this visit. Every sibling-layer rule from "Where the orchestration
 * board lives" holds:
 * - `.canvas-underlay` and `.term-stack` are SIBLINGS under `.workspace`, underlay first;
 *   the underlay binds its wheel, drop and marquee handlers on that common parent in the
 *   capture phase, which is why `.workspace` must stay its direct parent.
 * - The stack carries `translate()` only; terminals are placed in screen pixels and
 *   rasterized at the zoom by `canvasScale`.
 * - The rail and edge pips mount AFTER the stack, as siblings, so they paint above it.
 *
 * The chrome strip keeps the last project's active-group tabs (`selectedProjectId`, the
 * mirrored last project), so a click can still jump into panes; such a click navigates.
 *
 * The right column follows the same last project, as it did before pages: mounted AFTER
 * `.center`, as a sibling in `.detail`, never inside `.workspace` (whose children are the
 * underlay, the stack and the rail, in that order). Keyed by project so its project-scoped
 * shell set starts fresh if the last project ever changes under the canvas. None when there
 * is no last project.
 */
export function CanvasPage() {
  const projects = useStore((s) => s.projects);
  const home = useStore((s) => s.homeDir);
  const projectId = useStore((s) => s.selectedProjectId);
  const layout = useStore((s) => (projectId ? s.layouts[projectId] : undefined));
  const profiles = useStore((s) => s.profiles);
  const windowProfile = useStore((s) => s.windowProfile);
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const { canvas } = useCanvas();
  const canvasViewportRef = useRef<HTMLDivElement>(null);
  // The tab strip in the chrome accepts tab and sidebar drops itself (GroupTabStrip).
  const drag = usePaneDrag();
  const { tabMenu, setTabMenu, onTabContext } = useTabMenu();

  // True while a pinch/wheel-zoom is in flight. Terminals hide for its duration: a dozen
  // GPU-composited surfaces re-rasterizing every frame is the jank, and hiding them makes
  // the gesture a pure chrome transform. Set and cleared by CanvasUnderlay and CanvasRail.
  const [zooming, setZooming] = useState(false);

  const activeProject = projectId ? projects.find((p) => p.id === projectId) ?? null : null;
  const mixed = !!layout && !!projectId && isMixedLayout(layout, projectId);

  const placeSession = (id: string) =>
    placeCanvasSession(id, {
      nodes: canvas.nodes,
      zoom: canvas.zoom,
      pan: canvas.pan,
      viewport: canvasViewportRef.current,
      zooming,
    });

  const sessions: StackEntry[] = canvasSessionIds(canvas.nodes).flatMap((id) => {
    const found = findSession(projects, id);
    return found &&
      mountedInWindow(found.project, WINDOWED, windowProfile.profileId, knownProfileIds)
      ? [{ project: found.project, session: found.session }]
      : [];
  });

  return (
    <>
      <div className="center">
        <div className="workspace">
          <CanvasChromeStrip
            projectId={projectId}
            projects={projects}
            home={home}
            layout={layout}
            mixed={mixed}
            drag={drag}
            onTabContext={onTabContext}
            canvasViewportRef={canvasViewportRef}
          />

          {/* Underlay FIRST so the terminal stack paints above it. */}
          <CanvasUnderlay viewportRef={canvasViewportRef} onZoomActive={setZooming} />

          {/* No error boundary around the stack: its "Reload panel" would remount the
              terminals mid-turn. */}
          <TerminalStack
            sessions={sessions}
            place={placeSession}
            canvasScale={canvas.zoom}
            className="canvas-mode"
            style={canvasStackStyle(canvas.pan)}
          />

          {/* After the stack, as a sibling: see CanvasRail's own doc comment. */}
          <CanvasRail viewportRef={canvasViewportRef} onZoomActive={setZooming} />

          {tabMenu && activeProject && projectId && (
            <TabContextMenu
              projectId={projectId}
              project={activeProject}
              menu={tabMenu}
              onClose={() => setTabMenu(null)}
            />
          )}
        </div>
      </div>
      {projectId && <PageRightColumn key={projectId} projectId={projectId} />}
    </>
  );
}
