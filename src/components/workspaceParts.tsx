// Pane and canvas chrome shared by the routed pages (src/pages/WorkspacePage.tsx,
// src/pages/CanvasPage.tsx). Moved out of the old WorkspaceCenter unchanged: the tab
// strips, the group dividers and their drag-to-resize, the tab drag / sidebar-drag state
// behind drag-to-split, the tab context menu, the in-stack pane layers (editor panes,
// foreign-profile placeholders, drop zones) and the canvas chrome strip.
// Nothing here mounts or places a terminal; that is TerminalStack.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { copyText, openProfileWindow, revealPath } from "../tell";
import {
  useStore,
  activeGroup,
  findSession,
  effectiveDirOf,
  prettyPath,
  openInVscode,
  baseName,
  WINDOWED,
  type Project,
  type EditorGroup,
  type ProjectLayout,
  type WsTab,
} from "../store";
import { hasSessionDrag, readSessionDrag, resolveProjectColor, tabProjectId } from "../layout";
import { mountedInWindow, normalizeProfileId } from "../profiles";
import { bodyStyle, chromeStyle, groupIndexOfRef, paneRects } from "../placement";
import {
  dividers,
  dropZoneAt,
  movedBoundary,
  splitAt,
  treeOf,
  zonePreview,
  type Divider,
  type DropZone,
} from "../grid";
import { CodeEditorPane } from "./CodeEditorPane";
import { BoardView } from "./BoardView";
import { ContinuityView } from "./ContinuityView";
import { CanvasControls } from "./CanvasView";
import { effectiveCenterMode } from "../centerViews";
import { ContextMeter } from "./ContextMeter";
import { ContextRing } from "./ContextRing";
import { modelLabel, offTabs, statusWord, tabShown } from "../sessionHeader";
import { AGENTS } from "../agents";
import { useOrchestrationDisplay } from "../hooks/useOrchestrationDisplay";
import { TerminalIcon, FileIcon, CodeIcon, CloseIcon } from "./Icons";
import { Button } from "./ui";
import { desktopOs, revealLabel, shiftShortcut } from "../platform";

/** Payload carried by a native tab drag (shared between the workspace and GroupTabStrip). */
export type TabDrag = { fromGroupId: string; tab: WsTab };
export type PaneZone = DropZone;

/** What the drop preview says, so the result is named before the button is released. */
const DROP_LABEL: Record<DropZone, string> = {
  left: "Split left",
  right: "Split right",
  top: "Split up",
  bottom: "Split down",
  center: "Add as tab",
};

/** The least a pane may be dragged down to, in pixels: wide enough for a tab and the
 *  session row's first words, tall enough for the header and a few lines. */
const MIN_PANE_W = 220;
const MIN_PANE_H = 140;

/** A right-clicked tab (menu rendered by the workspace, fixed-position). */
export type TabMenuState = { x: number; y: number; groupId: string; tab: WsTab };

/** Path relative to the project root (or the longest-matching session worktree root);
 *  the absolute path when no root matches. */
function relativePathOf(project: Project, path: string): string {
  const roots = [project.path, ...project.sessions.map((s) => s.worktreePath ?? "")].filter(
    Boolean,
  );
  let best = "";
  for (const r of roots) {
    if (path.startsWith(r + "/") && r.length > best.length) best = r;
  }
  return best ? path.slice(best.length + 1) : path;
}

/** A project's layout and the geometry every pane layer is drawn from. */
export function usePaneGeometry(projectId: string | null) {
  const layout = useStore((s) => (projectId ? s.layouts[projectId] : undefined));
  const ag = activeGroup(layout);
  // Maximized group (⇧⌘M): ephemeral store state; a stale id (group since closed)
  // simply doesn't match and the normal geometry applies. The maximized group takes
  // the full width; the others KEEP their slots but are hidden via the same
  // visibility-only mechanism as inactive tabs — nothing unmounts or refits.
  const maxGroupId = useStore((s) => (projectId ? s.maximized[projectId] : undefined));
  const maxIdx = layout && maxGroupId ? layout.groups.findIndex((g) => g.id === maxGroupId) : -1;
  const isMax = maxIdx !== -1;
  const geom = useMemo(() => paneRects(layout, maxIdx), [layout, maxIdx]);
  return { layout, ag, maxIdx, isMax, geom };
}
export type PaneGeom = ReturnType<typeof usePaneGeometry>;

