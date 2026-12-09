import { useMemo, useState } from "react";
import { useStore } from "../store";
import { briefView, type PendingDecision } from "../rootProposals";
import { relativeTime } from "../rootChat";
import type { AvailabilityMap } from "../routing";
import { useNowListed } from "../now/useNowListed";
import { decisionRoute } from "../pendingDecisionRouting";
import { agyRow, availabilityFrom, claudeRow, codexAvailabilityRows, commandCodeRow } from "../usageRows";

/** The account-health collapse and the low threshold every proposal card routes by: the
 *  exact ones NewSessionDialog uses, so a card can never decide an agent is spent while
 *  its meter still reads green. */
export function useDecisionRouting(): { availability: AvailabilityMap; threshold: number } {
  const detected = useStore((s) => s.agents);
  const claudeUsage = useStore((s) => s.claudeUsage);
  const agyMap = useStore((s) => s.agyUsageByAccount);
  const commandCodeUsage = useStore((s) => s.commandCodeUsage);
  const codexUsage = useStore((s) => s.codexUsage);
  const lowThresholdPct = useStore((s) => s.usagePrefs.lowThresholdPct);
  const availability = useMemo(
    () =>
      availabilityFrom(detected, [
        ...claudeUsage.map(claudeRow),
        ...Object.values(agyMap).map(agyRow),
        ...commandCodeUsage.filter((u) => u.usage.windows?.length).map(commandCodeRow),
        ...codexAvailabilityRows(codexUsage),
      ]),
    [detected, claudeUsage, agyMap, commandCodeUsage, codexUsage],
  );
  const threshold = useMemo(() => Math.max(0, Math.min(1, lowThresholdPct / 100)), [lowThresholdPct]);
  return { availability, threshold };
}

/** One proposal: what the room wants started, as which agent, and the two answers. The
 *  floating stack and the Now page both draw this, so the routing rule and its wording
 *  exist once. `flush` drops the card's own border and shadow for a caller that supplies
 *  the frame. */
export function DecisionCard({
  decision: d,
  availability,
  threshold,
  flush = false,
}: {
  decision: PendingDecision;
  availability: AvailabilityMap;
  threshold: number;
  flush?: boolean;
}) {
  const approve = useStore((s) => s.approveDecision);
  const deny = useStore((s) => s.denyDecision);
  const decisionRoutes = useStore((s) => s.decisionRoutes);
  // `decisionRoute` is the one place that decides whether "Start it" is enabled —
  // a chat-named agent gets the same installed/quota test a routed one does, it
  // just has no fallback behind it, so unusable there means disabled, not warned.
  // It is handed the whole by-project map, not one table: picking the card's own
  // project is part of the rule, and part of what the test pins.
  const route = decisionRoute(d, decisionRoutes, availability, threshold);
  // Approving starts a session that runs the whole brief, so the whole brief can be read.
  const [expanded, setExpanded] = useState(false);
  const brief = briefView(d.task, expanded);
  // The room that asked, when this window lists it (another profile's room is not shown).
  const room = useStore((s) => s.rootChats.find((c) => c.id === d.chatId));
  const openRootChat = useStore((s) => s.openRootChat);
  return (
    <div className={flush ? "decision-card decision-card-flush" : "decision-card"}>
      <div className="decision-head">
        Start work in <strong>{d.projectName}</strong>
      </div>
      <div className={expanded ? "decision-task decision-task-open" : "decision-task"}>
        {brief.text}
      </div>
      <div className="decision-from">
        {room ? (
          <button
            type="button"
            className="decision-link"
            onClick={() => void openRootChat(room.id)}
            title="Open the room that asked for this"
          >
            Asked in {room.title}
          </button>
        ) : (
          <span>Asked by a room</span>
        )}
        <span> · {relativeTime(d.createdAt, Date.now())}</span>
        {brief.canToggle && (
          <button
            type="button"
            className="decision-link decision-more"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Show less" : "Show all"}
          </button>
        )}
      </div>
      <div className="decision-meta">
        {route.agent ? (
          <>
            as <strong>{route.agent}</strong>
            {route.source === "chat" ? " (chosen by the chat)" : " (by your routing)"}
          </>
        ) : route.unusableNamed ? (
          <span className="decision-warn">
            The chat asked for <strong>{route.unusableNamed.agent}</strong>, but{" "}
            {route.unusableNamed.why}.
          </span>
        ) : route.routesPending ? (
          // Not a verdict yet: this project's routing table is still in flight.
          <span>Resolving your routing preferences…</span>
        ) : (
          // `pickTarget`'s own sentence (which agents are missing), then where to fix it.
          <span className="decision-warn">
            {route.noAgentReason ?? "No agent is available for this kind of work."} Install
            one, or change the list in Settings → Routing.
          </span>
        )}
        {route.warning && <div className="decision-warn decision-route-note">{route.warning}</div>}
      </div>
      <div className="decision-actions">
        <button onClick={() => void deny(d.id)}>Not now</button>
        <button className="primary" disabled={!route.agent} onClick={() => void approve(d.id, route.agent!, route.model)}>
          Start it
        </button>
      </div>
    </div>
  );
}

/** Cards for work root chat wants to start. Rendered at the app root so an approval is
 *  reachable from anywhere, not only from the chat that asked. On the Now page a proposal
 *  for a project that page lists is drawn there, under "Needs you", and not here
 *  (`heldOwner`). */
export function PendingDecisions() {
  const all = useStore((s) => s.pendingDecisions);
  const onNow = useNowListed();
  const decisions = useMemo(() => all.filter((d) => !onNow.project(d.projectId)), [all, onNow]);
  const { availability, threshold } = useDecisionRouting();

  if (decisions.length === 0) return null;

  return (
    <div className="decision-stack">
      {decisions.map((d) => (
        <DecisionCard key={d.id} decision={d} availability={availability} threshold={threshold} />
      ))}
    </div>
  );
}
