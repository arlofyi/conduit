import { useState } from "react";
import { JobsPanel } from "./JobsPanel";
import { DecisionsPanel, MessagesPanel, type ContinuityRow } from "./ContinuityPanels";
import type { Job } from "../jobs";
import { activitySegments, pickSegment, type ActivitySegment } from "../rightTabs";

const LABELS: Record<ActivitySegment, string> = {
  jobs: "Jobs",
  decisions: "Decisions",
  messages: "Messages",
};

/** Jobs, decisions and messages behind one segmented control. */
export function ActivityTab({
  projectId,
  jobs,
  sessionNames,
  feedAvailable,
  onOpenRow,
}: {
  projectId: string;
  jobs: Job[];
  sessionNames: Record<string, string>;
  feedAvailable: boolean;
  onOpenRow: (r: ContinuityRow) => void;
}) {
  const [chosen, setChosen] = useState<ActivitySegment | null>(null);
  const segments = activitySegments(jobs.length, feedAvailable);
  const segment = pickSegment(chosen, segments);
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
            onClick={() => setChosen(s)}
          >
            {LABELS[s]}
          </button>
        ))}
      </div>
      <div className="activity-body">
        {segment === "jobs" && <JobsPanel jobs={jobs} sessionNames={sessionNames} />}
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
