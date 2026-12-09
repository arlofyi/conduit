import { useState } from "react";
import { JobsPanel } from "./JobsPanel";
import { FleetPanel } from "./FleetPanel";
import type { FleetRecord } from "../fleetBoard";
import { DecisionsPanel, MessagesPanel, type ContinuityRow } from "./ContinuityPanels";
import type { Job } from "../jobs";
import { activitySegments, pickSegment, type ActivitySegment } from "../rightTabs";

const LABELS: Record<ActivitySegment, string> = {
  jobs: "Jobs",
  fleet: "Fleet",
  decisions: "Decisions",
  messages: "Messages",
};

/** Jobs, what sessions reported, decisions and messages behind one segmented control. */
export function ActivityTab({
  projectId,
  jobs,
  fleet,
  sessionNames,
  feedAvailable,
  onOpenRow,
}: {
  projectId: string;
  jobs: Job[];
  fleet: FleetRecord[];
  sessionNames: Record<string, string>;
  feedAvailable: boolean;
  onOpenRow: (r: ContinuityRow) => void;
}) {
  // What is on screen, not only what was last clicked: fed back into `pickSegment` so a
  // segment appearing ahead of it (the first job starting) does not switch the view under
  // the reader. It changes on a click, or when the segment shown stops existing.
  const [showing, setShowing] = useState<ActivitySegment | null>(null);
  const segments = activitySegments(jobs.length, feedAvailable, fleet.length);
  const segment = pickSegment(showing, segments);
  if (segment !== showing) setShowing(segment);
  if (!segment) return null;

  return (
    <div className="activity-tab">
      <div className="seg-control" role="tablist">
        {segments.map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={s === segment}
            className={`seg-btn ${s === segment ? "active" : ""}`}
            onClick={() => setShowing(s)}
          >
            {LABELS[s]}
          </button>
        ))}
      </div>
      <div className="activity-body">
        {segment === "jobs" && <JobsPanel jobs={jobs} sessionNames={sessionNames} />}
        {segment === "fleet" && (
          <FleetPanel projectId={projectId} records={fleet} sessionNames={sessionNames} />
        )}
        {segment === "decisions" && (
          <DecisionsPanel
            projectId={projectId}
            onOpen={(d) => onOpenRow({ kind: "decision", value: d })}
          />
        )}
        {segment === "messages" && (
          <MessagesPanel
            projectId={projectId}
            onOpen={(m) => onOpenRow({ kind: "message", value: m })}
          />
        )}
      </div>
    </div>
  );
}
