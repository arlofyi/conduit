import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BoardColumn, BoardSnapshot } from "../store";
import {
  AGENT_DEFAULT_COLUMN,
  boardErrorText,
  cardCounts,
  columnPlan,
  columnRows,
  columnsMoved,
  columnsProblem,
  rowsDirty,
  type ColumnRow,
} from "../board";
import { Dropdown } from "./Dropdown";

/** Add, rename, reorder and remove the board's columns. The whole list is edited as a
 *  draft and saved once (`board_set_columns` replaces the list). Rust accepts any list, so
 *  the rules are board.ts's: at least one column, every name present and different, and a
 *  removed column that holds cards names the column they move to. Those cards are moved
 *  FIRST, one command each; if a move fails the column list is left as it was.
 *
 *  A column's id never changes: agents address columns by id (`task_move`, `task_add`). */
export function BoardColumnsPanel({
  projectId, snap, reload, onClose, onDirty,
}: {
  projectId: string;
  snap: BoardSnapshot;
  reload: () => Promise<BoardSnapshot | null>;
  onClose: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [base, setBase] = useState<BoardColumn[]>(snap.columns);
  const [rows, setRows] = useState<ColumnRow[]>(() => columnRows(snap.columns));
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nextKey = useRef(0);

  const counts = cardCounts(snap);
  const dirty = rowsDirty(rows, base);
  const moved = columnsMoved(base, snap.columns);
  const kept = rows.filter((r) => !r.removed);

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const edit = (next: ColumnRow[]) => {
    setRows(next);
    setError(null);
  };
  const patchRow = (key: string, p: Partial<ColumnRow>) => edit(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));

  /** Swap with the nearest column still on the board in that direction. */
  const shift = (key: string, dir: -1 | 1) => {
    const from = rows.findIndex((r) => r.key === key);
    let to = from + dir;
    while (to >= 0 && to < rows.length && rows[to].removed) to += dir;
    if (from < 0 || to < 0 || to >= rows.length) return;
    const next = rows.slice();
    [next[from], next[to]] = [next[to], next[from]];
    edit(next);
  };

  const remove = (r: ColumnRow) => {
    if (!r.id) return edit(rows.filter((x) => x.key !== r.key));
    const dest = kept.find((k) => k.key !== r.key);
    patchRow(r.key, { removed: true, moveTo: counts[r.id] > 0 ? (dest?.key ?? null) : null });
  };

  const add = () => {
    const name = newName.trim();
    if (!name) return;
    edit([...rows, { key: `n:${nextKey.current++}`, id: null, name, removed: false, moveTo: null }]);
    setNewName("");
  };

  const loadNew = () => {
    setBase(snap.columns);
    setRows(columnRows(snap.columns));
    setError(null);
  };

  const save = async () => {
    if (busy) return;
    const problem = columnsProblem(rows, counts);
    if (problem) return setError(problem);
    setBusy("Saving…");
    setError(null);
    let done = 0;
    let total = 0;
    try {
      // The board as it is now: a session may have added a card since this opened.
      const fresh = await reload();
      if (!fresh) return setError("Not saved. The board could not be read.");
      if (columnsMoved(base, fresh.columns)) return; // the notice below says what to do
      const again = columnsProblem(rows, cardCounts(fresh));
      if (again) return setError(again);
      const plan = columnPlan(rows, fresh);
      total = plan.moves.length;
      const last: Record<string, string | null> = {};
      for (const m of plan.moves) {
        setBusy(`Moving card ${done + 1} of ${total}…`);
        if (!(m.to in last)) {
          const there = fresh.cards.filter((c) => c.column === m.to);
          last[m.to] = there.length ? there[there.length - 1].id : null;
        }
        await invoke("board_move_card", { projectId, id: m.cardId, column: m.to, after: last[m.to], before: null });
        last[m.to] = m.cardId;
        done++;
      }
      setBusy("Saving…");
      await invoke("board_set_columns", { projectId, columns: plan.columns });
      const after = await reload();
      if (after && columnsMoved(plan.columns, after.columns)) {
        return setError("Not saved. The board still has the old columns.");
      }
      onDirty(false);
      onClose();
    } catch (e) {
      const why = boardErrorText(e);
      setError(
        total > 0 && done < total
          ? `Stopped after moving ${done} of ${total} cards. ${why} The columns were not changed.`
          : total > 0
            ? `The cards were moved but the columns were not saved. ${why} Cards sent to a new column show under "No column" until you save again.`
            : `Not saved. ${why}`,
      );
      void reload();
    } finally {
      setBusy(null);
    }
  };

  const off = busy !== null;
  const removesDefault = rows.some((r) => r.removed && r.id === AGENT_DEFAULT_COLUMN);

  return (
    <div className="board-detail board-columns-panel">
      <div className="board-detail-head">
        <span className="board-detail-title">Columns</span>
        <button type="button" className="board-detail-close" onClick={onClose} title="Close" aria-label="Close">✕</button>
      </div>
      <div className="board-detail-caption">
        Sessions name a column by its id, shown under each name. Renaming a column keeps its id.
      </div>

      <div className="board-colrows">
        {rows.map((r) => {
          const n = r.id ? (counts[r.id] ?? 0) : 0;
          if (r.removed) {
            return (
              <div key={r.key} className="board-colrow removed">
                <div className="board-colrow-main">
                  <span className="board-colrow-gone">{r.name.trim() || r.id}</span>
                  <button type="button" className="board-btn" disabled={off} onClick={() => patchRow(r.key, { removed: false, moveTo: null })}>
                    Keep
                  </button>
                </div>
                {n > 0 ? (
                  <div className="board-colrow-move">
                    <span>Removed. Its {n} {n === 1 ? "card moves" : "cards move"} to the end of</span>
                    <Dropdown
                      className="board-dd"
                      disabled={off}
                      value={kept.some((k) => k.key === r.moveTo) ? (r.moveTo as string) : ""}
                      options={[
                        { value: "", label: "Choose a column", disabled: true },
                        ...kept.map((k) => ({ value: k.key, label: k.name.trim() || "(unnamed)" })),
                      ]}
                      onChange={(v) => patchRow(r.key, { moveTo: v || null })}
                    />
                  </div>
                ) : (
                  <div className="board-detail-caption">Removed. It holds no cards.</div>
                )}
              </div>
            );
          }
          const idx = kept.indexOf(r);
          return (
            <div key={r.key} className="board-colrow">
              <div className="board-colrow-main">
                <button type="button" className="board-btn icon" title="Earlier on the board" aria-label={`Move ${r.name} earlier`} disabled={off || idx === 0} onClick={() => shift(r.key, -1)}>↑</button>
                <button type="button" className="board-btn icon" title="Later on the board" aria-label={`Move ${r.name} later`} disabled={off || idx === kept.length - 1} onClick={() => shift(r.key, 1)}>↓</button>
                <input
                  className="board-detail-input"
                  aria-label="Column name"
                  value={r.name}
                  disabled={off}
                  onChange={(e) => patchRow(r.key, { name: e.target.value })}
                />
                <button type="button" className="board-btn" disabled={off || kept.length === 1} title={kept.length === 1 ? "A board needs at least one column" : undefined} onClick={() => remove(r)}>
                  Remove
                </button>
              </div>
              <div className="board-colrow-meta">
                {r.id ? <code>{r.id}</code> : <span>new, gets its id when saved</span>}
                {r.id && <span>{n} {n === 1 ? "card" : "cards"}</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="board-colrow-main board-coladd">
        <input
          className="board-detail-input"
          aria-label="New column name"
          placeholder="New column"
          value={newName}
          disabled={off}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <button type="button" className="board-btn" disabled={off || !newName.trim()} onClick={add}>Add column</button>
      </div>

      {removesDefault && (
        <div className="board-notice" role="status">
          Sessions add a card to the column with the id <code>{AGENT_DEFAULT_COLUMN}</code> when they name none. Once it
          is removed those cards show under "No column", and you can drag them into a column from there.
        </div>
      )}
      {moved && (
        <div className="board-notice warn" role="alert">
          The columns changed elsewhere while this was open, so saving is off: it would replace that change.
          <div className="board-detail-actions">
            <button type="button" className="board-btn" disabled={off} onClick={loadNew}>
              {dirty ? "Drop my edits and load the new columns" : "Load the new columns"}
            </button>
          </div>
        </div>
      )}
      {error && <div className="board-notice error" role="alert">{error}</div>}

      <div className="board-detail-actions">
        <button type="button" className="board-btn primary" disabled={off || !dirty || moved} onClick={() => void save()}>
          {busy ?? "Save columns"}
        </button>
        <button
          type="button"
          className="board-btn"
          disabled={off}
          onClick={() => {
            onDirty(false);
            onClose();
          }}
        >
          {dirty ? "Discard changes" : "Close"}
        </button>
      </div>
    </div>
  );
}
