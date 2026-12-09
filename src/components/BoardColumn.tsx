import type { ReactNode } from "react";
import type { BoardColumn as Col, BoardCard as Card } from "../store";
import { BoardCard } from "./BoardCard";

/** One column. `readOnly` is the "No column" list of cards whose column is not on the
 *  board: cards can be dragged OUT of it, never dropped into it. */
export function BoardColumn({
  column, cards, projectId, sessions, openCardId, footer, note, readOnly, onDragStart, onDropCard, onOpen,
}: {
  column: Col;
  cards: Card[];
  projectId: string;
  sessions: { id: string; name: string }[];
  openCardId?: string | null;
  footer?: ReactNode;
  note?: ReactNode;
  readOnly?: boolean;
  onDragStart: (id: string) => void;
  onDropCard: (columnId: string, beforeCardId: string | null) => void;
  onOpen?: (cardId: string) => void;
}) {
  return (
    <div
      className={`board-column${readOnly ? " loose" : ""}`}
      data-column-id={readOnly ? "" : column.id}
      onDragOver={readOnly ? undefined : (e) => e.preventDefault()}
      onDrop={readOnly ? undefined : (e) => { e.preventDefault(); onDropCard(column.id, null); }}
    >
      <div className="board-column-head">{column.name}<span className="board-count">{cards.length}</span></div>
      <div className="board-column-body">
        {note}
        {cards.map((c) => (
          <div
            key={c.id}
            onDragOver={readOnly ? undefined : (e) => e.preventDefault()}
            onDrop={readOnly ? undefined : (e) => { e.stopPropagation(); e.preventDefault(); onDropCard(column.id, c.id); }}
          >
            <BoardCard
              card={c}
              projectId={projectId}
              sessions={sessions}
              selected={openCardId === c.id}
              onDragStart={onDragStart}
              onOpen={onOpen}
            />
          </div>
        ))}
        {footer}
      </div>
    </div>
  );
}
