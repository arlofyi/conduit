import { useMemo, useRef, useState } from "react";
import { useStore, WINDOWED, type Project } from "../store";
import { isMixedLayout } from "../layout";
import { mountedInWindow } from "../profiles";
import { TerminalStack } from "./TerminalStack";
import { CanvasUnderlay } from "./CanvasView";
import { CanvasRail } from "./CanvasRail";
import { effectiveCenterMode } from "../centerViews";
import { useCanvas } from "../hooks/useCanvas";
import { canvasStackStyle, placeCanvasSession, placePaneSession } from "../placement";
import {
  CanvasChromeStrip,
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
} from "./workspaceParts";

/**
 * The live center: pane workspace and global canvas in ONE always-mounted tree, placing a
 * single shared terminal stack by CSS. `App.tsx` renders this. The routed pages
 * (`src/pages/WorkspacePage.tsx`, `src/pages/CanvasPage.tsx`) are built from the same
 * parts (`workspaceParts.tsx`, `placement.ts`, `TerminalStack`) and are not mounted yet.
 */
export function WorkspaceCenter({
  projects,
  projectId,
  home,
}: {
  projects: Project[];
  projectId: string | null;
  home: string | null;
}) {
  const pane = usePaneGeometry(projectId);
  const { layout, ag, maxIdx } = pane;
  const storedCenterMode = useStore((s) => (projectId ? s.centerMode[projectId] : undefined));
  const canvasEnabled = useStore((s) => s.canvasEnabled);
  const boardEnabled = useStore((s) => s.boardEnabled);
  const continuityViewEnabled = useStore((s) => s.continuityViewEnabled);
  // A stored "board" whose pref has since been turned off renders as terminals.
  const centerMode = effectiveCenterMode(storedCenterMode, { canvasEnabled, boardEnabled, continuityViewEnabled });
  // Multi-window profiles: this window's own pinned identity (boot-stable — see WINDOWED
  // and mountedInWindow in profiles.ts) plus the known-profile set needed to normalize a
  // dangling profileId to Default. Drives which projects' terminals mount in THIS window.
  const profiles = useStore((s) => s.profiles);
  const windowProfile = useStore((s) => s.windowProfile);
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  // The board is global now — not a per-project mode — so it reads its own store field
  // rather than `centerMode`, and stays open across a project switch.
  const canvasMode = useStore((s) => s.canvasOpen);
  // Read unconditionally (hooks cannot be conditional); it is inert while the board is closed.
  const { canvas } = useCanvas();
  const canvasViewportRef = useRef<HTMLDivElement>(null);
  const launchResume = useStore((s) => s.launchResume);
  const launchSessionIds = useStore((s) => s.launchSessionIds);
  const launchMode = useStore((s) => s.sessionLifecycle.launchRestore);
  const wsRef = useRef<HTMLDivElement>(null);

  // drag-to-split / move-between-groups, and the right-clicked tab menu
  const drag = usePaneDrag();
  const { tabMenu, setTabMenu, onTabContext } = useTabMenu();

  const activeProject = projectId ? projects.find((p) => p.id === projectId) ?? null : null;

  // True while a pinch/wheel-zoom is in flight. Terminals hide for its duration: a dozen
  // GPU-composited surfaces re-rasterizing every frame is the jank, and hiding them makes
  // the gesture a pure chrome transform. Set from CanvasUnderlay, which owns the wheel
  // listener, and cleared by it on settle.
  const [zooming, setZooming] = useState(false);

  // Placement for a session terminal of any project. Terminals are a permanent flat
  // stack (keep-alive); only CSS position/visibility changes. display:none when its
  // project isn't active or the session isn't open as a tab.
  //
  // DO NOT reorder the two branches below: canvas mode MUST be checked before the
  // pane-mode `!layout` bail (inside placePaneSession), not after. The canvas is global,
  // so it has to place a node even when no project is selected at all -- and `layout` is
  // then always undefined, since it comes from the SELECTED project. Bailing on `!layout`
  // first would hide every terminal on the canvas the moment no project is selected,
  // which defeats "global" in exactly the case that proves it: a fresh install with no
  // project chosen yet.
  //
  // Canvas mode positions the SAME mounted terminals by absolute coordinates instead of
  // group percentages. This is the whole trick behind live terminals in canvas nodes:
  // one mounted set, two CSS expressions of it.
  const placeSession = (sessionId: string) =>
    canvasMode
      ? placeCanvasSession(sessionId, {
          nodes: canvas.nodes,
          zoom: canvas.zoom,
          pan: canvas.pan,
          viewport: canvasViewportRef.current,
          zooming,
        })
      : placePaneSession(sessionId, { layout, activeGroupId: ag?.id, maxIdx, geom: pane.geom });

  const nothingVisible =
    !canvasMode && (!layout || layout.groups.every((g) => g.tabs.length === 0));
  // Computed for the LAYOUT, not per group: with project A in one pane and project B in
  // another, each group is internally uniform yet the panes still need telling apart.
  const mixed = !!layout && !!projectId && isMixedLayout(layout, projectId);

  // Every session of every project mounted in this window. The stack renders them in
  // stable id order and mounts each one the first time it is needed (see TerminalStack).
  const allSessions = projects
    .filter((p) => mountedInWindow(p, WINDOWED, windowProfile.profileId, knownProfileIds))
    .flatMap((p) => p.sessions.map((s) => ({ project: p, session: s })));
  // Mount a terminal the first time it is needed, then keep it for good. Every session
  // used to get a mounted xterm (5,000-line buffer, a renderer context) at launch,
  // whether it ever ran or not: 79 of them on one machine. The keep-alive rule is about
  // LIVE terminals and still holds: nothing here ever unmounts, and adding a keyed node
  // does not move its siblings.
  const wantedTerminal = (id: string, project: Project) =>
    placeSession(id).visible ||
    launchResume[id] === true ||
    launchSessionIds[id] !== true || // created this run (fleet workers too)
    (launchMode === "project" && project.id === projectId);

  return (
    <div className="center">
      <div className="workspace" ref={wsRef} {...drag.workspaceDragProps}>
        {/* The canvas chrome strip. Gated on `canvasMode` ALONE, matching the underlay
            below: see CanvasChromeStrip. */}
        {canvasMode && (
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
        )}

        {layout && activeProject && !canvasMode && (
          <PaneGroupChromes
            projectId={projectId!}
            projects={projects}
            home={home}
            mixed={mixed}
            pane={{ ...pane, layout }}
            drag={drag}
            onTabContext={onTabContext}
          />
        )}

        {!canvasMode && <GroupDividers projectId={projectId} pane={pane} wsRef={wsRef} />}

        {/* Underlay FIRST so the terminal stack paints above it — the card frames are
            chrome around live terminals, not a replacement for them. Gated on canvasMode
            ALONE — this is the actual global board, and it must render (and show every
            project's placed sessions) with no project selected at all. */}
        {canvasMode && (
          <CanvasUnderlay
            viewportRef={canvasViewportRef}
            onZoomActive={setZooming}
          />
        )}

        <TerminalStack
          sessions={allSessions}
          place={placeSession}
          wanted={wantedTerminal}
          canvasScale={canvasMode ? canvas.zoom : undefined}
          className={canvasMode ? "canvas-mode" : ""}
          // translate ONLY on the canvas: see canvasStackStyle.
          style={canvasMode ? canvasStackStyle(canvas.pan) : undefined}
          onFocusGroupFor={(id) => focusGroupHandler(projectId, layout, id)}
        >
          <PaneStackLayers
            projectId={projectId}
            projects={projects}
            pane={pane}
            drag={drag}
            canvasMode={canvasMode}
          />
        </TerminalStack>

        {/* The rail and edge pips are siblings of .term-stack, mounted here rather than
            inside CanvasUnderlay — see CanvasRail's own doc comment for why nesting them
            in the underlay (a stacking context at z-index 1) would trap them behind every
            terminal (.term-stack.canvas-mode, z-index 2). Gated on canvasMode alone, like
            the underlay itself: the board is global, so this renders with no project
            selected too. */}
        {canvasMode && <CanvasRail viewportRef={canvasViewportRef} onZoomActive={setZooming} />}

        {nothingVisible && <EmptyState />}

        {/* Gated on !canvasMode too: the canvas is global and the task board is
            per-project, so nothing else keeps them mutually exclusive. Without this, ⇧⌘B
            then ⇧⌘C left the board's body rendered with the canvas toolbar above it and
            the attention rail/edge pips floating over a plane the user cannot see. */}
        {projectId && centerMode === "board" && !canvasMode && (
          <ProjectViewOverlay projectId={projectId} view="board" />
        )}

        {/* Same overlay contract as the board: it paints over the still-mounted terminal
            stack and never unmounts or reparents one. */}
        {projectId && centerMode === "continuity" && !canvasMode && (
          <ProjectViewOverlay projectId={projectId} view="continuity" />
        )}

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
  );
}
