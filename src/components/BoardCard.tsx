import type { BoardCard as Card } from "../store";
import { useStore } from "../store";
import { NEEDS_YOU, canResolveGate, stageLabel, whoLabel } from "../board";
import { GateAction } from "./GateAction";

export function BoardCard({
  card, projectId, sessions, selected, onDragStart, onOpen,
}: {
  card: Card;
  projectId: string;
  sessions: { id: string; name: string }[];
  selected?: boolean;
  onDragStart: (id: string) => void;
  onOpen?: (cardId: string) => void;
}) {
  const claim = card.claim;
  const who = claim ? whoLabel(claim.by, sessions) : null;
  const wf = card.workflow;
  const needsYou = wf ? NEEDS_YOU.includes(wf.stage) : false;
  const view = useStore((s) => s.continuity[projectId]);
  const presence = view?.presence.find((p) => p.sessionId === card.claim?.by) ?? null;
  const hasHandoff = !!view?.handoffs.some((h) => h.cardId === card.id);
  return (
    <div
      className={`board-card${selected ? " selected" : ""}`}
      data-card-id={card.id}
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; onDragStart(card.id); }}
      onClick={() => onOpen?.(card.id)}
    >
      <div className="board-card-title">{card.title}</div>
      {card.labels.length > 0 && (
        <div className="board-card-labels">
          {card.labels.map((l) => <span key={l} className="board-label">{l}</span>)}
        </div>
      )}
      {wf && <span className="board-stage">{stageLabel(wf.stage)}</span>}
      {needsYou && <span className="board-gate">needs you</span>}
      {hasHandoff && <span className="board-handoff-badge" title="Handoff waiting. Click to read it.">↪</span>}
      {who && (
        <span className={`board-claim ${claim!.by === "human" ? "human" : "ai"}`} title={`Claimed by ${who}`}>{who}</span>
      )}
      {claim && (
        <span
          className={`board-presence ${presence?.status ?? "gone"}`}
          title={presence ? `live: ${presence.status}` : "not live"}
        />
      )}
      {wf && canResolveGate(wf.stage) && <GateAction projectId={projectId} cardId={card.id} stage={wf.stage} />}
    </div>
  );
}
