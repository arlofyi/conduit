import { EmptyState } from "../components/workspaceParts";

/** Route `/`: no project open. The empty state the workspace showed with nothing selected. */
export function HomePage() {
  return (
    <div className="center">
      <div className="workspace">
        <EmptyState />
      </div>
    </div>
  );
}
