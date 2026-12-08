import { useRef } from "react";
import { workingDirOf, baseName, type Project, type Session } from "../store";
import { TerminalView } from "./Terminal";

/** Where one terminal sits, and whether it shows. */
export interface TerminalPlacement {
  visible: boolean;
  /** Only the active group's terminal may grab focus on reveal. */
  inActiveGroup: boolean;
  style: React.CSSProperties;
}

export interface StackEntry {
  project: Project;
  session: Session;
}

/**
 * The `.term-stack`: one keyed `TerminalView` per session, placed by CSS alone.
 *
 * Shared by the routed pages (`WorkspacePage`, `CanvasPage`), which differ only in the
 * sessions they hand in, the placement function and the chrome around the stack. The stack
 * lives and dies with its page: leaving the page unmounts every terminal in it, which
 * detaches it (the session keeps running) -- see `TerminalView`.
 *
 * Inside the stack, for as long as the page is mounted:
 * - Rendered in stable id ORDER, decoupled from sidebar/tab/node order. Layout is pure CSS
 *   (absolute positioning), so DOM order is visually irrelevant; if it followed the sidebar,
 *   a drag-reorder there would make React physically move every terminal node (detach +
 *   reattach), blurring the focused xterm and dropping selections.
 * - A terminal is mounted the first time it is WANTED and then kept for as long as its
 *   session is in `sessions` (and this stack is mounted). Hidden ones stay mounted;
 *   nothing here ever unmounts a terminal while its session is still in `sessions`, and
 *   adding a keyed node does not move its
 *   siblings.
 *
 * `wanted` decides "first needed" and is asked only until the terminal is mounted. Absent,
 * it is "placed visible", which is what both pages use: sessions that must run with no
 * terminal mounted are started by `useSessionStarter`, not by mounting one here.
 *
 * `children` render AFTER the terminals, inside the same `.term-stack` div (the editor
 * panes, placeholders and drop overlays that share the stack's coordinate space).
 */
export function TerminalStack({
  sessions,
  place,
  wanted,
  canvasScale,
  className,
  style,
  onFocusGroupFor,
  children,
}: {
  sessions: StackEntry[];
  place: (id: string) => TerminalPlacement;
  wanted?: (id: string, project: Project, session: Session) => boolean;
  canvasScale?: number;
  /** Extra classes after `term-stack` (e.g. `canvas-mode`). */
  className?: string;
  style?: React.CSSProperties;
  /** The handler that makes a clicked terminal's group active, or undefined for none. */
  onFocusGroupFor?: (id: string) => (() => void) | undefined;
  children?: React.ReactNode;
}) {
  /** Sessions whose terminal has been mounted by this stack. */
  const mounted = useRef<Set<string>>(new Set());

  const shown = [...sessions]
    .sort((a, b) => a.session.id.localeCompare(b.session.id))
    .filter(({ project, session }) => {
      if (mounted.current.has(session.id)) return true;
      const want = wanted ? wanted(session.id, project, session) : place(session.id).visible;
      if (want) mounted.current.add(session.id);
      return want;
    });

  return (
    <div className={`term-stack ${className ?? ""}`} style={style}>
      {shown.map(({ project, session }) => {
        const pl = place(session.id);
        return (
          <TerminalView
            key={session.id}
            sessionId={session.id}
            projectId={project.id}
            workingDirectory={session.useWorktree ? project.path : workingDirOf(project, session)}
            // Re-extract the slug Claude was given at create time (last path segment).
            worktreeName={
              session.useWorktree && session.worktreePath ? baseName(session.worktreePath) : undefined
            }
            role={session.role}
            stopped={session.stopped ?? false}
            canvasScale={canvasScale}
            visible={pl.visible}
            focusOnReveal={pl.inActiveGroup}
            // Clicking into the terminal body activates its group, like the editor
            // — keeps ⌃Tab/⌘1-9/⇧⌘M/File▸Save targeting where the user works.
            onFocusGroup={onFocusGroupFor?.(session.id)}
            style={pl.style}
          />
        );
      })}
      {children}
    </div>
  );
}
