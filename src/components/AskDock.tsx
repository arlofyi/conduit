import { useMemo } from "react";
import { useStore, findSession } from "../store";
import { continuityViewOpen } from "../inFront";
import { useRoute } from "../router/useRoute";
import { AskCard } from "./AskCard";
import { useNowListed } from "../now/useNowListed";

/** A captured question must always be visible somewhere. When the Continuity view is not
 *  on screen, the oldest ask docks bottom-right with a count of the rest. When it IS on
 *  screen, the graph draws only asks of sessions it renders as nodes, so the dock shows
 *  the remainder (another project's sessions, or ones missing from the snapshot). On the
 *  Now page a question is drawn on its session's own card, so the dock shows only the
 *  ones Now does not list (`heldOwner`). */
export function AskDock() {
  // Select the raw map and sort in a memo: a selector returning a fresh array loops in
  // Zustand v5.
  const askMap = useStore((s) => s.asks);
  const rendered = useStore((s) => s.continuityRendered);
  const projects = useStore((s) => s.projects);
  // The graph is on screen only on a project page in Continuity mode (the route), never
  // because the last project was left in that mode while a room, Now or the canvas shows.
  const graphShowing = continuityViewOpen(useRoute());
  const onNow = useNowListed();
  const asks = useMemo(
    () =>
      Object.values(askMap)
        .filter((a) => !graphShowing || !rendered[a.session])
        .filter((a) => !onNow.session(a.session))
        .sort((a, b) => a.createdMs - b.createdMs),
    [askMap, graphShowing, rendered, onNow],
  );
  if (asks.length === 0) return null;
  const first = asks[0];
  const name = findSession(projects, first.session)?.session.name ?? "A session";
  return (
    <div className="ask-dock">
      <AskCard key={first.id} ask={first} sessionName={name} />
      {asks.length > 1 && <div className="ask-dock-more">+{asks.length - 1} more waiting</div>}
    </div>
  );
}