/** Tab drags and sidebar session drags over the workspace (drag-to-split / move). */
export function usePaneDrag() {
  const dragData = useRef<TabDrag | null>(null);
  const [dragging, setDragging] = useState(false);
  // A session dragged in from the SIDEBAR. Tracked separately from `dragging` because it
  // starts in another component tree and carries no TabDrag — without this the pane
  // overlay never appeared, so dragging a session out of the sidebar did nothing at all.
  const [sidebarDragging, setSidebarDragging] = useState(false);
  // directional pane overlay: which group + region the cursor is currently over
  const [dropZone, setDropZone] = useState<{ groupId: string; zone: PaneZone } | null>(null);

  const onTabDragStart = (fromGroupId: string, tab: WsTab) => {
    dragData.current = { fromGroupId, tab };
    setDragging(true);
  };
  const onTabDragEnd = () => {
    dragData.current = null;
    setDragging(false);
    setSidebarDragging(false);
    setDropZone(null);
  };
  // Any drop target that can take a session: a tab being rearranged, or a sidebar row
  // arriving. The overlay renders for both.
  const showDropZones = dragging || sidebarDragging;

  // A drag cancelled with Esc while still over the workspace fires no `dragleave`, and the
  // overlay sits at z-index 30 across the terminals — a stuck one would swallow every click
  // and read as a frozen app. `dragend` always fires on the source, so listen globally.
  // The same goes for a TAB drag whose `dragend` never reaches the tab (its element went
  // away mid-drag, or the drag was cancelled as it began): `dragging` would stay set and
  // the layer would sit over every pane. A mouse press can only happen once no drag is in
  // progress, so one is proof the drag is over.
  useEffect(() => {
    if (!sidebarDragging && !dragging) return;
    const clear = () => {
      dragData.current = null;
      setDragging(false);
      setSidebarDragging(false);
      setDropZone(null);
    };
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    window.addEventListener("mousedown", clear, true);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
      window.removeEventListener("mousedown", clear, true);
    };
  }, [sidebarDragging, dragging]);

  /** Handlers for the `.workspace` element. Watch for a sidebar session ENTERING the
   *  workspace so the pane overlay can show. `dragenter` alone is not enough: it fires
   *  once, and a drag that starts over a child (a tab strip) would never re-fire it — so
   *  dragover keeps the flag set. */
  const workspaceDragProps = {
    onDragEnter: (e: React.DragEvent<HTMLDivElement>) => {
      if (hasSessionDrag(e.dataTransfer)) setSidebarDragging(true);
    },
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      if (hasSessionDrag(e.dataTransfer)) {
        e.preventDefault();
        setSidebarDragging(true);
      }
    },
    onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setSidebarDragging(false);
        setDropZone(null);
      }
    },
    onDrop: () => {
      setSidebarDragging(false);
      setDropZone(null);
    },
  };

  return {
    dragData,
    dragging,
    dropZone,
    setDropZone,
    showDropZones,
    onTabDragStart,
    onTabDragEnd,
    workspaceDragProps,
  };
}
export type PaneDrag = ReturnType<typeof usePaneDrag>;

/** Right-clicked tab menu state (fixed-position overlay, FileTree dismissal pattern). */
export function useTabMenu() {
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabMenu]);
  const onTabContext = (e: React.MouseEvent, groupId: string, tab: WsTab) => {
    e.preventDefault();
    e.stopPropagation();
    setTabMenu({ x: e.clientX, y: e.clientY, groupId, tab });
  };
  return { tabMenu, setTabMenu, onTabContext };
}

/** The handler that makes a clicked terminal's group active. By ref alone, not by
 *  ownership: a borrowed session sits in the layout's groups too, and clicking into its
 *  terminal must activate that group. */
export function focusGroupHandler(
  projectId: string | null,
  layout: ProjectLayout | undefined,
  sessionId: string,
): (() => void) | undefined {
  const gi = groupIndexOfRef(layout, sessionId);
  const gid = gi !== -1 ? layout?.groups[gi]?.id : undefined;
  return gid && projectId
    ? () => {
        const st = useStore.getState();
        if (activeGroup(st.layouts[projectId])?.id !== gid) {
          st.setActiveGroup(projectId, gid);
        }
      }
    : undefined;
}

/** One `.group-chrome` tab strip per non-empty group (only the maximized one while a
 *  group is maximized). Children of `.workspace`. */
export function PaneGroupChromes({
  projectId,
  projects,
  home,
  mixed,
  pane,
  drag,
  onTabContext,
  covered = false,
}: {
  projectId: string;
  projects: Project[];
  home: string | null;
  mixed: boolean;
  pane: PaneGeom & { layout: ProjectLayout };
  /** The board or the Continuity view is over the panes. */
  covered?: boolean;
  drag: PaneDrag;
  onTabContext: (e: React.MouseEvent, groupId: string, tab: WsTab) => void;
}) {
  const { layout, ag, isMax, maxIdx, geom } = pane;
  const soloGroup = layout.groups.length <= 1;
  return (
    <>
      {layout.groups.map((g, i) =>
        // Under the board or the Continuity view only the headers along the top stay: the
        // view covers everything below that band, and a lower pane's header would paint
        // through it (headers sit above the view so its own toggle stays reachable).
        g.tabs.length > 0 && (!isMax || i === maxIdx) && (!covered || geom[i].top < 0.01) ? (
          <div
            className="group-chrome"
            key={g.id}
            style={chromeStyle(geom[i])}
          >
            <GroupTabStrip
              projectId={projectId}
              projects={projects}
              mixed={mixed}
              group={g}
              home={home}
              isActiveGroup={ag?.id === g.id}
              soloGroup={soloGroup}
              dragging={drag.dragging}
              dragRef={drag.dragData}
              onTabDragStart={drag.onTabDragStart}
              onTabDragEnd={drag.onTabDragEnd}
              onTabContext={onTabContext}
            />
          </div>
        ) : null,
      )}
    </>
  );
}

/**
 * The draggable boundaries between panes (hidden while one is maximized, or while a view
 * covers the panes). One per boundary of every split in the grid: a vertical bar inside a
 * row, a horizontal one inside a column. Children of `.workspace`; `wsRef` is that
 * element, measured at drag start.
 */
