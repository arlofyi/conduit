import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import type { BoardCard as Card, BoardSnapshot } from "../store";
import { useBoard } from "../hooks/useBoard";
import { NO_COLUMN, addIntent, boardErrorText, cardsByColumn, dropNeighbours, whoLabel, type AddEvent } from "../board";
import { confirmDialog } from "../confirmDialog";
import { BoardColumn } from "./BoardColumn";
import { BoardCardDetail } from "./BoardCardDetail";
import { BoardColumnsPanel } from "./BoardColumnsPanel";

const NO_SESSIONS: { id: string; name: string }[] = [];

/** The add-card input of one column. Its own component so the "already closed" and
 *  "sending" flags are refs read synchronously: WebKit fires `blur` as the input is
 *  removed, which used to add the card a second time after Enter (and once after Escape).
 *  A failed add keeps the typed title in place with the reason. */
function AddCard({
  projectId, columnId, reload, onDone,
}: {
  projectId: string;
  columnId: string;
  reload: () => Promise<BoardSnapshot | null>;
  onDone: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flags = useRef({ sending: false, closed: false, failed: false });

  const on = async (ev: AddEvent, value: string) => {
    const f = flags.current;
    const intent = addIntent(ev, { text: value, sending: f.sending, failed: f.failed, closed: f.closed });
    if (intent === "ignore") return;
    if (intent === "close") {
      f.closed = true;
      return onDone();
    }
    f.sending = true;
    setSending(true);
    setError(null);
    try {
      await invoke("board_add_card", { projectId, title: value.trim(), body: "", column: columnId });
      f.closed = true;
      await reload();
      onDone();
    } catch (e) {
      f.failed = true;
      setError(`Not added. ${boardErrorText(e)} Press Enter to try again or Escape to cancel.`);
    } finally {
      f.sending = false;
      setSending(false);
    }
  };

  return (
    <>
      <input
        className="board-add-input"
        aria-label="New card title"
        placeholder="Card title"
        autoFocus
        value={text}
        readOnly={sending}
        onChange={(e) => {
          flags.current.failed = false;
          setError(null);
          setText(e.target.value);
        }}
        onBlur={(e) => void on("blur", e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void on("enter", e.currentTarget.value);
          else if (e.key === "Escape") void on("escape", e.currentTarget.value);
        }}
      />
      {error && <div className="board-notice error" role="alert">{error}</div>}
    </>
  );
}

export function BoardView({ projectId }: { projectId: string }) {
  // Switching the board off for agents must stop the poll first: `list_board` is what
  // switches it on (see useBoard).
  const [watching, setWatching] = useState(true);
  const { reload, error: loadError } = useBoard(projectId, watching);
  const snap = useStore((s) => s.boards[projectId]);
  const continuity = useStore((s) => s.continuity[projectId]);
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const setCenterMode = useStore((s) => s.setCenterMode);
  const pushToast = useStore((s) => s.pushToast);
  const sessions = project?.sessions ?? NO_SESSIONS;
  const dragId = useRef<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const panelDirty = useRef(false);
  const lastOpen = useRef<Card | null>(null);
  const onDirty = useCallback((d: boolean) => {
    panelDirty.current = d;
  }, []);

  const byColumn = useMemo(() => (snap ? cardsByColumn(snap) : {}), [snap]);

  // A drag that ends anywhere but a column must not be remembered for the next drop.
  useEffect(() => {
    const clear = () => { dragId.current = null; };
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, []);

  if (!snap) {
    return loadError ? (
      <div className="board-view board-empty">
        <div className="board-notice error" role="alert">
          The board could not be read. {boardErrorText(loadError)}
          <div className="board-detail-actions">
            <button type="button" className="board-btn" onClick={() => void reload()}>Try again</button>
          </div>
        </div>
      </div>
    ) : (
      <div className="board-view board-empty">Loading board…</div>
    );
  }

  /** True when the open panel may be replaced: nothing unsaved in it, or the person said so. */
  const mayLeavePanel = async () => {
    if (!panelDirty.current) return true;
    const ok = await confirmDialog("Discard your unsaved changes?");
    if (ok) panelDirty.current = false;
    return ok;
  };
  const openCard = async (id: string) => {
    if (id === openCardId && !columnsOpen) return;
    if (!(await mayLeavePanel())) return;
    setColumnsOpen(false);
    setOpenCardId(id);
  };
  const closePanel = async () => {
    if (!(await mayLeavePanel())) return;
    setColumnsOpen(false);
    setOpenCardId(null);
  };
  const openColumns = async () => {
    if (columnsOpen) return;
    if (!(await mayLeavePanel())) return;
    setOpenCardId(null);
    setColumnsOpen(true);
  };

  const onDropCard = async (columnId: string, beforeCardId: string | null) => {
    const id = dragId.current;
    dragId.current = null;
    if (!id) return;
    const { after, before } = dropNeighbours(byColumn[columnId] ?? [], beforeCardId, id);
    setError(null);
    try {
      await invoke("board_move_card", { projectId, id, column: columnId, after, before });
      await reload();
    } catch (e) {
      setError(`The card was not moved. ${boardErrorText(e, (s) => whoLabel(s, sessions))}`);
    }
  };

  const turnOff = async () => {
    if (turningOff) return;
    if (!(await mayLeavePanel())) return;
    const name = project?.name ?? "this project";
    const ok = await confirmDialog(
      `Turn the board off for sessions in ${name}? Sessions started in ${name} from now on will not get the board's task tools or Continuity coordination. Sessions already running keep them until they are restarted. Cards and columns stay in .conduit/board. Opening this board again turns it back on.`,
    );
    if (!ok) return;
    setTurningOff(true);
    setWatching(false);
    setError(null);
    try {
      // Let the poll's effect be torn down first: a read sent after the switch would
      // turn the board straight back on.
      await new Promise((r) => setTimeout(r, 60));
      await invoke("set_board_enabled", { projectId, enabled: false });
      pushToast(`The board is off for sessions in ${name}. Open the board again to turn it back on.`);
      setCenterMode(projectId, "terminals");
    } catch (e) {
      setWatching(true);
      setError(`The board was not turned off. ${boardErrorText(e)}`);
    } finally {
      setTurningOff(false);
    }
  };

  const loose = byColumn[NO_COLUMN] ?? [];
  const openCardNow = openCardId ? snap.cards.find((c) => c.id === openCardId) ?? null : null;
  if (openCardNow) lastOpen.current = openCardNow;
  const shown = openCardId ? openCardNow ?? (lastOpen.current?.id === openCardId ? lastOpen.current : null) : null;

  return (
    <div className="board-view">
      <div className="board-toolbar">
        <span className="board-title">Task board</span>
        <span className="board-toolbar-note">
          Sessions started in this project can list, claim and move these cards.
        </span>
        <button type="button" className="board-btn" onClick={() => void openColumns()}>Columns</button>
        <button type="button" className="board-btn" disabled={turningOff} onClick={() => void turnOff()}>
          {turningOff ? "Turning off…" : "Turn off for sessions"}
        </button>
      </div>
      {(error || loadError) && (
        <div className="board-notice error board-strip" role="alert">
          <span>{error ?? `The board could not be read just now, so this may be out of date. ${boardErrorText(loadError)}`}</span>
          {error && <button type="button" className="board-btn" onClick={() => setError(null)}>Dismiss</button>}
        </div>
      )}
      <div className="board-body">
        <div className="board-columns">
          {snap.columns.map((col) => (
            <div key={col.id} className="board-column-wrap">
              <BoardColumn
                column={col}
                cards={byColumn[col.id] ?? []}
                projectId={projectId}
                sessions={sessions}
                openCardId={openCardId}
                onDragStart={(id) => { dragId.current = id; }}
                onDropCard={(c, b) => void onDropCard(c, b)}
                onOpen={(id) => void openCard(id)}
                footer={
                  adding === col.id ? (
                    <AddCard projectId={projectId} columnId={col.id} reload={reload} onDone={() => setAdding(null)} />
                  ) : (
                    <button type="button" className="board-add" onClick={() => setAdding(col.id)}>+ Add</button>
                  )
                }
              />
            </div>
          ))}
          {snap.columns.length === 0 && (
            <div className="board-notice board-nocolumns" role="status">
              This board has no columns, so there is nowhere to add a card.
              <div className="board-detail-actions">
                <button type="button" className="board-btn primary" onClick={() => void openColumns()}>Add a column</button>
              </div>
            </div>
          )}
          {loose.length > 0 && (
            <div className="board-column-wrap">
              <BoardColumn
                readOnly
                column={{ id: NO_COLUMN, name: "No column" }}
                cards={loose}
                projectId={projectId}
                sessions={sessions}
                openCardId={openCardId}
                onDragStart={(id) => { dragId.current = id; }}
                onDropCard={() => {}}
                onOpen={(id) => void openCard(id)}
                note={
                  <div className="board-detail-caption">
                    These cards name a column this board does not have. Drag one into a column to place it.
                  </div>
                }
              />
            </div>
          )}
        </div>
        {columnsOpen && (
          <BoardColumnsPanel
            projectId={projectId}
            snap={snap}
            reload={reload}
            onClose={() => void closePanel()}
            onDirty={onDirty}
          />
        )}
        {!columnsOpen && shown && (
          <BoardCardDetail
            key={shown.id}
            card={shown}
            projectId={projectId}
            sessions={sessions}
            gone={!openCardNow}
            handoff={continuity?.handoffs.find((h) => h.cardId === shown.id) ?? null}
            presence={continuity?.presence.find((p) => p.sessionId === shown.claim?.by) ?? null}
            reload={reload}
            onClose={() => void closePanel()}
            onDirty={onDirty}
          />
        )}
      </div>
    </div>
  );
}
