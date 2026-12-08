import { useStore } from "../store";
import { useRightColumnWidth } from "../hooks/useRightColumnWidth";
import { RightColumn } from "./RightColumn";

/**
 * The right column as a page shows it, with its resizer: shared by `WorkspacePage` (its own
 * project) and `CanvasPage` (the last project). Mounted with the page and unmounted with it.
 *
 * Collapsing the panel (`rightCollapsed`) hides the column with CSS and never unmounts it
 * while the page is mounted: it holds the companion shells, and a remount would detach and
 * re-attach them for nothing.
 *
 * `shellScope="project"` mounts only this project's shells (and those borrowed into its
 * layout), each the first time it is shown, and assumes one instance per project: callers
 * key this by project id when the project can change under it.
 *
 * Rendered as siblings of the page's `.center` inside `.detail` (`display: contents`); the
 * width rides `--right-w` on the wrapper, which `.right-col` inherits.
 */
export function PageRightColumn({ projectId }: { projectId: string }) {
  const projects = useStore((s) => s.projects);
  const rightCollapsed = useStore((s) => s.rightCollapsed);
  const right = useRightColumnWidth();
  return (
    <div style={{ display: "contents", ["--right-w" as string]: `${right.width}px` }}>
      {!rightCollapsed && (
        <div
          className={`resizer ${right.dragging ? "dragging" : ""}`}
          onMouseDown={right.startResize}
        />
      )}
      <div style={rightCollapsed ? { display: "none" } : { display: "contents" }}>
        <RightColumn projects={projects} projectId={projectId} shellScope="project" />
      </div>
    </div>
  );
}