export function GroupDividers({
  projectId,
  pane,
  wsRef,
  covered = false,
}: {
  projectId: string | null;
  pane: PaneGeom;
  wsRef: React.RefObject<HTMLDivElement | null>;
  covered?: boolean;
}) {
  const setSplitWeights = useStore((s) => s.setSplitWeights);
  const { layout, isMax } = pane;
  const tree = useMemo(() => (layout ? treeOf(layout) : null), [layout]);
  const bars = useMemo(() => dividers(tree), [tree]);

  const startDrag = (e: React.MouseEvent, bar: Divider) => {
    const split = splitAt(tree, bar.path);
    if (!split || !wsRef.current || !projectId) return;
    e.preventDefault();
    const rect = wsRef.current.getBoundingClientRect();
    const row = bar.dir === "row";
    // The split's own length in pixels: a drag distance is a share of THAT, not of the
    // window, or a nested split would move at a fraction of the pointer's speed.
    const spanPx = ((row ? rect.width : rect.height) * bar.span) / 100;
    if (!(spanPx > 0)) return;
    const startAt = row ? e.clientX : e.clientY;
    const start = [...split.weights];
    const min = (row ? MIN_PANE_W : MIN_PANE_H) / spanPx;
    const onMove = (ev: MouseEvent) => {
      const delta = ((row ? ev.clientX : ev.clientY) - startAt) / spanPx;
      setSplitWeights(projectId, bar.path, movedBoundary(start, bar.index, delta, min));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
  };

  /** Double-click: the two panes beside the bar share their space evenly. */
  const even = (bar: Divider) => {
    const split = splitAt(tree, bar.path);
    if (!split || !projectId) return;
    const w = [...split.weights];
    const pair = w[bar.index] + w[bar.index + 1];
    w[bar.index] = w[bar.index + 1] = pair / 2;
    setSplitWeights(projectId, bar.path, w);
  };

  if (!layout || isMax || covered) return null;
  return (
    <>
      {bars.map((bar) => (
        <div
          className={`group-divider ${bar.dir === "row" ? "vertical" : "horizontal"}`}
          key={`div-${bar.path.join(".")}-${bar.index}`}
          style={
            bar.dir === "row"
              ? { left: `${bar.at}%`, top: `${bar.from}%`, height: `${bar.length}%` }
              : { top: `${bar.at}%`, left: `${bar.from}%`, width: `${bar.length}%` }
          }
          onMouseDown={(e) => startDrag(e, bar)}
          onDoubleClick={() => even(bar)}
        />
      ))}
    </>
  );
}

/**
 * The pane layers that live INSIDE `.term-stack`, after the terminals: one editor pane per
 * group, the foreign-profile placeholders, and the directional drop overlay. Pass as the
 * stack's children. None of them holds a PTY.
 */
export function PaneStackLayers({
  projectId,
  projects,
  pane,
  drag,
}: {
  projectId: string | null;
  projects: Project[];
  pane: PaneGeom;
  drag: PaneDrag;
}) {
  const moveTab = useStore((s) => s.moveTab);
  const splitTab = useStore((s) => s.splitTab);
  const dropSessionIntoPane = useStore((s) => s.dropSessionIntoPane);
  const profiles = useStore((s) => s.profiles);
  const windowProfile = useStore((s) => s.windowProfile);
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const { layout, isMax, maxIdx, geom } = pane;
  const { dragData, dropZone, setDropZone, showDropZones, onTabDragEnd } = drag;

  return (
    <>
      {layout &&
        projectId &&
        layout.groups.map((g, gi) => {
          const activeTab = g.tabs.find((t) => t.ref === g.activeRef);
          return (
            <CodeEditorPane
              key={projectId + "::grp::" + g.id}
              projectId={projectId}
              groupId={g.id}
              visible={!!activeTab && activeTab.kind === "file" && (!isMax || gi === maxIdx)}
              style={bodyStyle(geom[gi])}
            />
          );
        })}

      {/* A borrowed tab whose session's PROJECT is not mounted in this window (see
          mountedInWindow) has no TerminalView in the stack to show — the pane would
          otherwise render as a silently empty slot. A session missing from the store
          entirely (deleted) is a different, already-handled case and stays out of this
          branch; repairLayout prunes that tab on the next write. No keep-alive concern
          here: this placeholder holds no PTY, so it mounts/unmounts freely with the
          group's own visibility, unlike the terminals beside it. */}
      {layout &&
        projectId &&
        layout.groups.map((g, gi) => {
          if (isMax && gi !== maxIdx) return null;
          const activeTab = g.tabs.find((t) => t.ref === g.activeRef);
          if (!activeTab || activeTab.kind !== "session") return null;
          const found = findSession(projects, activeTab.ref);
          if (!found) return null;
          if (mountedInWindow(found.project, WINDOWED, windowProfile.profileId, knownProfileIds)) {
            return null;
          }
          const foreignProfileId = normalizeProfileId(found.project.profileId, knownProfileIds);
          return (
            <div
              key={projectId + "::foreign::" + g.id}
              className="foreign-session-tab"
              style={bodyStyle(geom[gi])}
            >
              <span>This session lives in another profile's window.</span>
              <button
                onClick={() => openProfileWindow(foreignProfileId)}
              >
                Open that window
              </button>
            </div>
          );
        })}

      {/* The drop layer: a separate absolutely-positioned sibling that exists only
          mid-drag and NEVER wraps or reparents the panes under it (keep-alive). One
          invisible target per pane, covering header and body; where the pointer is in it
          picks one of five zones (`dropZoneAt`), and a single tinted box shows exactly the
          area the tab will take. */}
      {showDropZones &&
        layout &&
        projectId &&
        layout.groups.map((g, gi) => {
          if (isMax && gi !== maxIdx) return null;
          const here = dropZone?.groupId === g.id ? dropZone.zone : null;
          const box = here ? zonePreview(here) : null;
          const zoneOf = (e: React.DragEvent<HTMLDivElement>): DropZone => {
            const r = e.currentTarget.getBoundingClientRect();
            return dropZoneAt(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
          };
          return (
            <div
              className="pane-drop"
              key={"pdz-" + g.id}
              // The BODY only, never the header. The stack now starts at the top of the
              // workspace, and this layer's z-index is above the headers': covering a
              // header put a new element under the pointer the instant a tab drag
              // began, which cancels the drag, and it hid the tab row from reordering.
              style={bodyStyle(geom[gi])}
              onDragOver={(e) => {
                if (!dragData.current && !hasSessionDrag(e.dataTransfer)) return;
                e.preventDefault();
                const zone = zoneOf(e);
                setDropZone((cur) =>
                  cur && cur.groupId === g.id && cur.zone === zone ? cur : { groupId: g.id, zone },
                );
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setDropZone((cur) => (cur && cur.groupId === g.id ? null : cur));
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const zone = zoneOf(e);
                // A sidebar session wins: it is the only payload that can carry a
                // FOREIGN project, and a tab drag never sets that MIME type.
                const ext = readSessionDrag(e.dataTransfer);
                const d = dragData.current;
                if (ext) {
                  dropSessionIntoPane(projectId, g.id, zone, ext.projectId, ext.sessionId);
                } else if (d) {
                  if (zone === "center") {
                    moveTab(projectId, d.fromGroupId, d.tab.ref, g.id, g.tabs.length);
                  } else {
                    splitTab(projectId, d.tab.ref, g.id, zone);
                  }
                }
                onTabDragEnd();
              }}
            >
              {box && (
                <div
                  className={`pane-drop-preview ${here}`}
                  style={{
                    left: `${box.left * 100}%`,
                    top: `${box.top * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                >
                  <span>{DROP_LABEL[here!]}</span>
                </div>
              )}
            </div>
          );
        })}
    </>
  );
}

/**
 * The canvas's chrome strip: the canvas's own toggle + zoom/pan controls, and — only when
 * a project happens to be selected — that project's active-group tabs, so a click can
 * still jump into panes. Rendered whenever the canvas is open, project or not: a
 * first-time user with no project yet still needs "live/overview", Fit, and the close
 * button, or the canvas can only ever be closed by the keyboard shortcut again. `layout`
 * decides which of the two bodies to render, not whether the strip appears at all.
 */
export function CanvasChromeStrip({
  projectId,
  projects,
  home,
  layout,
  mixed,
  drag,
  onTabContext,
  canvasViewportRef,
}: {
  projectId: string | null;
  projects: Project[];
  home: string | null;
  layout: ProjectLayout | undefined;
  mixed: boolean;
  drag: PaneDrag;
  onTabContext: (e: React.MouseEvent, groupId: string, tab: WsTab) => void;
  canvasViewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="group-chrome" style={{ left: 0, width: "100%" }}>
      {layout ? (
        <GroupTabStrip
          projectId={projectId!}
          projects={projects}
          mixed={mixed}
          group={activeGroup(layout) ?? layout.groups[0]}
          home={home}
          isActiveGroup
          soloGroup
          dragging={drag.dragging}
          dragRef={drag.dragData}
          onTabDragStart={drag.onTabDragStart}
          onTabDragEnd={drag.onTabDragEnd}
          onTabContext={onTabContext}
          canvasViewportRef={canvasViewportRef}
        />
      ) : (
        <div className="tab-strip">
          <div className="tab-strip-fill" data-tauri-drag-region />
          <CanvasToggleButton />
          <CanvasControls viewportRef={canvasViewportRef} />
        </div>
      )}
    </div>
  );
}

/** The task board or Continuity view, painted over the still-mounted terminal stack. It
 *  never unmounts or reparents one. Render one per view, at its own position, so switching
 *  between the two remounts the view (and its error boundary) rather than reusing it. */
export function ProjectViewOverlay({
  projectId,
  view,
}: {
  projectId: string;
  view: "board" | "continuity";
}) {
  return view === "board" ? (
    <div className="board-overlay">
      <ErrorBoundary name="board">
        <BoardView projectId={projectId} />
      </ErrorBoundary>
    </div>
  ) : (
    <div className="board-overlay continuity-overlay">
      <ErrorBoundary name="continuity">
        <ContinuityView projectId={projectId} />
      </ErrorBoundary>
    </div>
  );
}

export function GroupTabStrip({
  projectId,
  projects,
  mixed,
  group,
  home,
  isActiveGroup,
  soloGroup,
  dragging,
  dragRef,
  onTabDragStart,
  onTabDragEnd,
  onTabContext,
  canvasViewportRef,
}: {
  projectId: string;
  /** Every project: a session tab may belong to any of them, not just the host. */
  projects: Project[];
  /** This layout holds sessions from more than one project, so tabs carry a project badge. */
  mixed: boolean;
  group: EditorGroup;
  home: string | null;
  isActiveGroup: boolean;
  soloGroup: boolean;
  dragging: boolean;
  dragRef: React.RefObject<TabDrag | null>;
  onTabDragStart: (fromGroupId: string, tab: WsTab) => void;
  onTabDragEnd: () => void;
  onTabContext: (e: React.MouseEvent, groupId: string, tab: WsTab) => void;
  /** Present only for the canvas-mode strip, which hosts the canvas controls. */
  canvasViewportRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const setActiveTab = useStore((s) => s.setActiveTab);
  const setActiveGroup = useStore((s) => s.setActiveGroup);
  const setCenterMode = useStore((s) => s.setCenterMode);
  const storedCenterMode = useStore((s) => s.centerMode[projectId]);
  const canvasEnabled = useStore((s) => s.canvasEnabled);
  const boardEnabled = useStore((s) => s.boardEnabled);
  const continuityViewEnabled = useStore((s) => s.continuityViewEnabled);
  const centerMode = effectiveCenterMode(storedCenterMode, { canvasEnabled, boardEnabled, continuityViewEnabled });
  const toggleCenterMode = useStore((s) => s.toggleCenterMode);
  // Raw map, counted in a memo — a selector deriving a fresh value per call loops in v5.
  const asks = useStore((s) => s.asks);
  const askCount = useMemo(() => {
    const own = new Set(projects.find((p) => p.id === projectId)?.sessions.map((x) => x.id) ?? []);
    return Object.values(asks).filter((a) => own.has(a.session)).length;
  }, [asks, projects, projectId]);
  const canvasOpen = useStore((s) => s.canvasOpen);
  const setCanvasOpen = useStore((s) => s.setCanvasOpen);
  const requestCloseTab = useStore((s) => s.requestCloseTab);
  const pinTab = useStore((s) => s.pinTab);
  const dirty = useStore((s) => s.dirty);
  const moveTab = useStore((s) => s.moveTab);
  const dropSessionIntoPane = useStore((s) => s.dropSessionIntoPane);
  const sessionDirs = useStore((s) => s.sessionDirs);
  const sessionContext = useStore((s) => s.sessionContext);
  // Sessions with a parked diff review (the overlay may be hidden or off screen).
  const pendingDiffs = useStore((s) => s.pendingDiffs);
  const diffSessions = useMemo(
    () => new Set(pendingDiffs.map((d) => d.sessionId)),
    [pendingDiffs],
  );
  const contextDisplay = useOrchestrationDisplay(projects.map((p) => p.id));
  const richSessionView = useStore((s) => s.richSessionView);
  const richViewOpen = useStore((s) => s.richViewOpen);
  const toggleRichView = useStore((s) => s.toggleRichView);
  const live = useStore((s) => s.live);
  const tabRowRef = useRef<HTMLDivElement>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  // Keep the active tab in view: the row scrolls, and a tab activated from the sidebar or
  // the keyboard may be off either edge. Measured by hand; `scrollIntoView` may also move
  // an ancestor.
  useEffect(() => {
    const row = tabRowRef.current;
    const el = row?.querySelector<HTMLElement>(".tab.active");
    if (!row || !el) return;
    const left = el.offsetLeft - 8;
    const right = el.offsetLeft + el.offsetWidth + 8;
    if (left < row.scrollLeft) row.scrollLeft = left;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }, [group.activeRef, group.tabs.length]);

  // Insertion caret for tab reorder / move-into-strip: index in [0, tabs.length].
  const [caretIndex, setCaretIndex] = useState<number | null>(null);
  // Drop into THIS strip at the caret position — an existing tab being rearranged, or a
  // session dragged in from the sidebar. The strip has to take the sidebar drop itself:
  // `.group-chrome` sits ABOVE `.term-stack`, so the pane overlay never receives a pointer
  // that is over a tab strip, and the strip is the most natural place to aim.
  const commitDrop = (dt?: DataTransfer) => {
    const ext = readSessionDrag(dt);
    const d = dragRef.current;
    if (ext) {
      dropSessionIntoPane(projectId, group.id, "center", ext.projectId, ext.sessionId);
    } else if (d) {
      moveTab(projectId, d.fromGroupId, d.tab.ref, group.id, caretIndex ?? group.tabs.length);
    }
    setCaretIndex(null);
    onTabDragEnd();
  };
  // Clear a stale caret once the drag ends anywhere.
  useEffect(() => {
    if (!dragging) setCaretIndex(null);
  }, [dragging]);

  const activeTab = group.tabs.find((t) => t.ref === group.activeRef) ?? null;
  // Resolved across ALL projects, not this one: the cwd readout and the VS Code button must
  // follow a borrowed session to ITS repo, or they would quietly point at the host project.
  const activeFound = activeTab?.kind === "session" ? findSession(projects, activeTab.ref) : null;
  const wd = activeFound
    ? effectiveDirOf(activeFound.project, activeFound.session, sessionDirs)
    : null;

  /** A session that has been turned off. Its tab is left off the row (`tabShown`). */
  const isOff = offTabs((id) => !!findSession(projects, id)?.session.stopped);

  const label = (t: WsTab): string =>
    t.kind === "session"
      ? findSession(projects, t.ref)?.session.name ?? "Session"
      : baseName(t.ref);

  /** The project a tab belongs to, and its accent (chosen > derived > none — see
   *  resolveProjectColor). Files are always the host's. */
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const ownerOf = (t: WsTab): { id: string; name: string; accent: string | null } => {
    const id = t.kind === "session" ? tabProjectId(t, projectId) : projectId;
    const project = projects.find((p) => p.id === id);
    return {
      id,
      name: project?.name ?? "",
      accent: resolveProjectColor(id, project?.color, autoProjectColors),
    };
  };

  const activeStatus = statusWord(
    activeTab ? live[activeTab.ref]?.status : undefined,
    !!activeFound?.session.stopped,
    activeTab ? live[activeTab.ref]?.needsKind : undefined,
  );
  const activeUsage = activeTab ? sessionContext[activeTab.ref] : undefined;
  const activeModel = modelLabel(activeUsage?.model ?? activeFound?.session.model);

  return (
    <div
      className={`tab-strip two-row ${isActiveGroup ? "active-group" : ""}`}
      onMouseDown={() => setActiveGroup(projectId, group.id)}
      onDragOver={(e) => {
        // Allow drops anywhere on the strip (incl. padding); tabs/fill set the caret index.
        if (dragRef.current || hasSessionDrag(e.dataTransfer)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        // Only clear when the pointer truly leaves the strip (not on child→child moves).
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setCaretIndex(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        commitDrop(e.dataTransfer);
      }}
    >
      {/* Row 1: the tabs, and nothing else. It scrolls sideways; a vertical wheel moves it
          too, since there is nothing to scroll vertically here. */}
      <div
        className="tab-row"
        ref={tabRowRef}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
      {group.tabs.map((t, i) =>
        // `i` stays the index in the LAYOUT, hidden tabs included: the caret and `moveTab`
        // both count in it.
        !tabShown(t, group.activeRef, isOff) ? null : (
        <Fragment key={t.ref}>
          {caretIndex === i && <span className="tab-caret" />}
          <div
            className={`tab ${group.activeRef === t.ref ? "active" : ""} ${
              t.preview ? "preview" : ""
            } ${mixed ? "badged" : ""}`}
            style={
              mixed && ownerOf(t).accent
                ? ({ ["--proj-accent" as string]: ownerOf(t).accent } as React.CSSProperties)
                : undefined
            }
            title={mixed ? `${ownerOf(t).name} · ${label(t)}` : undefined}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", t.ref);
              onTabDragStart(group.id, t);
            }}
            onDragEnd={onTabDragEnd}
            onDragOver={(e) => {
              if (!dragRef.current && !hasSessionDrag(e.dataTransfer)) return;
              e.preventDefault();
              // Insert before this tab if the cursor is left of its horizontal midpoint.
              const rect = e.currentTarget.getBoundingClientRect();
              setCaretIndex(e.clientX < rect.left + rect.width / 2 ? i : i + 1);
            }}
            onClick={() => {
              setActiveTab(projectId, group.id, t.ref);
              setCenterMode(projectId, "terminals");
              // This strip also renders as the canvas's own chrome (canvasViewportRef set);
              // picking a tab there must leave the canvas, or the click has no visible
              // effect — setCenterMode alone no longer does, since the canvas is a global
              // flag independent of this project's centerMode.
              setCanvasOpen(false);
            }}
            onDoubleClick={() => {
              // Double-click pins a preview tab (VS Code semantics).
              if (t.kind === "file" && t.preview) pinTab(projectId, t.ref);
            }}
            onContextMenu={(e) => onTabContext(e, group.id, t)}
          >
            {t.kind === "session" ? (
              <TerminalIcon size={11} />
            ) : (
              <FileIcon size={11} />
            )}
            {/* Shown on EVERY tab once the layout is mixed, never on only the foreign ones:
                badging just the visitors would make a bare tab mean "the host project",
                which is knowledge the badge exists to remove. */}
            {mixed && <span className="tab-project">{ownerOf(t).name}</span>}
            <span className="tab-label">{label(t)}</span>
            {t.kind === "session" && diffSessions.has(t.ref) && (
              <span className="tab-diff" title="A diff is waiting for your review" />
            )}
            {t.kind === "file" && dirty[t.ref] && (
              <span className="tab-dirty" title="Unsaved changes" />
            )}
            <button
              className="tab-close"
              title="Close tab"
              onClick={(e) => {
                e.stopPropagation();
                void requestCloseTab(projectId, group.id, t.ref);
              }}
            >
              <CloseIcon size={10} />
            </button>
            {t.kind === "session" && <ContextMeter usage={sessionContext[t.ref]} />}
            {t.kind === "session" && contextDisplay[tabProjectId(t, projectId)] && <ContextRing usage={sessionContext[t.ref]} />}
          </div>
        </Fragment>
        ),
      )}
      {caretIndex === group.tabs.length && <span className="tab-caret" />}
      <div
        className="tab-strip-fill"
        data-tauri-drag-region
        onDragOver={(e) => {
          if (!dragRef.current && !hasSessionDrag(e.dataTransfer)) return;
          e.preventDefault();
          setCaretIndex(group.tabs.length);
        }}
      />
      </div>
      {/* Row 2: the session this pane is showing. */}
      <div className="pane-session-row">
        <div className="crumbs">
          {activeTab && (
            <>
              <span className="crumb-project">{ownerOf(activeTab).name}</span>
              <span className="crumb-sep" aria-hidden>
                ›
              </span>
              <span className="crumb-name" title={label(activeTab)}>
                {label(activeTab)}
              </span>
            </>
          )}
          {activeFound && (
            <>
              <span
                className={`crumb-status ${activeStatus.tone}`}
                title={activeStatus.title}
              >
                {activeStatus.text}
              </span>
              <span className="crumb-pill" title="The agent this session runs">
                {AGENTS.find((a) => a.id === activeFound.session.agent)?.label ??
                  activeFound.session.agent}
              </span>
            </>
          )}
        </div>
        <div className="pane-session-fill" data-tauri-drag-region />
        {/* Where the session is working: on the right, before the buttons. Cut from the
            front when the pane is narrow; a click copies the whole path. */}
        {wd && (
          <button
            type="button"
            className={`crumb-path ${copiedPath ? "copied" : ""}`}
            title={`${wd}\nClick to copy`}
            onClick={() => {
              void copyText(wd, "the path").then((ok) => {
                if (!ok) return;
                setCopiedPath(true);
                window.setTimeout(() => setCopiedPath(false), 1200);
              });
            }}
          >
            {copiedPath ? "Copied" : <bdo dir="ltr">{prettyPath(wd, home)}</bdo>}
          </button>
        )}
        {/* The terminal is the pane's view and needs no button. Chat is the one other face:
            it covers the terminal, which never stops running under it (see SessionChat). */}
        {richSessionView && activeFound && activeTab && (
          <button
            type="button"
            className={`header-btn board-tab ${richViewOpen[activeTab.ref] ? "active" : ""}`}
            title={
              richViewOpen[activeTab.ref]
                ? "Back to the terminal (it never stopped running)"
                : "Read this session as a conversation"
            }
            onClick={() => toggleRichView(activeTab.ref)}
          >
            <span className="board-tab-dot" />
            <span>Chat</span>
          </button>
        )}
        {activeFound && activeTab && (activeUsage || activeModel) && (
          <span className="session-meter">
            {activeUsage && <ContextRing usage={activeUsage} />}
            {activeUsage && activeUsage.window > 0 && Number.isFinite(activeUsage.fraction) && (
              <span className="session-pct">{Math.round(activeUsage.fraction * 100)}%</span>
            )}
            {activeModel && <span className="session-model">{activeModel}</span>}
          </span>
        )}
        {isActiveGroup && continuityViewEnabled && (
          <button
            type="button"
            className={`header-btn board-tab ${centerMode === "continuity" ? "active" : ""}`}
            title={`Continuity view (${shiftShortcut(desktopOs(navigator.userAgent), "K")})`}
            onClick={() => toggleCenterMode(projectId, "continuity")}
          >
            <span className="board-tab-dot" />
            <span>Continuity</span>
            {askCount > 0 && <span className="header-badge">{askCount}</span>}
          </button>
        )}
        {isActiveGroup && boardEnabled && (
          <button
            type="button"
            className={`header-btn board-tab ${centerMode === "board" ? "active" : ""}`}
            title={`Task board (${shiftShortcut(desktopOs(navigator.userAgent), "B")})`}
            onClick={() => {
              // setCenterMode also closes the global canvas (three-way exclusion).
              setCenterMode(projectId, centerMode === "board" ? "terminals" : "board");
            }}
          >
            <span className="board-tab-dot" />
            <span>Board</span>
          </button>
        )}
        {isActiveGroup && <CanvasToggleButton />}
        {/* Canvas controls live in the persistent header rather than a floating bar of
            their own: one header, and nothing overlapping the top row of nodes. */}
        {canvasOpen && canvasViewportRef && <CanvasControls viewportRef={canvasViewportRef} />}
        {wd &&
          (soloGroup ? (
            <button className="header-btn" title="Open in VS Code" onClick={() => void openInVscode(wd)}>
              <CodeIcon size={12} />
              <span>VS Code</span>
            </button>
          ) : (
            <button
              className="icon-btn"
              title={`Open ${prettyPath(wd, home)} in VS Code`}
              onClick={() => void openInVscode(wd)}
            >
              <CodeIcon size={12} />
            </button>
          ))}
      </div>
    </div>
  );
}

/**
 * The canvas's own open/close toggle, in the header. Shared between `GroupTabStrip` (used
 * both for a normal pane's header, where it is the discovery affordance, and for the
 * canvas-mode strip itself, where it is the close affordance) and the bare bar
 * `CanvasPage` renders when there is no last project — one definition so
 * the two can never say different things or read different state.
 *
 * Named "Canvas" deliberately, not "Board": the adjacent per-project button already owns
 * that word for the task board (the Kanban backed by `.conduit/` files), a shipped feature
 * users already know by that name. This is the surface `CanvasView.tsx`/`canvas.ts` and the
 * `canvasOpen` store field are named for throughout the code.
 */
export function CanvasToggleButton() {
  const canvasOpen = useStore((s) => s.canvasOpen);
  const setCanvasOpen = useStore((s) => s.setCanvasOpen);
  const isMain = useStore((s) => s.windowProfile.isMain);
  const canvasEnabled = useStore((s) => s.canvasEnabled);
  if (!canvasEnabled) return null;
  // The canvas is a single global board; a secondary window mounts only its own
  // profile's projects (mountedInWindow above), so a card dragged onto it from another
  // profile would have no mounted terminal to place. Hiding the one entry point is
  // enough — canvasOpen/CanvasUnderlay etc. are untouched, main-only usage as before.
  if (WINDOWED && !isMain) return null;
  return (
    <button
      className={`header-btn board-tab ${canvasOpen ? "active" : ""}`}
      title={canvasOpen ? "Hide the canvas" : "Show the canvas (Cmd/Ctrl+Shift+C)"}
      onClick={() => setCanvasOpen(!canvasOpen)}
    >
      <span className="board-tab-dot" />
      <span>{canvasOpen ? "Hide canvas" : "Canvas"}</span>
    </button>
  );
}

export function TabContextMenu({
  projectId,
  project,
  menu,
  onClose,
}: {
  projectId: string;
  project: Project;
  menu: TabMenuState;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const requestCloseTab = useStore((s) => s.requestCloseTab);
  const splitTab = useStore((s) => s.splitTab);
  const joinPane = useStore((s) => s.joinPane);
  const revealInTree = useStore((s) => s.revealInTree);
  const layout = useStore((s) => s.layouts[projectId]);
  const group = layout?.groups.find((g) => g.id === menu.groupId);
  const isFile = menu.tab.kind === "file";
  const setActiveTab = useStore((s) => s.setActiveTab);
  const setTurnReview = useStore((s) => s.setTurnReview);
  const isClaudeTab = useStore(
    (s) =>
      menu.tab.kind === "session" &&
      findSession(s.projects, menu.tab.ref)?.session.agent === "claude",
  );

  // Flip/clamp into the viewport before paint (FileTreeMenu pattern) — tab strips
  // can reach the right window edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 6;
    let left = menu.x;
    let top = menu.y;
    if (left + r.width > window.innerWidth - pad) left = Math.max(pad, menu.x - r.width);
    if (top + r.height > window.innerHeight - pad) top = Math.max(pad, menu.y - r.height);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [menu]);

  // Sequential so each tab's own dirty-confirm can appear (and abort just that tab).
  const closeMany = (refs: string[]) => {
    onClose();
    void (async () => {
      for (const r of refs) await requestCloseTab(projectId, menu.groupId, r);
    })();
  };
  const others = group ? group.tabs.filter((t) => t.ref !== menu.tab.ref).map((t) => t.ref) : [];
  const idx = group ? group.tabs.findIndex((t) => t.ref === menu.tab.ref) : -1;
  const toRight = group && idx !== -1 ? group.tabs.slice(idx + 1).map((t) => t.ref) : [];

  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={() => {
          onClose();
          void requestCloseTab(projectId, menu.groupId, menu.tab.ref);
        }}
      >
        Close
      </button>
      <button disabled={others.length === 0} onClick={() => closeMany(others)}>
        Close Others
      </button>
      <button disabled={toRight.length === 0} onClick={() => closeMany(toRight)}>
        Close to the Right
      </button>
      {/* A split needs something left behind in the pane it splits from. */}
      <button
        disabled={!group || group.tabs.length < 2}
        onClick={() => {
          onClose();
          splitTab(projectId, menu.tab.ref, menu.groupId, "right");
        }}
      >
        Split Right
      </button>
      <button
        disabled={!group || group.tabs.length < 2}
        onClick={() => {
          onClose();
          splitTab(projectId, menu.tab.ref, menu.groupId, "bottom");
        }}
      >
        Split Down
      </button>
      {/* Undo a split: this pane's tabs go back into the pane beside it. */}
      <button
        disabled={(layout?.groups.length ?? 0) < 2}
        onClick={() => {
          onClose();
          joinPane(projectId, menu.groupId);
        }}
      >
        Join With Neighbouring Pane
      </button>
      {isFile && (
        <>
          <button
            onClick={() => {
              onClose();
              // Through Rust: WebKit refuses the web clipboard outside a user gesture, and
              // closing the menu first has already left it.
              void copyText(menu.tab.ref, "the path").then((ok) => ok && useStore.getState().pushToast("Path copied."));
            }}
          >
            Copy Path
          </button>
          <button
            onClick={() => {
              onClose();
              void copyText(relativePathOf(project, menu.tab.ref), "the path").then(
                (ok) => ok && useStore.getState().pushToast("Relative path copied."),
              );
            }}
          >
            Copy Relative Path
          </button>
          <button
            onClick={() => {
              onClose();
              revealInTree(menu.tab.ref);
            }}
          >
            Reveal in Tree
          </button>
          <button
            onClick={() => {
              onClose();
              // e.g. the file was deleted on disk: said in the window, not left looking broken.
              revealPath(menu.tab.ref);
            }}
          >
            {revealLabel(desktopOs(navigator.userAgent))}
          </button>
        </>
      )}
      {!isFile && isClaudeTab && (
        <button
          title="See every file this session changed since your last prompt"
          onClick={() => {
            onClose();
            setActiveTab(projectId, menu.groupId, menu.tab.ref);
            setTurnReview(menu.tab.ref);
          }}
        >
          Review Last Turn
        </button>
      )}
    </div>
  );
}

/**
 * A project's panes with nothing in them. `onNewSession`, when given, is drawn as the one
 * button that fills them: before it this was two lines of text that named the sidebar.
 */
export function EmptyState({ onNewSession }: { onNewSession?: () => void }) {
  return (
    <div className="empty-state">
      <TerminalIcon size={40} className="big-icon" />
      <div className="title">No session open</div>
      <div className="sub">
        Pick a session in the sidebar to open it here, or start a new one in this project.
      </div>
      {onNewSession && (
        <div className="empty-state-actions">
          <Button variant="primary" size="md" onClick={onNewSession}>
            New session
          </Button>
        </div>
      )}
    </div>
  );
}
